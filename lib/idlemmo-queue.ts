import type { SharedRequestStatus } from "@/lib/idlemmo-request-coordinator";

export interface QueueStatus {
  remaining: number | null;
  resetAt: number;
  queueSize: number;
  throttled: boolean;
  keyId: string | null;
  shared: SharedRequestStatus | null;
  statusError: boolean;
  message: string | null;
}

interface QueueEntry {
  url: string;
  tag: string;
  keyId: string | null;
  dedupeKey: string | null;
  controller: AbortController;
  resolve: (r: Response) => void;
  reject: (e: unknown) => void;
  cancelled: boolean;
  attempts: number;
  deadline: number;
}

function wait(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    signal.throwIfAborted();
    const finish = () => { signal.removeEventListener("abort", abort); resolve(); };
    const timer = setTimeout(finish, ms);
    const abort = () => { clearTimeout(timer); signal.removeEventListener("abort", abort); reject(new DOMException("Request cancelled", "AbortError")); };
    signal.addEventListener("abort", abort, { once: true });
  });
}

class IdleMmoQueue {
  private keyId: string | null = null;
  private remaining: number | null = null;
  private resetAt = 0;
  private throttled = false;
  private queue: QueueEntry[] = [];
  private inFlight: QueueEntry[] = [];
  private processing = false;
  private subscribers = new Set<(s: QueueStatus) => void>();
  private deduped = new Map<string, Promise<Response>>();
  private shared: SharedRequestStatus | null = null;
  private statusError = false;
  private message: string | null = null;

  onStatusChange: ((s: QueueStatus) => void) | null = null;

  getStatus(): QueueStatus {
    return {
      remaining: this.remaining,
      resetAt: this.resetAt,
      queueSize: this.queue.length + this.inFlight.length,
      throttled: this.throttled,
      keyId: this.keyId,
      shared: this.shared,
      statusError: this.statusError,
      message: this.message,
    };
  }

  subscribe(callback: (s: QueueStatus) => void) {
    this.subscribers.add(callback);
    callback(this.getStatus());
    return () => {
      this.subscribers.delete(callback);
    };
  }

  setApiKey(keyId: string | null) {
    if (this.keyId === keyId) return;
    if (this.keyId === null && keyId !== null) {
      // Page effects can enqueue before the dashboard finishes hashing its session key.
      for (const entry of this.queue) entry.keyId = keyId;
    } else {
      this.cancelAll();
    }
    this.keyId = keyId;
    this.remaining = null;
    this.resetAt = 0;
    this.throttled = false;
    this.shared = null;
    this.message = null;
    this.statusError = false;
    this.deduped.clear();
    this.notifyStatus();
    if (keyId && this.queue.length && !this.processing) void this.process();
  }

  async refreshSharedStatus(signal: AbortSignal) {
    const keyId = this.keyId;
    if (!keyId) return;
    try {
      const response = await fetch("/api/idlemmo/status", { cache: "no-store", signal });
      if (!response.ok) throw new Error("Status unavailable");
      const data: unknown = await response.json();
      if (typeof data !== "object" || data === null) throw new Error("Invalid status");
      const snapshot = data as Record<string, unknown>;
      for (const field of ["resetAt", "blockedUntil", "waiting", "deferred", "updatedAt"]) {
        if (typeof snapshot[field] !== "number" || !Number.isFinite(snapshot[field]) || (snapshot[field] as number) < 0) throw new Error("Invalid status");
      }
      if (typeof snapshot.active !== "boolean" ||
          (snapshot.remaining !== null && (typeof snapshot.remaining !== "number" || !Number.isFinite(snapshot.remaining) || snapshot.remaining < 0))) throw new Error("Invalid status");
      if (signal.aborted || this.keyId !== keyId || snapshot.keyId !== keyId) return;
      this.shared = snapshot as unknown as SharedRequestStatus;
      this.statusError = false;
    } catch {
      if (signal.aborted || this.keyId !== keyId) return;
      this.statusError = true;
    }
    this.notifyStatus();
  }

  cancelAll() {
    const count = this.queue.length + this.inFlight.length;
    for (const entry of this.queue.splice(0)) {
      entry.cancelled = true;
      entry.controller.abort();
      entry.reject(new DOMException("Request cancelled", "AbortError"));
    }
    for (const entry of this.inFlight) entry.controller.abort();
    if (count) this.message = "Waiting in this tab cancelled. Requests already sent to the server may finish.";
    this.notifyStatus();
  }

