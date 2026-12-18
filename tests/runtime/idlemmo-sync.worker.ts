import { POST } from "../../app/api/admin/sync-items/route";
import { savedState, setFixtureEnv } from "./idlemmo-sync-support";
export { IdleMmoRequestCoordinator } from "../../lib/idlemmo-request-coordinator";

const worker = {
  async fetch(request: Request, env: Parameters<typeof setFixtureEnv>[0]) {
    setFixtureEnv(env);
    const url = new URL(request.url);
    if (url.pathname === "/health") return new Response("ready");
    if (url.pathname === "/saved") return Response.json(savedState());
    if (url.pathname === "/origin-calls") return env.UPSTREAM_OBSERVER!.fetch(new Request("https://api.idle-mmo.com/calls"));
    // This is the actual manual catalog-sync route, entered over HTTP in workerd.
    return POST(request as Parameters<typeof POST>[0]);
  },
};
export default worker;
