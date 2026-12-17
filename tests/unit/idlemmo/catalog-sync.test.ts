import { beforeEach, expect, it, vi } from "vitest";
import type * as IdleMmoModule from "@/lib/idlemmo";

const mocks = vi.hoisted(() => ({ search: vi.fn(), get: vi.fn(), state: vi.fn(), items: vi.fn(), log: vi.fn() }));
vi.mock("@/lib/idlemmo", async (original) => ({ ...await original<typeof IdleMmoModule>(), searchItemsByType: mocks.search }));
vi.mock("@/lib/services/sync-state.service", () => ({ getSyncStateJob: mocks.get, upsertSyncStateJob: mocks.state }));
vi.mock("@/lib/services/items.service", () => ({ upsertCatalogItems: mocks.items }));
vi.mock("@/lib/services/admin/sync-logs.service", () => ({ recordSyncLog: mocks.log }));
vi.mock("@/lib/services/sync-r2-snapshots.service", () => ({ storeSyncSnapshotBestEffort: vi.fn() }));
import { RateLimitError, IDLEMMO_ITEM_TYPES } from "@/lib/idlemmo";
import { syncItemCatalog } from "@/lib/services/item-catalog-sync.service";

beforeEach(() => { vi.resetAllMocks(); });

it("keeps the catalog cursor when shared admission defers a resumed run", async () => {
  mocks.get.mockResolvedValue({ status: "failed", currentTypeIndex: 3 });
  mocks.search.mockRejectedValue(new RateLimitError(60000));
  const response = await syncItemCatalog("token", new AbortController().signal);
  expect(response.status).toBe(429);
  expect(mocks.search.mock.calls[0][0]).toBe(IDLEMMO_ITEM_TYPES[3]);
  expect(mocks.search).toHaveBeenCalledTimes(1);
  expect(mocks.state).toHaveBeenLastCalledWith(expect.objectContaining({ status: "failed", currentTypeIndex: 3 }));
});

it("continues a saved cursor through completion rather than repeating earlier types", async () => {
  mocks.get.mockResolvedValue({ status: "failed", currentTypeIndex: 40 });
  mocks.search.mockResolvedValue([]);
  const response = await syncItemCatalog("token", new AbortController().signal);
  expect(response.status).toBe(200);
  expect(mocks.search.mock.calls.map(([type]) => type)).toEqual(IDLEMMO_ITEM_TYPES.slice(40));
  expect(mocks.state).toHaveBeenLastCalledWith(expect.objectContaining({ status: "done", currentTypeIndex: 0 }));
});

it("starts a new weekly catalog cycle after the preceding one finished", async () => {
  mocks.get.mockResolvedValue({ status: "done", currentTypeIndex: 40 });
  mocks.search.mockRejectedValue(new RateLimitError(1000));
  await syncItemCatalog("token", new AbortController().signal);
  expect(mocks.search.mock.calls[0][0]).toBe(IDLEMMO_ITEM_TYPES[0]);
});
