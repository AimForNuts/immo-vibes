import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { getSyncStateJob, upsertSyncStateJob } from "@/lib/services/sync-state.service";
import { countItemsByType, getMissingRecipeResultItemIds, updateRecipeResult } from "@/lib/services/items.service";
import { getFirstAdminIdleMMOToken } from "@/lib/services/auth-users.service";
import { recordSyncLog } from "@/lib/services/admin/sync-logs.service";
import { storeSyncSnapshotBestEffort } from "@/lib/services/sync-r2-snapshots.service";
import {
  createIdleMmoSyncFetcher,
  finalizeRecipeSyncInterruption,
  IdleMmoSyncDeferred,
} from "@/lib/services/idlemmo-sync.service";
import {
  classifyRecipeInspectPayload,
  classifyRecipeSyncBatch,
  recipeSyncLogStatus,
} from "@/lib/domain/recipe-sync-outcome";

export const maxDuration = 300;

const BASE              = "https://api.idle-mmo.com";
const PAGE_SIZE         = 80;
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
 * Runs Monday 02:00 UTC. Protected by CRON_SECRET.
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

        if (!res.ok) {
          console.error(`[cron/sync-recipes] ${hashedId}: HTTP ${res.status}`);
          errors++;
          continue;
        }

        const data = await res.json();
        await storeSyncSnapshotBestEffort({
          job: "recipes",
          source: "cron",
          page,
          hashedId,
          payload: data,
          metadata: { statusCode: res.status },
        });

        const classification = classifyRecipeInspectPayload(data);
        if (classification.kind === "populated") {
          await updateRecipeResult(hashedId, classification.resultHashedId);
          populated++;
        } else if (classification.kind === "no_data") {
          await updateRecipeResult(hashedId, NO_RECIPE_SENTINEL);
          noData++;
        } else {
          console.error(`[cron/sync-recipes] ${hashedId}: malformed inspect payload`);
          errors++;
        }
      } catch (err) {
        if (err instanceof IdleMmoSyncDeferred) {
          return finalizeRecipeSyncInterruption({ source: "cron", startedAt }, { populated, noData, errors }, err);
        }
        console.error(`[cron/sync-recipes] ${hashedId}: error`, err);
        errors++;
      }
    }
  }

  const result    = classifyRecipeSyncBatch({ populated, noData, errors });
  const logStatus = recipeSyncLogStatus(result.outcome, result.noOp);

  // Cron sync_state is `done` only for a success (including a successful no-op).
  await upsertSyncStateJob({
    job: "recipes",
    status: result.outcome === "success" ? "done" : "failed",
    startedAt,
    completedAt: new Date(),
  });

  const message = result.noOp
    ? "Cron recipe sync skipped: no missing recipe results"
    : result.outcome === "success"
      ? "Cron recipe sync completed"
      : result.outcome === "partial_failure"
        ? `Cron recipe sync completed with ${errors} errors`
        : `Cron recipe sync failed: all ${errors} item(s) failed`;

  await recordSyncLog({
    job: "recipes",
    status: logStatus,
    message,
    details: { source: "cron", ...result, totalPages },
  });

  return NextResponse.json({ ...result });
}
