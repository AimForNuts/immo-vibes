# Engineering baseline and improvement tracker

**Phases 0–2 scope:** documentation, tests and CI only. Those phases did not
change application behavior, business rules, visual appearance, API contracts or
database semantics. Phase 3 correctness fixes require separate approval.

**Completed approval:** TD-01 / P0-01 — correct scheduled and manual recipe
sync pagination without changing quota, deadline, cancellation, retry or `NONE`
sentinel semantics. TD-02 and unrelated refactoring remain excluded.

**Owner:** technical lead. Update this record with evidence, decisions, blockers
and handoff state. `docs/testing.md` owns the durable test/coverage strategy;
this file records delivery status rather than duplicating it.

## Status

| Phase | Status | Evidence / next step |
|---|---|---|
| 0 — reproducible baseline | Complete | Fetched and fast-forward checked `origin/master` at `0251983fe48392521c8946959ee18099b8746029` (merged PR #183); rechecked before the candidate commit. Node 22.22.1, npm 11.1.0, Windows. Disposable clean checkout: `npm ci`, lint, TypeScript, build and workerd passed; 119 original unit tests passed. `npm ci` emitted a non-fatal Windows cleanup warning. |
| 1 — documentation and ADRs | Complete | Reconciled setup, service/persistence, game mechanics, feature and backlog references. Added `docs/testing.md`, two ADRs and this tracker. No duplicate architecture/backlog manual added. New-document links and workflow YAML parsed successfully; merged through PR #184. |
| 2 — regression safety | Complete | The phase 2 candidate passed lint and TypeScript, all 21 unit files / 134 tests (including 15 cron characterizations), all 15 Playwright checks, native workerd and build. Merged through PR #184; the PR #185 smoke-heading follow-up and production verification passed. |
| 3 — TD-01 / P0-01 recipe pagination | Complete — merged, deployed and healthy | PR #186 merged as `b31c59b91044e0239aaf8baa0d9094ff582b4076`; `origin/master` matched. Master CI run `51597788175` passed build/tests, remote D1 migrations, Cloudflare deployment and 9/9 production smoke checks. Cloudflare version `7b4f5cf4-8cc9-4dee-ab5a-e8bb29cdd664`; read-only production `/` and `/login` returned HTTP 200. Prior independent review and local-D1/route QA evidence is below. |

## TD-01 completion record

- **Worktrees:** the lead integrates in `fix-recipe-sync-pagination`; Backend
  used `recipe-sync-pagination-backend`, and review/QA receive separate
  read-only worktrees. No worktree is shared between agents.
- **Task owners:** Backend Developer implemented routes, persistence selection,
  focused tests and affected documentation. Code Reviewer and QA Tester
  independently verified integrated commit `5e1f777`; the lead coordinates delivery.
- **Decision:** page over the stable RECIPE catalog and filter missing results
  inside each catalog window. Updating a result or writing `NONE` therefore
  cannot move a later row into an earlier offset. Catalog pages are bounded, so
  failed rows remain eligible for a later invocation without being retried
  forever by the current one.
- **Completed:** baseline inspection, manual caller contract inspection and
  Backend implementation. The integrated Backend commit contains nine focused
  files and no UI, schema, migration or TD-02 changes. Backend actually ran 18
  focused tests, the full 22-file/144-test unit suite, TypeScript and lint; all
  passed. Backend did not run local D1, browser regression, workerd or build.
- **Review:** Code Reviewer approved `5e1f777` after static inspection. It found
  no blockers and confirmed the bounded loops, stable manual `totalPages`,
  unchanged deferral/deadline/cancellation wiring and TD-02 exclusion. Its shell
  was permission-blocked, so it claimed no executable checks. QA subsequently
  closed its medium-risk real-D1 verification item by execution.
- **QA:** PASS on `5e1f777` in an isolated short-path worktree. Both focused
  suites passed 9/9 each; the full suite passed 22 files/144 tests. TypeScript,
  lint, native workerd and build passed. Local regression passed 16 checks (one
  seed plus 15 local), with no skips or flakes. SQL verification passed 34 checks:
  32 executed against real local D1 and two checked the extracted source SQL.
  The supplemental harness passed 11 tests: nine exercised real local D1 (eight
  through real services/routes and one applying tracked migrations through the D1
  binding), one exercised the real cron 401 gate, and one used Node's bundled
  SQLite. The scenarios fully attempted 200 recipe rows over three stable pages,
  manual `totalPages` stayed `[3,3,3]`, and only the 20 intentional failures
  remained for a bounded second run. QA made no live IdleMMO or production calls.
  It removed an inherited Cloudflare credential by name without reading/printing
  it; one local-only, in-memory harness run used the inherited home before later
  runs applied a disposable home. The unchanged UI button was not clicked, and
  real 429 waiting was not exercised.
- **Finding disposition:** snapshot page semantics are now explicit in the sync
  documentation. The optional no-op count optimization and pre-existing schedule
  comment were left unchanged to preserve the validated source diff and avoid
  unrelated scope. Route tests still mock the SQL service; durable local-D1 SQL
  automation remains a non-blocking coverage follow-up after executed QA proof.
- **Merge and deployment:** owner merged PR #186 on 2026-12-24 at 13:46:33 UTC.
  The reviewed source HEAD was `5496a4b4d399adf6339797ba84af0f8f3636510b` and
  the merge commit was `b31c59b91044e0239aaf8baa0d9094ff582b4076`. Master run
  https://github.com/AimForNuts/immo-vibes/actions/runs/51597788175 completed
  successfully: type/lint/unit/runtime/build in 1m50s, remote D1 migrations in
  54s, Cloudflare deployment in 2m12s, and production smoke in 1m52s. The smoke
  step ran against the production Worker and passed 9/9 checks in 14.3s.
- **Production health:** deployment reported Cloudflare version
  `7b4f5cf4-8cc9-4dee-ab5a-e8bb29cdd664` and the expected Monday item/recipe and
  daily price cron schedules. Read-only `/` and `/login` requests returned HTTP
  200 after deployment. No synchronization endpoint was called for verification.
- **Verification boundary:** production smoke checks application health, not a
  live recipe sync. No live IdleMMO synchronization or direct upstream verification
  request was triggered; checks were limited to existing CI/CD smoke and read-only
  application health. Real 429 waiting and the production recipe workflow remain
  covered only by prior local/mock evidence.
  TD-02 has not started.

## Completed specialist work — phases 0–2

- **Frontend:** route-specific smoke assertions; deterministic market search,
  stale-result replacement, rarity filtering/reset, item details, and dungeon
  efficiency update/reset. Frontend lint, types, listing and diff checks passed
  in its isolated worktree; the integrated 15-test browser run also passed.
- **Backend:** 15 Vitest characterizations for price/recipe cron auth, gates,
  outcomes, persistence and quota deferral. All 15 passed. No application code
  was changed during phases 0–2; the shrinking-result pagination defect was only
  characterized at that time. TD-01 is the separately approved correction above.
- **Documentation review:** verified gear tier base/formula, market tab ownership,
  external quota guidance, XP data reference and investment D1 table naming.
  Findings were reconciled without changing mechanics.

## Decisions

- Use `docs/adr/0001-runtime-and-service-boundaries.md` to preserve the current
  modular Next.js/Cloudflare architecture rather than rewrite it.
- Use `docs/adr/0002-checkout-regression-isolation.md` for checkout-based PR
  regression and read-only post-deploy production smoke. PRs do not use production
  login credentials or production D1/R2.
- Seed local credential rows with better-auth password hashing, then exercise the
  real login UI and APIs. The regression command refuses secret env files and
  requires the exact loopback origin; it is for disposable checkouts only.
- Existing failure modes are observations, not new requirements. Tests may pin
  current behavior while explicitly identifying its defect and deferred fix.
- Keep the local environment template in README rather than committing
  `.env.example`: the guarded publisher rejects every `.env.*` path. No direct
  push or helper bypass is permitted.
- Named Skill tools are unavailable in this session. With user approval, use
  independent specialist review, QA, a simplification pass and documentation
  consistency review as equivalents; do not claim Skill invocations occurred.

## Verification and delivery gates

1. Obtain independent code review, simplification feedback and QA on the exact
   candidate commit in isolated worktrees; address relevant findings and rerun
   affected checks.
2. Perform a clean-install verification of the final reviewed commit without
   secret env files.
3. Publish only the selected approved files through the guarded repository helper.
   Configuration/CI/test and application source changes are not eligible for
   assumed automatic merge.

## Review log

- Clean-install QA on candidate `8bf2045`: 134 unit tests, 15 local
  browser/integration checks and native workerd passed; lint, TypeScript and
  build passed (150 automated checks total). Default smoke selection was nine
  tests in two files. Local D1 logs confirmed local resources only. Production
  smoke, R2 writes, live API calls and deployment were not run.
- Independent review requested stronger characterization of partial cron
  failures. The tests now explicitly pin HTTP 200 and final `done` state for the
  documented recipe/price failure outcomes; names identify the defective
  behavior. This does not approve or implement the Phase 3 correction.
- QA observed inherited Cloudflare credentials on the host. Final review then
  verified from locked Wrangler source that `WRANGLER_CONFIG_DIR` is unsupported
  and legacy home OAuth can take precedence. The configuration now rejects all
  `CLOUDFLARE_*`, `CF_*` and `WRANGLER_*` overrides (including deprecated aliases),
  supplies isolated home/XDG/AppData paths to server and seed, and disables
  keyring reuse. Isolation is scoped to Wrangler children so Playwright's browser
  cache is unchanged. On the audit host, an existing XDG Wrangler profile was
  present; isolated `wrangler whoami` reported not authenticated. A deprecated
  `CF_API_TOKEN` fixture was rejected before any server started.
- The first review invocation failed before work because its inherited ChatGPT
  model was unavailable. It was retried with the required OpenCode Go model;
  no review was claimed for the failed invocation.
- Exact final-commit review and QA verdicts are recorded in the PR summary and
  delivery handoff, rather than embedding a self-referential SHA in this file.

## Blockers and deferred findings

| Item | Impact | Disposition |
|---|---|---|
| Fresh registration receives HTTP 422 because better-auth expects `user.banned`, absent from `d1/migrations/0013_auth.sql` | Reproducible registration/schema mismatch | Do not alter the schema in phases 0–2. Local test seeding is not a fix. Requires an independently reviewed append-only migration and auth verification in a later approved correction. |
| Recipe OFFSET pagination skipped rows as successful writes shrank the query result | Synchronization completeness defect | Resolved by PR #186 and deployed through merge `b31c59b91044e0239aaf8baa0d9094ff582b4076`; master CI/CD and production health checks passed. Production smoke did not invoke recipe synchronization. |
| Corrected recipe SQL is mocked in committed route unit tests | A future query-only regression would not fail those unit tests | QA passed 34 SQL checks (32 on real local D1, two source-SQL checks) and 11 supplemental harness tests with the execution breakdown above. Add durable local-D1 SQL coverage as a separate non-blocking test improvement; no new harness is introduced by TD-01. |
| Cron counters can accompany `done`/HTTP 200 after failures | Operational semantics cannot be changed silently | Documented and characterized; define intended outcomes before any correction (TD-02 remains unapproved). |
| `next dev` warns that internal Durable Objects are unavailable through its local proxy | Local D1 works, but this is not a live DO admission test | Keep fail-closed behavior. Native workerd tests cover the real coordinator; use Worker preview for that path. |
| Existing OpenNext/Next middleware and logo aspect-ratio warnings; generated-handler duplicate `options` and `punycode` diagnostics | Non-blocking diagnostics during local/deployment runs | TD-01 deployment and smoke passed with these warnings; retain as maintenance observations rather than expanding this correction. |
| GitHub Actions Node.js 20 deprecation for `actions/checkout@v4` and `actions/setup-node@v4` | Actions are currently forced onto Node.js 24; no TD-01 failure | Observed as annotations in master run `51597788175`; address through normal workflow maintenance separately. |
| Deep nested Windows worktrees | Wrangler local D1/WAL paths can exceed legacy path limits before browser startup | Use a short disposable checkout as documented in `docs/testing.md`, or Ubuntu CI. This is a test-environment constraint; do not change application or database path semantics. |
| CI behavior on GitHub-hosted runners | Local Windows execution cannot prove GitHub Actions deployment behavior | Verified for TD-01 in master run `51597788175`: every required job and the post-deploy production smoke succeeded. Future changes retain the same gate. |

## Post-merge smoke follow-up

After PR #184 was merged manually, production smoke passed 8/9 checks. The
persistent dashboard failure assumed `Overview`, but an account with a primary
character renders `Welcome back, {name}`. One earlier retry returned HTTP 500;
the rerun did not reproduce that status and failed only on the heading assertion.
`fix/dashboard-smoke-heading` accepted both valid headings and added a fresh cached
primary-character regression without changing application behavior. PR #185 was
subsequently merged and its production verification passed.

## Delivery state

- TD-01 source branch `fix/recipe-sync-pagination` was merged through PR #186.
  Reviewed source HEAD: `5496a4b4d399adf6339797ba84af0f8f3636510b`; final master
  merge: `b31c59b91044e0239aaf8baa0d9094ff582b4076`.
- TD-01 modified only the two recipe route handlers, item query service and
  focused tests/documentation. No schema/migration or TD-02 files changed.
- The source PR required and received manual owner approval. The existing master
  workflow performed remote migrations, deployment and production smoke; no
  direct push, manual deployment or manual live synchronization was used.
- This post-merge evidence update is a documentation-only follow-up. TD-01 is
  complete; TD-02 and unrelated roadmap work have not started.
