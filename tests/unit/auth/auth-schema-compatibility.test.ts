import { createRequire } from "node:module";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

/**
 * Regression coverage for better-auth's physical schema requirements.
 *
 * `@types/node` pinned for this project predates `node:sqlite` typings, so the
 * built-in module is loaded through `createRequire` with local interfaces.
 */
type SqlValue = string | number | bigint | null | Uint8Array;
type SqlRow = Record<string, unknown>;

interface SqliteStatement {
  all(...params: SqlValue[]): SqlRow[];
  get(...params: SqlValue[]): SqlRow | undefined;
  run(...params: SqlValue[]): { changes: number | bigint; lastInsertRowid: number | bigint };
}

interface SqliteDatabase {
  exec(sql: string): void;
  prepare(sql: string): SqliteStatement;
  close(): void;
}

type SqliteDatabaseConstructor = new (location: string) => SqliteDatabase;

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as {
  DatabaseSync: SqliteDatabaseConstructor;
};

const BASE_URL = "http://127.0.0.1:3217";
const MIGRATIONS_DIR = fileURLToPath(new URL("../../../d1/migrations/", import.meta.url));
const ALL_MIGRATION_FILES = readdirSync(MIGRATIONS_DIR)
  .filter((name) => name.endsWith(".sql"))
  .sort();
const PRE_ADMIN_PLUGIN_MIGRATIONS = ALL_MIGRATION_FILES.filter((name) => name < "0014_");

// The real `lib/auth.ts` is imported per test after `vi.resetModules()` because
// it caches its better-auth instance at module scope.
const d1Holder = vi.hoisted(() => ({ current: null as unknown }));

vi.mock("@/lib/db/d1", () => ({
  getD1: () => d1Holder.current,
}));

function normalizeParam(value: unknown): SqlValue {
  if (value === undefined || value === null) return null;
  if (typeof value === "boolean") return value ? 1 : 0;
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "string" || typeof value === "number" || typeof value === "bigint") return value;
  if (value instanceof Uint8Array) return value;
  throw new TypeError(`Unsupported D1 parameter: ${Object.prototype.toString.call(value)}`);
}

function plainRow(row: SqlRow): SqlRow {
  return { ...row };
}

/**
 * Minimal D1-compatible wrapper over `node:sqlite`. better-auth selects its D1
 * dialect when the binding exposes `prepare`, `batch` and `exec`; the dialect
 * reads `{ results, meta: { changes, last_row_id } }` from `all()` and runs
 * `pragma_table_info(?)` through `batch()`.
 */
class D1Statement {
  constructor(
    private readonly db: SqliteDatabase,
    private readonly sql: string,
    private readonly params: unknown[] = [],
  ) {}

  bind(...values: unknown[]): D1Statement {
    return new D1Statement(this.db, this.sql, values);
  }

  async all<T = unknown>(): Promise<{ results: T[]; meta: { changes: number; last_row_id: number } }> {
    const rows = this.db.prepare(this.sql).all(...this.params.map(normalizeParam)).map(plainRow);
    return { results: rows as unknown as T[], meta: this.meta() };
  }

  async first<T = unknown>(): Promise<T | null> {
    const row = this.db.prepare(this.sql).get(...this.params.map(normalizeParam));
    return (row ? plainRow(row) : null) as T | null;
  }

  async run(): Promise<{ meta: { changes: number; last_row_id: number } }> {
    const result = this.db.prepare(this.sql).run(...this.params.map(normalizeParam));
    return {
      meta: {
        changes: Number(result.changes),
        last_row_id: Number(result.lastInsertRowid),
      },
    };
  }

  private meta(): { changes: number; last_row_id: number } {
    const row = this.db
      .prepare("SELECT changes() AS changes, last_insert_rowid() AS last_row_id")
      .get() as { changes: number | bigint; last_row_id: number | bigint | null };
    return { changes: Number(row.changes), last_row_id: Number(row.last_row_id ?? 0) };
  }
}

