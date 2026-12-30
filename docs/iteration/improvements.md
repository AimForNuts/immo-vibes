# Improvement Backlog

This backlog captures project improvements discovered from the current file inventory and existing docs. It is intentionally product-and-engineering focused so future iterations can pick a thin slice, update the relevant spec, and ship it through the normal PR workflow.

Priority labels:

- **P0**: correctness, security, deploy health, or data integrity.
- **P1**: high leverage for maintainability, user value, or operational visibility.
- **P2**: polish, expansion, or developer experience.

---

## Recommended Next Moves

| Priority | Area | Improvement | Why It Matters |
|---|---|---|---|
| Done | Documentation | Bring `app/api/README.md` up to date with all current admin, cron, item zone, dungeon, pet, and market behavior. | Completed in `feat/project-docs`; route discovery now reflects the current route files and calls out remaining detailed-doc gaps. |
| Done | API docs | Add missing internal API docs for admin zones/users/items/dungeons routes and cron routes. | Completed in `feat/admin-api-docs`; detailed docs now cover admin items, users, zones, existing dungeon sync docs, and cron sync routes. |
| Done | Sync jobs | Retire `app/api/cron/sync-market/route.ts`. | Completed in `feat/admin-api-docs`; the duplicate unscheduled route was removed in favor of `sync-items`. |
| P1 | Admin world data | Implement real enemy and world boss sync or clearly mark the pages/routes as manual/picker-only. | Placeholders and historical schema designs exist; no tracked migrations provision these tables. |
| Done | Auth | Password recovery uses better-auth reset tokens and optional Resend delivery. | See `lib/auth.ts`, `lib/services/password-reset-email.ts` and the recovery forms. |
| P1 | Validation | Audit route handlers for consistent boundary validation. | Reuse `lib/validation/api.ts` or an equivalent; Zod is not a direct application dependency. |
| Done | Tests | Cover market price fallback/cache behavior and gear stat tier calculations. | `tests/unit/market/price-route.test.ts` and `tests/unit/gear/gear-stats.test.ts`. |
| Partial | Observability | Extend existing `sync_job_logs` with run IDs, counters and recovery semantics where needed. | TD-02 adds recipe outcome/counter details. Run correlation, stale-running recovery and terminal-log durability are tracked in Issues #193, #188 and #192. |
| P2 | i18n | Add a translation completeness check for `messages/en.json` and `messages/pt.json`. | Prevents missing UI copy as features expand. |
| P2 | Docs | Add short README files for Forge Planner, Dashboard Home, Settings, and Characters to match existing feature READMEs. | Several major areas have docs, but not all feature folders do. |

---

## Product Improvements

### Dashboard Home

- Add per-card loading/error states that distinguish stale cached character data from fresh API failures.
- Add a "last refreshed" affordance for character cache freshness.
- Expand shortcut card options as new feature areas become stable.
- Consider a compact account health panel: API token valid, primary character configured, latest sync status.

### Characters And Pets

- Add a clearer pet stat provenance model: API-synced stats, manually entered stats, and derived combat contribution.
- Add "last synced" warnings when pet data is old.
- Provide a comparison view between character base stats, pet contribution, and gear contribution.
- Add tests around pet sync upsert behavior and pet stat PATCH validation.

### Market Browser

- Add more explicit empty states for tabs with no synced data, no search results, and price cache misses.
- Add sorting for price, quality, type, and first-seen date where the DB query supports it efficiently.
- Add a bulk inspect/sync status indicator on item detail cards.
- Cache crafted-by lookup responses or include recipe relationships in the item detail route when efficient.
- Improve admin zone association feedback after save, including stale zone list handling.

### Investments

- Add alert thresholds and notification-ready metadata, even if delivery channels come later.
- Add chart ranges beyond latest-history lookup: 7d, 30d, all-time.
- Add "tracked tier" editing without deleting/re-adding an item.
- Add unique user/item/tier constraints if not already enforced at the schema level.

