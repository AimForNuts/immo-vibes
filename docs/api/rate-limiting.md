# IdleMMO API request coordination

## One owner per API key

Every live IdleMMO request goes through `rateLimitedIdleMmoFetch` in `lib/idlemmo-rate-limit.ts`. It resolves the Cloudflare `IDLEMMO_REQUESTS` Durable Object using a SHA-256 key fingerprint. The object implemented in `lib/idlemmo-request-coordinator.ts` performs the actual upstream fetch. Browser tabs, accounts that share a token, Worker instances, API Inspector, manual syncs, and cron jobs therefore consume the same quota and FIFO admission queue. Different keys use independent objects.

The raw token travels only in the internal request Authorization header and upstream request. It is not stored in object storage or returned by the status endpoint. The object accepts only GET requests to `https://api.idle-mmo.com/v1/` and refuses redirects using `redirect: "manual"` plus an explicit redirect-status check. `redirect: "error"` is unsupported by the deployed compatibility settings and must not be used. If the binding is unavailable, requests fail closed; there is no process-local fallback.

## Quota and admission

- `X-RateLimit-Remaining` and `X-RateLimit-Reset` are the source of quota information. Unknown remaining starts as `null`; there is no assumed request allowance.
- `Retry-After` supports seconds and HTTP dates. A 429 or zero remaining pauses the key until the later applicable reset/retry time, with a 500ms reset margin and a minimum 1s pause.
- One upstream request per key runs at a time, including body consumption. Admission rechecks cooldown after each preceding request finishes.
- Quota snapshots and cooldown are persisted in the object's SQLite-backed storage. Pending requests are ephemeral; clients can retry after a restart. No D1 table is used for quota enforcement.
- Each object admits at most 20 active/waiting calls. This is queue capacity, **not an upstream quota**.
- Normal admission waits at most 5s. Batch callers can request up to 65s. A request that cannot fit returns 429 with an explanation and `Retry-After`, rather than holding a Worker request through many retries.
- The upstream fetch and body have a 15s deadline. An aborted upstream deadline produces 504; caller cancellation produces 499. Other transport/runtime exceptions produce 502 and a redacted diagnostic. Exceptions do not invent a quota exhaustion or a five-second cooldown; quota state comes from real response headers/429.
- Opt-in 60s client reads are cached and concurrent identical reads are deduplicated inside the same key owner. The cache holds at most 50 payloads of at most 256KiB each; sync/probe calls bypass it. Cache hits report current quota headers.
- The object does not automatically retry upstream responses. No route-local quota counters or nested retry loops are permitted.

## Browser experience

`lib/idlemmo-queue.ts` provides local FIFO ordering and duplicate suppression. It is not the quota authority. A request deferred with 429 waits for the shared reset and may retry, with at most three attempts and a two-minute total budget. Malformed rate-limit headers cannot create an endless wait. Page unmounts cancel their tag; key changes cancel old requests and discard old results.

`GET /api/idlemmo/status` reads the authenticated user's object without calling IdleMMO. `lib/hooks/use-idlemmo-status.ts` polls every three seconds after the preceding poll completes. The dashboard indicator shows shared cooldown/countdown, active work, shared queue depth, local pending requests, quota remaining, and status-read failures. It provides **Cancel this tab**. Local cancellation rejects pending promises immediately; a request already accepted by the server can finish. It does not cancel other tabs or cron jobs.

## Batch syncs

`lib/services/idlemmo-sync.service.ts` gives price, inspect, and recipe syncs one four-minute deadline per invocation and up to 65s shared admission per item. Price and inspect retain the legacy control-stop behavior: a visible `progress` event with `deferred: true` and `retryAfterMs`, HTTP 429, saved row updates, and failed cron state.

Recipe sync uses the same admission and deadline without changing quota ownership. Shared-admission 429 is `deferred`; batch deadline/upstream 504 is `incomplete`; caller abort/coordinator 499 is `cancelled`. All preserve HTTP 429, retain completed writes/counters, and stop further recipe requests. Only deferred recipe outcomes carry `deferred: true` and a retry delay; incomplete/cancelled carry `deferred: false` and `retryAfterMs: null`. The recipe admin UI retries only deferred outcomes. No route-local quota counter, nested retry loop, or fabricated cooldown is introduced. See ADR-0003 and `api/internal/idlemmo-requests.md`.

Cron catalog paging also uses shared admission, a four-minute deadline, and stops on deferral. `lib/services/item-catalog-sync.service.ts` retains already saved types and the first unfinished type cursor in existing `sync_state` fields; the next invocation resumes there. Ordinary proxy routes preserve structured quota errors as 429 so the browser can wait visibly.

## Runtime configuration and verification

`worker.ts` exports `IdleMmoRequestCoordinator`. `wrangler.jsonc` binds `IDLEMMO_REQUESTS` and declares the append-only Durable Object migration `v1-idlemmo-requests` with `new_sqlite_classes`. Wrangler applies it with the Worker deployment; no D1 migration or separate manually created namespace is needed. Use `npm run preview` for a local Worker with the binding. The `next dev` local proxy supports D1 but is not a test of internal Durable Objects; missing bindings intentionally prevent upstream calls.

Tests under `tests/unit/idlemmo/` cover concurrent admission, independent keys, persistence across restart, reset timing, bounded waits/retries, cancellation, key changes, and fail-closed transport. `npm run test:runtime` starts the actual workerd binary with the deployed compatibility date and enters the real manual catalog/recipe routes over HTTP. Its API client and SQLite-backed Durable Object are real; authentication, persistence services, and the upstream API are isolated fixtures. It requires catalog persistence/success logging, serialized same-key calls, redirect rejection, shared quota enforcement, recipe result persistence, and recipe deferred/upstream-504 outcomes. Caller disconnect cancellation is unit-covered because this local harness does not propagate it to the incoming Worker signal (#191). `--baseline` reintroduces the unsupported redirect mode and must fail at the first sync. CI runs both unit and runtime tests before building.

Run `npm test`, `npm run test:runtime`, `npx tsc --noEmit`, `npm run lint`, `npx opennextjs-cloudflare build`, and `npx wrangler deploy --dry-run` before deployment. Page-load smoke tests alone do not verify a sync. Verify a bounded catalog request against the live API and D1 using an isolated preview before claiming the workflow works.

Calls made by other applications using the same API key cannot be serialized by this app. Their effects are picked up from the next IdleMMO response headers or 429 and applied to every caller here.
