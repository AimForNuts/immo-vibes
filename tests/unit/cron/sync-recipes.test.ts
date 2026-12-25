import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { NextRequest } from "next/server";

// Tests for the recipe cron route. These pin the TD-02 outcome contract for
// POST /api/cron/sync-recipes: iteration stays bounded by the full RECIPE
// catalog page count (stable page windows), successful payloads are validated
// (including item.type) before persisting, counters increment only after
// persistence, and control interruptions return HTTP 429 with authoritative
// outcome classification and noOp=false.
const mocks = vi.hoisted(() => ({
  fetch: vi.fn(),
  token: vi.fn(),
  getState: vi.fn(),
  upsertState: vi.fn(),
  countByType: vi.fn(),
  getMissing: vi.fn(),
  updateRecipe: vi.fn(),
  log: vi.fn(),
  snapshot: vi.fn(),
}));

vi.mock("@/lib/idlemmo-rate-limit", () => ({
  rateLimitedIdleMmoFetch: mocks.fetch,
  forwardIdleMmoRateLimitHeaders: (from: Response, to: Response) => {
    const retry = from.headers.get("retry-after");
    if (retry) to.headers.set("retry-after", retry);
  },
}));
vi.mock("@/lib/services/auth-users.service", () => ({ getFirstAdminIdleMMOToken: mocks.token }));
vi.mock("@/lib/services/items.service", () => ({
  countItemsByType: mocks.countByType,
  getMissingRecipeResultItemIds: mocks.getMissing,
  updateRecipeResult: mocks.updateRecipe,
}));
vi.mock("@/lib/services/sync-state.service", () => ({
  getSyncStateJob: mocks.getState,
  upsertSyncStateJob: mocks.upsertState,
}));
vi.mock("@/lib/services/admin/sync-logs.service", () => ({ recordSyncLog: mocks.log }));
vi.mock("@/lib/services/sync-r2-snapshots.service", () => ({
  storeSyncSnapshotBestEffort: mocks.snapshot,
}));

import { POST } from "@/app/api/cron/sync-recipes/route";

const SECRET = "test-secret";

function makeRequest(authorization?: string | null) {
  const headers = new Headers();
  if (authorization) headers.set("authorization", authorization);
  return new Request("https://cron.test/api/cron/sync-recipes", {
    method: "POST",
    headers,
  }) as unknown as NextRequest;
}

function itemsDoneToday() {
  return {
    job: "items",
    status: "done",
    currentTypeIndex: 0,
    currentPage: 1,
    startedAt: new Date(),
    completedAt: new Date(),
  };
}

function inspect(resultHashedId: string | null) {
  return Response.json({
    item: { type: "RECIPE", recipe: { result: resultHashedId ? { hashed_item_id: resultHashedId } : null } },
  });
}

function itemIdFrom(url: string): string {
  return (url.match(/\/item\/([^/]+)\/inspect/) ?? [])[1] ?? "";
}

