# ADR-0003: Explicit recipe sync outcomes with compatible HTTP

- **Status:** Accepted for TD-02 / P0-02
- **Date:** 2026-12-25
- **Scope:** Scheduled and page-scoped manual recipe synchronization and its admin consumers

## Context

Recipe synchronization previously returned HTTP 200 and marked cron state `done`
after partial or total item failure. Its logs used `progress` for both cases.
Shared admission also presented quota deferral, batch/upstream timeout, and
caller cancellation as the same 429 response, while coordinator 499 could become
an ordinary item error. Manual admin pagination inferred success from HTTP
status alone.

The contract must correct these semantics without regressing TD-01 stable RECIPE
catalog windows, manual later-page progression, shared quota admission, retry
behavior, schedules, authentication, or the existing database schema.

## Decision

### Authoritative outcome, compatible HTTP

Add `outcome` to recipe API responses and terminal log details. It is
authoritative for recipe consumers. Preserve HTTP 200 for fully attempted item
batches and HTTP 429 for control interruptions. Existing response counters and
pagination fields remain.

Use `success`, `partial_failure`, `failure`, `deferred`, `incomplete`, and
`cancelled`. For a fully attempted batch:

```text
attempted  = populated + noData + errors
successful = populated + noData
```

- `attempted === 0`: `success` with `noOp: true`.
- `errors === 0`: `success`.
- `successful === 0`: `failure`.
- Otherwise: `partial_failure`.

Successful persistence of a validated no-result `NONE` marker counts as
successful work, not a no-op. Control outcomes take precedence over counter
classification and use `noOp: false`, including interruption before the first
attempt. Counters increment only after successful persistence.

Shared-admission 429 means `deferred`, including queue-related admission
failures. Batch deadline or upstream 504 means `incomplete`. Caller abort or
coordinator 499 means `cancelled`. Preserve HTTP 429 for all three, but make the
body flags accurate:

- `deferred`: `deferred: true` and the applicable retry delay.
- `incomplete`: `deferred: false`, `retryAfterMs: null`.
- `cancelled`: `deferred: false`, `retryAfterMs: null`.

Completed writes and counters are retained and no further recipe request is
made after a terminal control interruption. No route-local retry or fabricated
quota cooldown is introduced.

### Persistence and data validity

Preserve the existing log/state status vocabulary and schema. Cron state is
`done` only for success or successful no-op; partial/total failure and control
interruptions use `failed`. Terminal log details contain the authoritative
outcome, counters, `noOp`, and applicable interruption reason. Successful no-op
uses a `skipped` lifecycle event with `outcome: "success"`; partial failure and
deferral use `progress`; total failure, incomplete, and cancelled use `failed`.

Only a structurally validated inspect response with `item.type === "RECIPE"`, an
object `item.recipe`, and either an explicit `result: null` or a result object with
a non-blank string `hashed_item_id` may write `NONE` or populate a result.
Malformed successful payloads are retryable item errors. Historical `NONE` rows
are not changed by TD-02. R2 archival remains best-effort.

### Manual consumers and boundaries

Manual API outcomes remain page-scoped. The admin UI aggregates persisted attempt
counters across pages and retained partial writes, then counter-classifies the
completed action; a final control interruption dominates instead. A deferred page
that is retried and completes does not by itself force the final outcome to stay
deferred. The UI continues after completed per-page business failures and retries
only genuinely deferred outcomes. Partial or total failure cannot produce a green
completion message.
The existing Cancel control remains a local pagination stop and its wording must
not imply active server cancellation. Sync Status displays structured outcomes
while supporting historical rows without them.

Cloudflare scheduler signaling is intentionally unchanged: HTTP-200 business
failures are visible in D1/logs but not as scheduler invocation failures. This is
an accepted TD-02 limitation tracked in issue #190. True server cancellation is
tracked in #191 and historical `NONE` investigation in #194.

## Alternatives

- **Encode failures with new HTTP 207/500/504/499 mappings:** rejected for this
  slice because it changes scheduler signaling and manual retry/page progression.
  The admin currently stops on non-OK responses, so this would require a broader
  coordinated contract migration.
- **Extend persisted state/log status enums:** rejected as unnecessary. TEXT/JSON
  storage already supports additive `details.outcome` without a migration.
- **Change all synchronization jobs together:** rejected. Price, inspect, and
  catalog semantics remain unchanged and are characterized separately in #202.
- **Repair historical `NONE` rows during TD-02:** rejected because evidence,
  affected counts, and safe remediation criteria are not yet known.

## Consequences

- Operators and admin consumers can distinguish success, partial/total failure,
  no-op, deferral, incomplete execution, and cancellation without inferring them
  from HTTP status or counters.
- HTTP-200 business failures still require D1/admin observability rather than
  Cloudflare scheduler health alone.
- Existing clients that treat every 429 as deferred must move to the authoritative
  outcome/body flags; the two admin consumers are updated with this contract.
- Best-effort logging, absent run correlation, and unexpected stale `running`
  states remain separate follow-up issues rather than hidden TD-02 fixes.

## Verification

- Pure outcome classification and malformed-payload tests.
- Cron/manual route response, log, state, persistence, and TD-01 pagination tests.
- Interruption tests before/after partial writes. Native workerd covers real
  coordinator deferral/upstream 504 without live resources; caller abort/499 and
  batch deadline use deterministic units because the local client disconnect does
  not reach the incoming Worker signal (Issue #191).
- Admin UI aggregation, continuation, retry/local-stop wording, and historical-log
  compatibility checks.
- Full unit, TypeScript, ESLint, workerd, build, and proportionate local browser
  regression before delivery.

## References

- `docs/api/items.md`, `docs/api/internal/cron-sync.md`,
  `docs/api/internal/sync-logs.md`, `docs/api/rate-limiting.md`
- ADR-0001 runtime/service boundaries and ADR-0002 checkout isolation
- Issues #188–#202 and `docs/iteration/engineering-baseline.md`
- TD-01 PR #186; TD-02 delivery PR is linked from the engineering tracker
