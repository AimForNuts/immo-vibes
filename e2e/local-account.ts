import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { createIsolatedWranglerEnvironment } from "./wrangler-environment";

// Seed credential rows directly on the migrated schema for deterministic
// permissions/character fixtures. Registration works after migration 0014 adds
// the better-auth admin-plugin columns; do not patch the schema here.
export async function seedLocalUser(baseURL?: string, options: { primaryCharacter?: boolean } = {}) {
  if (baseURL !== "http://127.0.0.1:3217") throw new Error("Local regression server required");
  const username = `test${randomUUID().slice(0, 8)}`;
  const password = randomUUID();
  const { hashPassword } = await import("better-auth/crypto");
  const hash = await hashPassword(password);
  const id = randomUUID();
  const now = new Date().toISOString();
  const primaryCharacterSql = options.primaryCharacter ? `
    UPDATE "user" SET idlemmo_token = 'local-fixture-token', idlemmo_character_id = '12345' WHERE id = '${id}';
    INSERT INTO characters (
      user_id, hashed_id, idlemmo_id, name, class, total_level, current_status, is_primary, cached_at
    ) VALUES ('${id}', 'fixture-character', 12345, 'Fixture Hero', 'WARRIOR', 100, 'ONLINE', 1, '${now}');` : "";
  const sql = `
    INSERT INTO "user" (id, name, username, display_username, email, created_at, updated_at)
    VALUES ('${id}', '${username}', '${username}', '${username}', '${username}@immo.local', '${now}', '${now}');
    INSERT INTO account (id, account_id, provider_id, user_id, password, created_at, updated_at)
    VALUES ('${randomUUID()}', '${id}', 'credential', '${id}', '${hash}', '${now}', '${now}');
    ${primaryCharacterSql}`;
  execFileSync(process.execPath, ["node_modules/wrangler/bin/wrangler.js", "d1", "execute",
    "immo-web-suite-sync", "--local", "--command", sql], {
      stdio: "ignore",
      env: { ...process.env, ...createIsolatedWranglerEnvironment() },
    });
  return { username, password };
}
