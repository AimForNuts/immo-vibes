# Cron Sync Routes

All live requests pass through the per-key `IDLEMMO_REQUESTS` Durable Object, shared with browser pages, API Inspector, and manual syncs. Price, inspect, and recipe syncs use `lib/services/idlemmo-sync.service.ts` with a four-minute batch deadline. Catalog cron also has a four-minute budget and resumes from its saved type cursor through `lib/services/item-catalog-sync.service.ts`.

Control interruptions stop the batch with HTTP 429 rather than nesting retry loops, and completed writes remain saved. Non-recipe jobs retain their legacy deferral response/log behavior. Recipe sync distinguishes `deferred`, `incomplete`, and `cancelled` through its authoritative outcome body and terminal log details, as defined below and in [ADR-0003](../../adr/0003-recipe-sync-outcome-semantics.md). Recipe cron state becomes `failed` for every interruption. Only a genuinely deferred recipe outcome is automatically retried by the admin UI. See [shared request API](idlemmo-requests.md).


Server-only routes called by Cloudflare Cron Triggers. They are not called from the UI.

Sources:
- `app/api/cron/sync-items/route.ts`
- `app/api/cron/sync-recipes/route.ts`
- `app/api/cron/sync-prices/route.ts`
- `wrangler.jsonc`
- `lib/services/sync-state.service.ts`
- `lib/services/sync-r2-snapshots.service.ts`

All cron sync routes require:

```http
Authorization: Bearer <CRON_SECRET>
```

If `CRON_SECRET` is missing or the authorization header does not match, the route returns:

```json
{ "error": "Unauthorized" }
```

with status `401`.

The active schedule is:

| Route | Schedule | Purpose |
|---|---|---|
| `POST /api/cron/sync-items` | Monday 00:00 UTC | Refresh item catalog fields for all known IdleMMO item types. |
| `POST /api/cron/sync-recipes` | Monday 02:00 UTC | Populate missing recipe result links for recipe items, gated on item sync. |
| `POST /api/cron/sync-prices` | Daily 04:00 UTC | Refresh market prices for the next batch of items ordered by oldest check time. |

The retired `POST /api/cron/sync-market` route was removed because it duplicated `sync-items`, was not scheduled, did not update `sync_state`, and its name implied price syncing even though it only refreshed catalog data.

`sync_state` is stored in Cloudflare D1 via `lib/services/sync-state.service.ts`. Cron lifecycle events are also appended to `sync_job_logs` via `lib/services/admin/sync-logs.service.ts`, with `details.source = "cron"`, so the admin Sync Status page can show scheduled runs alongside manual admin runs. The item catalog is stored in Cloudflare D1 via `lib/services/items.service.ts`. Market price history is stored in Cloudflare D1 via `lib/services/market-price-history.service.ts`.

Sync source snapshots are archived best-effort to Cloudflare R2 bucket `immo-web-suite-sources` through `lib/services/sync-r2-snapshots.service.ts`. Snapshot writes do not fail the sync route, and bearer tokens are not stored.

R2 object keys use this prefix:

```text
sync/<job>/<source>/<YYYY-MM-DD>/...
```

---

## POST /api/cron/sync-items

Refreshes catalog fields in `items` for every type in `IDLEMMO_ITEM_TYPES`.

### Data Source

Uses the first admin user row with a non-null `idlemmo_token`, then calls `searchItemsByType(type, token)` for each item type.

### 200 OK

```json
{
  "synced": 4200,
  "types": 42
}
```

### Errors

| Status | Body | Cause |
|---|---|---|
| 401 | `{ "error": "Unauthorized" }` | Missing or invalid cron secret. |
| 500 | `{ "error": "No admin IdleMMO token configured" }` | No admin account has an IdleMMO token. |

### Side Effects

- Upserts D1 `items.hashed_id`, `name`, `type`, `quality`, `image_url`, `vendor_price`, and `synced_at`.
- Archives each fetched item-type payload to R2 under `sync/items/cron/<YYYY-MM-DD>/<type>/`.
- Marks `sync_state.job = "items"` as `failed` if no admin IdleMMO token is configured.
- Marks `sync_state.job = "items"` as `running` before work starts.
- Marks `sync_state.job = "items"` as `done` after the loop completes.
- Appends `failed`, or `started` and `success`/`progress`, events to D1 `sync_job_logs` with `source: "cron"`.
- Logs and continues if one item type fails.

---

## POST /api/cron/sync-recipes

Populates missing `items.recipe_result_hashed_id` values for `RECIPE` rows.

