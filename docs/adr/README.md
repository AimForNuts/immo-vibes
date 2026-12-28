# Architecture Decision Records

ADRs record significant decisions and their verification boundaries. They do not
replace current feature, API, database or game-mechanics documentation. Historical
rationale must not be invented; mark retrospective records as describing the
current implementation. Create a new ADR for a changed decision instead of
rewriting an accepted record's history.

| ADR | Status | Subject |
|---|---|---|
| [0001](0001-runtime-and-service-boundaries.md) | Accepted | Preserve the modular Next.js/Cloudflare runtime and service boundaries |
| [0002](0002-checkout-regression-isolation.md) | Accepted | Validate each PR checkout with isolated local persistence and accounts |
| [0003](0003-recipe-sync-outcome-semantics.md) | Accepted | Explicit recipe sync outcomes with compatible HTTP |

Template for future records: title, status, context, decision, alternatives,
consequences, verification and links to authoritative documentation.
