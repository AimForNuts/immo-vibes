import type { NextRequest} from "next/server";
import { NextResponse } from "next/server";
import { upsertSyncStateJob } from "@/lib/services/sync-state.service";
import { getItemsForPriceSync, updateItemPriceFields } from "@/lib/services/items.service";
import { insertMarketPriceHistory } from "@/lib/services/market-price-history.service";
import { getFirstAdminIdleMMOToken } from "@/lib/services/auth-users.service";
import { recordSyncLog } from "@/lib/services/admin/sync-logs.service";
import { storeSyncSnapshotBestEffort } from "@/lib/services/sync-r2-snapshots.service";
import { createIdleMmoSyncFetcher, IdleMmoSyncDeferred } from "@/lib/services/idlemmo-sync.service";

export const maxDuration = 300;

const BASE      = "https://api.idle-mmo.com";
const PAGE_SIZE = 80;

/**
 * POST /api/cron/sync-prices
 *
 * Fetches market prices for the next PAGE_SIZE items ordered by
 * price_checked_at ASC NULLS FIRST — items never checked come first,
 * then the ones checked longest ago. This cycles through all items over
 * time with a single daily run, with no external pagination state needed.
 *
 * After fetching each item's price, price_checked_at is updated to now so
 * it moves to the back of the queue on future runs.
 *
 * Runs daily at 04:00 UTC. Protected by CRON_SECRET.
 */
export async function POST(request: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (!secret || request.headers.get("authorization") !== `Bearer ${secret}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const token = await getFirstAdminIdleMMOToken();
  if (!token) {
    const failedAt = new Date();
    await upsertSyncStateJob({
      job: "prices",
      status: "failed",
      startedAt: failedAt,
      completedAt: failedAt,
    });
    await recordSyncLog({
      job: "prices",
      status: "failed",
      message: "Cron price sync failed: no admin IdleMMO token configured",
      details: { source: "cron", error: "No admin IdleMMO token configured" },
    });
    return NextResponse.json({ error: "No admin IdleMMO token configured" }, { status: 500 });
  }

  // Pick the next PAGE_SIZE items that haven't been checked (or were checked longest ago).
  const rows = await getItemsForPriceSync(PAGE_SIZE);
  const now = new Date();
  await recordSyncLog({
    job: "prices",
    status: "started",
    message: "Cron price sync started",
    details: { source: "cron", pageSize: PAGE_SIZE, total: rows.length },
  });

  if (rows.length === 0) {
    await upsertSyncStateJob({
      job: "prices",
      status: "done",
      startedAt: now,
      completedAt: new Date(),
    });
    await recordSyncLog({
      job: "prices",
      status: "skipped",
      message: "Cron price sync skipped: no local items found",
      details: { source: "cron", synced: 0, skipped: 0, total: 0 },
    });
    return NextResponse.json({ synced: 0, skipped: 0, total: 0 });
  }

  const rateLimitedFetch = createIdleMmoSyncFetcher({
    token, signal: request.signal, job: "prices", source: "cron",
  });

  let synced  = 0;
  let skipped = 0;

  for (const { hashedId } of rows) {
    try {
      // One API call per item — the response includes latest_sold entries for ALL tiers.
      // Previously we made a separate call per tier (up to 35×), causing timeouts on
      // gear types. Now we extract every tier from this single response.
      const res = await rateLimitedFetch(
        `${BASE}/v1/item/${hashedId}/market-history?tier=0&type=listings`
      );

      if (res.ok) {
        const data     = await res.json();
        await storeSyncSnapshotBestEffort({
          job: "prices",
          source: "cron",
          hashedId,
          payload: data,
          metadata: { statusCode: res.status },
        });
        const allSales = Array.isArray(data.latest_sold) ? data.latest_sold : [];
        // API returns 1-based tiers in latest_sold (tier=1 → game tier 1)
        const tier1    = allSales.find((s: { tier: number }) => s.tier === 1) ?? null;

        if (tier1?.price_per_item) {
          const price  = tier1.price_per_item as number;
          const soldAt = new Date(tier1.sold_at);

          await updateItemPriceFields({ hashedId, lastSoldPrice: price, lastSoldAt: soldAt, priceCheckedAt: now });

          try {
            await insertMarketPriceHistory({
              itemHashedId: hashedId, tier: 1,
              price, quantity: tier1.quantity ?? 1, soldAt, recordedAt: now,
            });
          } catch { /* non-blocking */ }

          synced++;
        } else {
          // No active listing — still mark as checked so it moves to back of queue
          await updateItemPriceFields({ hashedId, priceCheckedAt: now });
          skipped++;
        }

        // Persist all higher-tier sales from the same response — no extra API calls needed
        for (const sale of allSales) {
          if (sale.tier === 1 || !sale.price_per_item) continue; // tier 1 already handled
          try {
            await insertMarketPriceHistory({
              itemHashedId: hashedId,
              tier:       sale.tier, // response tier is already 1-based game tier
              price:      sale.price_per_item as number,
              quantity:   sale.quantity ?? 1,
              soldAt:     new Date(sale.sold_at),
              recordedAt: now,
            });
          } catch { /* non-blocking */ }
        }
      } else {
        skipped++;
      }
    } catch (error) {
      if (error instanceof IdleMmoSyncDeferred) return error.response;
      skipped++;
    }
  }

  // Record completion in sync_state for observability
  await upsertSyncStateJob({ job: "prices", status: "done", startedAt: now, completedAt: new Date() });
  await recordSyncLog({
    job: "prices",
    status: skipped > 0 ? "progress" : "success",
    message:
      skipped > 0
        ? `Cron price sync completed with ${skipped} skipped`
        : "Cron price sync completed",
    details: { source: "cron", synced, skipped, total: rows.length },
  });

  return NextResponse.json({ synced, skipped, total: rows.length });
}