class D1Database {
  // Avoid a `db` property: better-auth treats bindings that expose `db` as
  // pre-built Kysely instances (`"db" in database`), which would bypass the D1 dialect.
  constructor(private readonly sqlite: SqliteDatabase) {}

  prepare(sql: string): D1Statement {
    return new D1Statement(this.sqlite, sql);
  }

  async batch(statements: D1Statement[]): Promise<unknown[]> {
    const results: unknown[] = [];
    for (const statement of statements) {
      results.push(await statement.all());
    }
    return results;
  }

  async exec(sql: string): Promise<{ count: number; duration: number }> {
    this.sqlite.exec(sql);
    return { count: 0, duration: 0 };
  }
}

function createSqlite(): SqliteDatabase {
  return new DatabaseSync(":memory:");
}

function applyMigrations(db: SqliteDatabase, files: string[] = ALL_MIGRATION_FILES): void {
  for (const file of files) {
    db.exec(readFileSync(path.join(MIGRATIONS_DIR, file), "utf8"));
  }
}

function tableColumns(db: SqliteDatabase, table: string): Set<string> {
  const rows = db.prepare("SELECT name FROM pragma_table_info(?)").all(table);
  return new Set(rows.map((row) => String(row.name)));
}

function rowFor(db: SqliteDatabase, sql: string, ...params: SqlValue[]): SqlRow | undefined {
  return db.prepare(sql).get(...params);
}

async function loadAuth() {
  vi.resetModules();
  const { auth } = await import("@/lib/auth");
  return auth;
}

function cookiesFrom(response: Response): string {
  const headers = response.headers as Headers & { getSetCookie?: () => string[] };
  const cookies = headers.getSetCookie?.() ?? [];
  return cookies.map((cookie) => cookie.split(";")[0]).join("; ");
}

let previousSecret: string | undefined;
let previousBaseUrl: string | undefined;

beforeAll(() => {
  previousSecret = process.env.BETTER_AUTH_SECRET;
  previousBaseUrl = process.env.BETTER_AUTH_URL;
  process.env.BETTER_AUTH_SECRET = "local-schema-compatibility-test-secret-32chars";
  process.env.BETTER_AUTH_URL = BASE_URL;
});

afterAll(() => {
  if (previousSecret === undefined) delete process.env.BETTER_AUTH_SECRET;
  else process.env.BETTER_AUTH_SECRET = previousSecret;
  if (previousBaseUrl === undefined) delete process.env.BETTER_AUTH_URL;
  else process.env.BETTER_AUTH_URL = previousBaseUrl;
});

afterEach(() => {
  d1Holder.current = null;
  vi.resetModules();
});