// Simulates the corrected D1 query: LIMIT/OFFSET over the stable full RECIPE
// catalog, then only still-missing rows within that window are returned.
function stableCatalogWindows(ids: string[], missing: Set<string>) {
  mocks.getMissing.mockImplementation(async (page: number, pageSize: number) => {
    const offset = (page - 1) * pageSize;
    return ids
      .slice(offset, offset + pageSize)
      .filter((id) => missing.has(id))
      .map((hashedId) => ({ hashedId }));
  });
  mocks.updateRecipe.mockImplementation(async (hashedId: string) => {
    missing.delete(hashedId);
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("CRON_SECRET", SECRET);
  mocks.token.mockResolvedValue("token");
  mocks.getState.mockResolvedValue(itemsDoneToday());
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("sync-recipes cron", () => {
  it("rejects requests without the cron secret", async () => {
    const response = await POST(makeRequest("Bearer wrong-secret"));
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: "Unauthorized" });
  });

  it("skips when the items sync has not completed today", async () => {
    mocks.getState.mockResolvedValue({
      ...itemsDoneToday(),
      completedAt: new Date("2020-01-01T00:00:00.000Z"),
    });
    const response = await POST(makeRequest(`Bearer ${SECRET}`));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ skipped: true, reason: "items sync not completed today" });
    expect(mocks.token).not.toHaveBeenCalled();
    expect(mocks.getMissing).not.toHaveBeenCalled();
  });

  it("skips when there is no items sync record at all", async () => {
    mocks.getState.mockResolvedValue(null);
    const response = await POST(makeRequest(`Bearer ${SECRET}`));
    expect(await response.json()).toEqual({ skipped: true, reason: "items sync not completed today" });
    expect(mocks.getMissing).not.toHaveBeenCalled();
  });

  it("fails cleanly when no admin IdleMMO token is configured", async () => {
    mocks.token.mockResolvedValue(null);
    const response = await POST(makeRequest(`Bearer ${SECRET}`));
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: "No admin IdleMMO token configured" });
    expect(mocks.upsertState).toHaveBeenCalledWith(expect.objectContaining({ job: "recipes", status: "failed" }));
  });

  it("populates recipe results and writes the sentinel when there is no result", async () => {
    mocks.countByType.mockResolvedValue(2);
    mocks.getMissing.mockResolvedValue([{ hashedId: "recipe-1" }, { hashedId: "recipe-2" }]);
    mocks.fetch
      .mockResolvedValueOnce(inspect("result-1"))
      .mockResolvedValueOnce(inspect(null));

    const response = await POST(makeRequest(`Bearer ${SECRET}`));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      populated: 1, noData: 1, errors: 0,
      outcome: "success", attempted: 2, successful: 2, noOp: false,
    });

    expect(mocks.updateRecipe).toHaveBeenCalledWith("recipe-1", "result-1");
    expect(mocks.updateRecipe).toHaveBeenCalledWith("recipe-2", "NONE");
    expect(mocks.getMissing.mock.calls).toEqual([[1, 80]]);
    expect(mocks.upsertState).toHaveBeenLastCalledWith(expect.objectContaining({ job: "recipes", status: "done" }));
    expect(mocks.log).toHaveBeenLastCalledWith(expect.objectContaining({
      job: "recipes",
      status: "success",
      details: expect.objectContaining({ outcome: "success", noOp: false }),
    }));
  });

  it("classifies an empty catalog as a successful no-op", async () => {
    mocks.countByType.mockResolvedValue(0);
    mocks.getMissing.mockResolvedValue([]);

    const response = await POST(makeRequest(`Bearer ${SECRET}`));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      populated: 0, noData: 0, errors: 0,
      outcome: "success", attempted: 0, successful: 0, noOp: true,
    });
    expect(mocks.fetch).not.toHaveBeenCalled();
    expect(mocks.upsertState).toHaveBeenLastCalledWith(expect.objectContaining({ job: "recipes", status: "done" }));
    expect(mocks.log).toHaveBeenLastCalledWith(expect.objectContaining({ status: "skipped" }));
  });

  it("classifies all-NONE writes as successful work, not a no-op", async () => {
    mocks.countByType.mockResolvedValue(2);
    mocks.getMissing.mockResolvedValue([{ hashedId: "a" }, { hashedId: "b" }]);
    mocks.fetch.mockImplementation(() => inspect(null));

    const response = await POST(makeRequest(`Bearer ${SECRET}`));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      populated: 0, noData: 2, errors: 0,
      outcome: "success", attempted: 2, successful: 2, noOp: false,
    });
    expect(mocks.updateRecipe).toHaveBeenCalledWith("a", "NONE");
    expect(mocks.updateRecipe).toHaveBeenCalledWith("b", "NONE");
    expect(mocks.upsertState).toHaveBeenLastCalledWith(expect.objectContaining({ job: "recipes", status: "done" }));
  });

  it("characterizes partial upstream failure as partial_failure and marks recipes failed", async () => {
    mocks.countByType.mockResolvedValue(2);
    mocks.getMissing.mockResolvedValue([{ hashedId: "recipe-1" }, { hashedId: "recipe-2" }]);
    mocks.fetch
      .mockResolvedValueOnce(inspect("result-1"))
      .mockResolvedValueOnce(new Response(null, { status: 404 }));

    const response = await POST(makeRequest(`Bearer ${SECRET}`));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      populated: 1, noData: 0, errors: 1,
      outcome: "partial_failure", attempted: 2, successful: 1, noOp: false,
    });
    expect(mocks.upsertState).toHaveBeenLastCalledWith(expect.objectContaining({ job: "recipes", status: "failed" }));
    expect(mocks.log).toHaveBeenLastCalledWith(expect.objectContaining({
      job: "recipes",
      status: "progress",
      details: expect.objectContaining({ outcome: "partial_failure" }),
    }));
  });

  it("characterizes total upstream failure as failure with HTTP 200", async () => {
    mocks.countByType.mockResolvedValue(1);
    mocks.getMissing.mockResolvedValue([{ hashedId: "recipe-1" }]);
    mocks.fetch.mockResolvedValue(new Response(null, { status: 404 }));

    const response = await POST(makeRequest(`Bearer ${SECRET}`));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      populated: 0, noData: 0, errors: 1,
      outcome: "failure", attempted: 1, successful: 0, noOp: false,
    });
    expect(mocks.upsertState).toHaveBeenLastCalledWith(expect.objectContaining({ job: "recipes", status: "failed" }));
    expect(mocks.log).toHaveBeenLastCalledWith(expect.objectContaining({
      job: "recipes",
      status: "failed",
      details: expect.objectContaining({ outcome: "failure" }),
    }));
  });

  it("treats a malformed successful payload as a retryable error and does not write NONE", async () => {
    mocks.countByType.mockResolvedValue(1);
    mocks.getMissing.mockResolvedValue([{ hashedId: "recipe-1" }]);
    mocks.fetch.mockResolvedValue(Response.json({ item: { type: "SWORD", recipe: { result: { hashed_item_id: "x" } } } }));

    const response = await POST(makeRequest(`Bearer ${SECRET}`));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      populated: 0, noData: 0, errors: 1,
      outcome: "failure", attempted: 1, successful: 0, noOp: false,
    });
    expect(mocks.updateRecipe).not.toHaveBeenCalled();
  });

  it("treats a D1 persistence failure as a retryable error", async () => {
    mocks.countByType.mockResolvedValue(1);
    mocks.getMissing.mockResolvedValue([{ hashedId: "recipe-1" }]);
    mocks.fetch.mockResolvedValue(inspect("result-1"));
    mocks.updateRecipe.mockRejectedValue(new Error("D1 write failed"));

    const response = await POST(makeRequest(`Bearer ${SECRET}`));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      populated: 0, noData: 0, errors: 1,
      outcome: "failure", attempted: 1, successful: 0, noOp: false,
    });
    expect(mocks.updateRecipe).toHaveBeenCalledWith("recipe-1", "result-1");
  });

  it("returns a classified deferral with noOp=false and a retry-after header", async () => {
    mocks.countByType.mockResolvedValue(1);
    mocks.getMissing.mockResolvedValue([{ hashedId: "recipe-1" }]);
    mocks.fetch.mockResolvedValue(Response.json({}, { status: 429, headers: { "Retry-After": "60" } }));

    const response = await POST(makeRequest(`Bearer ${SECRET}`));
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("60");
    expect(await response.json()).toMatchObject({
      outcome: "deferred",
      reason: "shared_admission",
      deferred: true,
      retryAfterMs: 60000,
      populated: 0,
      noData: 0,
      errors: 0,
      attempted: 0,
      successful: 0,
      noOp: false,
    });
    expect(mocks.upsertState).toHaveBeenCalledWith(expect.objectContaining({ job: "recipes", status: "failed" }));
    expect(mocks.log).toHaveBeenLastCalledWith(expect.objectContaining({
      job: "recipes",
      status: "progress",
      details: expect.objectContaining({ outcome: "deferred", reason: "shared_admission", noOp: false }),
    }));
  });

  it("classifies an upstream 504 before any write as incomplete with noOp=false and no retry timing", async () => {
    mocks.countByType.mockResolvedValue(1);
    mocks.getMissing.mockResolvedValue([{ hashedId: "recipe-1" }]);
    mocks.fetch.mockResolvedValue(new Response(null, { status: 504 }));

    const response = await POST(makeRequest(`Bearer ${SECRET}`));
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBeNull();
    expect(await response.json()).toMatchObject({
      outcome: "incomplete",
      reason: "upstream_timeout",
      deferred: false,
      retryAfterMs: null,
      populated: 0, noData: 0, errors: 0,
      attempted: 0, successful: 0, noOp: false,
    });
    expect(mocks.updateRecipe).not.toHaveBeenCalled();
    expect(mocks.log).toHaveBeenLastCalledWith(expect.objectContaining({
      job: "recipes",
      status: "failed",
      details: expect.objectContaining({ outcome: "incomplete", noOp: false }),
    }));
  });

  it("classifies a coordinator 499 before any write as cancelled with noOp=false and no retry timing", async () => {
    mocks.countByType.mockResolvedValue(1);
    mocks.getMissing.mockResolvedValue([{ hashedId: "recipe-1" }]);
    mocks.fetch.mockResolvedValue(new Response(null, { status: 499 }));

    const response = await POST(makeRequest(`Bearer ${SECRET}`));
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBeNull();
    expect(await response.json()).toMatchObject({
      outcome: "cancelled",
      reason: "coordinator_cancelled",
      deferred: false,
      retryAfterMs: null,
      populated: 0, noData: 0, errors: 0,
      attempted: 0, successful: 0, noOp: false,
    });
    expect(mocks.updateRecipe).not.toHaveBeenCalled();
    expect(mocks.log).toHaveBeenLastCalledWith(expect.objectContaining({
      job: "recipes",
      status: "failed",
      details: expect.objectContaining({ outcome: "cancelled", noOp: false }),
    }));
  });

  it("preserves completed writes and counters on interruption and makes no further requests", async () => {
    mocks.countByType.mockResolvedValue(2);
    mocks.getMissing.mockResolvedValue([{ hashedId: "recipe-1" }, { hashedId: "recipe-2" }]);
    mocks.fetch
      .mockResolvedValueOnce(inspect("result-1"))
      .mockResolvedValueOnce(Response.json({}, { status: 429, headers: { "Retry-After": "60" } }));

    const response = await POST(makeRequest(`Bearer ${SECRET}`));
    expect(response.status).toBe(429);
    expect(await response.json()).toMatchObject({
      outcome: "deferred",
      populated: 1,
      noData: 0,
      errors: 0,
      attempted: 1,
      successful: 1,
      noOp: false,
    });

    expect(mocks.fetch).toHaveBeenCalledTimes(2);
    expect(mocks.updateRecipe).toHaveBeenCalledTimes(1);
    expect(mocks.updateRecipe).toHaveBeenCalledWith("recipe-1", "result-1");
  });

  it("stops immediately when the first request is a control interruption", async () => {
    mocks.countByType.mockResolvedValue(2);
    mocks.getMissing.mockResolvedValue([{ hashedId: "recipe-1" }, { hashedId: "recipe-2" }]);
    mocks.fetch.mockResolvedValue(Response.json({}, { status: 429, headers: { "Retry-After": "60" } }));

    const response = await POST(makeRequest(`Bearer ${SECRET}`));
    expect(response.status).toBe(429);
    expect(mocks.fetch).toHaveBeenCalledTimes(1);
    expect(mocks.updateRecipe).not.toHaveBeenCalled();
  });

  it("processes every catalog page once and never skips eligible IDs as missing rows shrink", async () => {
    const ids = Array.from({ length: 200 }, (_, index) => `item-${String(index + 1).padStart(3, "0")}`);
    const missing = new Set(ids);
    mocks.countByType.mockResolvedValue(ids.length);
    stableCatalogWindows(ids, missing);
    mocks.fetch.mockImplementation(async () => inspect("some-result"));

    const response = await POST(makeRequest(`Bearer ${SECRET}`));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      populated: 200, noData: 0, errors: 0,
      outcome: "success", attempted: 200, successful: 200, noOp: false,
    });

    expect(mocks.getMissing.mock.calls).toEqual([[1, 80], [2, 80], [3, 80]]);
    expect(missing.size).toBe(0);
    expect(mocks.updateRecipe).toHaveBeenCalledTimes(200);
    expect(mocks.updateRecipe).toHaveBeenCalledWith("item-081", "some-result");
    expect(mocks.updateRecipe).toHaveBeenCalledWith("item-200", "some-result");
  });

  it("bounds iteration to the catalog page count even when failures persist", async () => {
    const ids = Array.from({ length: 200 }, (_, index) => `item-${String(index + 1).padStart(3, "0")}`);
    const missing = new Set(ids);
    mocks.countByType.mockResolvedValue(ids.length);
    stableCatalogWindows(ids, missing);
    mocks.fetch.mockImplementation(async (_token: string, url: string) => {
      const id = itemIdFrom(url);
      return ids.indexOf(id) < 80 ? new Response(null, { status: 404 }) : inspect("some-result");
    });

    const response = await POST(makeRequest(`Bearer ${SECRET}`));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      populated: 120, noData: 0, errors: 80,
      outcome: "partial_failure", attempted: 200, successful: 120, noOp: false,
    });

    expect(mocks.getMissing.mock.calls).toEqual([[1, 80], [2, 80], [3, 80]]);
    expect(missing.size).toBe(80);
    expect(mocks.updateRecipe).toHaveBeenCalledTimes(120);
    expect(mocks.upsertState).toHaveBeenLastCalledWith(expect.objectContaining({ job: "recipes", status: "failed" }));
    expect(mocks.log).toHaveBeenLastCalledWith(expect.objectContaining({ job: "recipes", status: "progress" }));
  });
});