### Gate

Requires D1 `sync_state.job = "items"` to have `status = "done"` and `completed_at` equal to the current UTC date. If the gate fails, the route does not call IdleMMO.

### Data Source

Uses the first admin user row with a non-null `idlemmo_token`, then calls:

```text
GET https://api.idle-mmo.com/v1/item/{hashedId}/inspect
```

for each matching recipe item.

### Pagination

Recipe candidates are read through `getMissingRecipeResultItemIds` in stable
RECIPE catalog page windows. `LIMIT/OFFSET` applies to the full RECIPE catalog
ordered by `hashed_id`, and only rows within that window that still have
`recipe_result_hashed_id IS NULL` are returned. Resolving `recipe_result_hashed_id`
(including the `"NONE"` sentinel) never changes catalog page membership, so later
pages cannot skip eligible rows.

The cron route bounds a single invocation by the full RECIPE catalog page count
(`ceil(countItemsByType("RECIPE") / pageSize)`), including empty candidate
windows. Rows that fail their inspect stay `NULL` for a later invocation but
cannot extend the current run.

The manual `POST /api/admin/sync-recipes` route reports `total` as the missing
rows at call time and `totalPages` from the full RECIPE catalog page count, so
`totalPages` stays stable as `NULL` values are resolved. `total === 0` keeps the
existing skipped response. Snapshot `<page>` path and metadata values refer to
these stable catalog page numbers in both scheduled and manual syncs.

### Outcome semantics (cron and manual)

`outcome` is authoritative for recipe consumers; HTTP status alone is not.
Completed item batches retain HTTP 200, including partial and total business
failure, so the manual caller can continue later stable catalog pages. Control
interruptions retain HTTP 429. Manual outcomes describe only the requested page;
cron outcomes describe the whole invocation. The admin action aggregates persisted
attempt counters across pages/retries and counter-classifies only when processing
completes; a final control interruption dominates, while a recovered deferral does
not force the final outcome to remain deferred. Manual routes never write
`sync_state`.

For a fully attempted batch, `attempted = populated + noData + errors` and
`successful = populated + noData`. Zero attempts are `success` with `noOp: true`;
otherwise zero errors are `success`, zero successes with at least one attempt are
`failure`, and a mix is `partial_failure`. A validated `NONE` write is successful
work with `noOp: false`.

| Outcome | HTTP and response flags | Terminal log | Cron `sync_state` |
|---|---|---|---|
| `success` | 200; `noOp: false` | `success` | `done` |
| Successful no-op | 200; `outcome: "success"`, `noOp: true` | `skipped` with outcome/counters | `done` |
| `partial_failure` | 200; completed counters | `progress` with outcome/counters | `failed` |
| `failure` | 200; completed counters | `failed` with outcome/counters | `failed` |
| `deferred` | 429; `deferred: true`, applicable `retryAfterMs` | `progress` with outcome/counters/reason | `failed` |
| `incomplete` | 429; `deferred: false`, `retryAfterMs: null` | `failed` with outcome/counters/reason | `failed` |
| `cancelled` | 429; `deferred: false`, `retryAfterMs: null` | `failed` with outcome/counters/reason | `failed` |

Shared-admission 429 responses, including queue-related admission failures, are
`deferred`. Batch deadline and upstream 504 are `incomplete`; caller abort and
coordinator 499 are `cancelled`. Control outcomes take precedence over the
counter classifier, preserve completed counters/writes, and prevent further
recipe requests. Control outcomes use `noOp: false`, even before the first
attempt. No route-local retry or fabricated quota cooldown is added.

Only a structurally valid inspect response with `item.type === "RECIPE"`, an
object `item.recipe`, and either explicit `result: null` or a result object with a
non-blank string `hashed_item_id` may write `NONE` or populate a result. Malformed
successful payloads and persistence failures are retryable item errors.
Historical `NONE` rows are unchanged. R2 snapshots remain best-effort.

