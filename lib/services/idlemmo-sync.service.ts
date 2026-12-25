import { forwardIdleMmoRateLimitHeaders, rateLimitedIdleMmoFetch } from "@/lib/idlemmo-rate-limit";
import { recordSyncLog } from "@/lib/services/admin/sync-logs.service";
import { upsertSyncStateJob } from "@/lib/services/sync-state.service";
import {
  recipeSyncLogStatus,
  summarizeRecipeSyncCounters,
  type RecipeSyncCounters,
  type RecipeSyncInterruptionReason,
  type RecipeSyncOutcome,
} from "@/lib/domain/recipe-sync-outcome";

const DEFERRED_MESSAGE = "Sync paused by the shared API key coordinator. Completed rows are saved; retry this batch to continue.";
const INCOMPLETE_MESSAGE = "Recipe sync incomplete: the batch stopped before finishing. Completed rows are saved; retry this batch to continue.";
const CANCELLED_MESSAGE = "Recipe sync cancelled. Completed rows are saved; retry this batch to continue.";

export class IdleMmoSyncDeferred extends Error {
  constructor(
    readonly response: Response,
    readonly interruption?: RecipeSyncInterruption,
  ) {
    super(interruption?.message ?? DEFERRED_MESSAGE);
  }
}

type SyncContext = {
  job: "items" | "prices" | "recipes" | "inspect";
  source: "admin" | "cron";
  userId?: string;
  startedAt?: Date;
  currentTypeIndex?: number;
};

export type RecipeSyncInterruption = {
  outcome: Extract<RecipeSyncOutcome, "deferred" | "incomplete" | "cancelled">;
  reason: RecipeSyncInterruptionReason;
  deferred: boolean;
  retryAfterMs: number | null;
  message: string;
};

/**
 * Non-recipe deferral path. Retained unchanged so item/price/inspect syncs
 * (and the catalog sync) keep their existing external behavior.
 */
export async function deferIdleMmoSync(input: SyncContext, response: Response, details?: { type: string; synced: number }) {
  const message = "Sync paused by the shared API key coordinator. Completed rows are saved; retry this batch to continue.";
  const retryAfterMs = Math.max(1000, Number(response.headers.get("retry-after")) * 1000 || 1000);
  await recordSyncLog({
    job: input.job, status: "progress", message,
    details: { source: input.source, deferred: true, retryAfterMs, ...details }, userId: input.userId,
  });
  if (input.source === "cron") {
    await upsertSyncStateJob({ job: input.job, status: "failed", currentTypeIndex: input.currentTypeIndex, startedAt: input.startedAt, completedAt: new Date() });
  }
  const result = Response.json({ error: message, deferred: true, retryAfterMs }, { status: 429 });
  forwardIdleMmoRateLimitHeaders(response, result);
  await response.body?.cancel();
  return result;
}

/**
 * Finalizes a recipe-sync control interruption once the route knows the batch
 * counters. Writes the terminal log (with outcome, counters, noOp and reason),
 * marks cron state `failed`, and returns the HTTP 429 compatibility response.
 */
export async function finalizeRecipeSyncInterruption(
  input: { source: "admin" | "cron"; userId?: string; startedAt?: Date },
  counters: RecipeSyncCounters,
  deferred: IdleMmoSyncDeferred,
): Promise<Response> {
  const interruption = deferred.interruption;
  if (!interruption) return deferred.response;

  const { attempted, successful } = summarizeRecipeSyncCounters(counters);
  // Control outcomes preempt counter classification: an interrupted batch is
  // never reported as a no-op, even when it stops before the first attempt.
  const noOp = false;
  const logStatus = recipeSyncLogStatus(interruption.outcome, noOp);

  await recordSyncLog({
    job: "recipes",
    status: logStatus,
    message: interruption.message,
    details: {
      source: input.source,
      outcome: interruption.outcome,
      reason: interruption.reason,
      deferred: interruption.deferred,
      retryAfterMs: interruption.retryAfterMs,
      ...counters,
      attempted,
      successful,
      noOp,
    },
    userId: input.userId,
  });
  if (input.source === "cron") {
    await upsertSyncStateJob({ job: "recipes", status: "failed", startedAt: input.startedAt, completedAt: new Date() });
  }

  const result = Response.json(
    {
      error: interruption.message,
      outcome: interruption.outcome,
      reason: interruption.reason,
      deferred: interruption.deferred,
      retryAfterMs: interruption.retryAfterMs,
      ...counters,
      attempted,
      successful,
      noOp,
    },
    { status: 429 },
  );
  // Only a shared-admission deferral carries retry timing. Incomplete/cancelled
  // responses must not acquire a contradictory Retry-After (or rate-limit)
  // header from finalization.
  if (interruption.outcome === "deferred") {
    forwardIdleMmoRateLimitHeaders(deferred.response, result);
  }
  await deferred.response.body?.cancel();
  return result;
}

/** Batch requests share one deadline, rather than restarting a retry budget per item. */
export function createIdleMmoSyncFetcher(input: SyncContext & {
  token: string;
  signal: AbortSignal;
}) {
  const startedAt = new Date();
  const deadline = AbortSignal.timeout(240000);
  const signal = AbortSignal.any([input.signal, deadline]);
  const recipe = input.job === "recipes";

  function interrupt(
    outcome: RecipeSyncInterruption["outcome"],
    reason: RecipeSyncInterruptionReason,
    response: Response,
    retryAfterMs: number | null,
  ): never {
    const message = outcome === "deferred" ? DEFERRED_MESSAGE : outcome === "incomplete" ? INCOMPLETE_MESSAGE : CANCELLED_MESSAGE;
    throw new IdleMmoSyncDeferred(response, {
      outcome,
      reason,
      deferred: outcome === "deferred",
      retryAfterMs,
      message,
    });
  }

  return async (url: string): Promise<Response> => {
    let response: Response;
    try {
      response = await rateLimitedIdleMmoFetch(input.token, url, { waitMs: 65000, signal });
    } catch (error) {
      if (!signal.aborted) throw error;
      if (!recipe) {
        response = Response.json({ error: "Sync wait deadline reached or request cancelled." }, {
          status: 429, headers: { "Retry-After": "1" },
        });
        throw new IdleMmoSyncDeferred(await deferIdleMmoSync({ ...input, startedAt }, response));
      }
      if (input.signal.aborted) interrupt("cancelled", "caller_abort", new Response(null, { status: 499 }), null);
      interrupt("incomplete", "batch_deadline", new Response(null, { status: 499 }), null);
    }

    if (!recipe) {
      if (response.status !== 429 && response.status !== 504) return response;
      throw new IdleMmoSyncDeferred(await deferIdleMmoSync({ ...input, startedAt }, response));
    }

    // Control-signal precedence: a caller abort or batch deadline that wins the
    // race against the upstream response classifies the batch accordingly, even
    // when a 429/504 response arrived first. Shared-admission 429 => deferred
    // only when no caller/deadline abort won.
    if (input.signal.aborted) interrupt("cancelled", "caller_abort", response, null);
    if (deadline.aborted) interrupt("incomplete", "batch_deadline", response, null);

    if (response.status === 429) {
      const retryAfterMs = Math.max(1000, Number(response.headers.get("retry-after")) * 1000 || 1000);
      interrupt("deferred", "shared_admission", response, retryAfterMs);
    }
    if (response.status === 504) {
      interrupt("incomplete", "upstream_timeout", response, null);
    }
    if (response.status === 499) {
      interrupt("cancelled", "coordinator_cancelled", response, null);
    }
    return response;
  };
}
