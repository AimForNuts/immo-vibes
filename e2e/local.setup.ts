import { test, expect } from "@playwright/test";
import { seedLocalUser } from "./local-account";

test("sign in through the UI with a local D1 fixture", async ({ page, baseURL }) => {
  const { username, password } = await seedLocalUser(baseURL);
  await page.context().addCookies([{ name: "locale", value: "en", url: baseURL! }]);
  await page.goto("/login");
  await page.locator("#username").fill(username);
  await page.locator("#password").fill(password);
  await page.locator('button[type="submit"]').click();
  await expect(page).toHaveURL(/\/dashboard$/, { timeout: 45_000 });
  await page.context().storageState({ path: "playwright/.auth/local.json" });
});
