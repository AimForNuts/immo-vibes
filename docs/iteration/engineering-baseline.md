# Engineering baseline and improvement tracker

**Phases 0–2 scope:** documentation, tests and CI only. Those phases did not
change application behavior, business rules, visual appearance, API contracts or
database semantics. Phase 3 correctness fixes require separate approval.

**Completed approval:** TD-01 / P0-01 — correct scheduled and manual recipe
sync pagination without changing quota, deadline, cancellation, retry or `NONE`
sentinel semantics.

**Completed approval:** TD-02 / P0-02 — explicit recipe outcomes with compatible
HTTP, validated `NONE` writes and accurate admin consumers. ADR-0003 records the
contract. Merged through PR #205 (`7deabd1`); master workflow run `52398947044`
passed type/build, remote D1 migrations, deployment and production smoke.
Non-recipe behavior and all listed follow-up issues remain excluded.

**Active approval:** #200 registration schema reconciliation — append-only
migration `d1/migrations/0014_auth_admin_plugin_columns.sql` adding `user.banned`,
`user.banReason`, `user.banExpires` and `session.impersonatedBy`, plus durable
schema-compatibility regression coverage. Historical migrations and
`lib/auth.ts` remain unchanged.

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
| 3 — TD-02 / P0-02 recipe outcomes | Complete — merged, deployed and healthy | PR #205 merged as `7deabd18a934d7597c1d8ca16e0a8d7639bd0e76` (2026-12-28T22:26:37Z); master run `52398947044` passed type check/build, remote D1 migrations, deployment and production smoke. Pre-existing shell overflow is tracked in #203 and dependency findings in #204. |

## TD-02 / P0-02 delivery and finding disposition

- **Scope:** recipe-only authoritative outcomes, compatible HTTP 200/429,
  validated new `NONE` writes, accurate cron state/log details, and admin outcome
  aggregation/display. Preserve TD-01, quota, scheduling, auth, non-recipe jobs,
  schema, best-effort R2 and local-only manual Cancel.
- **Owners/worktrees:** the lead integrates in `fix-recipe-sync-outcomes`;
  Backend used `fix/recipe-sync-outcomes-backend`; Frontend uses
  `fix/recipe-sync-outcomes-frontend` in an accessible nested worktree. Review and
  QA receive separate worktrees as their work starts. No worktree is shared.
- **Contract:** [ADR-0003](../adr/0003-recipe-sync-outcome-semantics.md).
- **Backend integrated:** source commits `468329c` and `a9a67f4` were cherry-picked
  as `b0181eb` and `e1dac62`. Backend actually passed 62 focused tests, the full
  23-file/185-test unit suite, TypeScript, changed-file ESLint and native workerd.
  Runtime covers real coordinator deferral/upstream 504; caller cancellation is
  limited as documented in #191. Backend ran no build/browser regression.
- **Frontend integrated:** source commits `a7b59f5` and `6c3e351` were cherry-picked
  as `0ca5d02` and `6a3e0e3`. TypeScript, changed-file ESLint and diff checks passed.
  Ten focused scenarios plus seed were discovered, but zero browser scenarios
  executed in the deep Windows worktree. Short-path QA must establish execution.
