# Security Assurance Remediation Register

Persistent tracker for the 26-finding security assurance programme. Source: a
read-only, 7-domain audit whose results were independently validated by a
second reviewer against the actual files. No Critical or High findings remain
after validation: **7 Medium, 19 Low** (L13 does not exist in the supplied
report and is intentionally not tracked).

All findings are also tracked as individual GitHub issues (`security` label,
#209–#234). Issue bodies are sanitized because this repository is public;
detailed session notes stay out of the repository.

## Severity / classification

- Confirmed defects: findings verified by independent re-read of the cited files.
- Suspected findings: kept with reduced confidence; correction is implemented
  independently of the unverified upstream/external behaviour.
- Coverage gaps and posture items are labeled as such (not defects).

## Delivery model

- Waves per approved plan; two planned implementation lanes (execution is serialized, see below); one branch per ticket,
  published via the guarded publisher. **Sandbox constraint:** file-editing
  tools are restricted to the coordination worktree, so implementation is
  serialized through that worktree (one branch checked out at a time); review,
  QA and planning run in parallel.
- Authentication, authorization and persistence tickets require independent
  review plus executable QA on the exact final SHA and manual merge approval.

## Waves

1. Authentication and data protection: M1, M2, M3, L1, L2, L17
2. Authorization and validation: L4, L5, L6, L7, L8, L9
6. Close-out (after all waves): L20
3. Application hardening: M4, M5, L3, L18, L19
4. CI/CD and infrastructure: M6, L10, L11, L12, L16
5. Dependency management: M7, L14, L15

## Sequencing constraints (shared files)

- `lib/auth.ts`: M1 → M2 → L19
- Admin route/service: M3 → L5; L2 after M1 (dashboard layout); L1 → L8 → M4
  (preferences/server actions); L4/L7 (market files) → L9; CI file: L10 → L11
  → L12 → M6; `package.json`: L14 → L15 → M7; L20 last (covers final
  behaviour of the other fixes).

## Register

| ID | Issue | Wave | Classification | Owner | Branch | Status | Dependencies | PR | QA | Next action |
|---|---|---|---|---|---|---|---|---|---|---|
| M1 | #209 | 1 | Confirmed defect | backend-developer | fix/sec-m01-token-handling | IN_PROGRESS | none | — | — | implement |
| M2 | #210 | 1 | Confirmed defect | backend-developer | fix/sec-m02-token-storage | READY | after M1 (lib/auth.ts) | — | — | queue |
| M3 | #211 | 1 | Confirmed defect | fullstack-developer | fix/sec-m03-admin-safeguards | READY | none | — | — | queue |
| M4 | #212 | 3 | Confirmed defect | backend-developer | fix/sec-m04-write-limits | READY | after L8 | — | — | queue |
| M5 | #213 | 3 | Confirmed defect | backend-developer | fix/sec-m05-security-headers | READY | verify framework nonce/header support first | — | — | queue |
| M6 | #214 | 4 | Confirmed defect | tech-lead | chore/sec-m06-deployment-controls | READY | after L10–L12; environment gate needs owner-side GitHub settings | — | — | queue |
| M7 | #215 | 5 | Confirmed defect | fullstack-developer | chore/sec-m07-dependency-governance | READY | after L14/L15; coordinates with #204 | — | — | queue |
| L1 | #216 | 1 | Confirmed defect | fullstack-developer | fix/sec-l01-preferences-session-user | READY | before L8 | — | — | queue |
| L2 | #217 | 1 | Confirmed defect (hardening) | fullstack-developer | fix/sec-l02-server-page-guards | READY | after M1 (layout) | — | — | queue |
| L3 | #218 | 3 | Confirmed defect | fullstack-developer | fix/sec-l03-cron-constant-time | READY | none | — | — | queue |
| L4 | #219 | 2 | Confirmed defect | fullstack-developer | fix/sec-l04-market-param-validation | READY | before L7 | — | — | queue |
| L5 | #220 | 2 | Confirmed defect | fullstack-developer | fix/sec-l05-generic-error-messages | READY | after M3 | — | — | queue |
| L6 | #221 | 2 | Confirmed defect | fullstack-developer | fix/sec-l06-guild-in-chunking | READY | none | — | — | queue |
| L7 | #222 | 2 | Confirmed defect | fullstack-developer | fix/sec-l07-upstream-id-validation | READY | after L4 | — | — | queue |
| L8 | #223 | 2 | Confirmed defect | fullstack-developer | fix/sec-l08-action-schema-validation | READY | after L1; before M4 | — | — | queue |
| L9 | #224 | 2 | Suspected defect | tech-lead | fix/sec-l09-character-proxy-roster | READY | after L7; local guard independent of unverified upstream | — | — | queue |
| L10 | #225 | 4 | Confirmed defect | fullstack-developer | chore/sec-l10-ci-pinning-permissions | READY | first CI change | — | — | queue |
| L11 | #226 | 4 | Confirmed defect | fullstack-developer | chore/sec-l11-cf-token-scoping | READY | after L10; owner approves token creation | — | — | queue |
| L12 | #227 | 4 | Confirmed defect | fullstack-developer | chore/sec-l12-build-secret-scoping | READY | after L11 | — | — | queue |
| L14 | #228 | 5 | Confirmed defect (hygiene) | fullstack-developer | chore/sec-l14-shadcn-dev-dep | READY | first package.json change | — | — | queue |
| L15 | #229 | 5 | Confirmed defect (hygiene) | fullstack-developer | chore/sec-l15-engine-constraints | READY | after L14 | — | — | queue |
| L16 | #230 | 4 | Accepted limitation / posture | tech-lead | chore/sec-l16-staging-posture-docs | READY | none | — | — | docs update |
| L17 | #231 | 1 | Confirmed defect | fullstack-developer | fix/sec-l17-reset-link-logging | READY | none | — | — | queue |
| L18 | #232 | 3 | Suspected defect | fullstack-developer | fix/sec-l18-neutral-auth-responses | READY | verify pinned framework behaviour first | — | — | queue |
| L19 | #233 | 3 | Suspected defect | backend-developer | fix/sec-l19-auth-hardening-config | READY | after M2; verify pinned defaults first | — | — | queue |
| L20 | #234 | close-out | Confirmed coverage gap | fullstack-developer | test/sec-l20-authorization-coverage | READY | last | — | — | queue |

Statuses use the agreed lifecycle (BACKLOG → READY → IN_PROGRESS → IN_REVIEW →
QA → PR_OPEN → AWAITING_APPROVAL → MERGED → DEPLOYED → CLOSED; BLOCKED or
NOT_APPLICABLE where applicable).

## Checkpoints

- 2026-12-30: Programme started. Base reconciled at `9473e71` (origin/master,
  PR #207 merge). 26 sanitized issues created (#209–#234). Sandbox constraint
  identified and delivery model adapted (sequential implementation in the
  coordination worktree). M1 implementation started.
