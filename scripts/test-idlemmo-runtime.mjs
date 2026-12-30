import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);
const { build } = require("esbuild");
const workerd = require("workerd").default;
const baseline = process.argv.includes("--baseline");
const config = JSON.parse(await readFile(join(root, "wrangler.jsonc"), "utf8"));
const fixture = join(root, "tests/runtime/idlemmo-sync-support.ts");
const directory = await mkdtemp(join(tmpdir(), "immo-sync-runtime-"));
let processHandle;
let runtimeOutput = "";
try {
  const server = createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const port = server.address().port;
  await new Promise((resolve) => server.close(resolve));
  const aliases = Object.fromEntries([
    "@/lib/auth", "@/lib/services/auth-users.service", "@/lib/services/items.service", "@/lib/services/admin/sync-logs.service",
    "@/lib/services/sync-r2-snapshots.service", "@opennextjs/cloudflare", "next/server",
  ].map((name) => [name, fixture]));
  await build({
    absWorkingDir: root, entryPoints: ["tests/runtime/idlemmo-sync.worker.ts"], outfile: join(directory, "main.mjs"),
    bundle: true, format: "esm", platform: "browser", alias: aliases,
    plugins: baseline ? [{ name: "reproduce-deployed-regression", setup(build) {
      build.onLoad({ filter: /idlemmo-request-coordinator\.ts$/ }, async ({ path }) => ({
        contents: (await readFile(path, "utf8")).replace('redirect: "manual"', 'redirect: "error"'), loader: "ts",
      }));
    } }] : [],
  });
  await build({ absWorkingDir: root, entryPoints: ["tests/runtime/idlemmo-origin.worker.ts"], outfile: join(directory, "origin.mjs"), bundle: true, format: "esm", platform: "browser" });
  await writeFile(join(directory, "config.capnp"), `using Workerd = import "/workerd/workerd.capnp";
const config :Workerd.Config = (
  services = [
    (name = "main", worker = (
      modules = [(name = "main.mjs", esModule = embed "main.mjs")],
      compatibilityDate = "${config.compatibility_date}",
      globalOutbound = "origin",
      durableObjectNamespaces = [(className = "IdleMmoRequestCoordinator", uniqueKey = "isolated-runtime-test", enableSql = true)],
      durableObjectStorage = (inMemory = void),
      bindings = [
        (name = "IDLEMMO_REQUESTS", durableObjectNamespace = "IdleMmoRequestCoordinator"),
        (name = "UPSTREAM_OBSERVER", service = "origin")
      ]
    )),
    (name = "origin", worker = (
      modules = [(name = "origin.mjs", esModule = embed "origin.mjs")],
      compatibilityDate = "${config.compatibility_date}"
    ))
  ],
  sockets = [
    (name = "http", address = "127.0.0.1:${port}", http = (), service = "main")
  ]
);`);
  processHandle = spawn(workerd, ["serve", "config.capnp"], { cwd: directory, stdio: ["ignore", "pipe", "pipe"] });
  processHandle.stdout.on("data", (data) => { runtimeOutput += data.toString(); });
  processHandle.stderr.on("data", (data) => { runtimeOutput += data.toString(); });
  const base = `http://127.0.0.1:${port}`;
  const started = Date.now();
  for (;;) {
    if (processHandle.exitCode !== null) throw new Error(`workerd stopped: ${runtimeOutput}`);
    try { if ((await fetch(`${base}/health`, { signal: AbortSignal.timeout(1000) })).ok) break; } catch {}
    if (Date.now() - started > 15000) throw new Error(`workerd did not start: ${runtimeOutput}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  const sync = (type, key = "runtime-key") => fetch(`${base}/api/admin/sync-items?type=${type}&page=1`, {
    method: "POST", headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(15000),
  });
  const response = await sync("CAKE");
  const body = await response.json();
  assert.equal(response.status, 200, `Catalog sync must succeed in workerd: ${JSON.stringify(body)}\n${runtimeOutput}`);
  assert.equal(body.synced, 1);
  const saved = await (await fetch(`${base}/saved`)).json();
  assert.equal(saved.items[0].hashedId, "runtime-cake");
  assert.equal(saved.logs.at(-1).status, "success");
  const counts = async () => (await fetch(`${base}/origin-calls`)).json();
  const concurrent = await Promise.all([sync("CAKE"), sync("CAKE")]);
  assert.deepEqual(concurrent.map((r) => r.status), [200, 200]);
  assert.equal((await counts()).maxActive, 1, "Same-key calls must not overlap upstream in the Worker runtime");
  const beforeRedirect = (await counts()).calls;
  const redirect = await sync("CHEST", "redirect-key");
  assert.equal(redirect.status, 502, "Redirects must be rejected without following credentials");
  assert.equal((await counts()).calls, beforeRedirect + 1, "A redirect destination must never be contacted");
  const limited = await sync("BOW", "quota-key");
  assert.equal(limited.status, 429);
  const limitedBody = await limited.json();
  assert.ok(limitedBody.retryAfterMs >= 59000);
  const beforeShared = (await counts()).calls;
  const shared = await sync("CAKE", "quota-key");
  assert.equal(shared.status, 429, "Other syncs using the same key must respect the shared cooldown");
  assert.equal((await counts()).calls, beforeShared, "Deferred calls must not reach upstream");
  assert.equal((await sync("CAKE", "independent-key")).status, 200);

  // ── Recipe sync: real route + coordinator + upstream fixture ──────────────
  const recipeSync = (key = "runtime-key") => fetch(`${base}/api/admin/sync-recipes?page=1&pageSize=80`, {
    method: "POST", headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(15000),
  });
  const seedRecipe = (ids) => fetch(`${base}/seed-recipe?ids=${encodeURIComponent(ids)}`);

  // Success path: two recipe items resolve to a shared result and persist.
  await seedRecipe("recipe-a,recipe-b");
  const recipeOk = await recipeSync();
  const recipeOkBody = await recipeOk.json();
  assert.equal(recipeOk.status, 200, `Recipe sync must succeed in workerd: ${JSON.stringify(recipeOkBody)}\n${runtimeOutput}`);
  assert.equal(recipeOkBody.outcome, "success");
  assert.equal(recipeOkBody.populated, 2);
  assert.equal(recipeOkBody.attempted, 2);
  assert.equal(recipeOkBody.noOp, false);
  const savedAfterRecipe = await (await fetch(`${base}/saved`)).json();
  assert.equal(savedAfterRecipe.recipeResults.find((r) => r.hashedId === "recipe-a").recipeResultHashedId, "runtime-result");

  // Shared-admission 429 → deferred with a real coordinator cooldown.
  await seedRecipe("recipe-quota-a,recipe-quota-b");
  const recipeDeferred = await recipeSync("recipe-quota-key");
  assert.equal(recipeDeferred.status, 429, "Recipe sync must surface the shared 429");
  const recipeDeferredBody = await recipeDeferred.json();
  assert.equal(recipeDeferredBody.outcome, "deferred");
  assert.equal(recipeDeferredBody.reason, "shared_admission");
  assert.equal(recipeDeferredBody.deferred, true);
  assert.ok(recipeDeferredBody.retryAfterMs >= 59000);
  assert.equal(recipeDeferredBody.populated, 0, "Interruption must occur before any successful write");
  assert.equal(recipeDeferredBody.noOp, false, "Control outcomes must never report noOp=true");

  // Upstream 504 → incomplete without a retry window.
  await seedRecipe("recipe-timeout-a");
  const recipeIncomplete = await recipeSync("timeout-key");
  assert.equal(recipeIncomplete.status, 429, "Incomplete batches keep the HTTP 429 compatibility contract");
  const recipeIncompleteBody = await recipeIncomplete.json();
  assert.equal(recipeIncompleteBody.outcome, "incomplete");
  assert.equal(recipeIncompleteBody.reason, "upstream_timeout");
  assert.equal(recipeIncompleteBody.deferred, false);
  assert.equal(recipeIncompleteBody.retryAfterMs, null);
  assert.equal(recipeIncompleteBody.noOp, false);

  // NOTE: Real caller cancellation (AbortController on the outer HTTP fetch)
  // during an in-flight recipe inspect is NOT exercised here. In the local
  // `workerd serve` harness, aborting the client fetch does not abort the
  // incoming Request.signal (verified with an abort listener: the signal never
  // fires), so the coordinator never observes a cancellation and the sync
  // completes normally. The caller-abort/batch-deadline/coordinator-499
  // classification is covered deterministically in
  // tests/unit/idlemmo/sync-admission.test.ts instead.

  console.log("Worker runtime sync passed: HTTP route -> API client -> durable coordinator -> upstream -> saved item and success log; redirect rejection, shared quota, independent keys, and recipe interruption classification (deferred/incomplete) passed.");
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  if (processHandle && processHandle.exitCode === null) {
    const exited = once(processHandle, "exit");
    processHandle.kill();
    await exited;
  }
  // Only remove the isolated directory created by this invocation.
  const taskDirectory = resolve(directory);
  assert.ok(taskDirectory.startsWith(resolve(tmpdir()) + sep) && relative(tmpdir(), taskDirectory).startsWith("immo-sync-runtime-"));
  await rm(taskDirectory, { recursive: true, force: true });
}
