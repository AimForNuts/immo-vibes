import type { NextRequest} from "next/server";
import { NextResponse } from "next/server";
import { headers } from "next/headers";
import { auth } from "@/lib/auth";
import { getItemById } from "@/lib/services/items.service";
import { getLatestMarketPrice, insertMarketPriceHistory } from "@/lib/services/market-price-history.service";
import { forwardIdleMmoRateLimitHeaders, rateLimitedIdleMmoFetch } from "@/lib/idlemmo-rate-limit";
import { getUserIdlemmoToken } from "@/lib/services/auth-users.service";

const IDLEMMO_BASE = "https://api.idle-mmo.com";

/**
 * GET /api/market/price/[id]?tier=N
 *
 * Returns the latest market price for an item at a given tier (1-based, default 1).
 *
 * Lookup order:
 *   1. market_price_history — latest record for (item, tier). Populated by sync jobs.
 *   2. items.last_sold_price — tier-1 fallback for items not yet in history.
 *   3. Live IdleMMO API fetch (tier > 1 cache miss only) — stores result in DB.
 *      Requires the session user to have an IdleMMO token configured.
 *
 * Response: { price: number | null, sold_at: string | null, quantity: number | null }
 */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { id } = await params;

  const tierParam = request.nextUrl.searchParams.get("tier");
  const tier = tierParam ? Math.max(1, parseInt(tierParam, 10)) : 1;

  // 1. Check stored price history for the latest price at this tier
  const historyRow = await getLatestMarketPrice({ itemHashedId: id, tier });

  if (historyRow) {
    return NextResponse.json({
      price:    historyRow.price,
      sold_at:  historyRow.soldAt.toISOString(),
      quantity: historyRow.quantity,
    });
  }

  // 2. Tier-1 fallback: read from items.last_sold_price (populated by sync-prices)
  if (tier === 1) {
    const item = await getItemById(id);

    if (!item) {
      return NextResponse.json({ price: null, sold_at: null, quantity: null });
    }

    return NextResponse.json({
      price:    item.lastSoldPrice ?? null,
      sold_at:  item.lastSoldAt?.toISOString() ?? null,
      quantity: null,
    });
  }

  // 3. Tier > 1 cache miss: fetch live from IdleMMO API and persist for future requests
  const token = await getUserIdlemmoToken(session.user.id);
  if (!token) {
    return NextResponse.json({ price: null, sold_at: null, quantity: null });
  }

  try {
    // The tier parameter is ignored by the API — it always returns all tiers.
    // We pass tier=1 as a stable cache-busting value; filter by response tier field.
    const res = await rateLimitedIdleMmoFetch(
      token,
      `${IDLEMMO_BASE}/v1/item/${id}/market-history?tier=1&type=listings`,
      {
        headers: { Authorization: `Bearer ${token}`, "User-Agent": "ImmoWebSuite/1.0" },
        cache: "no-store",
      }
    );

    if (res.status === 429) return res;
    if (!res.ok) {
      const response = NextResponse.json({ price: null, sold_at: null, quantity: null });
      forwardIdleMmoRateLimitHeaders(res, response);
      return response;
    }

    const data   = await res.json();
    // The API returns all recent sales across ALL tiers in latest_sold.
    // Response tier field is 1-based (tier=1 = game tier 1, tier=6 = game tier 6).
    const latest = Array.isArray(data.latest_sold)
      ? (data.latest_sold.find((s: { tier: number }) => s.tier === tier) ?? null)
      : null;

    if (!latest?.price_per_item) {
      const response = NextResponse.json({ price: null, sold_at: null, quantity: null });
      forwardIdleMmoRateLimitHeaders(res, response);
      return response;
    }

    const price    = latest.price_per_item as number;
    const soldAt   = new Date(latest.sold_at);
    const quantity = latest.quantity ?? 1;

    // Persist so subsequent requests are served from the DB
    try {
      await insertMarketPriceHistory({
        itemHashedId: id,
        tier,
        price,
        quantity,
        soldAt,
        recordedAt: new Date(),
      });
    } catch { /* non-blocking */ }

    const response = NextResponse.json({ price, sold_at: soldAt.toISOString(), quantity });
    forwardIdleMmoRateLimitHeaders(res, response);
    return response;
  } catch {
    return NextResponse.json({ price: null, sold_at: null, quantity: null });
  }
}