### Forge Planner

- Add save/load planner lists.
- Support material availability input so users can see missing quantities.
- Add recipe filters by level requirement, quality, result type, and material name.
- Link required materials back to market detail/price views.

### Gear Calculator

- Add a dedicated comparison mode for two presets.
- Add derived totals from character + pet + gear, not just gear where applicable.
- Add import-from-current-character gear if the IdleMMO API exposes enough equipment data.
- Add tests for slot constraints, weapon style behavior, and tier modifier edge cases.

### Combat Planner

- Surface assumptions near outputs: formulas, missing enemy stats source, stance/scaling inputs.
- Add shareable presets for common enemy/character/stat configurations.
- Add coverage for enemy scaling hooks and edge cases around missing static enemy stats.
- Explore using DB-backed enemies when the admin enemy lifecycle is complete.

### Dungeons Explorer

- Add dungeon run outcome explanations so users can see which stat or threshold is limiting them.
- Add loot EV estimates using market prices where data exists.
- Add member/non-member effect comparison, since membership is already cached on characters.
- Add tests for full readiness calculations beyond pure difficulty helpers.

### Admin Panel

- Add a sync history table instead of relying only on current `sync_state`.
- Add dry-run previews for destructive admin operations.
- Add clearer permissions documentation for every admin route.
- Complete enemy/world boss data lifecycle: sync, edit, associate, view, test.
- Add bulk item actions with progress and cancellation semantics.

### Settings And Account

- Add API token validation status and timestamp.
- Add a primary character selector populated from the token instead of requiring manual ID entry.
- Add account deletion/export affordances if the product needs them.

---

## Engineering Improvements

### Documentation Consistency

- Keep the API inventory and `docs/api/internal/` contracts synchronized with routes.
- Add a "docs required when touching this area" checklist to feature READMEs.
- Keep current behavior separate from historical designs such as `docs/gear-comparison.md` and `docs/PLAN.md`.
- Use `docs/testing.md` for the test strategy/coverage map and `docs/adr/` for significant decisions; avoid duplicate manuals.

### Architecture And Separation Of Concerns

- Continue extracting complex UI-adjacent business rules into `lib/domain/`, `lib/services/`, or feature-local `lib/` modules.
- Review larger orchestrator components for pure functions that can be tested independently.
- Keep route handlers thin: auth/session, validation, service call, response shaping.
- Prefer shared service modules for admin CRUD where route handlers currently duplicate patterns.

### Data And Sync Reliability

- Extend the existing persisted `sync_job_logs` with run id, started/completed timestamps and structured counters where current events are insufficient.
- Add rate-limit metrics per IdleMMO endpoint.
- Document retry/backoff behavior in one place and keep admin/cron implementations aligned.
- Add idempotency notes for each sync route.
- Define expected recovery behavior after partial sync failures.

### API Validation

- Standardize query parsing and request body validation for internal APIs.
- Document response envelopes for list routes: pagination, filters, rows, errors.
- Add tests for invalid input on key APIs, especially admin mutations.
- Ensure all user-specific routes verify ownership before reading or mutating data.

### Testing

Existing market/gear calculations, cron outcomes, local D1 investment ownership,
login, market interactions, dungeon efficiency and route-specific smoke coverage
are mapped in `docs/testing.md`. Remaining work:

- Add unit tests for dashboard preference validation and admin filtering/pagination.
- Add integration tests for pet sync/stats and admin zone associations.
- Add functional coverage for Forge, gear presets/interactions, settings persistence,
  investments UI and admin-authenticated pages.
- Add accessibility and deterministic visual regression checks without live-data churn.

### Developer Experience

