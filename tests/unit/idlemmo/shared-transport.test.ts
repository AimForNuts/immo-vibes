import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ context: vi.fn(), get: vi.fn(), idFromName: vi.fn(), fetch: vi.fn() }));
vi.mock("@opennextjs/cloudflare", () => ({ getCloudflareContext: mocks.context }));
import { getIdleMmoRateLimitSnapshot, rateLimitedIdleMmoFetch } from "@/lib/idlemmo-rate-limit";

beforeEach(() => {
  vi.resetAllMocks();
  mocks.idFromName.mockImplementation((name: string) => name);
  mocks.get.mockReturnValue({ fetch: mocks.fetch });
  mocks.fetch.mockImplementation(() => Promise.resolve(Response.json({ remaining: 7 })));
  mocks.context.mockResolvedValue({ env: { IDLEMMO_REQUESTS: { get: mocks.get, idFromName: mocks.idFromName } } });
});
afterEach(() => vi.unstubAllGlobals());

it("routes every context using the same API key to the same durable identity", async () => {
  await rateLimitedIdleMmoFetch("key-a", "https://api.idle-mmo.com/v1/auth/check");
  await rateLimitedIdleMmoFetch("key-a", "https://api.idle-mmo.com/v1/item/search");
  await rateLimitedIdleMmoFetch("key-b", "https://api.idle-mmo.com/v1/auth/check");
  expect(mocks.get.mock.calls[0][0]).toBe(mocks.get.mock.calls[1][0]);
  expect(mocks.get.mock.calls[0][0]).not.toBe(mocks.get.mock.calls[2][0]);
  expect(mocks.get.mock.calls[0][0]).not.toContain("key-a");
  expect(mocks.fetch.mock.calls[0][0].headers.get("authorization")).toBe("Bearer key-a");
});

it("fails closed when the durable binding is missing", async () => {
  mocks.context.mockResolvedValue({ env: {} });
  const fetch = vi.fn(); vi.stubGlobal("fetch", fetch);
  await expect(rateLimitedIdleMmoFetch("key-a", "https://api.idle-mmo.com/v1/auth/check")).rejects.toThrow("IDLEMMO_REQUESTS");
  expect(fetch).not.toHaveBeenCalled();
});

it("does not dispatch a cancelled request", async () => {
  const controller = new AbortController(); controller.abort();
  await expect(rateLimitedIdleMmoFetch("key-a", "https://api.idle-mmo.com/v1/auth/check", { signal: controller.signal }))
    .rejects.toMatchObject({ name: "AbortError" });
  expect(mocks.fetch).not.toHaveBeenCalled();
});

it("reads status from the same key owner without an upstream API call", async () => {
  const status = await getIdleMmoRateLimitSnapshot("key-a");
  expect(status.remaining).toBe(7);
  expect(mocks.fetch.mock.calls[0][0].url).toBe("https://idlemmo-coordinator/status");
});
