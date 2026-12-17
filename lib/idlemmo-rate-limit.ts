import { getCloudflareContext } from "@opennextjs/cloudflare";
import type { SharedRequestStatus } from "@/lib/idlemmo-request-coordinator";

export interface IdleMmoRateLimitSnapshot extends SharedRequestStatus {
  keyId: string;
}

interface CoordinatorNamespace {
  idFromName(name: string): unknown;
  get(id: unknown): { fetch(request: Request): Promise<Response> };
}

async function coordinatorForKey(token: string) {
  const { env } = await getCloudflareContext({ async: true });
  const namespace = (env as { IDLEMMO_REQUESTS?: CoordinatorNamespace }).IDLEMMO_REQUESTS;
  if (!namespace) throw new Error("Shared IdleMMO request coordinator is unavailable. Configure IDLEMMO_REQUESTS before making API requests.");
  const keyId = await getIdleMmoApiKeyId(token);
  return { keyId, stub: namespace.get(namespace.idFromName(keyId)) };
}

export async function getIdleMmoApiKeyId(token: string): Promise<string> {
  const data = new TextEncoder().encode(token);
  const digest = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(digest.slice(0, 12)))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

export function forwardIdleMmoRateLimitHeaders(from: Response, to: Response) {
  const remaining = from.headers.get("x-ratelimit-remaining");
  const reset = from.headers.get("x-ratelimit-reset");
  const retryAfter = from.headers.get("retry-after");
  if (remaining !== null) to.headers.set("X-RateLimit-Remaining", remaining);
  if (reset !== null) to.headers.set("X-RateLimit-Reset", reset);
  if (retryAfter !== null) to.headers.set("Retry-After", retryAfter);
}

export function forwardIdleMmoRateLimitSnapshot(snapshot: IdleMmoRateLimitSnapshot | null, to: Response) {
  if (!snapshot) return;
  if (snapshot.remaining !== null) to.headers.set("X-RateLimit-Remaining", String(snapshot.remaining));
  if (snapshot.resetAt) to.headers.set("X-RateLimit-Reset", String(snapshot.resetAt));
}

export async function getIdleMmoRateLimitSnapshot(token: string) {
  const { keyId, stub } = await coordinatorForKey(token);
  const response = await stub.fetch(new Request("https://idlemmo-coordinator/status"));
  if (!response.ok) throw new Error("Shared IdleMMO request status is unavailable.");
  return { ...await response.json() as SharedRequestStatus, keyId };
}

export async function rateLimitedIdleMmoFetch(
  token: string,
  input: string,
  init: RequestInit & { next?: { revalidate?: number }; waitMs?: number } = {}
): Promise<Response> {
  init.signal?.throwIfAborted();
  const { stub } = await coordinatorForKey(token);
  init.signal?.throwIfAborted();
  const headers = new Headers({ Authorization: `Bearer ${token}` });
  if (init.waitMs !== undefined) headers.set("x-idlemmo-wait-ms", String(init.waitMs));
  if (init.next?.revalidate) headers.set("x-idlemmo-cache-seconds", String(init.next.revalidate));
  // Only the coordinator performs upstream fetches. Never fall back to a process-local queue.
  return stub.fetch(new Request(`https://idlemmo-coordinator/request?url=${encodeURIComponent(input)}`, {
    method: init.method ?? "GET", headers, signal: init.signal,
  }));
}
