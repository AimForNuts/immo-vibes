import { searchItemsByType, IDLEMMO_ITEM_TYPES, RateLimitError } from "@/lib/idlemmo";
import { getSyncStateJob, upsertSyncStateJob } from "@/lib/services/sync-state.service";
import { upsertCatalogItems } from "@/lib/services/items.service";
import { recordSyncLog } from "@/lib/services/admin/sync-logs.service";
import { storeSyncSnapshotBestEffort } from "@/lib/services/sync-r2-snapshots.service";
import { deferIdleMmoSync } from "@/lib/services/idlemmo-sync.service";

/** Catalog cron resumes at the first unsaved type after a bounded invocation stops. */
export async function syncItemCatalog(token: string, requestSignal: AbortSignal): Promise<Response> {
  // Mark running
  const previous = await getSyncStateJob("items");
  const resumeIndex = previous?.status === "done" ? 0 : previous?.currentTypeIndex ?? 0;
  const startIndex = resumeIndex >= 0 && resumeIndex < IDLEMMO_ITEM_TYPES.length ? resumeIndex : 0;
  const startedAt = new Date();
  await upsertSyncStateJob({ job: "items", status: "running", currentTypeIndex: startIndex, startedAt, completedAt: null });
  await recordSyncLog({
    job: "items",
    status: "started",
    message: "Cron item sync started",
    details: { source: "cron", types: IDLEMMO_ITEM_TYPES.length, startIndex },
  });

  const now = new Date();
  const signal = AbortSignal.any([requestSignal, AbortSignal.timeout(240000)]);
  let totalSynced = 0;
  let errors = 0;
  let firstFailedIndex: number | null = null;

  for (let index = startIndex; index < IDLEMMO_ITEM_TYPES.length; index++) {
    const type = IDLEMMO_ITEM_TYPES[index];
    try {
      const fetched = await searchItemsByType(type, token, signal);

      await storeSyncSnapshotBestEffort({
        job: "items",
        source: "cron",
        itemType: type,
        payload: fetched,
        metadata: { synced: fetched.length },
      });

      await upsertCatalogItems(fetched.map((item) => ({
        hashedId: item.hashed_id,
        name: item.name,
        type: item.type.toUpperCase(),
        quality: item.quality.toUpperCase(),
        imageUrl: item.image_url ?? null,
        vendorPrice: item.vendor_price ?? null,
        syncedAt: now,
      })));

      totalSynced += fetched.length;
      await upsertSyncStateJob({ job: "items", status: "running", currentTypeIndex: firstFailedIndex ?? index + 1, startedAt, completedAt: null });
    } catch (error) {
      if (error instanceof RateLimitError || signal.aborted) {
        const deferred = error instanceof RateLimitError ? error : new RateLimitError(1000);
        return deferIdleMmoSync({ job: "items", source: "cron", startedAt, currentTypeIndex: firstFailedIndex ?? index }, deferred.toResponse(), { type, synced: totalSynced });
      }
      console.error(`[cron/sync-items] Failed to sync type ${type}`);
      errors++;
      firstFailedIndex ??= index;
    }
  }

  await upsertSyncStateJob({ job: "items", status: errors ? "failed" : "done", currentTypeIndex: firstFailedIndex ?? 0, startedAt, completedAt: new Date() });
  await recordSyncLog({
    job: "items",
    status: errors > 0 ? "progress" : "success",
    message:
      errors > 0
        ? `Cron item sync completed with ${errors} type errors`
        : "Cron item sync completed",
    details: {
      source: "cron",
      synced: totalSynced,
      types: IDLEMMO_ITEM_TYPES.length,
      errors,
    },
  });

  return Response.json({ synced: totalSynced, types: IDLEMMO_ITEM_TYPES.length });
}
