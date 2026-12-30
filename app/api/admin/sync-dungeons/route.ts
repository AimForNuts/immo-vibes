import type { NextRequest} from "next/server";
import { NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { RateLimitError, getDungeons } from "@/lib/idlemmo";
import { upsertSyncedDungeons } from "@/lib/services/admin/dungeons.service";
import { recordSyncLog } from "@/lib/services/admin/sync-logs.service";
import { storeSyncSnapshotBestEffort } from "@/lib/services/sync-r2-snapshots.service";
import { getUserIdlemmoToken } from "@/lib/services/auth-users.service";

/**
 * POST /api/admin/sync-dungeons
 *
 * Fetches all dungeons from the IdleMMO API and upserts them into the
 * `dungeons` table. Admin-only.
 *
 * Response: { synced: number }
 */
export async function POST(request: NextRequest) {
  const session = await auth.api.getSession({ headers: request.headers });
  if (!session || session.user.role !== "admin") {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const token = await getUserIdlemmoToken(session.user.id);
  if (!token) {
    return NextResponse.json({ error: "No IdleMMO API token configured" }, { status: 400 });
  }

  await recordSyncLog({
    job: "dungeons",
    status: "started",
    message: "Started dungeon sync",
    userId: session.user.id,
  });

  let apiDungeons;
  try {
    apiDungeons = await getDungeons(token);
    await storeSyncSnapshotBestEffort({
      job: "dungeons",
      source: "admin",
      userId: session.user.id,
      payload: apiDungeons,
      metadata: { synced: apiDungeons.length },
    });
  } catch (e) {
    const msg = e instanceof Error ? e.message : "Unknown error";
    await recordSyncLog({
      job: "dungeons",
      status: "failed",
      message: `Dungeon sync failed: ${msg}`,
      details: { error: msg },
      userId: session.user.id,
    });
    if (e instanceof RateLimitError) return e.toResponse();
    return NextResponse.json({ error: msg }, { status: 502 });
  }

  const now = new Date();

  const rows = apiDungeons.map((d) => ({
    id:            d.id,
    name:          d.name,
    imageUrl:      d.image_url ?? null,
    levelRequired: d.level_required,
    difficulty:    d.difficulty,
    durationMs:    d.length,
    goldCost:      d.cost,
    shards:        d.shards ?? 0,
    loot:          (d.loot ?? []).length > 0 ? d.loot : null,
    syncedAt:      now,
  }));

  if (rows.length > 0) {
    await upsertSyncedDungeons(rows);
  }

  await recordSyncLog({
    job: "dungeons",
    status: "success",
    message: `Synced ${rows.length} dungeons`,
    details: { synced: rows.length },
    userId: session.user.id,
  });

  return NextResponse.json({ synced: rows.length });
}
