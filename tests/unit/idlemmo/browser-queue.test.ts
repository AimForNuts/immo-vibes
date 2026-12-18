import { afterEach, beforeEach, expect, it, vi } from "vitest";

beforeEach(() => { vi.resetModules(); vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

async function queue() {
  const { idleMmoQueue } = await import("@/lib/idlemmo-queue");
  idleMmoQueue.setApiKey("key-a");
  return idleMmoQueue;
}

it("keeps initial page requests queued until the dashboard configures the session key", async () => {
  const { idleMmoQueue } = await import("@/lib/idlemmo-queue");
  const upstream = vi.fn().mockResolvedValue(Response.json({}));
  vi.stubGlobal("fetch", upstream);
  const pending = idleMmoQueue.fetch("/api/idlemmo/item/abc", "market");
  expect(upstream).not.toHaveBeenCalled();
  idleMmoQueue.setApiKey("key-a");
  expect((await pending).status).toBe(200);
  expect(upstream).toHaveBeenCalledTimes(1);
});

it("shows a shared quota wait and cancels it immediately without another attempt", async () => {
  const instance = await queue();
  const upstream = vi.fn().mockResolvedValue(Response.json({}, { status: 429, headers: { "Retry-After": "60" } }));
  vi.stubGlobal("fetch", upstream);
  const result = instance.fetch("/api/idlemmo/item/abc", "market");
  const rejected = expect(result).rejects.toMatchObject({ name: "AbortError" });
  await vi.advanceTimersByTimeAsync(0);
  expect(instance.getStatus()).toMatchObject({ throttled: true, queueSize: 1 });
  instance.cancelAll();
  await rejected;
  await vi.advanceTimersByTimeAsync(61000);
  expect(upstream).toHaveBeenCalledTimes(1);
  expect(instance.getStatus().message).toContain("cancelled");
});

it("does not carry an old key's cooldown into a replacement key", async () => {
  const instance = await queue();
  const upstream = vi.fn().mockResolvedValueOnce(Response.json({}, { status: 429, headers: { "Retry-After": "60" } }))
    .mockResolvedValueOnce(Response.json({ ok: true }));
  vi.stubGlobal("fetch", upstream);
  const previous = instance.fetch("/api/idlemmo/item/abc", "market");
  const rejected = expect(previous).rejects.toMatchObject({ name: "AbortError" });
  await vi.advanceTimersByTimeAsync(0);
  instance.setApiKey("key-b");
  const next = instance.fetch("/api/idlemmo/item/def", "market");
  await rejected;
  expect((await next).status).toBe(200);
  expect(upstream).toHaveBeenCalledTimes(2);
});

it("caps persistent quota retries and reports that the request stopped", async () => {
  const instance = await queue();
  const upstream = vi.fn().mockImplementation(() => Promise.resolve(Response.json({}, { status: 429, headers: { "Retry-After": "1" } })));
  vi.stubGlobal("fetch", upstream);
  const pending = instance.fetch("/api/idlemmo/item/abc", "market");
  await vi.advanceTimersByTimeAsync(3100);
  expect((await pending).status).toBe(429);
  expect(upstream).toHaveBeenCalledTimes(3);
  expect(instance.getStatus().message).toContain("stopped");
});

it("rejects cancelled queued entries without waiting for the active page", async () => {
  const instance = await queue();
  let finish!: (response: Response) => void;
  vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>((resolve) => { finish = resolve; })));
  const active = instance.fetch("/api/idlemmo/item/abc", "market");
  const queued = instance.fetch("/api/idlemmo/item/def", "gear");
  const rejected = expect(queued).rejects.toMatchObject({ name: "AbortError" });
  instance.cancelByTag("gear");
  await rejected;
  expect(instance.getStatus().queueSize).toBe(1);
  finish(Response.json({}));
  await active;
});

it("uses authenticated shared status and rejects malformed status snapshots", async () => {
  const instance = await queue();
  const snapshot = { keyId: "key-a", remaining: 0, resetAt: 60, blockedUntil: Date.now() + 60000,
    active: false, waiting: 2, deferred: 1, updatedAt: Date.now() };
  const upstream = vi.fn().mockResolvedValueOnce(Response.json(snapshot)).mockResolvedValueOnce(Response.json({ ...snapshot, remaining: "bad" }));
  vi.stubGlobal("fetch", upstream);
  await instance.refreshSharedStatus(new AbortController().signal);
  expect(instance.getStatus()).toMatchObject({ shared: snapshot, statusError: false });
  await instance.refreshSharedStatus(new AbortController().signal);
  expect(instance.getStatus()).toMatchObject({ shared: snapshot, statusError: true });
  expect(upstream.mock.calls[0][0]).toBe("/api/idlemmo/status");
});
