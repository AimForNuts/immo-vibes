let calls = 0;
let active = 0;
let maxActive = 0;
const origin = {
  async fetch(request: Request) {
    const url = new URL(request.url);
    if (url.pathname === "/calls") return Response.json({ calls, maxActive });
    calls++;
    active++;
    maxActive = Math.max(maxActive, active);
    await new Promise((resolve) => setTimeout(resolve, 20));
    active--;
    if (url.hostname !== "api.idle-mmo.com") return new Response("Unexpected destination", { status: 500 });

    const authHeader = request.headers.get("authorization") ?? "";

    if (url.pathname.endsWith("/inspect")) {
      if (authHeader === "Bearer quota-key" || authHeader === "Bearer recipe-quota-key") {
        return Response.json({ error: "Quota reached" }, {
          status: 429,
          headers: { "Retry-After": "60", "X-RateLimit-Remaining": "0", "X-RateLimit-Reset": String(Math.ceil(Date.now() / 1000) + 60) },
        });
      }
      if (authHeader === "Bearer timeout-key") return new Response(null, { status: 504 });
      return Response.json({
        item: {
          hashed_id: "runtime-recipe", name: "Runtime Recipe", type: "RECIPE", quality: "STANDARD",
          recipe: { result: { hashed_item_id: "runtime-result", item_name: "Runtime Result" } },
        },
      });
    }

    const type = url.searchParams.get("type");
    if (type === "CHEST") return new Response(null, { status: 302, headers: { Location: "https://unexpected.test/" } });
    if (type === "BOW") return Response.json({ error: "Quota reached" }, {
      status: 429, headers: { "Retry-After": "60", "X-RateLimit-Remaining": "0", "X-RateLimit-Reset": String(Math.ceil(Date.now() / 1000) + 60) },
    });
    return Response.json({
      items: [{ hashed_id: "runtime-cake", name: "Runtime Cake", type: "CAKE", quality: "STANDARD", image_url: null, vendor_price: 10 }],
      pagination: { current_page: 1, last_page: 1 },
    }, { headers: { "X-RateLimit-Remaining": "19", "X-RateLimit-Reset": String(Math.ceil(Date.now() / 1000) + 60) } });
  },
};
export default origin;
