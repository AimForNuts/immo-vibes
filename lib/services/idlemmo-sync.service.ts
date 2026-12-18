import { forwardIdleMmoRateLimitHeaders, rateLimitedIdleMmoFetch } from "@/lib/idlemmo-rate-limit";
import { recordSyncLog } from "@/lib/services/admin/sync-logs.service";
import { upsertSyncStateJob } from "@/lib/services/sync-state.service";

export class IdleMmoSyncDeferred extends Error {
  constructor(readonly response: Response) {
    super("Sync paused by the shared API key coordinator. Completed rows are saved; retry this batch to continue.");
  }
}

type SyncContext = {
  job: "items" | "prices" | "recipes" | "inspect";
  source: "admin" | "cron";
  userId?: string;
  startedAt?: Date;
  currentTypeIndex?: number;
};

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

/** Batch requests share one deadline, rather than restarting a retry budget per item. */
export function createIdleMmoSyncFetcher(input: SyncContext & {
  token: string;
  signal: AbortSignal;
}) {
  const startedAt = new Date();
  const signal = AbortSignal.any([input.signal, AbortSignal.timeout(240000)]);
  return async (url: string): Promise<Response> => {
    let response: Response;
    try {
      response = await rateLimitedIdleMmoFetch(input.token, url, { waitMs: 65000, signal });
      if (response.status !== 429 && response.status !== 504) return response;
    } catch (error) {
      if (!signal.aborted) throw error;
      response = Response.json({ error: "Sync wait deadline reached or request cancelled." }, {
        status: 429, headers: { "Retry-After": "1" },
      });
    }
    throw new IdleMmoSyncDeferred(await deferIdleMmoSync({ ...input, startedAt }, response));
  };
}
