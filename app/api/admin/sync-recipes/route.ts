import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { recordSyncLog } from "@/lib/services/admin/sync-logs.service";
import { countItemsByType, countMissingRecipeResults, getMissingRecipeResultItemIds, updateRecipeResult } from "@/lib/services/items.service";
import { storeSyncSnapshotBestEffort } from "@/lib/services/sync-r2-snapshots.service";
import {
  createIdleMmoSyncFetcher,
  finalizeRecipeSyncInterruption,
  IdleMmoSyncDeferred,
} from "@/lib/services/idlemmo-sync.service";
import { getUserIdlemmoToken } from "@/lib/services/auth-users.service";
import {
  classifyRecipeInspectPayload,
  classifyRecipeSyncBatch,
  recipeSyncLogStatus,
} from "@/lib/domain/recipe-sync-outcome";

export const maxDuration = 300;

const BASE = "https://api.idle-mmo.com";
const PAGE_SIZE_DEFAULT = 80;
const PAGE_SIZE_MAX     = 200;
// Sentinel stored when the API confirms an item has no recipe result.
// Excluded from future syncs via the isNull(recipeResultHashedId) filter.
const NO_RECIPE_SENTINEL = "NONE";

/**
 * POST /api/admin/sync-recipes?page=1&pageSize=80
 *
 * For each RECIPE item in the DB that is missing recipe_result_hashed_id,
 * calls /v1/item/{hashedId}/inspect and persists the result.
 *
 * Only processes items with recipe_result_hashed_id IS NULL — already-populated
 * items are skipped entirely (no API call), so this is safe to re-run.
 *
 * Pagination keeps each call short enough for Worker request reliability:
 * at 20 req/min, 80 items is about 4 rate-limit windows, or 4 min.
 *
 * Response: { populated, noData, errors, total, page, totalPages, outcome,
 *             attempted, successful, noOp }
 *   total     — RECIPE items still missing recipe_result_hashed_id at call time
 *   totalPages — based on the full RECIPE catalog page count, so it stays stable as NULL values are resolved
 */
export async function POST(request: NextRequest) {
  const session = await auth.api.getSession({ headers: request.headers });
  if (!session || session.user.role !== "admin") {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const token = await getUserIdlemmoToken(session.user.id);
  if (!token) return NextResponse.json({ error: "No IdleMMO API token configured" }, { status: 400 });

  const { searchParams } = new URL(request.url);
  const page     = Math.max(1, parseInt(searchParams.get("page") ?? "1", 10));
  const pageSize = Math.min(
    PAGE_SIZE_MAX,
    Math.max(1, parseInt(searchParams.get("pageSize") ?? String(PAGE_SIZE_DEFAULT), 10))
  );

  await recordSyncLog({
    job: "recipes",
    status: "started",
    message: `Started recipe sync page ${page}`,
    details: { page, pageSize },
    userId: session.user.id,
  });

  const total = await countMissingRecipeResults();

  // totalPages is based on the full RECIPE catalog so it stays stable as
  // recipe_result_hashed_id values are resolved; `total` still reports the
  // missing rows at call time.
  const catalogCount = await countItemsByType("RECIPE");
  const totalPages = Math.max(1, Math.ceil(catalogCount / pageSize));

  if (total === 0) {
    await recordSyncLog({
      job: "recipes",
      status: "skipped",
      message: "Skipped recipe sync: no missing recipe results",
      details: {
        populated: 0, noData: 0, errors: 0, total: 0, page: 1, totalPages: 1,
        outcome: "success", attempted: 0, successful: 0, noOp: true,
      },
      userId: session.user.id,
    });
    return NextResponse.json({
      populated: 0, noData: 0, errors: 0, total: 0, page: 1, totalPages: 1,
      outcome: "success", attempted: 0, successful: 0, noOp: true,
    });
  }

  const rows = await getMissingRecipeResultItemIds(page, pageSize);

  let populated = 0;
  let noData    = 0;
  let errors    = 0;

  // Header-driven rate limit state — no hardcoded assumptions
  const rateLimitedFetch = createIdleMmoSyncFetcher({
    token, signal: request.signal, job: "recipes", source: "admin", userId: session.user.id,
  });

  for (const { hashedId } of rows) {
    try {
      const res = await rateLimitedFetch(`${BASE}/v1/item/${hashedId}/inspect`);

      if (!res.ok) {
        console.error(`[sync-recipes] ${hashedId}: HTTP ${res.status}`);
        errors++;
        continue;
      }

      const data = await res.json();
      await storeSyncSnapshotBestEffort({
        job: "recipes",
        source: "admin",
        page,
        hashedId,
        userId: session.user.id,
        payload: data,
        metadata: { statusCode: res.status },
      });

      const classification = classifyRecipeInspectPayload(data);
      if (classification.kind === "populated") {
        await updateRecipeResult(hashedId, classification.resultHashedId);
        populated++;
      } else if (classification.kind === "no_data") {
        // API returned no recipe result — mark with sentinel so this item is
        // excluded from future syncs (isNull filter won't select it)
        await updateRecipeResult(hashedId, NO_RECIPE_SENTINEL);
        noData++;
      } else {
        console.error(`[sync-recipes] ${hashedId}: malformed inspect payload`);
        errors++;
      }
    } catch (err) {
      if (err instanceof IdleMmoSyncDeferred) {
        return finalizeRecipeSyncInterruption(
          { source: "admin", userId: session.user.id },
          { populated, noData, errors },
          err,
        );
      }
      console.error(`[sync-recipes] ${hashedId}: unexpected error`, err);
      errors++;
    }
  }

  const result    = classifyRecipeSyncBatch({ populated, noData, errors });
  const logStatus = recipeSyncLogStatus(result.outcome, result.noOp);

  const message = result.noOp
    ? `Recipe sync page ${page}/${totalPages}: no missing recipe results`
    : `Recipe sync page ${page}/${totalPages}: ${populated} populated, ${noData} no data, ${errors} errors`;

  await recordSyncLog({
    job: "recipes",
    status: logStatus,
    message,
    details: { ...result, total, page, pageSize, totalPages },
    userId: session.user.id,
  });

  return NextResponse.json({ ...result, total, page, totalPages });
}
