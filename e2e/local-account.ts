import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { createIsolatedWranglerEnvironment } from "./wrangler-environment";

// Seed only credential rows on the migrated schema. Registration is a separate
// known gap (admin plugin expects user.banned); do not patch the schema here.
export async function seedLocalUser(baseURL?: string) {
  if (baseURL !== "http://127.0.0.1:3217") throw new Error("Local regression server required");
  const username = `test${randomUUID().slice(0, 8)}`;
  const password = randomUUID();
  const { hashPassword } = await import("better-auth/crypto");
  const hash = await hashPassword(password);
  const id = randomUUID();
  const now = new Date().toISOString();
  const sql = `
    INSERT INTO "user" (id, name, username, display_username, email, created_at, updated_at)
    VALUES ('${id}', '${username}', '${username}', '${username}', '${username}@immo.local', '${now}', '${now}');
    INSERT INTO account (id, account_id, provider_id, user_id, password, created_at, updated_at)
    VALUES ('${randomUUID()}', '${id}', 'credential', '${id}', '${hash}', '${now}', '${now}');`;
  execFileSync(process.execPath, ["node_modules/wrangler/bin/wrangler.js", "d1", "execute",
    "immo-web-suite-sync", "--local", "--command", sql], {
      stdio: "ignore",
      env: { ...process.env, ...createIsolatedWranglerEnvironment() },
    });
  return { username, password };
}
