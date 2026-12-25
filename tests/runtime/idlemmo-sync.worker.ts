import { POST as syncItemsPOST } from "../../app/api/admin/sync-items/route";
import { POST as syncRecipesPOST } from "../../app/api/admin/sync-recipes/route";
import { savedState, seedRecipeCatalog, setFixtureEnv } from "./idlemmo-sync-support";
export { IdleMmoRequestCoordinator } from "../../lib/idlemmo-request-coordinator";

const worker = {
  async fetch(request: Request, env: Parameters<typeof setFixtureEnv>[0]) {
    setFixtureEnv(env);
    const url = new URL(request.url);
    if (url.pathname === "/health") return new Response("ready");
    if (url.pathname === "/saved") return Response.json(savedState());
    if (url.pathname === "/seed-recipe") {
      seedRecipeCatalog((url.searchParams.get("ids") ?? "").split(",").map((s) => s.trim()).filter(Boolean));
      return new Response("seeded");
    }
    if (url.pathname === "/origin-calls") return env.UPSTREAM_OBSERVER!.fetch(new Request("https://api.idle-mmo.com/calls"));
    // These are the actual manual sync routes, entered over HTTP in workerd.
    if (url.pathname === "/api/admin/sync-recipes") return syncRecipesPOST(request as Parameters<typeof syncRecipesPOST>[0]);
    return syncItemsPOST(request as Parameters<typeof syncItemsPOST>[0]);
  },
};
export default worker;
