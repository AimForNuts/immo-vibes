import { beforeEach, expect, it, vi } from "vitest";

// SEC-M01 settings action regression: a blank token submission keeps the stored
// token, and only the explicit Disconnect action clears token + character.
const mocks = vi.hoisted(() => ({
  getSession: vi.fn(),
  checkAuthToken: vi.fn(),
  updateIdleMMOSettings: vi.fn(),
  updateCurrentUserName: vi.fn(),
  redirect: vi.fn(),
}));

vi.mock("next/headers", () => ({ headers: vi.fn(async () => new Headers()) }));
vi.mock("next/navigation", () => ({ redirect: mocks.redirect }));
vi.mock("@/lib/auth", () => ({ auth: { api: { getSession: mocks.getSession } } }));
vi.mock("@/lib/idlemmo", () => ({ checkAuthToken: mocks.checkAuthToken }));
vi.mock("@/lib/services/auth-users.service", () => ({
  updateCurrentUserName: mocks.updateCurrentUserName,
  updateIdleMMOSettings: mocks.updateIdleMMOSettings,
}));

import { disconnectIdleMMOSettings, saveIdleMMOSettings } from "@/app/actions/account";

beforeEach(() => {
  vi.resetAllMocks();
  mocks.getSession.mockResolvedValue({ user: { id: "user-1" } });
  mocks.redirect.mockImplementation((url: string) => {
    throw new Error(`NEXT_REDIRECT:${url}`);
  });
});

it("keeps the stored token when the settings form is submitted blank", async () => {
  const formData = new FormData();
  formData.set("token", "   ");

  await expect(saveIdleMMOSettings(formData)).rejects.toThrow(
    "NEXT_REDIRECT:/dashboard/settings",
  );
  expect(mocks.checkAuthToken).not.toHaveBeenCalled();
  expect(mocks.updateIdleMMOSettings).not.toHaveBeenCalled();
});

it("verifies and stores a newly submitted token", async () => {
  mocks.checkAuthToken.mockResolvedValue({
    authenticated: true,
    character: { hashed_id: "char-1" },
  });
  const formData = new FormData();
  formData.set("token", " new-token ");

  await expect(saveIdleMMOSettings(formData)).rejects.toThrow(
    "NEXT_REDIRECT:/dashboard/settings",
  );
  expect(mocks.checkAuthToken).toHaveBeenCalledWith("new-token");
  expect(mocks.updateIdleMMOSettings).toHaveBeenCalledWith({
    userId: "user-1",
    token: "new-token",
    characterId: "char-1",
  });
});

it("clears token and character ID only through the explicit disconnect action", async () => {
  await expect(disconnectIdleMMOSettings()).rejects.toThrow(
    "NEXT_REDIRECT:/dashboard/settings",
  );
  expect(mocks.checkAuthToken).not.toHaveBeenCalled();
  expect(mocks.updateIdleMMOSettings).toHaveBeenCalledWith({
    userId: "user-1",
    token: null,
    characterId: null,
  });
});
