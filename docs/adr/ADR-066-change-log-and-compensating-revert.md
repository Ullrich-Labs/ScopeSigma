# ADR-066 — Global change log and compensating revert

Status: Proposed 2026-11-03 (D-126 / F-006, evening-run task 11; post-pilot design only). Decision 1, a
read-only history, accepted for one project at a time on 2026-11-28 by D-199 (see the
[amendment](#amendment-2026-11-28-read-only-project-history-accepted-d-199)); decisions 2–7 stay proposed.

Decisions 2–7 are not scheduled or authorised for implementation; D-199 amends D-096 for decision 1 only.
Recorded base: `f4ab3ee`. Detail, estimates and acceptance outline:
[post-pilot draft, F-006](../planning/POST_PILOT_DESIGN_DRAFTS.md#f-006).

## Context

F-006 asks for a read-only application-wide log of Change Sets/audit events, followed by compensation of a
mistaken Change Set as a new Change Set, itself revertable, with 409 on conflicting later work.

- `src/db/schema/core.ts` stores Change Sets, immutable audit events and mutation receipts. A Change Set's
  creation sequence does not bound all its edits: later mutations may reuse an eligible open set.
- `src/application/scope-history-queries.ts` / `src/features/scope/item-history.tsx` provide bounded item
  history; displayed values/collections can be incomplete. They are not an authoritative inverse payload.
- `src/application/manual-change-set.ts` applies D-120/ADR-062 and ADR-063 file-provenance exclusions.
  Current editing exposes Change Set creation, not a close/revert command.
- `drizzle/0001_m2a_core.sql` permits one-way Change Set closing and prohibits retirement reversal.
  `0010_bp2_current_revision_consistency.sql` requires current pointers to name the latest immutable revision.
  `0016_vocabulary_revisions.sql` also makes vocabulary retirement terminal.

A global log, compensation relation and general revert engine are not implemented. Audit summaries and receipt
payloads cannot be assumed to contain complete before-state. Restoring pointers or deleting rows would violate
ADR-002/007/010/013 and the project write protocol.

## Decision (proposed)

1. **Read-only log first.** Provide bounded, stable keyset pagination of Change Sets across accessible projects,
   with per-set events/revisions, actor/reason/source and sequence range. Global ordering uses timestamp and
   unique ID, not incomparable project sequences. Receipt payloads are not a public log. Purge records remain
   a separate admin record, never a reversible project event.
2. **Fix the target.** Revert only closed sets. Add an explicit manual-set close operation under the project
   lock with actor, request replay, lifecycle Change Set/audit/receipt and one sequence. Closing is one-way
   and not itself a reversible content operation. No later manual edits may use the closed target.
   Under D-100 other Edit sessions may still hold the closed set as their selected Change Set: their next
   write is refused by the existing eligibility check without writing, and the UI says the set was closed
   and asks the user to choose or create another set (draft input kept). Tested explicitly.
3. **Define the eligible subset honestly.** Initially support reversible edits to existing active scope,
   estimate and phase state, vocabulary renames and moves with a complete sibling footprint. Refuse creation,
   retirement, mixed unsupported sets, bootstrap/import with new entities, baseline creation, purge,
   publication and permission/policy operations. Never silently compensate only the easy parts of a set.
   Reversing retirement is prohibited; retiring a creation would not itself be revertable. Broader lifecycle
   support needs another accepted decision. Read-only detail still shows unsupported sets and the reason.
   Sets that are already inserted closed are classified explicitly: transfer import and refresh (D-120 /
   ADR-062) and legacy workbook import (ADR-063) create or retire entities and are unsupported initially;
   project hide/unhide sets (`project-visibility-service.ts`, ADR-049) are list organisation, logged but
   never revertable through this feature.
4. **Resolve full before/after state.** Gather every revision belonging to the target across all its sequences,
   with owned associations and dependencies. Collapse repeated target edits to the state before the first
   and after the last. If another set intervened on the same entity, refuse as an interleaved conflict.
   Do not use truncated history presentation, field names in audit summaries or display identity as truth.
5. **Preview and conflict gate.** Bind target, observed sequence, complete footprint, base revision IDs,
   dependencies, before/after values and totals to a fingerprint. Commit starts `READ COMMITTED`, locks the
   project first, checks request replay, then validates closure, fingerprint, observed sequence and bases.
   Affected current pointers must equal the target's final revisions. A later edit back to the same value
   still conflicts. Include parents, phases, vocabulary, estimates and sibling order in dependency checks.
   Any stale/conflicting state returns **409 and writes nothing**; there is no force/automatic merge option.
6. **Compensate by insertion.** Validate the complete candidate against hierarchy, group/leaf/estimate,
   allocation and retired-association rules. Copy exact preceding estimate artifacts with their stored
   model/lookup pins, inputs, components, outputs, warnings and trace; do not recalculate through today's model.
   The restored inputs are still re-checked against today's write guards without recalculating, including the
   D-119 / ADR-061 blank-type/unknown-size guard (invariant 23); an artifact saved before a guard existed that
   fails it refuses the whole revert. Phase allocations and resource assignments keep ADR-045 §4 semantics:
   a compensating write pins the **current** revision of the same stable phase (`planning-service.ts` rejects
   stale pins), with the historical pin recorded in the footprint; a phase retired since is a 409 conflict.
   Exactly restoring an old phase pin would need a separately accepted exception to ADR-045, not proposed here.
   Unsupported artifacts block the whole operation; candidate invalidity caused by later reference, allocation
   or name changes is a 409 conflict. No partial compensation is saved.
7. **One new sequence.** Insert a closed compensating Change Set and at most one new revision per affected
   entity, copied owned rows, conditional pointers, immutable same-project target/footprint relation, audit
   event and receipt, then advance once. No old revision, receipt, baseline or set membership is changed.
   Compensation can be compensated through the same rules; never erase the chain. Refuse no-op/duplicate
   compensation at a superseded chain position, while committed same-request replay still returns its result.

Expected additive migrations: immutable compensation relation/footprint, project composite keys/indexes and
any narrowly required close/artifact append grants. These are proposed, not existing schema objects. Old sets
qualify only when stored evidence proves the complete reversible footprint; do not fabricate backfill inverses.
Extend project backup/restore/purge inventories for new project-owned records. No SQL calculation trigger or
event-sourcing architecture is introduced.

## Options considered

- **Log only:** useful low-risk first slice; leaves compensation explicitly deferred.
- **Old-pointer reset, deletion or whole-database rollback:** violates immutability/latest pointers or loses
  unrelated work. Rejected.
- **Validated compensating Change Set:** recommended with explicit eligibility and no partial/force path.
  More work, but history and later non-conflicting work remain intact.

## Consequences

- An old sequence is not restored wholesale. Unrelated later edits may remain after a fresh preview, while
  affected/dependent changes block compensation. Conservative entity-level conflicts are intentional initially.
- Log browsing works in View; compensation needs a separate Edit confirmation and reason. Maintain selection,
  filters and D-100 intent. View/Edit grants no authority.
- Before F-008, the log could ship after separate approval within F-20: every reachable client sees all
  projects. Recommend waiting for sign-in for general multi-user compensation; any earlier use needs explicit
  owner scope/risk acceptance, named local profile and explicit actor, stored `LOCAL_UNVERIFIED`.
- With F-008, filter log rows/counts before pagination and recheck authorization at preview, commit and replay.
  An admin password or local name is not a project permission. D-093 restore approval is unchanged.
- Estimate: **L, 12–20 engineering days**, including **S, 3–5** for the read-only log, bounded eligibility,
  migrations, browser/integrity tests and review fixes. Universal lifecycle reversal is excluded.
- Acceptance includes repeated/interleaved edits, exact inverse and inverse-of-inverse, old calculation
  artifacts and unchanged baselines, current-guard refusal of an old blank-type/unknown-size artifact,
  allocation re-pinning to the current phase revision (including after an unrelated phase edit, and through
  inverse-of-inverse), a closed set still selected by another Edit session, import/visibility sets shown as
  unsupported, unsupported/mixed/no-op refusal, stale dependency 409s, timeout/replay,
  project isolation, pagination under concurrent writes, full isolated gate and both browser widths.

## Open questions for the owner

1. Accept an initial reversible-edit subset and visible refusal of irreversible/mixed sets? Recommended: yes.
2. Accept explicit closing and conservative entity/dependency conflicts rather than field-wise merging?
3. Should log-only delivery precede sign-in, and should general compensation wait for F-008? Recommended: yes.
4. If universal Undo is required, which separate lifecycle decision should be explored without weakening V0?

Related: [ADR-065](ADR-065-restore-into-new-project-and-single-project-backup.md),
[ADR-067](ADR-067-move-dialog-reorder-and-reparent.md), [ADR-068](ADR-068-sign-in-and-roles.md), and
[dependency/owner decisions](../planning/POST_PILOT_DESIGN_DRAFTS.md#cross-feature-dependencies-order-and-owner-decisions).

## Amendment 2026-11-28: read-only Project history accepted (D-199)

D-199 accepts **decision 1 only**, scoped to one project at a time (#760).
Decisions 2–7 (closing, eligibility, before/after resolution, preview, compensation) stay proposed and unbuilt.

- **What is shown.** A **History** workspace tab for the open project, newest first: one entry per Change Set (creation
  time, person, reason code, internal reason, customer explanation when set, origin, open or closed, a summary such as
  "three items revised, one estimate created"), its audit events on expansion, baseline creation (name, version label,
  snapshot sequence) and, in signed-in mode only, sharing changes (granted, role changed, invitation accepted,
  removed). Pending invitations show "pending invitation", never the address. Every current audit event type has a
  plain-language label in `src/shared/project-history-events.ts`; an unknown type shows its stored name. A source-scanning
  unit test fails when a new event type appears in `src/` without a label.
- **Ordering.** A Change Set sits at its creation time and keeps that position when a later edit reuses it while open;
  its summary and "Last change" time grow instead. Keyset paging uses (timestamp, unique key) with the exact
  microsecond timestamp in an opaque cursor, so pages neither repeat nor skip existing entries while new ones arrive.
  This differs from decision 1's "sequence range" wording: per-event sequences are shown on expansion instead.
- **Filters.** Person, date range and kind (items, estimates, phases, vocabulary, project setup/import/copy/refresh,
  baselines, sharing) apply per event: a Change Set matches when at least one of its events satisfies every set
  filter together (that person, that kind, inside the range). Days between a set's creation and a later reuse with no
  activity do not match. Baselines and sharing changes match by their creator or the person who granted or ended
  access, and by their own time.
- **Display identity.** Item codes and titles come from the revision the event names (scope items and phases directly;
  estimates through their item's revision at that sequence) and are labelled "as of this change"; vocabulary and project
  events show the name recorded in the audit summary, labelled "as recorded"; otherwise "current name". Only named
  summary fields are read; summaries are never shown raw and are not treated as complete before/after state. Selecting
  an item opens the existing item history; there is no second history logic.
- **Boundaries.** One application-layer read-only query module (`project-history-queries.ts`) in a read-only,
  repeatable-read transaction with a statement timeout; route handlers validate, call it and serialize. No writes,
  no project lock, no change to the write protocol, no new logging and no migration: on a synthetic 5,000-event project
  among nine neighbours the project-scoped audit reads use the existing `audit_events_project_sequence_index`.
  Access: signed-in users need Viewer access or better (the existing read rule, including visible templates); local mode
  follows the existing read rules. Every statement is project-scoped; a Change Set of another project is not found.
- **Not included.** An application-wide log across projects, export of the log, calculator publication history (not
  project data), receipt payloads and revert.
