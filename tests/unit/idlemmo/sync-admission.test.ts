import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ fetch: vi.fn(), log: vi.fn(), state: vi.fn() }));
vi.mock("@/lib/idlemmo-rate-limit", () => ({
  rateLimitedIdleMmoFetch: mocks.fetch,
  forwardIdleMmoRateLimitHeaders: (from: Response, to: Response) => {
    const retry = from.headers.get("retry-after");
    if (retry) to.headers.set("retry-after", retry);
  },
}));
vi.mock("@/lib/services/admin/sync-logs.service", () => ({ recordSyncLog: mocks.log }));
vi.mock("@/lib/services/sync-state.service", () => ({ upsertSyncStateJob: mocks.state }));
import { createIdleMmoSyncFetcher, IdleMmoSyncDeferred } from "@/lib/services/idlemmo-sync.service";

beforeEach(() => { vi.resetAllMocks(); });
afterEach(() => { vi.restoreAllMocks(); });

async function capture(fetch: (url: string) => Promise<Response>) {
  let deferred: IdleMmoSyncDeferred | undefined;
  try { await fetch("https://api.idle-mmo.com/v1/item/a/inspect"); } catch (error) {
    expect(error).toBeInstanceOf(IdleMmoSyncDeferred);
    deferred = error as IdleMmoSyncDeferred;
  }
  return deferred;
}

it("stops a deferred cron batch and records progress instead of reporting success", async () => {
  mocks.fetch.mockResolvedValue(Response.json({}, { status: 429, headers: { "Retry-After": "60" } }));
  const fetch = createIdleMmoSyncFetcher({ token: "token", signal: new AbortController().signal, job: "prices", source: "cron" });
  const deferred = await capture(fetch);
  expect(deferred?.response.status).toBe(429);
  expect(deferred?.interruption).toBeUndefined();
  expect(await deferred?.response.json()).toMatchObject({ deferred: true, retryAfterMs: 60000 });
  expect(mocks.fetch).toHaveBeenCalledTimes(1);
  expect(mocks.log).toHaveBeenCalledWith(expect.objectContaining({ status: "progress", details: expect.objectContaining({ deferred: true }) }));
  expect(mocks.state).toHaveBeenCalledWith(expect.objectContaining({ job: "prices", status: "failed" }));
});

it("shares a batch deadline across item fetches and leaves ordinary upstream errors to the caller", async () => {
  mocks.fetch.mockImplementation(() => Promise.resolve(new Response(null, { status: 404 })));
  const fetch = createIdleMmoSyncFetcher({ token: "token", signal: new AbortController().signal, job: "inspect", source: "admin", userId: "user" });
  expect((await fetch("https://api.idle-mmo.com/v1/item/a/inspect")).status).toBe(404);
  await fetch("https://api.idle-mmo.com/v1/item/b/inspect");
  expect(mocks.fetch.mock.calls[0][2].signal).toBe(mocks.fetch.mock.calls[1][2].signal);
  expect(mocks.fetch.mock.calls[0][2].waitMs).toBe(65000);
  expect(mocks.log).not.toHaveBeenCalled();
});

