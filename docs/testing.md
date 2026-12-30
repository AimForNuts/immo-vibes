# Functional and regression testing

## Scope and invariants

Tests protect current behavior; they do not redefine game rules, API contracts,
visual behavior or database semantics. Characterization tests can document a
known defect: the test name must state the behavior and the backlog must link the
separately approved correction. Do not change production code just to make a new
test easier to write.

The standard verification commands are:

```bash
npm ci
npm run lint
npx tsc --noEmit
npm test
npm run test:runtime
npm run build
```

Use Node.js 22, matching CI. A local build needs non-production auth settings:
generate a random secret of at least 32 characters and use loopback auth/app URLs;
PR CI supplies build-only placeholders. Do not use a broad coverage percentage as a substitute
for scenario coverage. Unit tests mock external boundaries. The native Worker test
uses workerd and the deployed compatibility date. Integration and browser tests
use local D1 and synthetic accounts. No normal regression command requires live
IdleMMO, production D1/R2 or production credentials.

## Isolated local integration and functional tests

Run these commands only in a disposable checkout or worktree without `.env`,
`.env.local` or `.dev.vars`. On Windows, use a short checkout path: deeply nested
worktrees can make Wrangler's local D1 database/WAL paths exceed legacy path
limits before the server starts. Ubuntu CI is not subject to that Windows limit.

```bash
npm ci
npx playwright install chromium
npm run test:regression
```

`playwright.local.config.ts` deliberately refuses checkouts containing those
secret files. It also refuses inherited `CLOUDFLARE_*`, `CF_*`, `WRANGLER_*` and
production `BASE_URL`/`E2E_*` variables, including deprecated credential aliases;
use a clean shell. Wrangler 4.123.0 does not support `WRANGLER_CONFIG_DIR` and
prefers legacy `~/.wrangler`, so the migration/server and seed child processes
receive a disposable home plus isolated XDG/AppData paths and disabled keyring
reuse. These variables are not applied to Playwright itself or its browser cache.
The configuration applies tracked migrations to **local** D1, starts the checkout
with `next dev` on `127.0.0.1:3217`, and generates a temporary auth secret. Do not
point this configuration at another hostname or port. The local specs assert that
exact origin before creating or deleting fixture records.

