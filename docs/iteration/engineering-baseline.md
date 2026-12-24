# Engineering baseline — phases 0–2

**Scope:** documentation, tests and CI only. No application behavior, business
rules, visual appearance, API contracts or database semantics may change.
Phase 3 correctness fixes and later refactoring are not approved.

**Owner:** technical lead. Update this record with evidence, decisions, blockers
and handoff state. `docs/testing.md` owns the durable test/coverage strategy;
this file records delivery status rather than duplicating it.

## Status

| Phase | Status | Evidence / next step |
|---|---|---|
| 0 — reproducible baseline | Complete | Fetched and fast-forward checked `origin/master` at `0251983fe48392521c8946959ee18099b8746029` (merged PR #183); rechecked before the candidate commit. Node 22.22.1, npm 11.1.0, Windows. Disposable clean checkout: `npm ci`, lint, TypeScript, build and workerd passed; 119 original unit tests passed. `npm ci` emitted a non-fatal Windows cleanup warning. |
| 1 — documentation and ADRs | Implementation complete; final gate evidence in PR handoff | Reconciled setup, service/persistence, game mechanics, feature and backlog references. Added `docs/testing.md`, two ADRs and this tracker. No duplicate architecture/backlog manual added. New-document links and workflow YAML parsed successfully. |
| 2 — regression safety | Implementation complete; final gate evidence in PR handoff | Candidate lint and TypeScript passed. All 21 unit files / 134 tests passed, including 15 cron characterizations. All 15 Playwright checks passed: actual UI login, real local-D1 API/ownership integration, permissions, market interactions, dungeon efficiency/reset and eight route-specific smoke checks. Native workerd and build passed. |

## Completed specialist work

- **Frontend:** route-specific smoke assertions; deterministic market search,
  stale-result replacement, rarity filtering/reset, item details, and dungeon
  efficiency update/reset. Frontend lint, types, listing and diff checks passed
  in its isolated worktree; the integrated 15-test browser run also passed.
- **Backend:** 15 Vitest characterizations for price/recipe cron auth, gates,
  outcomes, persistence and quota deferral. All 15 passed. No application code
  was changed. The shrinking-result pagination defect is characterized, not fixed.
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
3. Publish only the selected baseline files through the guarded repository helper.
   Configuration/CI/test changes are not eligible for assumed automatic merge.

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
| Recipe cron OFFSET pagination skips rows as successful writes shrink the query result | Synchronization completeness defect | Characterized by the backend suite; correction belongs to separately approved Phase 3 work. |
| Cron counters can accompany `done`/HTTP 200 after failures | Operational semantics cannot be changed silently | Documented and characterized; define intended outcomes before any correction. |
| `next dev` warns that internal Durable Objects are unavailable through its local proxy | Local D1 works, but this is not a live DO admission test | Keep fail-closed behavior. Native workerd tests cover the real coordinator; use Worker preview for that path. |
| Existing OpenNext/Next middleware and logo aspect-ratio warnings | Non-blocking diagnostics during local runs | No visual/runtime changes approved; retain as observations. |
| Deep nested Windows worktrees | Wrangler local D1/WAL paths can exceed legacy path limits before browser startup | Use a short disposable checkout as documented in `docs/testing.md`, or Ubuntu CI. This is a test-environment constraint; do not change application or database path semantics. |
| CI behavior on GitHub-hosted runners | Local Windows execution cannot prove GitHub Actions deployment behavior | Verify required PR checks after publication. Production deploy/smoke remains gated to master and is not run by this task. |

## Post-merge smoke follow-up

After PR #184 was merged manually, production smoke passed 8/9 checks. The
persistent dashboard failure assumed `Overview`, but an account with a primary
character renders `Welcome back, {name}`. One earlier retry returned HTTP 500;
the rerun did not reproduce that status and failed only on the heading assertion.
`fix/dashboard-smoke-heading` accepts both valid headings and adds a fresh cached
primary-character regression without changing application behavior. Final review
and verification belong in the follow-up PR handoff.

## Delivery state

- Working branch: `chore/engineering-baseline`.
- No application source or migration files are intentionally modified.
- Delivery uses the guarded PR workflow only; CI/configuration changes are not
  eligible for automatic merge. No merge or deployment is authorized by this record.
- Final reviewed HEAD, PR URL and independent verdicts belong in the PR summary
  and delivery handoff; this tracker does not embed a self-referential commit SHA.
