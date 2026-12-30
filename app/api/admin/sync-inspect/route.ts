import type { NextRequest} from "next/server";
import { NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { IDLEMMO_ITEM_TYPES } from "@/lib/idlemmo";
import { recordSyncLog } from "@/lib/services/admin/sync-logs.service";
import { countItemsByType, getItemIdsByType, updateItemInspectFields } from "@/lib/services/items.service";
import { storeSyncSnapshotBestEffort } from "@/lib/services/sync-r2-snapshots.service";
import { createIdleMmoSyncFetcher, IdleMmoSyncDeferred } from "@/lib/services/idlemmo-sync.service";
import { getUserIdlemmoToken } from "@/lib/services/auth-users.service";

export const maxDuration = 300;

const BASE      = "https://api.idle-mmo.com";
const ALL_TYPES = IDLEMMO_ITEM_TYPES as readonly string[];
const PAGE_SIZE_DEFAULT = 40;
const PAGE_SIZE_MAX     = 100;

/**
 * POST /api/admin/sync-inspect?type=SWORD&page=1&pageSize=40
 *
 * Fetches inspect data (stats, effects, recipe, requirements) for one page of
 * items of the given type and writes them to the DB inspect fields.
 *
 * Pagination keeps each call short enough for Worker request reliability:
 * at 20 req/min, 40 items is about 2 rate-limit windows, or 2 min.
 *
 * Rate-limit aware: reads X-RateLimit-Remaining and X-RateLimit-Reset from
 * every response and waits exactly as long as the API instructs.
 * Uses shared per-key admission; defers the batch when its wait budget is exhausted.
 *
 * Response: { synced, skipped, total, page, totalPages }
 */
export async function POST(request: NextRequest) {
  const session = await auth.api.getSession({ headers: request.headers });
  if (!session || session.user.role !== "admin") {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const token = await getUserIdlemmoToken(session.user.id);
  if (!token) return NextResponse.json({ error: "No IdleMMO API token configured" }, { status: 400 });

  const { searchParams } = new URL(request.url);
  const type = searchParams.get("type")?.toUpperCase();

  if (!type || !ALL_TYPES.includes(type)) {
    return NextResponse.json(
      { error: `Invalid type. Must be one of: ${IDLEMMO_ITEM_TYPES.join(", ")}` },
      { status: 400 }
    );
  }

  const page     = Math.max(1, parseInt(searchParams.get("page") ?? "1", 10));
  const pageSize = Math.min(
    PAGE_SIZE_MAX,
    Math.max(1, parseInt(searchParams.get("pageSize") ?? String(PAGE_SIZE_DEFAULT), 10))
  );

  await recordSyncLog({
    job: "inspect",
    status: "started",
    message: `Started inspect sync for ${type} page ${page}`,
    details: { type, page, pageSize },
    userId: session.user.id,
  });

  const total = await countItemsByType(type);

  const totalPages = Math.max(1, Math.ceil(total / pageSize));

  if (total === 0) {
    await recordSyncLog({
      job: "inspect",
      status: "skipped",
      message: `Skipped inspect sync for ${type}: no local items`,
      details: { type, synced: 0, skipped: 0, total: 0, page: 1, totalPages: 1 },
      userId: session.user.id,
    });
    return NextResponse.json({ synced: 0, skipped: 0, total: 0, page: 1, totalPages: 1 });
  }

  const rows = await getItemIdsByType(type, page, pageSize);

  let synced  = 0;
  let skipped = 0;

  const rateLimitedFetch = createIdleMmoSyncFetcher({
    token, signal: request.signal, job: "inspect", source: "admin", userId: session.user.id,
  });

  const now = new Date();

  for (const { hashedId } of rows) {
    try {
      const res = await rateLimitedFetch(`${BASE}/v1/item/${hashedId}/inspect`);

      if (!res.ok) { skipped++; continue; }

      const data = await res.json();
      await storeSyncSnapshotBestEffort({
        job: "inspect",
        source: "admin",
        itemType: type,
        page,
        hashedId,
        userId: session.user.id,
        payload: data,
        metadata: { statusCode: res.status },
      });
      const item = data.item;
      if (!item) { skipped++; continue; }

      await updateItemInspectFields(hashedId, {
        description: item.description ?? null,
        isTradeable: item.is_tradeable ?? null,
        maxTier: item.max_tier ?? null,
        requirements: item.requirements ?? null,
        baseStats: item.stats ?? null,
        tierModifiers: item.tier_modifiers ?? null,
        effects: item.effects ?? null,
        recipe: item.recipe ?? null,
        inspectedAt: now,
      });

      synced++;
    } catch (error) {
      if (error instanceof IdleMmoSyncDeferred) return error.response;
      skipped++;
    }
  }

  await recordSyncLog({
    job: "inspect",
    status: skipped > 0 ? "progress" : "success",
    message: `Inspect sync ${type} page ${page}/${totalPages}: ${synced} synced, ${skipped} skipped`,
    details: { type, page, pageSize, total, totalPages, synced, skipped },
    userId: session.user.id,
  });

  return NextResponse.json({ synced, skipped, total, page, totalPages });
}