- **Candidate validation:** the lead actually passed the full 23-file/185-test
  unit suite, TypeScript, full ESLint, native workerd and build after integrating
  Backend and Frontend. Build reproduced only the known middleware deprecation
  (#196).
- **Initial independent QA on `de20c80`:** clean install, 185 unit tests,
  TypeScript, ESLint, workerd and build passed. Browser regression executed fully:
  25/26 passed with zero skips/flakes, including 9/10 focused scenarios. Only the
  320px initial-bounds assertion failed (4/4 reproductions); QA verified the same
  overflow with old Cancel and documented it in #203. No live/production effects.
  Final QA must rerun after the scoped local-stop correction.
- **Scoped mobile correction:** Frontend commit `64eef77` was cherry-picked as
  `c7d4f35`. Visible Stop is no wider than legacy Cancel; accessible local-only
  wording remains explicit, and the 320px test scrolls the control into view
  before asserting activation. The integrated branch passed 185 unit tests,
  TypeScript and full ESLint (excluding only nested QA generated artifacts).
  Final independent review and complete QA are pending on the resulting HEAD.
- **Investigation baseline:** focused 21 tests, full 22-file/144-test unit suite,
  native workerd, lint and TypeScript passed before implementation. These are
  baseline results, not candidate validation.
- **Finding policy:** every TD-01/TD-02 finding is addressed here, tracked below,
  or recorded as an accepted boundary. Issue bodies contain evidence, impact,
  priority, scope, acceptance criteria and dependencies. No follow-up issue is
  implemented by TD-02.

### Actionable follow-up issue register

| Issue | Priority | Finding / disposition |
|---|---|---|
| [#188](https://github.com/AimForNuts/immo-vibes/issues/188) | P1 | Recover stale `running` state after unexpected synchronization failures; excluded from TD-02 unexpected-error contract. |
| [#189](https://github.com/AimForNuts/immo-vibes/issues/189) | P1 | Add durable real local-D1 SQL regression coverage for TD-01 pagination; current route tests continue mocking SQL. |
| [#190](https://github.com/AimForNuts/immo-vibes/issues/190) | P1 | Surface HTTP-200 recipe business failures to Cloudflare scheduler visibility; accepted TD-02 limitation, not implemented here. |
| [#191](https://github.com/AimForNuts/immo-vibes/issues/191) | P1 | Add true server-side manual cancellation; TD-02 retains and labels local pagination stop only. |
| [#192](https://github.com/AimForNuts/immo-vibes/issues/192) | P1 | Handle best-effort logging failures and missing terminal events; existing durability guarantee remains unchanged. |
| [#193](https://github.com/AimForNuts/immo-vibes/issues/193) | P1 | Add run IDs and execution correlation; TD-02 keeps manual outcomes page-scoped with no persisted whole-run claim. |
| [#194](https://github.com/AimForNuts/immo-vibes/issues/194) | P1 | Investigate historical incorrectly persisted `NONE`; TD-02 only prevents new malformed writes. |
| [#195](https://github.com/AimForNuts/immo-vibes/issues/195) | P2 | Align gate-skip and missing-token state/log inconsistencies; setup HTTP/auth behavior is preserved here. |
| [#196](https://github.com/AimForNuts/immo-vibes/issues/196) | P2 | Triage Next/OpenNext middleware and generated-handler/`punycode` diagnostics independently of application behavior. |
| [#197](https://github.com/AimForNuts/immo-vibes/issues/197) | P2 | Maintain supported GitHub Actions runtime versions without changing CI/deploy boundaries. |
| [#198](https://github.com/AimForNuts/immo-vibes/issues/198) | P2 | Resolve logo aspect-ratio warning separately from toolchain diagnostics. |
| [#199](https://github.com/AimForNuts/immo-vibes/issues/199) | P1 | Fix guarded publisher branch-protection verification HTTP 404 without weakening fail-closed safeguards. |
| [#200](https://github.com/AimForNuts/immo-vibes/issues/200) | P0 | Reconcile better-auth registration schema; implemented by append-only migration `0014_auth_admin_plugin_columns.sql` and `tests/unit/auth/auth-schema-compatibility.test.ts` (Phase 2, pending review/merge; issue stays open until merged and deployed). |
| [#201](https://github.com/AimForNuts/immo-vibes/issues/201) | P2 | Evaluate optional empty catalog-window optimization retained from TD-01; no correctness defect. |
| [#202](https://github.com/AimForNuts/immo-vibes/issues/202) | P1 | Characterize non-recipe outcome semantics before any shared contract change; TD-02 must not alter those jobs. |
| [#203](https://github.com/AimForNuts/immo-vibes/issues/203) | P2 | Fix pre-existing narrow-viewport dashboard/admin overflow found by QA; TD-02 keeps local Stop usable by normal scrolling and makes no shared shell change. |
| [#204](https://github.com/AimForNuts/immo-vibes/issues/204) | P1 | Triage 60 pre-existing npm audit findings (including 6 critical) by runtime/development reachability; TD-02 changes no dependencies. |

### Accepted limitations and verification boundaries

- Cloudflare scheduler failure signaling does not reflect HTTP-200 business
  failures (#190); admin Cancel is only a local pagination stop (#191); logs stay
  best-effort (#192); manual outcomes stay page-scoped without run IDs (#193).
- `next dev` internal Durable Object proxy support remains unavailable. This is
  an accepted local-runtime boundary: fail closed and use native workerd/Worker
  preview for real admission checks, not a reason to bypass the coordinator.
- Deep nested Windows worktrees can exceed Wrangler local D1/WAL path limits.
  Use the documented short disposable checkout or Ubuntu CI; application and
  database path semantics are unchanged.
- No live IdleMMO synchronization, production quota consumption or production
  mutation is used for verification. Production recipe execution and real-time
  quota waiting remain outside local/mock/workerd evidence. Native workerd covers
  real coordinator deferral/upstream 504; its client disconnect does not propagate
  to the incoming Worker `Request.signal`, so caller abort/coordinator 499/batch
  deadline are unit-covered and disconnect-capable runtime coverage is #191.
- The earlier non-fatal Windows `npm ci` cleanup warning is accepted host noise
  unless it becomes reproducible and actionable; CI Actions, OpenNext/Next and
  logo warnings have separate issues above.
- Narrow dashboard/admin overflow at 320px predates TD-02 and requires separate
  shared-layout review (#203). TD-02 does not redesign the shell: concise local
  Stop wording remains keyboard/screen-reader explicit and usable through normal
  horizontal scrolling, with browser coverage at 320px.
- Nested QA produced a Next.js two-lockfile/workspace-root warning that is an
  artifact of the isolated checkout layout, not a candidate change; flat-checkout
  CI remains required. QA's optional FreeBSD `sharp` pruning EPERM is non-blocking
  host noise. Its 60 dependency-audit findings are actionable in #204, not an
  accepted security limitation.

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
  TD-02 had not started at the TD-01 verification boundary; its current delivery
  state is tracked above.

## #200 registration schema reconciliation record

- **Scope:** append-only migration adding the four better-auth admin-plugin
  columns to the existing 0013 auth tables. `0013_auth.sql` and `lib/auth.ts` are
  unchanged; existing users, roles and sessions are preserved. No UI change.
- **Migration:** `d1/migrations/0014_auth_admin_plugin_columns.sql` —
  `user.banned` (INTEGER NOT NULL DEFAULT 0), `user.banReason` (TEXT),
  `user.banExpires` (TEXT), `session.impersonatedBy` (TEXT). Column names are
  physical camelCase because better-auth queries them by field name.
- **Production schema check (read-only, 2026-12-30):** remote `pragma_table_info`
  via `wrangler d1 execute --remote --command` returned `changed_db: false`,
  `rows_written: 0`. Production `user` had 12 columns
  (`id,name,email,email_verified,image,username,display_username,role,idlemmo_token,idlemmo_character_id,created_at,updated_at`)
  and `session` had 8
  (`id,expires_at,token,created_at,updated_at,ip_address,user_agent,user_id`), so
  all four target columns are absent in production and no duplicate-column risk
  exists. No remote migration, write, secret read or production data access
  occurred.
- **Local migration apply:** `wrangler d1 migrations apply immo-web-suite-sync
  --local` (isolated Wrangler home, remote token unset) applied `0014` on top of
  local 0001–0013: "5 commands executed successfully"; local pragma confirmed all
  four columns present.
- **Genuine local registration (2026-12-30, `next dev` 127.0.0.1:3217 with
  local simulated D1):** `POST /api/auth/sign-up/email` → 200 with new row
  `role='user'`, `banned=0`, `banReason=null`, `banExpires=null` and a credential
  `account` row; `GET /api/auth/get-session` 200; `POST /api/auth/sign-out` 200
  then `get-session` returns `null`; `POST /api/auth/sign-in/username` 200 and
  session resolves; `GET /api/admin/users` with the non-admin cookie → 403;
  separately seeded credential-only account signs in 200 with `role='user'`,
  `banned=0`. Synthetic rows were removed from local D1 after the check.
- **Regression test:** `tests/unit/auth/auth-schema-compatibility.test.ts`
  (real `lib/auth.ts`, in-memory `node:sqlite` D1-compatible binding) — 3/3
  passed. Guard-fail proof: with `0014` temporarily removed, all 3 failed — drift
  guard listed exactly `user.banned`, `user.banReason`, `user.banExpires`,
  `session.impersonatedBy`; registration logged `table user has no column named
  banned`; upgrade case failed `no such column: banned`.
- **Outstanding:** independent review/QA on the delivery HEAD, PR merge and the
  master workflow (remote migration + deploy + smoke) are still required. #200
  remains open until then.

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
| Fresh registration received HTTP 422 because better-auth expects `user.banned`, absent from `d1/migrations/0013_auth.sql` | Reproducible registration/schema mismatch | Addressed in P0 [#200](https://github.com/AimForNuts/immo-vibes/issues/200) by append-only `d1/migrations/0014_auth_admin_plugin_columns.sql` (four admin-plugin columns) and `tests/unit/auth/auth-schema-compatibility.test.ts`. Read-only production schema checks confirmed all four columns were absent, so the ALTERs apply cleanly. Deployment sequencing: the existing master workflow applies `0014` to remote D1 before deploying; the D1 migration tracker records a file only when it completes. If a manual/interrupted run reports `duplicate column name` on an `ALTER TABLE ... ADD COLUMN`, re-check `pragma_table_info('user')`/`pragma_table_info('session')` before retrying or marking the migration applied — do not edit `0013_auth.sql` or the failed `0014` file. |
| Recipe OFFSET pagination skipped rows as successful writes shrank the query result | Synchronization completeness defect | Resolved by PR #186 and deployed through merge `b31c59b91044e0239aaf8baa0d9094ff582b4076`; master CI/CD and production health checks passed. Production smoke did not invoke recipe synchronization. |
| Corrected recipe SQL is mocked in committed route unit tests | A future query-only regression would not fail those unit tests | TD-01 executed QA evidence remains below; durable automation is P1 [#189](https://github.com/AimForNuts/immo-vibes/issues/189). |
| Cron counters could accompany `done`/HTTP 200 after failures | Business outcomes were indistinguishable without counters | TD-02 implements ADR-0003: authoritative outcome, `failed` cron state for partial/total failure, and compatible HTTP. Scheduler visibility is #190. |
| `next dev` warns that internal Durable Objects are unavailable through its local proxy | Local D1 works, but this is not a live DO admission test | Keep fail-closed behavior. Native workerd tests cover the real coordinator; use Worker preview for that path. |
| Existing OpenNext/Next middleware and logo aspect-ratio warnings; generated-handler duplicate `options` and `punycode` diagnostics | Non-blocking diagnostics during local/deployment runs | Split into toolchain maintenance [#196](https://github.com/AimForNuts/immo-vibes/issues/196) and logo asset correction [#198](https://github.com/AimForNuts/immo-vibes/issues/198). |
| GitHub Actions Node.js 20 deprecation for `actions/checkout@v4` and `actions/setup-node@v4` | Maintenance warning; no TD-01 failure | Observed in master run `51597788175`; tracked as [#197](https://github.com/AimForNuts/immo-vibes/issues/197). |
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
- This post-merge evidence update was a documentation-only follow-up. TD-01 is
  complete. TD-02 is separately approved and tracked above; subsequent roadmap
  tasks remain excluded.
