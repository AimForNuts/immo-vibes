import type { NextRequest} from "next/server";
import { NextResponse } from "next/server";
import { getSyncStateJob, upsertSyncStateJob } from "@/lib/services/sync-state.service";
import { countItemsByType, getMissingRecipeResultItemIds, updateRecipeResult } from "@/lib/services/items.service";
import { getFirstAdminIdleMMOToken } from "@/lib/services/auth-users.service";
import { recordSyncLog } from "@/lib/services/admin/sync-logs.service";
import { storeSyncSnapshotBestEffort } from "@/lib/services/sync-r2-snapshots.service";
import { createIdleMmoSyncFetcher, IdleMmoSyncDeferred } from "@/lib/services/idlemmo-sync.service";

export const maxDuration = 300;

const BASE            = "https://api.idle-mmo.com";
const PAGE_SIZE       = 80;
const NO_RECIPE_SENTINEL = "NONE";

/** Returns true if the given date is today (UTC). */
function isToday(date: Date | null | undefined): boolean {
  if (!date) return false;
  const now = new Date();
  return (
    date.getUTCFullYear() === now.getUTCFullYear() &&
    date.getUTCMonth()    === now.getUTCMonth()    &&
    date.getUTCDate()     === now.getUTCDate()
  );
}

/**
 * POST /api/cron/sync-recipes
 *
 * Weekly recipe sync — for each RECIPE item missing recipe_result_hashed_id,
 * calls /v1/item/{id}/inspect and persists the result.
 *
 * Gates on items sync having completed today. After the initial population run
 * this is effectively a no-op (all RECIPE items already have the field set).
 *
 * Runs Monday 01:00 UTC. Protected by CRON_SECRET.
 */
export async function POST(request: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (!secret || request.headers.get("authorization") !== `Bearer ${secret}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  // Gate: items must have completed today
  const itemsState = await getSyncStateJob("items");

  if (!itemsState || itemsState.status !== "done" || !isToday(itemsState.completedAt)) {
    await recordSyncLog({
      job: "recipes",
      status: "skipped",
      message: "Cron recipe sync skipped: items sync not completed today",
      details: {
        source: "cron",
        reason: "items sync not completed today",
        itemsStatus: itemsState?.status ?? null,
        itemsCompletedAt: itemsState?.completedAt?.toISOString() ?? null,
      },
    });
    return NextResponse.json({ skipped: true, reason: "items sync not completed today" });
  }

  const token = await getFirstAdminIdleMMOToken();
  if (!token) {
    const failedAt = new Date();
    await upsertSyncStateJob({
      job: "recipes",
      status: "failed",
      startedAt: failedAt,
      completedAt: failedAt,
    });
    await recordSyncLog({
      job: "recipes",
      status: "failed",
      message: "Cron recipe sync failed: no admin IdleMMO token configured",
      details: { source: "cron", error: "No admin IdleMMO token configured" },
    });
    return NextResponse.json({ error: "No admin IdleMMO token configured" }, { status: 500 });
  }

  // Mark running
  const startedAt = new Date();
  await upsertSyncStateJob({ job: "recipes", status: "running", startedAt, completedAt: null });
  await recordSyncLog({
    job: "recipes",
    status: "started",
    message: "Cron recipe sync started",
    details: { source: "cron", pageSize: PAGE_SIZE },
  });


  const rateLimitedFetch = createIdleMmoSyncFetcher({
    token, signal: request.signal, job: "recipes", source: "cron",
  });

  let populated = 0;
  let noData    = 0;
  let errors    = 0;

  // Bound iteration by the full RECIPE catalog page count. Resolving
  // recipe_result_hashed_id shrinks the missing-result set, so paging over the
  // stable catalog (with empty candidate windows) prevents skipped rows, while
  // failed rows (still NULL) cannot extend this invocation.
  const catalogCount = await countItemsByType("RECIPE");
  const totalPages   = Math.ceil(catalogCount / PAGE_SIZE);

  for (let page = 1; page <= totalPages; page++) {
    const rows = await getMissingRecipeResultItemIds(page, PAGE_SIZE);

    for (const { hashedId } of rows) {
      try {
        const res = await rateLimitedFetch(`${BASE}/v1/item/${hashedId}/inspect`);

        if (res.ok) {
          const data = await res.json();
          await storeSyncSnapshotBestEffort({
            job: "recipes",
            source: "cron",
            page,
            hashedId,
            payload: data,
            metadata: { statusCode: res.status },
          });
          const recipeResultHashedId = data.item?.recipe?.result?.hashed_item_id ?? null;

          await updateRecipeResult(hashedId, recipeResultHashedId ?? NO_RECIPE_SENTINEL);

          if (recipeResultHashedId) populated++; else noData++;
        } else {
          console.error(`[cron/sync-recipes] ${hashedId}: HTTP ${res.status}`);
          errors++;
        }
      } catch (err) {
        if (err instanceof IdleMmoSyncDeferred) return err.response;
        console.error(`[cron/sync-recipes] ${hashedId}: error`, err);
        errors++;
      }
    }
  }

  // Mark done
  await upsertSyncStateJob({ job: "recipes", status: "done", startedAt, completedAt: new Date() });
  await recordSyncLog({
    job: "recipes",
    status: errors > 0 ? "progress" : "success",
    message:
      errors > 0
        ? `Cron recipe sync completed with ${errors} errors`
        : "Cron recipe sync completed",
    details: { source: "cron", populated, noData, errors, totalPages },
  });

  return NextResponse.json({ populated, noData, errors });
}