The seed signs in through the actual login UI. `e2e/local-account.ts` inserts
credential rows using better-auth's password hashing into the migrated local
schema; passwords are random and no persistent credentials are committed. This
is a test fixture for deterministic permissions/character scenarios, not a
registration workaround: fresh sign-up works after append-only migration
`0014_auth_admin_plugin_columns.sql` adds the admin-plugin columns better-auth
expects (`user.banned`, `user.banReason`, `user.banExpires`,
`session.impersonatedBy`; see Issue #200).

`e2e/ownership.spec.ts` exercises actual API handlers and local D1: anonymous and
regular-user authorization, invalid investment input, creation/listing/history,
cross-user read and delete isolation, and owner deletion. Market browser tests
use HTTP fixtures for deterministic UI behavior; they do not claim live API or
market synchronization coverage. Both authentication setups use an English locale
cookie without changing saved account preferences. Smoke tests require an HTTP 200, the requested
path, a visible main element and the route's expected heading. Dashboard accepts
both `Overview` and `Welcome back, {name}`; a dedicated regression seeds a fresh
cached primary character to cover the latter without an upstream request.

`npm run test:runtime` complements these tests with a real Durable Object and
native workerd transport. `next dev` can use local D1/R2 bindings, but Wrangler
warns that internal Durable Objects are unavailable through its development
proxy. Use `npm run preview` for Worker preview and never bypass admission when
a binding is missing.

## CI boundaries

| Event | Checks | Target and side effects |
|---|---|---|
| Pull request | Lint, types, unit, workerd, build, `test:regression` | The PR checkout, local migrations and synthetic data only |
| Master push | The same quality/build gates, remote migrations, deploy, then smoke | Existing production deployment and operations |
| Post-deploy smoke | `npx playwright test` | Read-only production pages using the configured test account |

Production smoke must never be used as evidence that a PR build works. It runs
only after a successful deployment. Do not run synchronization jobs or mutate
business records in production smoke. Authentication state and sensitive traces
must not be uploaded; browser traces are disabled in both configurations.

## Functionality-to-test coverage map

**Legend:** ✅ meaningful automated scenarios; ◐ limited or indirect coverage;
— no dedicated scenario found. Presence in this map is not a claim that the
latest revision has been executed; see the baseline tracker for dated evidence.

| Functionality | Unit | Local integration / runtime | Browser | Remaining priority |
|---|:---:|:---:|:---:|---|
| Login and protected dashboard | — | ✅ `e2e/local.setup.ts` | ✅ login and primary-character heading | Expired sessions and password recovery |
| Registration and auth schema compatibility | ✅ `tests/unit/auth/auth-schema-compatibility.test.ts` | ◐ local D1 0014 apply and HTTP sign-up/sign-in/sign-out/session checks (manual) | — | Browser registration UI and password recovery |
| Role and cron authorization | — | ✅ `e2e/ownership.spec.ts` | ◐ login redirect | Full admin route matrix |
| Investments and ownership | — | ✅ `e2e/ownership.spec.ts` | ◐ smoke | UI add/remove and persisted reload |
| Characters and pets | — | — | ◐ smoke with no token | Refresh failures, pet sync/stats and permissions |
| Market browsing | — | — | ✅ `e2e/regression.spec.ts` | Empty/error states and keyboard interaction |
| Market tier pricing | ✅ `tests/unit/market/price-route.test.ts` | — | — | D1 integration and malformed tier inputs |
| Forge material totals | ✅ `tests/unit/forge-planner.test.ts` | — | — | End-to-end planner workflow |
| Gear calculations | ✅ `tests/unit/gear/gear-stats.test.ts` | — | ◐ smoke | Slot constraints, preset persistence and interactions |
| Combat scaling | ✅ `tests/unit/combat/scaling.test.ts` | — | — | Hook and missing-stat scenarios |
| Dungeon difficulty | ✅ `tests/unit/dungeons/difficulty.test.ts` | — | ✅ efficiency update/reset | Full readiness and equipment interaction |
| Guild proxy/activity | ✅ `tests/unit/idlemmo/guild-*.test.ts` | — | — | Browser behavior and account isolation |
| Settings and locale | — | — | ◐ smoke | Preference and locale persistence; translation parity |
| Recipe cron | ✅ `tests/unit/domain/recipe-sync-outcome.test.ts`, `tests/unit/cron/sync-recipes.test.ts` | ◐ native coordinator interruption fixtures | — | TD-01/02 contracts; durable local-D1 SQL regression is Issue #189 |
| Recipe sync admin route | ✅ `tests/unit/admin/sync-recipes.test.ts` | ◐ native coordinator interruption fixtures | ✅ `e2e/recipe-sync-outcomes.spec.ts` | Stable totalPages, page outcomes and continuation after business failure |
| Price cron | ✅ `tests/unit/cron/sync-prices.test.ts` | — | — | Local D1 outcome/recovery scenarios |
| Catalog synchronization | ✅ `tests/unit/idlemmo/catalog-sync.test.ts` | ✅ `npm run test:runtime` | — | Keep runtime regression with transport changes |
| Request coordination | ✅ `tests/unit/idlemmo/request-coordinator.test.ts` | ✅ native workerd | — | Preserve per-key quota and fail-closed behavior |
| Sync admission | ✅ `tests/unit/idlemmo/sync-admission.test.ts` | ✅ real deferral service plus native coordinator interruption coverage | — | Preserve non-recipe behavior; unexpected stale-running recovery is Issue #188 |
| D1 item service | ✅ `tests/unit/items-service.test.ts` | ◐ migrations exercised locally | ◐ market smoke | Representative catalog CRUD/query plans |
| R2 snapshots | ✅ `tests/unit/sync-r2-snapshots.test.ts`, `tests/unit/admin/api-inspector-r2-snapshots.test.ts` | — | — | Isolated R2 integration and retention behavior |
| Local development startup | — | ✅ `test:regression` | ✅ | Worker preview and R2 writes remain manual checks |

### TD-02 recipe outcome scenarios

ADR-0003 owns the business contract. Its focused coverage includes pure counter
classification; zero-attempt/no-op and empty stable windows; all-`NONE`, mixed
success/error and total failure; malformed successful inspect payloads and D1
persistence failures; correct HTTP/log/state outcomes; interruption before and
after partial writes; shared-admission 429, batch deadline, upstream 504, caller
abort and coordinator 499; and no requests after a control stop. Native workerd
coverage exercises real coordinator deferral and upstream 504 with isolated
upstream fixtures rather than live waiting or production quota. The local client
disconnect does not propagate to the incoming Worker signal, so caller abort,
coordinator 499 and batch deadline use deterministic unit coverage; a suitable
disconnect-capable runtime harness is tracked in Issue #191.

Manual admin coverage aggregates page outcomes, continues stable later pages after
business failures, retries only `deferred`, and keeps Cancel as a clearly labelled
local pagination stop. At 320px, the test brings the accessible local Stop into
view through normal scrolling (tolerating sub-pixel font-rendering rounding)
before asserting activation; pre-existing dashboard
shell overflow is tracked separately in Issue #203 rather than hidden or fixed by
a TD-02 layout change. Sync Status covers structured outcomes and historical rows
without `details.outcome`. Existing price/inspect/catalog tests remain required
to prove the shared admission change is recipe-only.

### Registration and auth schema compatibility

`tests/unit/auth/auth-schema-compatibility.test.ts` imports the real
`lib/auth.ts` config with only the D1 binding replaced by a `node:sqlite`
in-memory D1-compatible harness. It applies the tracked migrations in filename
order and compares every physical `user`/`session`/`account`/`verification`
column against the real better-auth context table metadata (`ctx.tables`), so a
future plugin or config change that adds a column fails until a migration
provides it. Two behavioral cases run through `auth.handler`: a fresh migrated
schema registers (HTTP 200), stores role `user` with `banned = 0`, resolves and
ends the session, then signs in again; and a pre-0014 schema with existing
users, an admin and a session upgrades without losing roles or sessions
(`banned` backfills to 0, `impersonatedBy` is `NULL`, `findSession` resolves the
legacy token). The suite fails if `0014_auth_admin_plugin_columns.sql` is
missing (drift guard lists the four absent columns; sign-up errors with
`table user has no column named banned`).

Additional existing suites cover validation helpers, shared transport, status,
rate limits, browser queue, guild progressive loading and R2 snapshots. See
`tests/unit/` and `docs/project-map.md` for exact ownership.

## Adding or changing behavior

1. Identify the scenario and current authoritative documentation.
2. Add the smallest test at the appropriate boundary: pure calculation, service,
   route, local D1, native Worker or browser.
3. Use deterministic fixtures and independent users; clean up created records.
4. Assert meaningful outcomes, not merely the absence of a server error.
5. Preserve existing response shapes, calculations and visual behavior unless a
   separately approved task explicitly changes them.
6. Update this map and link the exact test file. Record environmental limits.
7. Require independent review and QA for changes to these safeguards.

Do not add snapshot or screenshot churn from live data. Visual and accessibility
regression suites are outstanding; preserve their required baselines in later,
separately scoped tasks rather than claiming coverage here.
