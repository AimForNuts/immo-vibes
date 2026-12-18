import { beforeEach, expect, it, vi } from "vitest";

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

it("stops a deferred cron batch and records progress instead of reporting success", async () => {
  mocks.fetch.mockResolvedValue(Response.json({}, { status: 429, headers: { "Retry-After": "60" } }));
  const fetch = createIdleMmoSyncFetcher({ token: "token", signal: new AbortController().signal, job: "prices", source: "cron" });
  let deferred: IdleMmoSyncDeferred | undefined;
  try { await fetch("https://api.idle-mmo.com/v1/item/a/market-history"); } catch (error) {
    expect(error).toBeInstanceOf(IdleMmoSyncDeferred); deferred = error as IdleMmoSyncDeferred;
  }
  expect(deferred?.response.status).toBe(429);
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

it("turns an aborted batch into a visible deferral without marking manual jobs as completed", async () => {
  const controller = new AbortController(); controller.abort();
  mocks.fetch.mockRejectedValue(new DOMException("Aborted", "AbortError"));
  const fetch = createIdleMmoSyncFetcher({ token: "token", signal: controller.signal, job: "recipes", source: "admin" });
  await expect(fetch("https://api.idle-mmo.com/v1/item/a/inspect")).rejects.toBeInstanceOf(IdleMmoSyncDeferred);
  expect(mocks.log).toHaveBeenCalledWith(expect.objectContaining({ details: expect.objectContaining({ source: "admin", deferred: true }) }));
  expect(mocks.state).not.toHaveBeenCalled();
});