HTTP-200 business failures are visible through D1/log outcomes but do not fail the
Cloudflare scheduled invocation; this accepted limitation is tracked in Issue
[#190](https://github.com/AimForNuts/immo-vibes/issues/190).

### 200 OK

When skipped by the gate:

```json
{
  "skipped": true,
  "reason": "items sync not completed today"
}
```

When work runs:

```json
{
  "populated": 120,
  "noData": 8,
  "errors": 0,
  "attempted": 128,
  "successful": 128,
  "outcome": "success",
  "noOp": false
}
```

### Errors

| Status | Body | Cause |
|---|---|---|
| 401 | `{ "error": "Unauthorized" }` | Missing or invalid cron secret. |
| 500 | `{ "error": "No admin IdleMMO token configured" }` | No admin account has an IdleMMO token. |

### Side Effects

- Reads recipe candidates from D1 `items` in stable `type = "RECIPE"` catalog page windows, filtering `recipe_result_hashed_id IS NULL` within each window.
- Marks `sync_state.job = "recipes"` as `failed` if no admin IdleMMO token is configured.
- Stores the inspected result item hash when present.
- Stores `"NONE"` only for a validated no-result inspect response, excluding that row from later missing-result runs. Malformed successful payloads remain retryable.
- Archives each successful inspect payload to R2 under `sync/recipes/cron/<YYYY-MM-DD>/<page>/<hashed-id>/`; archival remains best-effort.
- Marks `sync_state.job = "recipes"` as `running`, then `done` only for success/successful no-op and `failed` for partial/total failure or control interruption.
- Appends `failed`, `skipped`, or `started` and terminal `success`/`progress`/`failed` events to D1 `sync_job_logs` with `source: "cron"` and authoritative outcome details.

---

## POST /api/cron/sync-prices

Refreshes market prices for the next batch of local items.

### Data Source

Uses the first admin user row with a non-null `idlemmo_token`, then selects up to 80 rows from `items` ordered by `price_checked_at ASC`. For each item it calls:

```text
GET https://api.idle-mmo.com/v1/item/{hashedId}/market-history?tier=0&type=listings
```

The IdleMMO response includes latest sold records for all tiers, so the route does not make one request per tier.

### 200 OK

```json
{
  "synced": 60,
  "skipped": 20,
  "total": 80
}
```

When there are no local items:

```json
{
  "synced": 0,
  "skipped": 0,
  "total": 0
}
```

### Errors

| Status | Body | Cause |
|---|---|---|
| 401 | `{ "error": "Unauthorized" }` | Missing or invalid cron secret. |
| 500 | `{ "error": "No admin IdleMMO token configured" }` | No admin account has an IdleMMO token. |

### Side Effects

- Updates tier 1 values on D1 `items.last_sold_price`, `items.last_sold_at`, and `items.price_checked_at`.
- Marks `sync_state.job = "prices"` as `failed` if no admin IdleMMO token is configured.
- Marks rows with no tier 1 sale as checked by updating D1 `items.price_checked_at`.
- Inserts tier 1 and higher-tier sales into D1 `market_price_history` with duplicate-sale protection.
- Archives each successful market-history payload to R2 under `sync/prices/cron/<YYYY-MM-DD>/<hashed-id>/`.
- Marks `sync_state.job = "prices"` as `done` for observability.
- Appends `failed`, or `started` and `success`/`progress`, events to D1 `sync_job_logs` with `source: "cron"`. Empty item queues are recorded as `skipped`.

---

## Admin Sync Observability

Manual admin sync routes and scheduled cron sync routes write append-only lifecycle events to `sync_job_logs`. The admin Sync Status page reads these through `GET /api/admin/sync-logs`.
Manual admin sync routes also archive successful source payloads to R2 under `sync/<job>/admin/<YYYY-MM-DD>/`.

| Route | Job | Logged statuses |
|---|---|---|
| `POST /api/admin/sync-items` | `items` | `started`, `success`, `failed`, `skipped` |
| `POST /api/admin/sync-inspect` | `inspect` | `started`, `success`, `progress`, `skipped` |
| `POST /api/admin/sync-prices` | `prices` | `started`, `success`, `progress`, `skipped` |
| `POST /api/admin/sync-recipes` | `recipes` | `started`, `success`, `progress`, `skipped`, `failed` |
| `POST /api/admin/sync-dungeons` | `dungeons` | `started`, `success`, `failed` |
| `POST /api/cron/sync-items` | `items` | `started`, `success`, `progress`, `failed` |
| `POST /api/cron/sync-prices` | `prices` | `started`, `success`, `progress`, `skipped`, `failed` |
| `POST /api/cron/sync-recipes` | `recipes` | `started`, `success`, `progress`, `skipped`, `failed` |

For recipe sync, `details.outcome` distinguishes partial failure from deferral and other terminal outcomes; historical rows without it retain their legacy lifecycle interpretation. Logging failures are caught by the logging service and do not fail the sync request. Their missing-terminal-event risk is tracked in Issue [#192](https://github.com/AimForNuts/immo-vibes/issues/192).
