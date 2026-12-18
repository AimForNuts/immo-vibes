/** One instance per API-key fingerprint, hosted by a Cloudflare Durable Object. */
export interface SharedRequestStatus {
  remaining: number | null;
  resetAt: number;
  blockedUntil: number;
  active: boolean;
  waiting: number;
  deferred: number;
  updatedAt: number;
}

type StoredStatus = Omit<SharedRequestStatus, "active" | "waiting">;
type CoordinatorContext = {
  storage: {
    get<T>(key: string): Promise<T | undefined>;
    put<T>(key: string, value: T): Promise<void>;
  };
  blockConcurrencyWhile<T>(callback: () => Promise<T>): Promise<T>;
};

const MAX_WAITING = 20;
const QUEUE_TIMEOUT_MS = 5000;
const UPSTREAM_TIMEOUT_MS = 15000;

function integerHeader(headers: Headers, name: string) {
  const value = headers.get(name);
  if (value === null || !/^\d+$/.test(value)) return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

export class IdleMmoRequestCoordinator {
  private status: StoredStatus = {
    remaining: null, resetAt: 0, blockedUntil: 0, deferred: 0, updatedAt: 0,
  };
  private active = false;
  private waiting = 0;
  private tail: Promise<void> = Promise.resolve();
  private cache = new Map<string, { expiresAt: number; body: ArrayBuffer; headers: Headers }>();

  constructor(private readonly ctx: CoordinatorContext) {
    ctx.blockConcurrencyWhile(async () => {
      this.status = await ctx.storage.get<StoredStatus>("quota") ?? this.status;
    });
  }

  private snapshot(): SharedRequestStatus {
    return { ...this.status, active: this.active, waiting: Math.max(0, this.waiting - Number(this.active)) };
  }

  private cachedResponse(url: string, enabled: boolean): Response | null {
    if (!enabled) return null;
    const cached = this.cache.get(url);
    if (!cached) return null;
    if (cached.expiresAt <= Date.now()) { this.cache.delete(url); return null; }
    const headers = new Headers(cached.headers);
    // Cached payloads must not replay old quota headers into the browser's pacing state.
    headers.delete("retry-after");
    headers.delete("x-ratelimit-remaining");
    headers.delete("x-ratelimit-reset");
    if (this.status.remaining !== null) headers.set("x-ratelimit-remaining", String(this.status.remaining));
    if (this.status.resetAt) headers.set("x-ratelimit-reset", String(this.status.resetAt));
    return new Response(cached.body.slice(0), { headers });
  }

  private defer(message: string): Response {
    this.status.deferred++;
    const retryAfter = Math.max(1, Math.ceil((this.status.blockedUntil - Date.now()) / 1000));
    return Response.json({ error: message, message, retryAfterMs: retryAfter * 1000 }, {
      status: 429,
      headers: {
        "Cache-Control": "no-store",
        "Retry-After": String(retryAfter),
        "X-RateLimit-Reset": String(Math.ceil(Math.max(Date.now() + 1000, this.status.blockedUntil) / 1000)),
        ...(this.status.remaining !== null ? { "X-RateLimit-Remaining": String(this.status.remaining) } : {}),
      },
    });
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/status" && request.method === "GET") {
      return Response.json(this.snapshot(), { headers: { "Cache-Control": "no-store" } });
    }
    // The target is carried as a URL, but the coordinator is never an open proxy.
    const target = url.searchParams.get("url");
    let upstream: URL;
    try { upstream = new URL(target ?? ""); } catch { return new Response("Invalid target", { status: 400 }); }
    if (request.method !== "GET" || upstream.origin !== "https://api.idle-mmo.com" ||
        !upstream.pathname.startsWith("/v1/") || upstream.username || upstream.password) {
      return new Response("Invalid IdleMMO request", { status: 400 });
    }
    if (!request.headers.get("authorization")?.startsWith("Bearer ")) {
      return new Response("Missing API key", { status: 401 });
    }
    const cacheSeconds = Math.min(60, integerHeader(request.headers, "x-idlemmo-cache-seconds") ?? 0);
    const cached = this.cachedResponse(upstream.toString(), cacheSeconds > 0);
    if (cached) return cached;
    const requestedWait = Number(request.headers.get("x-idlemmo-wait-ms") ?? QUEUE_TIMEOUT_MS);
    const waitMs = Number.isFinite(requestedWait) ? Math.min(65000, Math.max(0, requestedWait)) : QUEUE_TIMEOUT_MS;
    const deadline = Date.now() + waitMs;
    if (this.status.blockedUntil > deadline) return this.defer("API key quota reached. Waiting for the shared reset.");
    if (this.waiting >= MAX_WAITING) return this.defer("API key queue is full. Request deferred.");

    // Reserve a FIFO position synchronously, before yielding to another event.
    const previous = this.tail;
    let release!: () => void;
    const done = new Promise<void>((resolve) => { release = resolve; });
    this.tail = previous.then(() => done);
    this.waiting++;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const admitted = await Promise.race([
        previous.then(() => true),
        new Promise<false>((resolve) => { timer = setTimeout(() => resolve(false), waitMs); }),
      ]);
      if (!admitted) return this.defer("API key is busy. Request deferred after reaching the shared queue wait limit.");
      if (request.signal.aborted) return new Response(null, { status: 499 });
      const cached = this.cachedResponse(upstream.toString(), cacheSeconds > 0);
      if (cached) return cached;
      if (this.status.blockedUntil > deadline) return this.defer("API key quota reached. Waiting for the shared reset.");
      if (this.status.blockedUntil > Date.now()) {
        clearTimeout(timer);
        await new Promise<void>((resolve) => { timer = setTimeout(resolve, this.status.blockedUntil - Date.now()); });
        if (request.signal.aborted) return new Response(null, { status: 499 });
      }
      this.active = true;
      const signal = AbortSignal.any([request.signal, AbortSignal.timeout(UPSTREAM_TIMEOUT_MS)]);
      try {
        const response = await fetch(upstream.toString(), {
          headers: { Authorization: request.headers.get("authorization")!, "User-Agent": "ImmoWebSuite/1.0" },
          cache: "no-store", redirect: "manual", signal,
        });
        // The deployed compatibility date does not support redirect: "error".
        // Inspect redirects explicitly without ever following them with the API key.
        if ([301, 302, 303, 307, 308].includes(response.status)) {
          await response.body?.cancel();
          return Response.json({ error: "IdleMMO returned an unexpected redirect. Request stopped.", code: "UPSTREAM_REDIRECT" }, { status: 502 });
        }
        const remaining = integerHeader(response.headers, "x-ratelimit-remaining");
        const resetAt = integerHeader(response.headers, "x-ratelimit-reset");
        const retry = response.headers.get("retry-after");
        const retryAt = retry === null ? 0 : /^\d+$/.test(retry)
          ? Date.now() + Number(retry) * 1000 : Date.parse(retry);
        this.status = {
          remaining: response.status === 429 ? 0 : remaining,
          resetAt: resetAt ?? 0,
          blockedUntil: response.status === 429 || remaining === 0
            ? Math.max(Date.now() + 1000, (resetAt ?? 0) * 1000 + 500, Number.isFinite(retryAt) ? retryAt : 0)
            : 0,
          deferred: this.status.deferred,
          updatedAt: Date.now(),
        };
        // Consume the body before releasing the slot, so a slow body also has a deadline.
        const body = await response.arrayBuffer();
        await this.ctx.storage.put("quota", this.status);
        const headers = new Headers(response.headers);
        if (response.status === 429) {
          headers.set("Retry-After", String(Math.max(1, Math.ceil((this.status.blockedUntil - Date.now()) / 1000))));
          headers.set("X-RateLimit-Remaining", "0");
          headers.set("X-RateLimit-Reset", String(Math.ceil(this.status.blockedUntil / 1000)));
        }
        if (response.status === 200 && cacheSeconds > 0 && body.byteLength <= 262144) {
          if (this.cache.size >= 50) this.cache.delete(this.cache.keys().next().value!);
          this.cache.set(upstream.toString(), { expiresAt: Date.now() + cacheSeconds * 1000, body: body.slice(0), headers: new Headers(response.headers) });
        }
        return new Response([204, 205, 304].includes(response.status) ? null : body, { status: response.status, headers });
      } catch (error) {
        const apiKey = request.headers.get("authorization")!.slice(7);
        const message = error instanceof Error ? error.message : "Unknown request failure";
        console.error("[idlemmo-coordinator] upstream request failed", {
          name: error instanceof Error ? error.name : "UnknownError",
          message: (apiKey ? message.replaceAll(apiKey, "[redacted]") : message).slice(0, 500),
        });
        // Only a real timeout is a 504. Transport/runtime failures do not imply exhausted quota.
        if (request.signal.aborted) return Response.json({ error: "IdleMMO request cancelled.", code: "REQUEST_CANCELLED" }, { status: 499 });
        if (signal.aborted) return Response.json({ error: "IdleMMO request timed out.", code: "UPSTREAM_TIMEOUT" }, { status: 504 });
        return Response.json({ error: "IdleMMO request failed before a response was received.", code: "UPSTREAM_REQUEST_FAILED" }, { status: 502 });
      } finally {
        this.active = false;
      }
    } finally {
      clearTimeout(timer);
      this.waiting--;
      // A timed-out entry releases only its own slot; it never overtakes the active request.
      release();
    }
  }
}