describe("better-auth physical schema compatibility", () => {
  it("provides every physical column required by the real auth config after all migrations", async () => {
    const db = createSqlite();
    applyMigrations(db);
    d1Holder.current = new D1Database(db);

    const auth = await loadAuth();
    const ctx = await auth.$context;

    const missing: string[] = [];
    const required: string[] = [];
    for (const [key, model] of Object.entries(ctx.tables)) {
      const table = model.modelName ?? key;
      const columns = tableColumns(db, table);
      for (const [fieldKey, field] of Object.entries(model.fields)) {
        const column = field.fieldName ?? fieldKey;
        required.push(`${table}.${column}`);
        if (!columns.has(column)) missing.push(`${table}.${column}`);
      }
    }

    expect(required).toEqual(
      expect.arrayContaining([
        "user.banned",
        "user.banReason",
        "user.banExpires",
        "session.impersonatedBy",
      ]),
    );
    expect(missing).toEqual([]);
  });

  it("registers, signs in, resolves a session and signs out on a freshly migrated schema", async () => {
    const db = createSqlite();
    applyMigrations(db);
    d1Holder.current = new D1Database(db);

    const auth = await loadAuth();
    const email = "fresh.registration@example.test";
    const password = "CorrectHorseBattery1!";

    const signUp = await auth.handler(
      new Request(`${BASE_URL}/api/auth/sign-up/email`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: BASE_URL },
        body: JSON.stringify({
          email,
          password,
          name: "Fresh Registration",
          username: "freshregistration",
        }),
      }),
    );
    expect(signUp.status).toBe(200);

    const user = rowFor(
      db,
      'SELECT id, role, banned, banReason, banExpires, email_verified FROM "user" WHERE email = ?',
      email,
    );
    expect(user).toBeDefined();
    expect(user?.role).toBe("user");
    expect(user?.banned).toBe(0);
    expect(user?.banReason).toBeNull();
    expect(user?.banExpires).toBeNull();
    expect(user?.email_verified).toBe(0);

    const account = rowFor(db, "SELECT provider_id, password FROM account WHERE user_id = ?", String(user?.id));
    expect(account?.provider_id).toBe("credential");
    expect(typeof account?.password).toBe("string");

    const signUpCookie = cookiesFrom(signUp);
    expect(signUpCookie).toContain("better-auth.session_token=");

    const signUpSession = await auth.handler(
      new Request(`${BASE_URL}/api/auth/get-session`, { headers: { cookie: signUpCookie } }),
    );
    expect(signUpSession.status).toBe(200);
    const signUpSessionBody = await signUpSession.json();
    expect(signUpSessionBody?.user?.email).toBe(email);

    const storedSession = rowFor(db, "SELECT token, impersonatedBy, user_id FROM session WHERE user_id = ?", String(user?.id));
    expect(storedSession?.impersonatedBy).toBeNull();
    expect(storedSession?.user_id).toBe(user?.id);

    const signOut = await auth.handler(
      new Request(`${BASE_URL}/api/auth/sign-out`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: BASE_URL, cookie: signUpCookie },
        body: "{}",
      }),
    );
    expect(signOut.status).toBe(200);

    const afterSignOut = await auth.handler(
      new Request(`${BASE_URL}/api/auth/get-session`, { headers: { cookie: signUpCookie } }),
    );
    expect(afterSignOut.status).toBe(200);
    const afterSignOutBody = await afterSignOut.json();
    expect(afterSignOutBody == null || afterSignOutBody.user == null).toBe(true);

    const signIn = await auth.handler(
      new Request(`${BASE_URL}/api/auth/sign-in/email`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: BASE_URL },
        body: JSON.stringify({ email, password }),
      }),
    );
    expect(signIn.status).toBe(200);

    const signInCookie = cookiesFrom(signIn);
    const signedInSession = await auth.handler(
      new Request(`${BASE_URL}/api/auth/get-session`, { headers: { cookie: signInCookie } }),
    );
    expect(signedInSession.status).toBe(200);
    const signedInSessionBody = await signedInSession.json();
    expect(signedInSessionBody?.user?.email).toBe(email);
    expect(signedInSessionBody?.session?.impersonatedBy ?? null).toBeNull();
  });

  it("upgrades a pre-0014 schema without losing users, roles or sessions", async () => {
    const db = createSqlite();
    applyMigrations(db, PRE_ADMIN_PLUGIN_MIGRATIONS);

    const createdAt = "2026-01-01T00:00:00.000Z";
    const expiresAt = "2099-01-01T00:00:00.000Z";
    db.exec(`
      INSERT INTO "user" (id, name, email, email_verified, username, display_username, created_at, updated_at)
      VALUES ('legacy-user', 'Legacy User', 'legacy@example.test', 1, 'legacy', 'Legacy', '${createdAt}', '${createdAt}');
      INSERT INTO "user" (id, name, email, email_verified, username, display_username, role, created_at, updated_at)
      VALUES ('legacy-admin', 'Legacy Admin', 'legacy.admin@example.test', 1, 'legacyadmin', 'Legacy Admin', 'admin', '${createdAt}', '${createdAt}');
      INSERT INTO session (id, expires_at, token, created_at, updated_at, user_id)
      VALUES ('legacy-session', '${expiresAt}', 'legacy-session-token', '${createdAt}', '${createdAt}', 'legacy-user');
    `);

    // Sanity: the pre-0014 schema really lacks the admin-plugin columns.
    expect(tableColumns(db, "user").has("banned")).toBe(false);
    expect(tableColumns(db, "session").has("impersonatedBy")).toBe(false);

    applyMigrations(db, ALL_MIGRATION_FILES.filter((file) => file >= "0014_"));

    const legacyUser = rowFor(
      db,
      'SELECT role, banned, banReason, banExpires FROM "user" WHERE id = ?',
      "legacy-user",
    );
    expect(legacyUser?.role).toBe("user");
    expect(legacyUser?.banned).toBe(0);
    expect(legacyUser?.banReason).toBeNull();
    expect(legacyUser?.banExpires).toBeNull();

    const legacyAdmin = rowFor(db, 'SELECT role, banned FROM "user" WHERE id = ?', "legacy-admin");
    expect(legacyAdmin?.role).toBe("admin");
    expect(legacyAdmin?.banned).toBe(0);

    const legacySession = rowFor(
      db,
      "SELECT token, impersonatedBy, user_id FROM session WHERE id = ?",
      "legacy-session",
    );
    expect(legacySession?.token).toBe("legacy-session-token");
    expect(legacySession?.impersonatedBy).toBeNull();
    expect(legacySession?.user_id).toBe("legacy-user");

    d1Holder.current = new D1Database(db);
    const auth = await loadAuth();
    const ctx = await auth.$context;
    const resolved = await ctx.internalAdapter.findSession("legacy-session-token");
    expect(resolved).not.toBeNull();
    expect(resolved?.user.id).toBe("legacy-user");
    expect(resolved?.user.email).toBe("legacy@example.test");
    expect(resolved?.user.role).toBe("user");
    expect(resolved?.session.userId).toBe("legacy-user");
  });

  it("never serializes the stored IdleMMO token or character ID into session responses (SEC-M01)", async () => {
    const db = createSqlite();
    applyMigrations(db);
    d1Holder.current = new D1Database(db);

    const auth = await loadAuth();
    const email = "token.exposure@example.test";
    const password = "CorrectHorseBattery1!";
    const signUp = await auth.handler(
      new Request(`${BASE_URL}/api/auth/sign-up/email`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: BASE_URL },
        body: JSON.stringify({
          email,
          password,
          name: "Token Exposure",
          username: "tokenexposure",
        }),
      }),
    );
    expect(signUp.status).toBe(200);
    const cookie = cookiesFrom(signUp);
    const user = rowFor(db, 'SELECT id FROM "user" WHERE email = ?', email);
    const userId = String(user?.id);

    const storedToken = "idlemmo-secret-token-value";
    const storedCharacterId = "stored-character-hash";
    db.prepare('UPDATE "user" SET idlemmo_token = ?, idlemmo_character_id = ? WHERE id = ?').run(
      storedToken,
      storedCharacterId,
      userId,
    );

    const sessionResponse = await auth.handler(
      new Request(`${BASE_URL}/api/auth/get-session`, { headers: { cookie } }),
    );
    expect(sessionResponse.status).toBe(200);
    const rawBody = await sessionResponse.text();
    expect(rawBody).toContain(email);
    expect(rawBody).not.toContain(storedToken);
    expect(rawBody).not.toContain(storedCharacterId);
    const sessionBody = JSON.parse(rawBody) as { user?: Record<string, unknown> };
    expect(sessionBody.user).toBeDefined();
    expect(sessionBody.user).not.toHaveProperty("idlemmoToken");
    expect(sessionBody.user).not.toHaveProperty("idlemmoCharacterId");

    const serverSession = await auth.api.getSession({ headers: new Headers({ cookie }) });
    expect(serverSession?.user.id).toBe(userId);
    expect(serverSession?.user).not.toHaveProperty("idlemmoToken");
    expect(serverSession?.user).not.toHaveProperty("idlemmoCharacterId");

    // Server-side consumers still read the persisted values through the service.
    const authUsers = await import("@/lib/services/auth-users.service");
    expect(await authUsers.getUserIdlemmoToken(userId)).toBe(storedToken);
    expect(await authUsers.getUserIdlemmoCharacterId(userId)).toBe(storedCharacterId);
  });
});
