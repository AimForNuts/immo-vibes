/** Test-only boundaries. The route, API client, transport and Durable Object are real. */
type FixtureEnv = { IDLEMMO_REQUESTS: unknown; UPSTREAM_OBSERVER?: { fetch(request: Request): Promise<Response> } };
let environment: FixtureEnv;
const savedItems = new Map<string, Record<string, unknown>>();
const logs: Array<{ status: string }> = [];

export function setFixtureEnv(env: FixtureEnv) { environment = env; }
export function getCloudflareContext() { return { env: environment }; }
export const NextResponse = Response;
export const auth = { api: { getSession: async ({ headers }: { headers: Headers }) => {
  const token = headers.get("authorization")?.replace(/^Bearer /, "");
  return token ? { user: { id: headers.get("x-runtime-user-id") ?? "runtime-test-user", role: "admin", idlemmoToken: token } } : null;
} } };
export async function upsertCatalogItems(rows: Array<Record<string, unknown> & { hashedId: string }>) {
  for (const row of rows) savedItems.set(row.hashedId, row);
}
export async function recordSyncLog(log: { status: string }) { logs.push(log); }
export async function storeSyncSnapshotBestEffort() {}
export function savedState() { return { items: [...savedItems.values()], logs }; }
