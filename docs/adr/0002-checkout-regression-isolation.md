# ADR-0002: Validate the PR checkout in isolation

- **Status:** Accepted
- **Date:** 2026-12-24

## Context

Previously, pull-request browser checks used the existing production Worker as
`BASE_URL`. They could pass while the proposed frontend was broken. Existing
smoke tests mainly checked for a non-5xx response and a visible `main` element.
There was no reproducible, credential-free local D1 integration path. The test
setup also exposed a pre-existing registration/schema mismatch; fixing that
would change database semantics and is outside this baseline.

## Decision

Use two separate browser-testing configurations and two CI responsibilities:

1. Pull requests run `npm run test:regression` against the checked-out source.
   Playwright starts that checkout, applies tracked migrations to local D1 and
   uses generated local credentials. A fixed loopback origin and explicit
   assertions prevent fixture writes against another target. Secret env files,
   inherited `CLOUDFLARE_*`, `CF_*`, `WRANGLER_*` and production E2E variables
   disqualify the run. Because locked Wrangler prefers legacy `~/.wrangler` and
   has no `WRANGLER_CONFIG_DIR` support, disposable home/XDG/AppData paths and
   disabled keyring reuse isolate OAuth state; every D1 command must still specify
   `--local`. External browser data is fixture-based; native workerd tests retain
   the real coordinator.
2. Production smoke remains read-only and runs only after a successful deploy.
   It checks HTTP 200, the requested path and a route-specific heading. It does
   not establish PR correctness and does not run synchronization or business
   mutations.

Seed credential rows directly through Wrangler using better-auth password
hashing, then exercise real login and APIs. Do not add or edit a migration to
make the baseline pass. Keep the registration incompatibility visible as a
blocker for a separately approved correction.

Use route handlers and D1 for ownership integration tests. Use deterministic
HTTP fixtures for frontend interactions where live data would be flaky or
consume external quota. Do not upload authentication state or sensitive traces.

## Alternatives

Testing every PR against production was rejected because it tests the wrong
artifact and risks production data. Requiring production credentials locally was
rejected because it prevents reproducible isolated checks. Changing the auth
schema during this task was rejected as out of scope.

## Consequences

PRs require a working local migration path and development server. Tests are
serial because they share a local database, and developers must use a disposable
checkout rather than their normal `.env.local` setup. Coverage remains limited
to documented scenarios; browser fixtures are not live synchronization tests.
The registration mismatch remains outstanding. CI still performs production
migration/deploy only on master, after its existing gates.

## Verification

Run the complete local suite in a clean checkout, confirm sign-in uses the UI,
verify cross-user deletion leaves the owner's D1 row intact and verify deletion
by the owner removes it. Inspect CI event conditions to ensure PRs never call
production smoke and production smoke requires deployment success. Record exact
counts and limitations in `docs/iteration/engineering-baseline.md`.

References: `.github/workflows/ci.yml`, `playwright.local.config.ts`,
`playwright.config.ts`, `e2e/` and `docs/testing.md`.
