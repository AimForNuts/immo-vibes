import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { NextRequest } from "next/server";

// Characterization tests for the price cron route. These pin the CURRENT
// behavior of POST /api/cron/sync-prices so future refactors do not silently
// change outcomes. The route's shared-quota deferral path is exercised through
// the real idlemmo-sync.service, with only the transport/services mocked.
const mocks = vi.hoisted(() => ({
  fetch: vi.fn(),
  token: vi.fn(),
  getItems: vi.fn(),
  updatePrice: vi.fn(),
  insertHistory: vi.fn(),
  state: vi.fn(),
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
  getItemsForPriceSync: mocks.getItems,
  updateItemPriceFields: mocks.updatePrice,
}));
vi.mock("@/lib/services/market-price-history.service", () => ({
  insertMarketPriceHistory: mocks.insertHistory,
}));
vi.mock("@/lib/services/sync-state.service", () => ({ upsertSyncStateJob: mocks.state }));
vi.mock("@/lib/services/admin/sync-logs.service", () => ({ recordSyncLog: mocks.log }));
vi.mock("@/lib/services/sync-r2-snapshots.service", () => ({
  storeSyncSnapshotBestEffort: mocks.snapshot,
}));

import { POST } from "@/app/api/cron/sync-prices/route";

const SECRET = "test-secret";

function makeRequest(authorization?: string | null) {
  const headers = new Headers();
  if (authorization) headers.set("authorization", authorization);
  return new Request("https://cron.test/api/cron/sync-prices", {
    method: "POST",
    headers,
  }) as unknown as NextRequest;
}

type Sale = { tier: number; price?: number; quantity?: number };

function listing(...entries: Sale[]) {
  return entries.map((entry, index) => ({
    tier: entry.tier,
    price_per_item: entry.price,
    quantity: entry.quantity ?? 1,
    sold_at: new Date(Date.UTC(2026, 0, index + 1)).toISOString(),
  }));
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("CRON_SECRET", SECRET);
  mocks.token.mockResolvedValue("token");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("sync-prices cron", () => {
  it("rejects requests without the cron secret", async () => {
    const response = await POST(makeRequest("Bearer wrong-secret"));
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: "Unauthorized" });
    expect(mocks.token).not.toHaveBeenCalled();
  });

  it("fails cleanly when no admin IdleMMO token is configured", async () => {
    mocks.token.mockResolvedValue(null);
    const response = await POST(makeRequest(`Bearer ${SECRET}`));
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: "No admin IdleMMO token configured" });
    expect(mocks.state).toHaveBeenCalledWith(expect.objectContaining({ job: "prices", status: "failed" }));
    expect(mocks.log).toHaveBeenCalledWith(expect.objectContaining({ job: "prices", status: "failed" }));
  });

  it("marks the job done and skips when there are no items to check", async () => {
    mocks.getItems.mockResolvedValue([]);
    const response = await POST(makeRequest(`Bearer ${SECRET}`));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ synced: 0, skipped: 0, total: 0 });
    expect(mocks.state).toHaveBeenCalledWith(expect.objectContaining({ job: "prices", status: "done" }));
    expect(mocks.log).toHaveBeenCalledWith(expect.objectContaining({ job: "prices", status: "skipped" }));
  });

  it("persists tier 1 and all higher tiers from a single market-history response", async () => {
    mocks.getItems.mockResolvedValue([{ hashedId: "item-a" }, { hashedId: "item-b" }]);
    mocks.fetch.mockImplementation(async (_token: string, url: string) => {
      if (url.includes("item-a")) {
        return Response.json({
          latest_sold: listing(
            { tier: 1, price: 100, quantity: 9 },
            { tier: 4, price: 4444, quantity: 3 },
          ),
        });
      }
      return Response.json({ latest_sold: listing({ tier: 1, price: 55, quantity: 2 }) });
    });

    const response = await POST(makeRequest(`Bearer ${SECRET}`));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ synced: 2, skipped: 0, total: 2 });

    expect(mocks.updatePrice).toHaveBeenCalledWith(expect.objectContaining({
      hashedId: "item-a", lastSoldPrice: 100, priceCheckedAt: expect.any(Date),
    }));
    expect(mocks.updatePrice).toHaveBeenCalledWith(expect.objectContaining({
      hashedId: "item-b", lastSoldPrice: 55, priceCheckedAt: expect.any(Date),
    }));

    expect(mocks.insertHistory).toHaveBeenCalledWith(expect.objectContaining({
      itemHashedId: "item-a", tier: 1, price: 100, quantity: 9,
    }));
    expect(mocks.insertHistory).toHaveBeenCalledWith(expect.objectContaining({
      itemHashedId: "item-a", tier: 4, price: 4444, quantity: 3,
    }));
    expect(mocks.insertHistory).toHaveBeenCalledWith(expect.objectContaining({
      itemHashedId: "item-b", tier: 1, price: 55, quantity: 2,
    }));
    expect(mocks.insertHistory).toHaveBeenCalledTimes(3);

    expect(mocks.state).toHaveBeenLastCalledWith(expect.objectContaining({ job: "prices", status: "done" }));
    expect(mocks.log).toHaveBeenLastCalledWith(expect.objectContaining({ job: "prices", status: "success" }));
  });

  it("marks an item checked but records no tier 1 price when tier 1 is absent", async () => {
    mocks.getItems.mockResolvedValue([{ hashedId: "item-a" }]);
    mocks.fetch.mockResolvedValue(Response.json({ latest_sold: listing({ tier: 3, price: 333 }) }));

    const response = await POST(makeRequest(`Bearer ${SECRET}`));
    expect(await response.json()).toEqual({ synced: 0, skipped: 1, total: 1 });

    expect(mocks.updatePrice).toHaveBeenCalledWith({ hashedId: "item-a", priceCheckedAt: expect.any(Date) });
    expect(mocks.insertHistory).toHaveBeenCalledWith(expect.objectContaining({
      itemHashedId: "item-a", tier: 3, price: 333,
    }));
    expect(mocks.log).toHaveBeenLastCalledWith(expect.objectContaining({ job: "prices", status: "progress" }));
  });

  it("characterizes upstream failure returning HTTP 200 and marking prices done", async () => {
    mocks.getItems.mockResolvedValue([{ hashedId: "item-a" }]);
    mocks.fetch.mockResolvedValue(new Response(null, { status: 404 }));

    const response = await POST(makeRequest(`Bearer ${SECRET}`));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ synced: 0, skipped: 1, total: 1 });
    expect(mocks.state).toHaveBeenLastCalledWith(expect.objectContaining({ job: "prices", status: "done" }));
    expect(mocks.updatePrice).not.toHaveBeenCalled();
    expect(mocks.insertHistory).not.toHaveBeenCalled();
  });

  it("returns the shared deferral when the batch hits a 429", async () => {
    mocks.getItems.mockResolvedValue([{ hashedId: "item-a" }, { hashedId: "item-b" }]);
    mocks.fetch.mockResolvedValue(Response.json({}, { status: 429, headers: { "Retry-After": "60" } }));

    const response = await POST(makeRequest(`Bearer ${SECRET}`));
    expect(response.status).toBe(429);
    expect(await response.json()).toMatchObject({ deferred: true, retryAfterMs: 60000 });
    expect(mocks.state).toHaveBeenCalledWith(expect.objectContaining({ job: "prices", status: "failed" }));
  });
});