  fetch(url: string, tag: string, options: { dedupeKey?: string } = {}): Promise<Response> {
    const dedupeKey = options.dedupeKey ?? null;
    if (dedupeKey) {
      const existing = this.deduped.get(dedupeKey);
      if (existing) return existing.then((response) => response.clone());
    }

    const promise = new Promise<Response>((resolve, reject) => {
      const controller = new AbortController();
      this.queue.push({
        url,
        tag,
        keyId: this.keyId,
        dedupeKey,
        controller,
        resolve,
        reject,
        cancelled: false,
        attempts: 0,
        deadline: Date.now() + 120000,
      });
      this.notifyStatus();
      if (this.keyId && !this.processing) void this.process();
    });

    if (!dedupeKey) return promise;

    this.deduped.set(dedupeKey, promise);
    promise.finally(() => {
      if (this.deduped.get(dedupeKey) === promise) this.deduped.delete(dedupeKey);
    }).catch(() => {});
    return promise.then((response) => response.clone());
  }

  cancelByTag(tag: string) {
    for (const entry of this.queue) {
      if (entry.tag === tag && !entry.cancelled) {
        entry.cancelled = true;
        entry.controller.abort();
        entry.reject(new DOMException("Request cancelled", "AbortError"));
      }
    }
    this.queue = this.queue.filter((entry) => !entry.cancelled);
    for (const entry of this.inFlight) {
      if (entry.tag === tag) entry.controller.abort();
    }
    this.notifyStatus();
  }

  private notifyStatus() {
    const status = this.getStatus();
    this.onStatusChange?.(status);
    for (const subscriber of this.subscribers) subscriber(status);
  }

  private drainCancelled() {
    while (this.queue.length > 0 && this.queue[0].cancelled) {
      this.queue.shift()!.reject(new DOMException("Request cancelled", "AbortError"));
    }
  }

  private async process() {
    this.processing = true;

    while (this.queue.length > 0) {
      this.drainCancelled();
      if (this.queue.length === 0) break;

      const entry = this.queue.shift()!;
      if (entry.keyId !== this.keyId) {
        entry.reject(new DOMException("API key changed before dispatch", "AbortError"));
        continue;
      }

      this.inFlight.push(entry);
      this.notifyStatus();

      try {
        if (Date.now() >= entry.deadline) throw new Error("Request wait limit reached. Try again after the shared API key reset.");
        const blockedUntil = Math.max(this.shared?.blockedUntil ?? 0, this.remaining === 0 ? this.resetAt * 1000 + 500 : 0);
        if (blockedUntil > Date.now()) {
          if (blockedUntil >= entry.deadline) throw new Error("API key is busy. Request wait limit reached; try again after the shared reset.");
          this.throttled = true;
          this.notifyStatus();
          await wait(blockedUntil - Date.now(), entry.controller.signal);
          this.throttled = false;
        }
        const signal = AbortSignal.any([entry.controller.signal, AbortSignal.timeout(Math.max(1, entry.deadline - Date.now()))]);
        const res = await fetch(entry.url, { signal });

        if (entry.keyId !== this.keyId) {
          await res.body?.cancel();
          entry.reject(new DOMException("API key changed before response", "AbortError"));
          continue;
        }

        const remaining = res.headers.get("X-RateLimit-Remaining");
        const reset = res.headers.get("X-RateLimit-Reset");
        if (remaining !== null && /^\d+$/.test(remaining)) this.remaining = Number(remaining);
        if (reset !== null && /^\d+$/.test(reset)) this.resetAt = Number(reset);
        if (res.status === 429) {
          this.remaining = 0;
          const retry = res.headers.get("Retry-After");
          const retryMs = retry === null ? 1000 : /^\d+$/.test(retry) ? Number(retry) * 1000 : Date.parse(retry) - Date.now();
          this.resetAt = Math.max(this.resetAt, (Date.now() + (Number.isFinite(retryMs) ? Math.max(1000, retryMs) : 1000)) / 1000);
          if (++entry.attempts < 3 && this.resetAt * 1000 + 500 < entry.deadline) {
            await res.body?.cancel();
            this.message = "Waiting for this API key's shared quota. You can cancel requests in this tab.";
            this.queue.unshift(entry);
            continue;
          }
          this.message = "API key still busy. Request stopped after the retry limit; try again later.";
        } else {
          this.message = null;
        }

        entry.resolve(res);
      } catch (error) {
        if (error instanceof Error && error.name !== "AbortError") this.message = error.message;
        entry.reject(error);
      } finally {
        this.throttled = false;
        this.inFlight = this.inFlight.filter((item) => item !== entry);
        this.notifyStatus();
      }
    }

    this.processing = false;
    this.notifyStatus();
  }
}

export const idleMmoQueue = new IdleMmoQueue();
export type { QueueStatus as IdleMmoQueueStatus };
