import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { NextRequest } from "next/server";

// Tests for the recipe cron route. These pin the CORRECTED behavior of
// POST /api/cron/sync-recipes: iteration is bounded by the full RECIPE catalog
// page count (stable page windows) rather than the shrinking missing-result
// set, so resolving or failing rows never skip eligible IDs or extend the run.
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
    item: { recipe: { result: resultHashedId ? { hashed_item_id: resultHashedId } : null } },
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
    expect(await response.json()).toEqual({ populated: 1, noData: 1, errors: 0 });

    expect(mocks.updateRecipe).toHaveBeenCalledWith("recipe-1", "result-1");
    expect(mocks.updateRecipe).toHaveBeenCalledWith("recipe-2", "NONE");
    expect(mocks.getMissing.mock.calls).toEqual([[1, 80]]);
    expect(mocks.upsertState).toHaveBeenLastCalledWith(expect.objectContaining({ job: "recipes", status: "done" }));
  });

  it("characterizes partial upstream failure returning HTTP 200 and marking recipes done", async () => {
    mocks.countByType.mockResolvedValue(2);
    mocks.getMissing.mockResolvedValue([{ hashedId: "recipe-1" }, { hashedId: "recipe-2" }]);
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
    mocks.countByType.mockResolvedValue(1);
    mocks.getMissing.mockResolvedValue([{ hashedId: "recipe-1" }]);
    mocks.fetch.mockResolvedValue(Response.json({}, { status: 429, headers: { "Retry-After": "60" } }));

    const response = await POST(makeRequest(`Bearer ${SECRET}`));
    expect(response.status).toBe(429);
    expect(await response.json()).toMatchObject({ deferred: true, retryAfterMs: 60000 });
    expect(mocks.upsertState).toHaveBeenCalledWith(expect.objectContaining({ job: "recipes", status: "failed" }));
  });

  it("processes every catalog page once and never skips eligible IDs as missing rows shrink", async () => {
    const ids = Array.from({ length: 200 }, (_, index) => `item-${String(index + 1).padStart(3, "0")}`);
    const missing = new Set(ids);
    mocks.countByType.mockResolvedValue(ids.length);
    stableCatalogWindows(ids, missing);
    mocks.fetch.mockImplementation(async () => inspect("some-result"));

    const response = await POST(makeRequest(`Bearer ${SECRET}`));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ populated: 200, noData: 0, errors: 0 });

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
    expect(await response.json()).toEqual({ populated: 120, noData: 0, errors: 80 });

    expect(mocks.getMissing.mock.calls).toEqual([[1, 80], [2, 80], [3, 80]]);
    expect(missing.size).toBe(80);
    expect(mocks.updateRecipe).toHaveBeenCalledTimes(120);
    expect(mocks.upsertState).toHaveBeenLastCalledWith(expect.objectContaining({ job: "recipes", status: "done" }));
    expect(mocks.log).toHaveBeenLastCalledWith(expect.objectContaining({ job: "recipes", status: "progress" }));
  });
});
