import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ session: vi.fn(), snapshot: vi.fn() }));
vi.mock("@/lib/auth", () => ({ auth: { api: { getSession: mocks.session } } }));
vi.mock("@/lib/idlemmo-rate-limit", () => ({ getIdleMmoRateLimitSnapshot: mocks.snapshot }));
import { GET } from "@/app/api/idlemmo/status/route";

beforeEach(() => { vi.resetAllMocks(); });

it("requires a session and a configured token before reading an object", async () => {
  mocks.session.mockResolvedValue(null);
  expect((await GET(new Request("https://test/api/idlemmo/status"))).status).toBe(401);
  mocks.session.mockResolvedValue({ user: {} });
  expect((await GET(new Request("https://test/api/idlemmo/status"))).status).toBe(400);
  expect(mocks.snapshot).not.toHaveBeenCalled();
});

it("uses only the session key and does not cache or expose it", async () => {
  mocks.session.mockResolvedValue({ user: { idlemmoToken: "secret" } });
  mocks.snapshot.mockResolvedValue({ remaining: 0, keyId: "fingerprint" });
  const response = await GET(new Request("https://test/api/idlemmo/status?token=another-key"));
  expect(mocks.snapshot).toHaveBeenCalledWith("secret");
  expect(response.headers.get("cache-control")).toContain("no-store");
  expect(await response.text()).not.toContain("secret");
});

it("reports a failed coordinator read as unavailable", async () => {
  mocks.session.mockResolvedValue({ user: { idlemmoToken: "secret" } });
  mocks.snapshot.mockRejectedValue(new Error("Internal failure"));
  expect((await GET(new Request("https://test/api/idlemmo/status"))).status).toBe(503);
});
