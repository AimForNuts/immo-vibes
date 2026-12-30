/** Test-only boundaries. The route, API client, transport and Durable Object are real. */
type FixtureEnv = { IDLEMMO_REQUESTS: unknown; UPSTREAM_OBSERVER?: { fetch(request: Request): Promise<Response> } };
let environment: FixtureEnv;
const savedItems = new Map<string, Record<string, unknown>>();
const recipeCatalog = new Map<string, string | null>();
const logs: Array<Record<string, unknown>> = [];

export function setFixtureEnv(env: FixtureEnv) { environment = env; }
export function getCloudflareContext() { return { env: environment }; }
export const NextResponse = Response;
// SEC-M01: the session no longer carries the IdleMMO token; routes read it via the service and
// the runtime fixture keys the token off the user id.
export const auth = { api: { getSession: async ({ headers }: { headers: Headers }) => {
  const token = headers.get("authorization")?.replace(/^Bearer /, "");
  return token ? { user: { id: token, role: "admin" } } : null;
} } };
export async function getUserIdlemmoToken(userId: string) {
  return userId || null;
}
export async function getUserIdlemmoCharacterId() {
  return null;
}
export async function upsertCatalogItems(rows: Array<Record<string, unknown> & { hashedId: string }>) {
  for (const row of rows) savedItems.set(row.hashedId, row);
}

// Recipe sync persistence (in-memory D1 items stand-in).
export function seedRecipeCatalog(ids: string[]) {
  for (const id of ids) if (!recipeCatalog.has(id)) recipeCatalog.set(id, null);
}
export async function countItemsByType(type: string) {
  return type === "RECIPE" ? recipeCatalog.size : 0;
}
export async function countMissingRecipeResults() {
  let count = 0;
  for (const value of recipeCatalog.values()) if (value === null) count++;
  return count;
}
export async function getMissingRecipeResultItemIds(page: number, pageSize: number) {
  const ids = [...recipeCatalog.keys()].sort();
  const offset = (page - 1) * pageSize;
  return ids
    .slice(offset, offset + pageSize)
    .filter((id) => recipeCatalog.get(id) === null)
    .map((hashedId) => ({ hashedId }));
}
export async function updateRecipeResult(hashedId: string, resultId: string) {
  recipeCatalog.set(hashedId, resultId);
}

export async function recordSyncLog(log: Record<string, unknown>) { logs.push(log); }
export async function storeSyncSnapshotBestEffort() {}
export function savedState() {
  return {
    items: [...savedItems.values()],
    logs,
    recipeResults: [...recipeCatalog.entries()].map(([hashedId, recipeResultHashedId]) => ({ hashedId, recipeResultHashedId })),
  };
}
