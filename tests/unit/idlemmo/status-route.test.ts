import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ session: vi.fn(), snapshot: vi.fn(), token: vi.fn() }));
vi.mock("@/lib/auth", () => ({ auth: { api: { getSession: mocks.session } } }));
vi.mock("@/lib/idlemmo-rate-limit", () => ({ getIdleMmoRateLimitSnapshot: mocks.snapshot }));
vi.mock("@/lib/services/auth-users.service", () => ({ getUserIdlemmoToken: mocks.token }));
import { GET } from "@/app/api/idlemmo/status/route";

beforeEach(() => {
  vi.resetAllMocks();
  mocks.token.mockResolvedValue(null);
});

it("requires a session and a configured token before reading an object", async () => {
  mocks.session.mockResolvedValue(null);
  expect((await GET(new Request("https://test/api/idlemmo/status"))).status).toBe(401);
  mocks.session.mockResolvedValue({ user: { id: "user-1" } });
  expect((await GET(new Request("https://test/api/idlemmo/status"))).status).toBe(400);
  expect(mocks.token).toHaveBeenCalledWith("user-1");
  expect(mocks.snapshot).not.toHaveBeenCalled();
});

it("uses only the server-stored key and does not cache or expose it", async () => {
  mocks.session.mockResolvedValue({ user: { id: "user-1" } });
  mocks.token.mockResolvedValue("secret");
  mocks.snapshot.mockResolvedValue({ remaining: 0, keyId: "fingerprint" });
  const response = await GET(new Request("https://test/api/idlemmo/status?token=another-key"));
  expect(mocks.token).toHaveBeenCalledWith("user-1");
  expect(mocks.snapshot).toHaveBeenCalledWith("secret");
  expect(response.headers.get("cache-control")).toContain("no-store");
  expect(await response.text()).not.toContain("secret");
});

it("reports a failed coordinator read as unavailable", async () => {
  mocks.session.mockResolvedValue({ user: { id: "user-1" } });
  mocks.token.mockResolvedValue("secret");
  mocks.snapshot.mockRejectedValue(new Error("Internal failure"));
  expect((await GET(new Request("https://test/api/idlemmo/status"))).status).toBe(503);
});
