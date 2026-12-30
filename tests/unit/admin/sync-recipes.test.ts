import { beforeEach, describe, expect, it, vi } from "vitest";
import type { NextRequest } from "next/server";

// Admin recipe sync route tests. Verify the TD-02 outcome contract for
// POST /api/admin/sync-recipes: stable-window pagination, page-scoped outcomes,
// payload validation (including item.type), counter ordering, and
// control-interruption classification with noOp=false.
const mocks = vi.hoisted(() => ({
  fetch: vi.fn(),
  getSession: vi.fn(),
  getToken: vi.fn(),
  countByType: vi.fn(),
  countMissing: vi.fn(),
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
vi.mock("@/lib/auth", () => ({
  auth: { api: { getSession: mocks.getSession } },
}));
vi.mock("@/lib/services/auth-users.service", () => ({
  getUserIdlemmoToken: mocks.getToken,
}));
vi.mock("@/lib/services/items.service", () => ({
  countItemsByType: mocks.countByType,
  countMissingRecipeResults: mocks.countMissing,
  getMissingRecipeResultItemIds: mocks.getMissing,
  updateRecipeResult: mocks.updateRecipe,
}));
vi.mock("@/lib/services/admin/sync-logs.service", () => ({ recordSyncLog: mocks.log }));
vi.mock("@/lib/services/sync-r2-snapshots.service", () => ({
  storeSyncSnapshotBestEffort: mocks.snapshot,
}));

import { POST } from "@/app/api/admin/sync-recipes/route";

function adminSession(overrides: Record<string, unknown> = {}) {
  return {
    user: { id: "admin-1", role: "admin", ...overrides },
  };
}

function makeRequest(query: string) {
  return new Request(`https://admin.test/api/admin/sync-recipes?${query}`, {
    method: "POST",
  }) as unknown as NextRequest;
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
  mocks.getToken.mockResolvedValue("token");
});

describe("admin sync-recipes route", () => {
  it("returns 403 when there is no session", async () => {
    mocks.getSession.mockResolvedValue(null);
    const response = await POST(makeRequest("page=1&pageSize=80"));
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: "Forbidden" });
  });

  it("returns 403 when the user is not an admin", async () => {
    mocks.getSession.mockResolvedValue({ user: { id: "user-1", role: "user" } });
    const response = await POST(makeRequest("page=1&pageSize=80"));
    expect(response.status).toBe(403);
  });

  it("returns 400 when the admin has no IdleMMO token", async () => {
    mocks.getSession.mockResolvedValue(adminSession());
    mocks.getToken.mockResolvedValue(null);
    const response = await POST(makeRequest("page=1&pageSize=80"));
    expect(response.status).toBe(400);
    expect(mocks.getToken).toHaveBeenCalledWith("admin-1");
    expect(await response.json()).toEqual({ error: "No IdleMMO API token configured" });
  });

  it("keeps the skipped response with additive outcome fields when there are no missing recipe results", async () => {
    mocks.getSession.mockResolvedValue(adminSession());
    mocks.countMissing.mockResolvedValue(0);
    mocks.countByType.mockResolvedValue(0);
    const response = await POST(makeRequest("page=1&pageSize=80"));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      populated: 0, noData: 0, errors: 0, total: 0, page: 1, totalPages: 1,
      outcome: "success", attempted: 0, successful: 0, noOp: true,
    });
    expect(mocks.getMissing).not.toHaveBeenCalled();
    expect(mocks.log).toHaveBeenCalledWith(expect.objectContaining({ status: "skipped" }));
  });

  it("reports total as missing rows but totalPages from the full catalog", async () => {
    mocks.getSession.mockResolvedValue(adminSession());
    mocks.countByType.mockResolvedValue(200);
    mocks.countMissing.mockResolvedValue(5);
    mocks.getMissing.mockResolvedValue([
      { hashedId: "a" }, { hashedId: "b" }, { hashedId: "c" }, { hashedId: "d" }, { hashedId: "e" },
    ]);
    mocks.fetch.mockImplementation(async () => inspect("r"));

    const response = await POST(makeRequest("page=1&pageSize=80"));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      populated: 5, noData: 0, errors: 0, total: 5, page: 1, totalPages: 3,
      outcome: "success", attempted: 5, successful: 5, noOp: false,
    });
  });

  it("writes the NONE sentinel when inspect returns no recipe result", async () => {
    mocks.getSession.mockResolvedValue(adminSession());
    mocks.countByType.mockResolvedValue(1);
    mocks.countMissing.mockResolvedValue(1);
    mocks.getMissing.mockResolvedValue([{ hashedId: "item-001" }]);
    mocks.fetch.mockResolvedValue(inspect(null));

    const response = await POST(makeRequest("page=1&pageSize=80"));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      populated: 0, noData: 1, errors: 0, total: 1, page: 1, totalPages: 1,
      outcome: "success", attempted: 1, successful: 1, noOp: false,
    });
    expect(mocks.updateRecipe).toHaveBeenCalledWith("item-001", "NONE");
  });

  it("classifies an empty stable catalog window as a successful page no-op", async () => {
    mocks.getSession.mockResolvedValue(adminSession());
    mocks.countByType.mockResolvedValue(200);
    mocks.countMissing.mockResolvedValue(120);
    mocks.getMissing.mockResolvedValue([]);

    const response = await POST(makeRequest("page=2&pageSize=80"));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      populated: 0, noData: 0, errors: 0, total: 120, page: 2, totalPages: 3,
      outcome: "success", attempted: 0, successful: 0, noOp: true,
    });
    expect(mocks.fetch).not.toHaveBeenCalled();
  });

  it("treats a malformed successful payload as a retryable error without writing NONE", async () => {
    mocks.getSession.mockResolvedValue(adminSession());
    mocks.countByType.mockResolvedValue(1);
    mocks.countMissing.mockResolvedValue(1);
    mocks.getMissing.mockResolvedValue([{ hashedId: "item-001" }]);
    mocks.fetch.mockResolvedValue(Response.json({ item: { type: "SWORD", recipe: { result: { hashed_item_id: "x" } } } }));

    const response = await POST(makeRequest("page=1&pageSize=80"));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      populated: 0, noData: 0, errors: 1, total: 1, page: 1, totalPages: 1,
      outcome: "failure", attempted: 1, successful: 0, noOp: false,
    });
    expect(mocks.updateRecipe).not.toHaveBeenCalled();
  });

  it("returns a classified deferral with noOp=false and retry timing", async () => {
    mocks.getSession.mockResolvedValue(adminSession());
    mocks.countByType.mockResolvedValue(10);
    mocks.countMissing.mockResolvedValue(10);
    mocks.getMissing.mockResolvedValue([{ hashedId: "item-001" }]);
    mocks.fetch.mockResolvedValue(Response.json({}, { status: 429, headers: { "Retry-After": "60" } }));

    const response = await POST(makeRequest("page=1&pageSize=80"));
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("60");
    expect(await response.json()).toMatchObject({
      outcome: "deferred",
      reason: "shared_admission",
      deferred: true,
      retryAfterMs: 60000,
      noOp: false,
    });
    expect(mocks.log).toHaveBeenCalledWith(expect.objectContaining({
      job: "recipes",
      status: "progress",
      details: expect.objectContaining({ outcome: "deferred", noOp: false }),
    }));
  });

  it("classifies an upstream 504 before any write as incomplete with noOp=false and no retry timing", async () => {
    mocks.getSession.mockResolvedValue(adminSession());
    mocks.countByType.mockResolvedValue(1);
    mocks.countMissing.mockResolvedValue(1);
    mocks.getMissing.mockResolvedValue([{ hashedId: "item-001" }]);
    mocks.fetch.mockResolvedValue(new Response(null, { status: 504 }));

    const response = await POST(makeRequest("page=1&pageSize=80"));
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBeNull();
    expect(await response.json()).toMatchObject({
      outcome: "incomplete",
      reason: "upstream_timeout",
      deferred: false,
      retryAfterMs: null,
      noOp: false,
    });
    expect(mocks.updateRecipe).not.toHaveBeenCalled();
  });

  it("processes a sequential manual progression over stable catalog pages without skipping eligible IDs", async () => {
    const ids = Array.from({ length: 200 }, (_, index) => `item-${String(index + 1).padStart(3, "0")}`);
    const missing = new Set(ids);
    mocks.getSession.mockResolvedValue(adminSession());
    mocks.countByType.mockResolvedValue(ids.length);
    mocks.countMissing.mockImplementation(async () => missing.size);
    stableCatalogWindows(ids, missing);
    mocks.fetch.mockImplementation(async () => inspect("some-result"));

    const responses: Array<Record<string, unknown>> = [];
    let page = 1;
    let totalPages = 1;
    while (page <= totalPages) {
      const res = await POST(makeRequest(`page=${page}&pageSize=80`));
      responses.push(await res.json() as Record<string, unknown>);
      totalPages = (responses[responses.length - 1].totalPages as number) ?? 1;
      page++;
    }

    expect(responses.map((r) => r.totalPages)).toEqual([3, 3, 3]);
    expect(responses.map((r) => r.total)).toEqual([200, 120, 40]);
    expect(responses.map((r) => r.outcome)).toEqual(["success", "success", "success"]);
    expect(missing.size).toBe(0);
    expect(mocks.updateRecipe).toHaveBeenCalledTimes(200);
    expect(mocks.updateRecipe).toHaveBeenCalledWith("item-081", "some-result");
  });

  it("still attempts later pages when an earlier page has persistent failures", async () => {
    const ids = Array.from({ length: 200 }, (_, index) => `item-${String(index + 1).padStart(3, "0")}`);
    const missing = new Set(ids);
    mocks.getSession.mockResolvedValue(adminSession());
    mocks.countByType.mockResolvedValue(ids.length);
    mocks.countMissing.mockImplementation(async () => missing.size);
    stableCatalogWindows(ids, missing);
    mocks.fetch.mockImplementation(async (_token: string, url: string) => {
      const id = itemIdFrom(url);
      return ids.indexOf(id) < 80 ? new Response(null, { status: 404 }) : inspect("some-result");
    });

    const responses: Array<Record<string, unknown>> = [];
    let page = 1;
    let totalPages = 1;
    while (page <= totalPages) {
      const res = await POST(makeRequest(`page=${page}&pageSize=80`));
      responses.push(await res.json() as Record<string, unknown>);
      totalPages = (responses[responses.length - 1].totalPages as number) ?? 1;
      page++;
    }

    expect(responses.map((r) => r.totalPages)).toEqual([3, 3, 3]);
    expect(responses.map((r) => r.total)).toEqual([200, 200, 120]);
    expect(responses.map((r) => r.errors)).toEqual([80, 0, 0]);
    expect(responses.map((r) => r.populated)).toEqual([0, 80, 40]);
    expect(responses.map((r) => r.outcome)).toEqual(["failure", "success", "success"]);
    expect(missing.size).toBe(80);
    expect(mocks.updateRecipe).toHaveBeenCalledTimes(120);
  });
});
