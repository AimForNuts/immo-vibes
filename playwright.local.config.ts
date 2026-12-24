import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { defineConfig, devices } from "@playwright/test";
import { createIsolatedWranglerEnvironment } from "./e2e/wrangler-environment";

// Use a disposable checkout, not a developer's personal auth state or D1.
if ([".env.local", ".env", ".dev.vars"].some(file => existsSync(file))) {
  throw new Error("Run regression tests in a disposable checkout without local secrets.");
}
const remoteEnvironment = Object.keys(process.env).filter(name =>
  /^(?:CLOUDFLARE_|CF_|WRANGLER_|E2E_)/.test(name) || name === "BASE_URL"
).filter(name => process.env[name]);
if (remoteEnvironment.length) {
  throw new Error(`Unset remote/E2E environment before local regression: ${remoteEnvironment.join(", ")}`);
}
// Isolate only child Wrangler processes, not Playwright's browser cache/home.
const isolatedWranglerEnvironment = createIsolatedWranglerEnvironment();

const origin = "http://127.0.0.1:3217";
export default defineConfig({
  testDir: "./e2e",
  timeout: 90_000,
  expect: { timeout: 15_000 },
  workers: 1,
  forbidOnly: true,
  reporter: process.env.CI ? "github" : "list",
  use: { ...devices["Desktop Chrome"], baseURL: origin, trace: "off" },
  webServer: {
    command: "npx wrangler d1 migrations apply immo-web-suite-sync --local && npm run dev -- --hostname 127.0.0.1 --port 3217",
    url: `${origin}/login`,
    reuseExistingServer: false,
    timeout: 150_000,
    env: {
      BETTER_AUTH_URL: origin,
      BETTER_AUTH_SECRET: randomUUID(),
      NEXT_PUBLIC_APP_URL: origin,
      NEXT_TELEMETRY_DISABLED: "1",
      ...isolatedWranglerEnvironment,
    },
  },
  projects: [
    { name: "seed", testMatch: "**/local.setup.ts" },
    {
      name: "local",
      dependencies: ["seed"],
      testMatch: "**/*.spec.ts",
      use: { storageState: "playwright/.auth/local.json" },
    },
  ],
});
