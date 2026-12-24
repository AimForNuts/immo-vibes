# ADR-0001: Preserve runtime and service boundaries

- **Status:** Accepted for the engineering baseline
- **Date:** 2026-12-24
- **Scope:** Retrospective description of the current implementation, not a claim
  about the original design rationale.

## Context

The application serves authenticated dashboard pages and APIs through Next.js,
persists data in Cloudflare D1, archives snapshots in R2 and coordinates external
IdleMMO admission through a Durable Object. It already has services, domain
calculators, browser hooks and a native workerd regression runner. The audit
found localized duplication and drift, not a need for a rewrite.

## Decision

Retain the existing modular application architecture:

- `worker.ts` delegates HTTP to OpenNext and maps configured cron expressions to
  authenticated POST requests to existing cron routes.
- Pages, actions and routes handle HTTP/session/authorization boundaries.
- Existing services retain D1, R2 and external integration responsibilities.
- Pure game calculations remain in their feature/domain modules; browser hooks
  own interaction lifecycle rather than persistence or quota authority.
- `lib/idlemmo-request-coordinator.ts` remains the per-key quota/cooldown owner.
  `next dev` uses local simulated bindings with remote bindings disabled. Its
  D1 support does not imply internal Durable Object support; use Worker preview
  for that path and fail closed if admission is unavailable.
- D1 remains the application data source; R2 snapshots are best-effort archives,
  not an alternative source of business records.

No framework, database, ORM, microservice or request-coordinator replacement is
part of the baseline. Refactoring beyond phases 0–2 requires separate approval.

## Alternatives

Rewriting the runtime, introducing an ORM or duplicating quota enforcement in
browser or route code were rejected as unnecessary and higher risk.

## Consequences

Small changes can be tested at their existing boundaries. Contributors must not
mistake a working local D1 login for verification of internal Durable Objects.
Shared synchronization behavior can be extracted later only after its current
outcomes are characterized. Documentation must distinguish current architecture
from historical design notes.

## Verification

- Baseline lint, type check, unit tests, build and `npm run test:runtime`.
- `npm run test:regression` verifies local D1 migration, actual login and API
  ownership with synthetic users.
- Transport changes continue to require native workerd coverage and the existing
  preview/live verification procedure; no live verification is claimed here.

References: `worker.ts`, `next.config.ts`, `lib/db/d1.ts`,
`docs/deployment/cloudflare.md`, `docs/api/rate-limiting.md` and `docs/testing.md`.