describe("recipe-specific control interruptions", () => {
  it("classifies a 429 shared admission as deferred with a retry window", async () => {
    mocks.fetch.mockResolvedValue(Response.json({}, { status: 429, headers: { "Retry-After": "60" } }));
    const fetch = createIdleMmoSyncFetcher({ token: "token", signal: new AbortController().signal, job: "recipes", source: "cron" });
    const deferred = await capture(fetch);
    expect(deferred?.interruption).toMatchObject({
      outcome: "deferred", reason: "shared_admission", deferred: true, retryAfterMs: 60000,
    });
    // The route owns the terminal log/state for recipe syncs.
    expect(mocks.log).not.toHaveBeenCalled();
    expect(mocks.state).not.toHaveBeenCalled();
  });

  it("classifies an upstream 504 as incomplete without a retry window", async () => {
    mocks.fetch.mockResolvedValue(new Response(null, { status: 504 }));
    const fetch = createIdleMmoSyncFetcher({ token: "token", signal: new AbortController().signal, job: "recipes", source: "admin" });
    const deferred = await capture(fetch);
    expect(deferred?.interruption).toMatchObject({
      outcome: "incomplete", reason: "upstream_timeout", deferred: false, retryAfterMs: null,
    });
    expect(mocks.log).not.toHaveBeenCalled();
    expect(mocks.state).not.toHaveBeenCalled();
  });

  it("classifies a coordinator 499 as cancelled without a retry window", async () => {
    mocks.fetch.mockResolvedValue(new Response(null, { status: 499 }));
    const fetch = createIdleMmoSyncFetcher({ token: "token", signal: new AbortController().signal, job: "recipes", source: "admin" });
    const deferred = await capture(fetch);
    expect(deferred?.interruption).toMatchObject({
      outcome: "cancelled", reason: "coordinator_cancelled", deferred: false, retryAfterMs: null,
    });
    expect(mocks.log).not.toHaveBeenCalled();
    expect(mocks.state).not.toHaveBeenCalled();
  });

  it("classifies a caller abort as cancelled without writing log or state", async () => {
    const controller = new AbortController(); controller.abort();
    mocks.fetch.mockRejectedValue(new DOMException("Aborted", "AbortError"));
    const fetch = createIdleMmoSyncFetcher({ token: "token", signal: controller.signal, job: "recipes", source: "admin" });
    const deferred = await capture(fetch);
    expect(deferred?.interruption).toMatchObject({
      outcome: "cancelled", reason: "caller_abort", deferred: false, retryAfterMs: null,
    });
    expect(mocks.log).not.toHaveBeenCalled();
    expect(mocks.state).not.toHaveBeenCalled();
  });

  it("classifies a batch deadline as incomplete without a retry window", async () => {
    vi.spyOn(AbortSignal, "timeout").mockReturnValue(AbortSignal.abort(new DOMException("Timeout", "TimeoutError")));
    mocks.fetch.mockRejectedValue(new DOMException("Aborted", "AbortError"));
    const fetch = createIdleMmoSyncFetcher({ token: "token", signal: new AbortController().signal, job: "recipes", source: "cron" });
    const deferred = await capture(fetch);
    expect(deferred?.interruption).toMatchObject({
      outcome: "incomplete", reason: "batch_deadline", deferred: false, retryAfterMs: null,
    });
    expect(mocks.log).not.toHaveBeenCalled();
    expect(mocks.state).not.toHaveBeenCalled();
  });
});

describe("signal/response race precedence", () => {
  it("classifies a caller abort that wins the race against a 429 as cancelled", async () => {
    const controller = new AbortController(); controller.abort();
    mocks.fetch.mockResolvedValue(Response.json({}, { status: 429, headers: { "Retry-After": "60" } }));
    const fetch = createIdleMmoSyncFetcher({ token: "token", signal: controller.signal, job: "recipes", source: "cron" });
    const deferred = await capture(fetch);
    expect(deferred?.interruption).toMatchObject({
      outcome: "cancelled", reason: "caller_abort", deferred: false, retryAfterMs: null,
    });
  });

  it("classifies a caller abort that wins the race against a 504 as cancelled", async () => {
    const controller = new AbortController(); controller.abort();
    mocks.fetch.mockResolvedValue(new Response(null, { status: 504 }));
    const fetch = createIdleMmoSyncFetcher({ token: "token", signal: controller.signal, job: "recipes", source: "admin" });
    const deferred = await capture(fetch);
    expect(deferred?.interruption).toMatchObject({
      outcome: "cancelled", reason: "caller_abort", deferred: false, retryAfterMs: null,
    });
  });

  it("classifies a batch deadline that wins the race against a 429 as incomplete, not deferred", async () => {
    vi.spyOn(AbortSignal, "timeout").mockReturnValue(AbortSignal.abort(new DOMException("Timeout", "TimeoutError")));
    mocks.fetch.mockResolvedValue(Response.json({}, { status: 429, headers: { "Retry-After": "60" } }));
    const fetch = createIdleMmoSyncFetcher({ token: "token", signal: new AbortController().signal, job: "recipes", source: "cron" });
    const deferred = await capture(fetch);
    expect(deferred?.interruption).toMatchObject({
      outcome: "incomplete", reason: "batch_deadline", deferred: false, retryAfterMs: null,
    });
  });
});
