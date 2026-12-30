# Shared IdleMMO requests

All live IdleMMO callers share a Durable Object per API-key fingerprint. See [rate limiting](../rate-limiting.md) for admission, retry, and cancellation rules.

## GET /api/idlemmo/status

Uses the session user's stored token (read server-side from `user.idlemmo_token`; the session payload never carries it). No key or user selector is accepted. Returns 401 without a session, 400 without a token, or 503 if the shared coordinator cannot be read. Responses use `Cache-Control: private, no-store` (errors are also not cached).

```json
{
  "keyId": "96-bit-sha256-fingerprint",
  "remaining": 0,
  "resetAt": 1797552060,
  "blockedUntil": 1797552060500,
  "active": false,
  "waiting": 2,
  "deferred": 1,
  "updatedAt": 1797552000000
}
```

`resetAt` is epoch seconds; `blockedUntil` and `updatedAt` are epoch milliseconds. `remaining: null` means unknown. `active` and `waiting` describe the key's current object, including other tabs and sync jobs. `deferred` is an operational count; it can reset on object restart. Status reads never call IdleMMO.

The dashboard polls this route every three seconds after the preceding poll completes. **Cancel this tab** cancels the local browser queue and aborts its fetches. Other callers continue, and work already accepted by the server can finish.

## Proxy quota errors

Coordinator redirects and runtime/transport exceptions return 502, deadline aborts return 504, and caller cancellations return 499. Only real rate-limit headers or 429 responses set quota cooldown. Redacted failure details are logged server-side. The coordinator uses manual redirect inspection because the deployed Worker compatibility settings reject `redirect: "error"` before sending a request.

Character information/effects/raw, pet synchronization, and dungeon proxy routes preserve `RateLimitError` as HTTP 429 with `{ error, retryAfterMs }`, `Retry-After`, and `Cache-Control: no-store`. Guild/item/raw proxies continue forwarding rate-limit headers. Successful cached app data does not require upstream admission.

`GET /api/market/price/[id]` live fallback and `GET /api/idlemmo/auth-check` also preserve upstream/coordinator 429 responses and headers. They no longer disguise a quota deferral as a successful empty value. Auth-check reports an unknown quota (`null`) when no token is configured.

## Sync deferrals

Price and inspect sync routes retain the legacy behavior of `lib/services/idlemmo-sync.service.ts`: admission exhaustion, cancellation/deadline, or upstream timeout stops the batch with HTTP 429 and `{ error, deferred: true, retryAfterMs }`. Completed writes are retained, a `progress` log is recorded, and cron state becomes `failed` rather than `done`.

Recipe sync preserves HTTP 429 but uses authoritative outcomes instead:

- Shared-admission 429 (including queue-related admission failure): `outcome: "deferred"`, `deferred: true`, and the applicable retry delay.
- Batch deadline or upstream 504: `outcome: "incomplete"`, `deferred: false`, `retryAfterMs: null`.
- Caller abort or coordinator 499: `outcome: "cancelled"`, `deferred: false`, `retryAfterMs: null`.

Terminal recipe logs include the outcome, completed counters, and reason. No further recipe request is made, completed writes remain saved, and no quota cooldown is fabricated. The admin UI retries only genuinely deferred recipe outcomes. See ADR-0003 and `cron-sync.md`.

Catalog cron uses a four-minute budget and stops on quota deferral, keeping completed types and saving the first unfinished type in `sync_state.current_type_index` for the next invocation. Admin catalog paging preserves its existing `{ retryAfterMs }` 429 response. There is no automatic background rescheduling; retry the batch once the shared key resets.