- Keep `README.md`, `docs/project-map.md` and `docs/testing.md` as the documentation index; do not add a duplicate `docs/README.md`.
- `npm run test:regression` provides isolated integration/browser checks; consider a typecheck shortcut separately.
- Keep the README's local environment template current; test/deploy secrets stay in their documented environments. The delivery guard intentionally rejects committed `.env.*` files.
- Add a local setup note for symlinked `node_modules` inside worktrees.
- Consider a small route inventory script that regenerates an API route list for docs review.

### Internationalization

- Add a CI check that all locales contain the same keys.
- Track hardcoded user-facing strings in feature areas that are not fully translated.
- Document namespace conventions for new message keys.

### Security And Permissions

- Create an admin route permission matrix.
- Audit all admin mutations for role checks and ownership checks.
- Avoid exposing raw upstream API details to clients unless needed.
- Review user deletion and character dissociation flows for cascade behavior and irreversible action confirmation.

### UI And Accessibility

- Add keyboard and focus-state checks for modals, dropdowns, and admin table actions.
- Ensure loading, empty, and error states exist for every data-heavy page.
- Check responsive behavior for dense admin and market UIs.
- Add accessible labels for icon-only actions if any are missing.

### Deferred engineering debt (phases 3+)

These are confirmed observations, not authorization to change behavior. See the
characterization tests and `docs/testing.md` before proposing a correction.

| Priority | Area | Outstanding task |
|---|---|---|
| In final review | Auth schema | Reconcile better-auth's expected `user.banned` and related plugin columns through a reviewed append-only migration (#200): `0014_auth_admin_plugin_columns.sql` adds `user.banned`, `user.banReason`, `user.banExpires` and `session.impersonatedBy`; regression coverage in `tests/unit/auth/auth-schema-compatibility.test.ts`; pending review and merge. |
| Done | Recipe sync | Correct OFFSET pagination over the shrinking missing-result set via stable RECIPE catalog page windows (TD-01). |
| Done | Recipe sync outcomes | TD-02 implements ADR-0003 and merged through PR #205 (`7deabd1`); master workflow run `52398947044` passed type/build, remote migrations, deployment and production smoke. Pre-existing shell overflow is Issue #203. |
| P1 | Frontend | Retry incomplete market loads and prevent character refresh failures from being announced as success. |
| P1 | API contracts | Characterize malformed numeric parameters before standardizing parsing; preserve approved response contracts. |
| P1 | Account admin | Characterize partial email/password update failure and error exposure before changing behavior. |
| P1 | Accessibility | Preserve Space activation and other keyboard/focus behavior while closing identified gaps. |
| P2 | Data access | Measure narrower market projections and review overlapping price-history indexes without editing old migrations. |
| P2 | Operations | Verify cron schedule/configuration parity and unknown-trigger handling without changing UTC schedules. |

---

## Documentation Gaps To Close

| Gap | Suggested File |
|---|---|
| Dashboard home behavior | `app/(dashboard)/dashboard/README.md` |
| Settings/account behavior | `app/(dashboard)/dashboard/settings/README.md` |
| Characters/pets behavior | `app/(dashboard)/dashboard/characters/README.md` |
| Forge Planner behavior | `app/(dashboard)/dashboard/forge-planner/README.md` |
| Deployment and cron operations | Keep `docs/deployment/cloudflare.md`; a separate operations manual is unnecessary |

---

## Candidate Iteration Specs

These are good candidates for future `docs/specs/YYYY-MM-DD-*.md` files before implementation:

- Password recovery flow.
- Admin sync observability and sync run history.
- Enemy/world boss sync lifecycle.
- Market price history charts and alerts.
- Gear preset comparison.
- Dungeon loot expected-value planner.
- Route/API documentation completion.
- i18n hardcoded-string cleanup.

---

## How To Use This Backlog

For each improvement:

1. Pick one thin outcome.
2. Write or update a short spec in `docs/specs/`.
3. Update `docs/project-map.md` with the target files and data.
4. Implement in a worktree branch.
5. Add focused tests.
6. Update this backlog when the item is done or re-scoped.
