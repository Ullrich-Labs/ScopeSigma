# ADR-065 — Restore into a new project and single-project backup

Status: Proposed 2026-11-03 (not accepted; D-125 / F-005, evening-run task 11; post-pilot design only).

Not scheduled or authorised for implementation. D-096 and the frozen V0 boundary are unchanged.
Recorded base: `f4ab3ee`. Detail, estimates and acceptance outline:
[post-pilot draft, F-005](../planning/POST_PILOT_DESIGN_DRAFTS.md#f-005).

## Context

F-005 asks to restore only into a new project, preserving the original for inspection, and to provide a
single-project backup for project users. An all-project database replacement can discard unrelated later work.

Current facts, checked against the base:

- `src/application/backup-download-http.ts` / `backup-download-service.ts` capture a fresh full database
  dump and metadata archive. The route has request guards, but no admin-session or project-permission check.
- `scripts/database-recovery.ts` / `scripts/db-restore.ts` restore into a new database, refusing an existing
  target and verifying stored facts. They do not restore one project into the running database.
- `src/contracts/project-transfer.ts` / `src/application/project-export-service.ts` describe current working
  state only. Transfer omits history, Change Sets, audit events, receipts and baselines.
  `project-import-service.ts` recalculates estimates; Refresh is an existing-project mutation, not recovery.
- `src/db/schema/core.ts` / `planning.ts` and migrations `0001`, `0010`, `0016` enforce immutable revisions,
  exact baseline membership, sequence consistency, terminal retirement and latest current pointers.

D-088 / ADR-033 change full-backup naming only. D-104/D-106/D-110 / ADR-050/052/056 remain transfer decisions.
The recovery runbook currently offers separate-database inspection for a purged project. A new-project restore
and a single-project recovery archive are not implemented.

## Decision (proposed)

1. **Separate backup from transfer.** Introduce a versioned, data-only project archive containing complete
   selected-project recovery state: active and retired entities, revisions/owned rows, vocabulary history,
   Change Sets/audit evidence, exact baseline memberships/seals and saved calculations. Include only referenced
   immutable calculator/lookup definitions and necessary attribution. Exclude other projects, credentials,
   sessions and live role grants. Original source files are not promised unless actually inventoried in storage.
2. **Capture coherently.** Read one snapshot; record source project/sequence, format/schema/application versions,
   counts and checksums. Enforce measured byte/expansion/complexity limits. Integrity checks do not establish
   trust in an archive's author. No SQL/code is executed from a project archive.
3. **Restore only into a fresh identity.** Preview source evidence and chosen new code/name, then allocate
   server UUIDv7 identities and an immutable source-to-target map. Remap every typed reference locally;
   never retain cross-project foreign keys or derive identity from codes, titles or paths.
4. **Prove reconstruction before implementation.** Rebuild sequence by sequence in a proposed recovery staging
   state, using one transaction per source sequence. Bootstrap is ADR-019's exception; later transactions
   lock the new project first, check step replay, validate candidates, append revisions and advance sequence.
   Preserve the one-revision-per-entity-per-sequence rule. Existing deferred guards compare inserted revisions
   with the committed project sequence, so inserting all history in one ordinary transaction is not viable.
   No disabling triggers, old-pointer rollback, history update or general restore privilege is proposed.
5. **Preserve recovery fidelity.** Copy stored inputs/components/outputs, rounding, warnings/trace, exact
   model/lookup and phase pins. Recreate whole-project baselines at the corresponding sequences with their
   original phase-resolution modes and complete membership. Refuse unsupported definitions/history rather
   than silently recalculating or dropping it. Never rewrite an existing baseline or published calculator.
   Known guard conflict: `validate_baseline_snapshot()` (`drizzle/0012_d089_phase_resolution_mode.sql`)
   rejects every new `LEGACY_PINNED` baseline (ADR-045). Recreating a pre-D-089 baseline therefore needs a
   narrowly bounded, recovery-only exception to ADR-045 (separate accepted design, a migration replacing that
   function for the staged-restore path only, and tests proving ordinary baseline creation still rejects
   legacy mode). Until such an exception is accepted, archives containing `LEGACY_PINNED` baselines are
   refused, never restored with a changed mode.
6. **Separate imported evidence from live authority.** Preserve original actor/time/assurance evidence and mark
   it as imported; record the initiating restore actor separately. Do not infer verified identity or restore
   sessions/permissions. Source assurance is source evidence, not newly verified destination identity.
   Historical receipt IDs/payloads are evidence, not active global replay keys. `users` is a global table with
   a unique `external_key` (`src/db/schema/core.ts`): reuse an existing user row only on an exact match of ID,
   key, name and identity source; otherwise create a new imported-user row with recorded provenance, never
   overwrite or merge an existing user.
7. **Publish only after verification.** Ordinary list/read/export/edit paths cannot expose the staged project;
   `hidden` alone is insufficient. Final mapped-fact verification precedes atomic publication in View and a
   closed recovery Change Set/audit/receipt. Failures retain resumable staging, with no automatic deletion.
   Source manual Change Sets are usually still open (no command closes them; only import, refresh, legacy
   import and visibility services insert closed sets). Reconstructed sets are inserted open while staged
   (unreachable by ordinary paths) and all closed at publication; the source's open/closed state and
   `closed_at` are kept in provenance, not invented. This is a restore-specific rule, not D-120 / ADR-062.
   New edits need a new manual Change Set. Source and other projects remain unchanged.
8. **Keep the operations boundary.** Existing full dumps are first restored into an isolated recovery database
   by trusted operations, then one project's data-only artifact is extracted. No uploaded dump reaches the live
   SQL restore path. Current owner approval for live-data restoration remains under D-093 / ADR-043.

Expected additive migrations cover staging/publication, immutable recovery provenance/mappings and any necessary
step receipt support. Narrow historical-artifact write grants and compatibility validation need an accepted,
reviewed design; exact names are not decided here. This draft authorises no migration or grant exception.

## Options considered

- **Existing transfer as backup:** simplest, but loses history/baselines and may change calculations. Rejected
  as a recovery promise; Export/Import keep their current purpose.
- **Full dump plus isolated extraction only:** reuses verified recovery but handles every project's data and
  needs privileged operations. Retained as the bridge for existing backups, not project-user self-service.
- **Project recovery archive and new-project reconstruction:** recommended, subject to sequence/guard proof;
  higher cost, but supports project-only artifacts and exact historical evidence.

## Consequences

- Restore never offers an existing destination. The UI distinguishes current-state export, project backup
  and all-project backup.
- **Departure from the approved F-005 wording, for owner decision:** F-005 says the restored project can be
  "inspected and compared with the live project". This design delivers inspection (both projects side by side
  in View); identity-based comparison is not implemented today (baseline comparison is within one project).
  A small comparison option is sketched in the planning draft: a read-only restored-versus-live current-state
  diff keyed by the immutable source-to-target map, reusing the existing delta presentation where possible,
  **M, about 5–8 engineering days on top of the restore estimate**. It is not included in the L estimate.
- Before F-008, project-only capture could be separately approved under F-20; it cannot enforce privacy while
  full backups remain reachable. Recovery stays owner-operated and case-approved. Project-user permissions
  and enforceable admin-only full backups wait for Entra/project authorization and ADR-068.
- View/Edit is not authorization. Pre-sign-in material writes still need a named profile and explicit valid
  actor, storing `LOCAL_UNVERIFIED`; the admin password remains a shared capability, not authentication.
- No hard deletion is added. Failed staging cleanup must respect the existing hidden-project, backup-first,
  password-gated purge; ordinary application deletion remains prohibited.
- Estimate: **L, 20–35 engineering days**, assuming same supported schema family and managed definitions;
  includes feasibility, migrations, recovery tests and review fixes, excludes identity and version conversion.
- Acceptance requires exact mapped history/baseline round trips, no other-project disclosure or mutation,
  replay/interruption/conflict tests, incompatible-archive refusal, grant/migration tests, full isolated gate
  and desktop/compact-laptop browser evidence. No such implementation evidence is claimed by this ADR.

## Open questions for the owner

1. Accept full-history reconstruction subject to proof, or explicitly choose a smaller current-state copy?
2. Which schema compatibility window, history limits and attribution-data retention should be supported?
3. Keep restore owner-operated/case-approved until F-008, with fresh destination grants? Recommended: yes.
4. Accept inspection-only restore for the first slice (a departure from F-005's "compared" wording), or include
   the map-based comparison option (+M)? Recommended: inspection first, comparison as the next slice.
5. Accept refusing archives with `LEGACY_PINNED` baselines until a recovery-only ADR-045 exception is designed?

Related: [ADR-066](ADR-066-change-log-and-compensating-revert.md),
[ADR-068](ADR-068-sign-in-and-roles.md), and the
[dependency/owner decisions](../planning/POST_PILOT_DESIGN_DRAFTS.md#cross-feature-dependencies-order-and-owner-decisions).
