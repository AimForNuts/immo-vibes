import { afterEach, describe, expect, it, vi } from "vitest";
import { IdleMmoRequestCoordinator } from "@/lib/idlemmo-request-coordinator";

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); vi.restoreAllMocks(); });

async function coordinator(saved = new Map<string, unknown>()) {
  let ready!: Promise<unknown>;
  const instance = new IdleMmoRequestCoordinator({
    storage: {
      get: async <T>(key: string) => saved.get(key) as T | undefined,
      put: async <T>(key: string, value: T) => { saved.set(key, structuredClone(value)); },
    },
    blockConcurrencyWhile: <T>(callback: () => Promise<T>) => {
      const result = callback(); ready = result; return result;
    },
  });
  await ready;
  return instance;
}

function request(path = "/v1/auth/check") {
  return new Request(`https://coordinator/request?url=${encodeURIComponent(`https://api.idle-mmo.com${path}`)}`, {
    headers: { Authorization: "Bearer test-key" },
  });
}

describe("shared API key request coordinator", () => {
  it("uses the redirect mode supported by the deployed Worker compatibility date", async () => {
    const instance = await coordinator();
    const upstream = vi.fn().mockResolvedValue(Response.json({}));
    vi.stubGlobal("fetch", upstream);
    expect((await instance.fetch(request())).status).toBe(200);
    expect(upstream).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ redirect: "manual" }));
  });

  it("rejects redirects without following their destinations or consuming a fake quota pause", async () => {
    const instance = await coordinator();
    const upstream = vi.fn().mockResolvedValueOnce(new Response(null, { status: 302, headers: { Location: "https://unexpected.test/" } }))
      .mockResolvedValueOnce(Response.json({}));
    vi.stubGlobal("fetch", upstream);
    const result = await instance.fetch(request());
    expect(result.status).toBe(502);
    expect(await result.json()).toMatchObject({ code: "UPSTREAM_REDIRECT" });
    expect((await instance.fetch(request())).status).toBe(200);
    expect(upstream).toHaveBeenCalledTimes(2);
  });

  it("reports runtime errors as 502 and redacts keys in diagnostics without inventing a quota limit", async () => {
    const instance = await coordinator();
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const upstream = vi.fn().mockRejectedValueOnce(new TypeError("Invalid redirect value for test-key"))
      .mockResolvedValueOnce(Response.json({}));
    vi.stubGlobal("fetch", upstream);
    const result = await instance.fetch(request());
    expect(result.status).toBe(502);
    expect(await result.json()).toMatchObject({ code: "UPSTREAM_REQUEST_FAILED" });
    expect(JSON.stringify(log.mock.calls)).not.toContain("test-key");
    expect((await instance.fetch(request())).status).toBe(200);
    const status = await instance.fetch(new Request("https://coordinator/status"));
    expect(await status.json()).toMatchObject({ blockedUntil: 0 });
  });

  it("uses 504 only when the upstream deadline actually aborts", async () => {
    const instance = await coordinator();
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(AbortSignal, "timeout").mockReturnValue(AbortSignal.abort(new DOMException("Timeout", "TimeoutError")));
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new DOMException("Timeout", "TimeoutError")));
    const result = await instance.fetch(request());
    expect(result.status).toBe(504);
    expect(await result.json()).toMatchObject({ code: "UPSTREAM_TIMEOUT" });
  });

  it("serializes callers and rechecks quota after the preceding request", async () => {
    const instance = await coordinator();
    let finish!: (response: Response) => void;
    const upstream = vi.fn(() => new Promise<Response>((resolve) => { finish = resolve; }));
    vi.stubGlobal("fetch", upstream);
    const first = instance.fetch(request());
    const second = instance.fetch(request("/v1/character/abc/information"));
    await vi.waitFor(() => expect(upstream).toHaveBeenCalledTimes(1));
    finish(Response.json({ ok: true }, { headers: {
      "X-RateLimit-Remaining": "0", "X-RateLimit-Reset": String(Math.ceil(Date.now() / 1000) + 60),
    } }));
    expect((await first).status).toBe(200);
    expect((await second).status).toBe(429);
    expect(upstream).toHaveBeenCalledTimes(1);
  });

  it("persists a cooldown across object eviction and allows a probe after reset", async () => {
    vi.useFakeTimers();
    const saved = new Map<string, unknown>();
    const first = await coordinator(saved);
    const upstream = vi.fn().mockResolvedValue(Response.json({}, { headers: {
      "X-RateLimit-Remaining": "0", "X-RateLimit-Reset": String(Math.ceil(Date.now() / 1000) + 60),
    } }));
    vi.stubGlobal("fetch", upstream);
    await first.fetch(request());
    const restarted = await coordinator(saved);
    expect((await restarted.fetch(request())).status).toBe(429);
    expect(upstream).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(62000);
    upstream.mockResolvedValue(Response.json({}));
    expect((await restarted.fetch(request())).status).toBe(200);
    expect(upstream).toHaveBeenCalledTimes(2);
  });

  it("honors Retry-After even when the remaining header is absent", async () => {
    const instance = await coordinator();
    const upstream = vi.fn().mockResolvedValue(Response.json({}, { status: 429, headers: { "Retry-After": "60" } }));
    vi.stubGlobal("fetch", upstream);
    await instance.fetch(request());
    const response = await instance.fetch(request());
    expect(response.status).toBe(429);
    expect(Number(response.headers.get("Retry-After"))).toBeGreaterThanOrEqual(59);
    expect(upstream).toHaveBeenCalledTimes(1);
  });

  it("keeps independent keys moving while one is exhausted", async () => {
    const a = await coordinator();
    const b = await coordinator();
    const upstream = vi.fn().mockResolvedValueOnce(Response.json({}, { status: 429, headers: { "Retry-After": "60" } }))
      .mockResolvedValueOnce(Response.json({ ok: true }));
    vi.stubGlobal("fetch", upstream);
    await a.fetch(request());
    expect((await a.fetch(request())).status).toBe(429);
    expect((await b.fetch(request())).status).toBe(200);
  });

  it("normalizes HTTP-date Retry-After so every caller receives the same shared wait", async () => {
    const instance = await coordinator();
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({}, { status: 429,
      headers: { "Retry-After": new Date(Date.now() + 60000).toUTCString() },
    })));
    const result = await instance.fetch(request());
    expect(Number(result.headers.get("Retry-After"))).toBeGreaterThanOrEqual(59);
    expect(result.headers.get("X-RateLimit-Remaining")).toBe("0");
  });

  it("bounds queue waits without allowing a timed-out slot to overlap an active request", async () => {
    vi.useFakeTimers();
    const instance = await coordinator();
    let finish!: (response: Response) => void;
    const upstream = vi.fn(() => new Promise<Response>((resolve) => { finish = resolve; }));
    vi.stubGlobal("fetch", upstream);
    const first = instance.fetch(request());
    await vi.advanceTimersByTimeAsync(0);
    const second = instance.fetch(request());
    await vi.advanceTimersByTimeAsync(5001);
    expect((await second).status).toBe(429);
    const third = instance.fetch(request());
    await vi.advanceTimersByTimeAsync(0);
    expect(upstream).toHaveBeenCalledTimes(1);
    finish(Response.json({}));
    await first;
    await vi.advanceTimersByTimeAsync(0);
    expect(upstream).toHaveBeenCalledTimes(2);
    finish(Response.json({}));
    await third;
  });

  it("makes shared status readable without spending upstream quota", async () => {
    const instance = await coordinator();
    const upstream = vi.fn();
    vi.stubGlobal("fetch", upstream);
    const response = await instance.fetch(new Request("https://coordinator/status"));
    expect(await response.json()).toMatchObject({ active: false, waiting: 0, remaining: null });
    expect(upstream).not.toHaveBeenCalled();
  });

  it("waits once for a shared reset when a batch's admission budget permits it", async () => {
    vi.useFakeTimers();
    const instance = await coordinator();
    const upstream = vi.fn().mockResolvedValueOnce(Response.json({}, { headers: {
      "X-RateLimit-Remaining": "0", "X-RateLimit-Reset": String(Math.ceil(Date.now() / 1000) + 60),
    } })).mockResolvedValueOnce(Response.json({}));
    vi.stubGlobal("fetch", upstream);
    await instance.fetch(request());
    const next = request(); next.headers.set("x-idlemmo-wait-ms", "65000");
    const pending = instance.fetch(next);
    await vi.advanceTimersByTimeAsync(59000);
    expect(upstream).toHaveBeenCalledTimes(1);
    const status = await instance.fetch(new Request("https://coordinator/status"));
    expect(await status.json()).toMatchObject({ waiting: 1, active: false });
    await vi.advanceTimersByTimeAsync(3000);
    expect((await pending).status).toBe(200);
    expect(upstream).toHaveBeenCalledTimes(2);
  });

  it("deduplicates concurrent cacheable reads without letting sync requests use cached payloads", async () => {
    const instance = await coordinator();
    const upstream = vi.fn().mockImplementation(() => Promise.resolve(Response.json({ ok: true }, { headers: { "X-RateLimit-Remaining": "5" } })));
    vi.stubGlobal("fetch", upstream);
    const cachedRequest = () => { const req = request(); req.headers.set("x-idlemmo-cache-seconds", "60"); return req; };
    const results = await Promise.all([instance.fetch(cachedRequest()), instance.fetch(cachedRequest())]);
    expect(results.map((response) => response.status)).toEqual([200, 200]);
    expect(upstream).toHaveBeenCalledTimes(1);
    await instance.fetch(request());
    expect(upstream).toHaveBeenCalledTimes(2);
  });

  it("rejects proxy targets outside the IdleMMO API", async () => {
    const instance = await coordinator();
    const upstream = vi.fn();
    vi.stubGlobal("fetch", upstream);
    const response = await instance.fetch(new Request("https://coordinator/request?url=https://example.com/v1/test"));
    expect(response.status).toBe(400);
    expect(upstream).not.toHaveBeenCalled();
  });
});
