import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** Child-only Wrangler auth isolation; never mutate Playwright's own environment. */
export function createIsolatedWranglerEnvironment(): Record<string, string> {
  const home = mkdtempSync(join(tmpdir(), "immo-vibes-wrangler-home-"));
  return {
    HOME: home,
    USERPROFILE: home,
    APPDATA: join(home, "AppData", "Roaming"),
    LOCALAPPDATA: join(home, "AppData", "Local"),
    XDG_CONFIG_HOME: join(home, ".config"),
    XDG_CACHE_HOME: join(home, ".cache"),
    CLOUDFLARE_AUTH_USE_KEYRING: "false",
  };
}
