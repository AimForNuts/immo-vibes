/**
 * Authoritative recipe-sync outcome model.
 *
 * This module is the single source of truth for how a recipe-sync batch or page
 * is classified. The cron and admin sync-recipes routes derive their HTTP
 * response and `sync_job_logs` status from these helpers, and the frontend can
 * reuse the same types and helpers for progressive page aggregation.
 */

export const RECIPE_SYNC_OUTCOMES = [
  "success",
  "partial_failure",
  "failure",
  "deferred",
  "incomplete",
  "cancelled",
] as const;

export type RecipeSyncOutcome = (typeof RECIPE_SYNC_OUTCOMES)[number];

/**
 * Why a recipe sync was interrupted by the shared admission coordinator.
 * Only the control outcomes (`deferred`, `incomplete`, `cancelled`) carry a
 * reason; counter-classified outcomes (`success`, `partial_failure`, `failure`)
 * do not.
 */
export type RecipeSyncInterruptionReason =
  | "shared_admission"
  | "batch_deadline"
  | "upstream_timeout"
  | "caller_abort"
  | "coordinator_cancelled";

export type RecipeSyncCounters = {
  populated: number;
  noData: number;
  errors: number;
};

/** The canonical response/log shape emitted by the recipe-sync routes. */
export type RecipeSyncResult = RecipeSyncCounters & {
  outcome: RecipeSyncOutcome;
  attempted: number;
  successful: number;
  noOp: boolean;
};

/** Log-status vocabulary shared by cron and admin recipe sync. */
export type RecipeSyncLogStatus = "success" | "skipped" | "progress" | "failed";

/** Derives `attempted`/`successful` from the persisted counters. */
export function summarizeRecipeSyncCounters(counters: RecipeSyncCounters): {
  attempted: number;
  successful: number;
} {
  return {
    attempted: counters.populated + counters.noData + counters.errors,
    successful: counters.populated + counters.noData,
  };
}

/**
 * Classifies a fully-attempted batch (no control interruption) from its
 * counters:
 *
 * - `attempted === 0`            → `success` / `noOp: true`
 * - `errors === 0`               → `success`
 * - `successful === 0`           → `failure`
 * - otherwise                    → `partial_failure`
 *
 * Successful `NONE` writes count as successful work, so `noOp` stays `false`
 * whenever at least one item was attempted.
 */
export function classifyRecipeSyncBatch(counters: RecipeSyncCounters): RecipeSyncResult {
  const { attempted, successful } = summarizeRecipeSyncCounters(counters);
  const noOp = attempted === 0;
  const outcome: RecipeSyncOutcome = noOp
    ? "success"
    : counters.errors === 0
      ? "success"
      : successful === 0
        ? "failure"
        : "partial_failure";
  return { ...counters, outcome, attempted, successful, noOp };
}

/**
 * Maps an outcome + `noOp` to the existing `sync_job_logs` status vocabulary:
 * `success` for a completed success, `skipped` for a successful no-op,
 * `progress` for `partial_failure`/`deferred`, and `failed` for the rest.
 */
export function recipeSyncLogStatus(
  outcome: RecipeSyncOutcome,
  noOp: boolean,
): RecipeSyncLogStatus {
  switch (outcome) {
    case "success":
      return noOp ? "skipped" : "success";
    case "partial_failure":
    case "deferred":
      return "progress";
    case "failure":
    case "incomplete":
    case "cancelled":
      return "failed";
  }
}

export type RecipeInspectClassification =
  | { kind: "populated"; resultHashedId: string }
  | { kind: "no_data" }
  | { kind: "invalid" };

/**
 * Validates a successful `/v1/item/{id}/inspect` payload and classifies its
 * recipe result. See docs/api/items.md.
 *
 * - `populated` — `item.recipe.result.hashed_item_id` is a non-empty string.
 * - `no_data`   — a structurally valid RECIPE inspect whose `item.recipe.result`
 *                 is explicitly `null` (no crafting output).
 * - `invalid`   — missing/malformed `item`/`recipe`/`result`, or a result ID
 *                 that is missing, empty, or not a string. These must be
 *                 retried, never persisted as `NONE`.
 */
export function classifyRecipeInspectPayload(payload: unknown): RecipeInspectClassification {
  if (typeof payload !== "object" || payload === null) return { kind: "invalid" };

  const item = (payload as { item?: unknown }).item;
  if (typeof item !== "object" || item === null) return { kind: "invalid" };

  const recipe = (item as { recipe?: unknown }).recipe;
  if (typeof recipe !== "object" || recipe === null) return { kind: "invalid" };

  const result = (recipe as { result?: unknown }).result;
  if (result === null) return { kind: "no_data" };
  if (typeof result !== "object" || result === null) return { kind: "invalid" };

  const hashedItemId = (result as { hashed_item_id?: unknown }).hashed_item_id;
  if (typeof hashedItemId !== "string" || hashedItemId.length === 0) return { kind: "invalid" };

  return { kind: "populated", resultHashedId: hashedItemId };
}

/**
 * Aggregates page-scoped outcomes for progressive manual sync UIs. A terminal
 * control interruption dominates counter-classified outcomes; otherwise the
 * most severe completed outcome wins.
 */
export function reduceRecipeSyncOutcomes(outcomes: readonly RecipeSyncOutcome[]): RecipeSyncOutcome {
  if (outcomes.length === 0) return "success";
  if (outcomes.includes("cancelled")) return "cancelled";
  if (outcomes.includes("incomplete")) return "incomplete";
  if (outcomes.includes("deferred")) return "deferred";
  if (outcomes.includes("failure")) return "failure";
  if (outcomes.includes("partial_failure")) return "partial_failure";
  return "success";
}
