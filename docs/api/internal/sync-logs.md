# Internal API - Sync Logs

Admin-only endpoint for recent manual and scheduled sync job events.

Source:
- `app/api/admin/sync-logs/route.ts`
- `lib/services/admin/sync-logs.service.ts`

## GET /api/admin/sync-logs

Returns recent append-only sync job events from D1 `sync_job_logs`, newest first.

### Query Params

| Param | Type | Default | Notes |
|---|---|---:|---|
| `limit` | integer | `50` | Clamped to `1..200`. |
| `job` | string | - | Optional exact job filter, e.g. `items`, `prices`, `recipes`, `inspect`, `dungeons`. |

### 200 OK

```json
{
  "logs": [
    {
      "id": "fbd5b8a0-3aa1-4d87-a8fc-b3e7f07afc88",
      "job": "prices",
      "status": "progress",
      "message": "Price sync SWORD page 2/9: 48 synced, 2 skipped",
      "details": {
        "type": "SWORD",
        "page": 2,
        "pageSize": 50,
        "synced": 48,
        "skipped": 2,
        "total": 421,
        "totalPages": 9
      },
      "userId": "user_123",
      "createdAt": "2026-08-15T12:00:00.000Z"
    }
  ]
}
```

### Errors

| Status | Body | Cause |
|---|---|---|
| 403 | `{ "error": "Forbidden" }` | User is not signed in as an admin. |

## Logged Events

Manual admin sync routes and scheduled cron sync routes write lifecycle events:

| Job | Route | Statuses |
|---|---|---|
| `items` | `POST /api/admin/sync-items` | `started`, `success`, `failed`, `skipped` |
| `inspect` | `POST /api/admin/sync-inspect` | `started`, `success`, `progress`, `skipped` |
| `prices` | `POST /api/admin/sync-prices` | `started`, `success`, `progress`, `skipped` |
| `recipes` | `POST /api/admin/sync-recipes` | `started`, `success`, `progress`, `skipped`, `failed` |
| `dungeons` | `POST /api/admin/sync-dungeons` | `started`, `success`, `failed` |
| `items` | `POST /api/cron/sync-items` | `started`, `success`, `progress`, `failed` |
| `prices` | `POST /api/cron/sync-prices` | `started`, `success`, `progress`, `skipped`, `failed` |
| `recipes` | `POST /api/cron/sync-recipes` | `started`, `success`, `progress`, `skipped`, `failed` |

`sync_job_logs` is stored in Cloudflare D1 through `lib/services/admin/sync-logs.service.ts`.

Cron-generated events include `details.source = "cron"`. Manual admin events include the admin `userId`.

The logging helper catches insert failures and logs them server-side so a logging outage does not block the sync job itself. Missing terminal events remain an accepted best-effort limitation tracked in Issue [#192](https://github.com/AimForNuts/immo-vibes/issues/192).

## Recipe outcome details

Recipe terminal events retain the existing `started`, `progress`, `success`,
`failed`, and `skipped` status vocabulary and add authoritative structured
fields in `details`:

- `outcome`: `success`, `partial_failure`, `failure`, `deferred`, `incomplete`, or `cancelled`.
- `populated`, `noData`, `errors`, `attempted`, `successful`, and `noOp` for the invocation/page.
- Applicable interruption reason and retry information.
- Existing source/user fields and stable-catalog pagination fields where applicable.

`success` with `noOp: true` uses lifecycle status `skipped`; partial failure and
deferral use `progress`; total failure, incomplete execution, and cancellation use
`failed`. Successful no-result `NONE` persistence is successful work, not a no-op.
Consumers should use `details.outcome` when present and fall back to the legacy
status/message for historical rows. Run IDs and persisted whole-manual-run
correlation are intentionally outside this contract (Issue
[#193](https://github.com/AimForNuts/immo-vibes/issues/193)).

## Shared API key deferrals

Non-recipe syncs retain the legacy behavior: a batch paused by shared admission,
deadline, cancellation, or upstream timeout records `status: "progress"`, details
containing `deferred: true` and `retryAfterMs`, and returns 429; cron state becomes
`failed`. Partial writes remain saved.

Recipe sync instead reports `deferred`, `incomplete`, or `cancelled` as described
above. Only shared-admission 429 is `deferred` with `deferred: true` and a retry
delay. Batch/upstream timeout is `incomplete`, and caller abort/coordinator 499 is
`cancelled`; both have `deferred: false` and `retryAfterMs: null`. All retain HTTP
429 compatibility and stop further recipe requests. See [idlemmo-requests.md](idlemmo-requests.md).
