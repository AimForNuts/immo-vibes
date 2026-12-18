import type { NextRequest} from "next/server";
import { NextResponse } from "next/server";
import { upsertSyncStateJob } from "@/lib/services/sync-state.service";
import { getFirstAdminIdleMMOToken } from "@/lib/services/auth-users.service";
import { recordSyncLog } from "@/lib/services/admin/sync-logs.service";
import { syncItemCatalog } from "@/lib/services/item-catalog-sync.service";

export const maxDuration = 300;

/**
 * POST /api/cron/sync-items
 *
 * Weekly item catalog sync — refreshes the items table (name, type, quality,
 * image_url, vendor_price) for all item types.
 *
 * Runs Monday 00:00 UTC. Marks sync_state job='items' done on completion
 * so the downstream recipes cron can gate on it.
 *
 * Protected by CRON_SECRET and invoked by Cloudflare Cron Triggers.
 */
export async function POST(request: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (!secret || request.headers.get("authorization") !== `Bearer ${secret}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const token = await getFirstAdminIdleMMOToken();
  if (!token) {
    const failedAt = new Date();
    await upsertSyncStateJob({
      job: "items",
      status: "failed",
      startedAt: failedAt,
      completedAt: failedAt,
    });
    await recordSyncLog({
      job: "items",
      status: "failed",
      message: "Cron item sync failed: no admin IdleMMO token configured",
      details: { source: "cron", error: "No admin IdleMMO token configured" },
    });
    return NextResponse.json({ error: "No admin IdleMMO token configured" }, { status: 500 });
  }

  return syncItemCatalog(token, request.signal);
}
