import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { NextRequest } from "next/server";

// Characterization tests for the recipe cron route. These pin the CURRENT
// behavior of POST /api/cron/sync-recipes so future refactors do not silently
// change outcomes, including the OFFSET pagination over a shrinking result set.
const mocks = vi.hoisted(() => ({
  fetch: vi.fn(),
  token: vi.fn(),
  getState: vi.fn(),
  upsertState: vi.fn(),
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
    item: { recipe: { result: resultHashedId ? { hashed_item_id: resultHashedId } : null } },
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
    mocks.getMissing
      .mockResolvedValueOnce([{ hashedId: "recipe-1" }, { hashedId: "recipe-2" }])
      .mockResolvedValue([]);
    mocks.fetch
      .mockResolvedValueOnce(inspect("result-1"))
      .mockResolvedValueOnce(inspect(null));

    const response = await POST(makeRequest(`Bearer ${SECRET}`));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ populated: 1, noData: 1, errors: 0 });

    expect(mocks.updateRecipe).toHaveBeenCalledWith("recipe-1", "result-1");
    expect(mocks.updateRecipe).toHaveBeenCalledWith("recipe-2", "NONE");
    expect(mocks.getMissing.mock.calls).toEqual([[1, 80], [2, 80]]);
    expect(mocks.upsertState).toHaveBeenLastCalledWith(expect.objectContaining({ job: "recipes", status: "done" }));
  });

  it("characterizes partial upstream failure returning HTTP 200 and marking recipes done", async () => {
    mocks.getMissing
      .mockResolvedValueOnce([{ hashedId: "recipe-1" }, { hashedId: "recipe-2" }])
      .mockResolvedValue([]);
    mocks.fetch
      .mockResolvedValueOnce(inspect("result-1"))
      .mockResolvedValueOnce(new Response(null, { status: 404 }));

    const response = await POST(makeRequest(`Bearer ${SECRET}`));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ populated: 1, noData: 0, errors: 1 });
    expect(mocks.upsertState).toHaveBeenLastCalledWith(expect.objectContaining({ job: "recipes", status: "done" }));
    expect(mocks.log).toHaveBeenLastCalledWith(expect.objectContaining({ job: "recipes", status: "progress" }));
  });

  it("returns the shared deferral when the batch hits a 429", async () => {
    mocks.getMissing.mockResolvedValueOnce([{ hashedId: "recipe-1" }]).mockResolvedValue([]);
    mocks.fetch.mockResolvedValue(Response.json({}, { status: 429, headers: { "Retry-After": "60" } }));

    const response = await POST(makeRequest(`Bearer ${SECRET}`));
    expect(response.status).toBe(429);
    expect(await response.json()).toMatchObject({ deferred: true, retryAfterMs: 60000 });
    expect(mocks.upsertState).toHaveBeenCalledWith(expect.objectContaining({ job: "recipes", status: "failed" }));
  });

  it("uses OFFSET pagination over a shrinking result set, so later pages can skip rows", async () => {
    // Simulate the D1 query semantics: WHERE recipe_result_hashed_id IS NULL
    // ORDER BY hashed_id ASC LIMIT 80 OFFSET (page-1)*80, with updateRecipeResult
    // removing rows from the matching set as they are populated.
    const ids = Array.from({ length: 200 }, (_, index) => `item-${String(index + 1).padStart(3, "0")}`);
    let remaining = [...ids];

    mocks.getMissing.mockImplementation(async (page: number, pageSize: number) => {
      const offset = (page - 1) * pageSize;
      return remaining.slice(offset, offset + pageSize).map((hashedId) => ({ hashedId }));
    });
    mocks.updateRecipe.mockImplementation(async (hashedId: string) => {
      remaining = remaining.filter((id) => id !== hashedId);
    });
    mocks.fetch.mockImplementation(async () => inspect("some-result"));

    const response = await POST(makeRequest(`Bearer ${SECRET}`));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ populated: 120, noData: 0, errors: 0 });

    // Page 1 covers the first 80, page 2 skips ahead to offset 80 of what is
    // left, so items 81..160 are never visited.
    expect(mocks.getMissing.mock.calls).toEqual([[1, 80], [2, 80], [3, 80]]);
    expect(remaining).toEqual(ids.slice(80, 160));
    expect(mocks.updateRecipe).toHaveBeenCalledTimes(120);
    expect(mocks.updateRecipe).not.toHaveBeenCalledWith("item-081", expect.anything());
  });
});
