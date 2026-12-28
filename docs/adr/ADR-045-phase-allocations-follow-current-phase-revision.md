# ADR-045 — Phase allocations follow the current phase revision

Status: Accepted 2026-10-31 for owner-approved D-089 (2026-10-30, reconfirmed
2026-10-31). Independent claude-opus-5-5 high review: ACCEPT WITH CHANGES, all
findings applied. Owner approved Q3 and Q4 on 2026-10-31; Q1 and Q2 follow the
recommendations under the owner's D-089 approval. Partially supersedes D-021 /
ADR-005 for working-state resolution. M7 maintenance.

## Context

Allocations and resource assignments already contain both `phase_id` and
`phase_revision_id`. Current queries use the saved revision even after the project
phase changes. Full-system review F-3 found stale demand durations and split FTE
buckets; F-8 found revision-keyed delta rows with UUID labels. F-19 requires
3,000-item COMMIT proof whenever integrity functions change. Evidence: review at
`origin/task/full-system-review-v0:reports/delivery/2026-10-31/FULL_SYSTEM_REVIEW.md`;
design base `74097efd0fc78517247c6efed6dc55d0530b48ea`.

## Decision

### 1. Resolve working state by stable phase at the read sequence

Retain both stored columns and their composite foreign keys. The saved
`phase_revision_id` remains immutable provenance of the association, not the
working-state resolution rule. Resolve its `phase_id` to the latest revision with
`project_sequence <= S`, where S is the single pinned project read sequence.
Select that revision by the existing `(project_id, phase_id, project_sequence)`
unique index. Never use today's stable-row pointer for a historical S.

Use one project-scoped, set-based phase map for allocations, resources, labels,
dates and durations. Concurrent phase edits after S cannot leak into the response.
Missing resolution is an explicit integrity error, never a dropped row or fallback
to the saved pin. A phase-less qualitative requirement remains phase-less.
DTOs distinguish saved provenance from effective revision and observed edit context;
forms observe the effective revision without replacing unchanged saved pins (§4).

This preserves revisioned phase attributes (invariant 5), immutable associations
(6), direct historical evidence in revisions and membership (7–8), and at most one
revision per entity/sequence (10). A sequence view is project context at S; an
individual revision's history still shows exactly its stored associations and pins.
Working sequence views, including pre-upgrade sequences, adopt this resolution.
Show a visible notice that historical demand is re-resolved and can differ from
what appeared then; baselines remain the formal record (owner Q3).

Rejected alternatives:

- Store only `phase_id`: removes save-time evidence and complicates old baselines.
- Re-pin dependants on phase edit: artificial revisions/fan-out; in-place edits violate immutability.
- Join today's pointer: breaks sequence-pinned reads and historical stability.
- Keep D-021 working semantics: contradicts D-089 and leaves F-3 unresolved.

### 2. Baselines freeze their resolution semantics and exact phase membership

Add immutable `baselines.phase_resolution_mode` with two meanings:

- `LEGACY_PINNED`: every allocation/assignment resolves its saved phase revision,
  exactly as before. This applies to every already-captured baseline, even when its
  `baseline_phase_revisions` row points at a newer revision than the saved pin.
- `CAPTURED_PHASE`: resolve by stable phase through that baseline's exact
  `baseline_phase_revisions`, never through live pointers or a later sequence.
  All baselines created after activation use this mode.

The existing scope/estimate membership captures unchanged owned association rows;
existing phase membership captures every phase revision at the locked sequence.
Together with the mode, these are sufficient to reproduce dates, labels, FTE
buckets and duration-derived demand. No new membership table, per-association
snapshot row, cached demand value, or backfill membership row is needed.
New baseline creation still locks the project first, validates the whole state,
captures exact revisions, and commits without advancing the project sequence.

Old baselines, including mixed saved revisions of one stable phase, keep their
per-assignment durations and legacy revision buckets. Their ledger legs and
numerical results never change. F-8 changes summary grouping/presentation, not
captured amounts. Existing stored reports are not regenerated or rewritten.
Mixed-mode A/B comparisons declare each side's mode. For each legacy resource leg,
compute a **non-authoritative** companion demand using that side's own captured
phase membership and unchanged assignment units. Its difference from saved-pin demand
is the reconciling **legacy pinning effect**; never replace or add to stored legs.
Let L be authoritative demand, C the companion demand (C=L for captured mode),
and E=C−L. Show `L_A + E_A + (C_B−C_A) − E_B = L_B`; for legacy A/captured B this
is `A(legacy) + pinning effect + real change = B`. The real-change term compares
contexts at A/B, separating interval phase/assignment changes from old pinning.
Annotate each leg and reconcile summaries; unknown durations stay unknown rather
than zero; qualitative legs have no numerical effect. Never invent an interval
Change Set for a pre-A pinning effect.
Example: 0.2 FTE pins r1 (9,600 minutes, 32 h), while A captures r2 (14,400 minutes,
48 h). B captured at r2 gives `32 + 16 + 0 = 48`; with r3 (19,200 minutes) edited
in (A,B], it gives `32 + 16 + 16 = 64`. The companions never redefine baseline facts.

### 3. Additive schema and migration

One new forward migration after `0011`; leave historical SQL unchanged:

1. Stop application writers/readers for the coordinated migration/runtime cutover.
   Acquire the migration's table locks; audit current pointers, seals and membership
   with the existing checks. Refuse corrupt history without repairing it.
2. `ALTER TABLE baselines ADD COLUMN phase_resolution_mode text NOT NULL
   DEFAULT 'LEGACY_PINNED'`. Use PostgreSQL's constant fast default: existing tuples
   receive the logical value through metadata, with no `UPDATE` or heap rewrite.
   Verify unchanged table relfilenode and old column contents in upgrade tests.
3. Add `baselines_phase_resolution_mode_valid` CHECK allowing exactly
   `LEGACY_PINNED` and `CAPTURED_PHASE`; then DROP the column default. Inserts must
   state the mode explicitly. Mirror the final no-default column/check in Drizzle.
   Hand-write the SQL and commit a matching snapshot/journal: raw `drizzle-kit
   generate` would add `NOT NULL` without a default, failing on existing rows.
   Require clean `pnpm db:check` and clean/upgrade migration tests. No new FK/index.
4. Replace only `validate_baseline_snapshot()`, retaining its current-sequence check;
   require `NEW.phase_resolution_mode = 'CAPTURED_PHASE'` for future inserts.
   Keep trigger `baseline_snapshot_current` attached. Legacy values arise only from
   the metadata default on pre-existing rows, not new application writes.
5. Leave `assert_complete_baseline_membership(uuid, uuid, bigint)` from `0009`
   unchanged. Its exact phase set (lines 39–49), composite association FKs and
   monotonic revision-sequence guards already imply captured phase-ID membership.
   An extra association scan is redundant and increases F-19 risk. Do not require
   saved pins to equal captured phase revisions in either mode.
6. Keep deferred `baseline_membership_complete_and_sealed`, its once-per-baseline
   `seal_complete_baseline()` and assertion unchanged. Preserve seal restrictions,
   membership immutability/sealed-insert triggers and `baselines_immutable`, which
   already protects the new column. Preserve revision/association immutability,
   pending-owner/current-state/latest-pointer/sequence guards, uniqueness and project
   isolation, including `phase_allocations_phase_revision_fk` and
   `scope_resource_assignments_phase_revision_fk`.
7. Commit the migration, then start the compatible runtime. An image rollback after
   migration fails closed on baseline creation: old inserts omit the NOT NULL mode
   with no default, even before a new-mode baseline exists. Old reads also cannot
   interpret captured-mode baselines. Test both boundaries and require this note
   in the deploy procedure (ADR-039): use a compatible image/roll forward; a restore
   needs owner approval. Never relabel baselines or restore a permissive default.

No existing row is rewritten, deleted or re-pinned; no new historical association,
membership or seal is inserted. The new column supplies interpretation metadata.
Reject any generated rewrite/backfill; validation scans do not authorize data rewrites.
Record mode in the creation result (capture receipt), baseline detail and report
audit payloads. `BaselineService` writes no audit/receipt rows today; existing
`audit_events` / `project_mutation_requests` guards require a pending sequence.
The immutable baseline row is durable capture evidence; do not use those mutation
tables or weaken their guards for a no-sequence capture.

### 4. Writes and phase retirement boundary

[ADR-112](ADR-112-phase-retirement-and-milestones.md) adds terminal retirement and milestone fields to this model.

Phase create/revise/import mutations only create the affected phase revisions and
update their pointers, with their Change Set, audit and receipt. Name, date,
duration, calendar, hierarchy and order edits never revise dependent scope items,
estimates, allocations or resource assignments. Derived demand changes are explained
by the phase Change Set; require a meaningful reason for a duration change that
changes demand hours. Refresh dependent workspace/FTE queries after phase saves.

Explicit association edits still revise their owner once. Under the project lock,
match unchanged associations by allocation target/resource type + stable phaseId
and values, ignoring phaseRevisionId: allocation basis/value/resolved hours or resource
units (Decimal equality, including null semantics). Preserve matched saved pins,
even if a form submits a newer observed revision. New/changed associations compare
observed context to the current phase revision, then save that current pin.
Update `planning-service.ts:651–658,726`, `editing-service.ts:76–80` and
`project-service.ts:1201–1219` together: their preservation checks include exact pins
today. Stale observed context is `ConflictError` / HTTP 409 in preview and commit,
not `ValidationError` (currently HTTP 422, not 400); malformed references remain
validation failures. Recommended Q4 policy: phase conflicts apply only to added or
changed associations, so unrelated saves can carry unchanged pins across a phase
edit. Owner base-revision conflicts always remain. Preserve idempotency, lock timeout,
one revision per owner/sequence and import preview's project-sequence guard.

There is no phase lifecycle column or retired phase revision today; authority
document 00 explicitly excludes phase retirement. No retire-phase command exists;
step 2 adds no lifecycle schema, controls, command, or retirement resolver. Retirement
requires a separate owner scope decision. Missing phase resolution remains the
integrity error in §1; test it without inventing a future lifecycle state.

### 5. Calculation, delta and UI

- In `src/application/`, `scope-workspace-queries.ts` and `planning-queries.ts`
  resolve phase context at pinned S; `editing-queries.ts:69` separates saved pins
  from effective choices/context. `baseline-service.ts` preflight/candidate/capture
  and reconstruct/detail paths plus `baseline-queries.ts` use the proper working
  or baseline mode. Update `synthetic-*` workspaces and their expectations.
  `project-plan-queries.ts` already resolves latest phase revisions at S and needs
  no change. Keep raw revision-history associations/pins unchanged.
- `src/domain/workspace/project-view.ts:90–94` constructs Daily View FTE buckets
  (F-3); update it with the shared aggregation contract and all DTO consumers.
- `aggregate-fte.ts` receives resolved phase context. Working/captured-mode buckets
  key by `resourceTypeId + phaseId`, asserting one effective revision/duration per
  stable phase in that context. Preserve an explicit legacy aggregation path for
  old baseline revision buckets; do not feed mixed legacy durations to the new
  single-revision assertion. Keep Decimal precision and existing rounding rules.
- Demand hours remain independent FTE units × authoritative working minutes / 60;
  no duration/calendar inference from dates. Null duration means unknown, zero
  duration means zero, qualitative requirements have no numeric contribution, and
  independent units may exceed 1. Estimate effort and commercial values never change.
- `src/domain/delta/compare-baselines.ts` resource summaries key by `resourceTypeId + phaseId`
  (explicit unassigned sentinel). Preserve each exact A/B leg, saved/effective
  revision evidence and side-specific hours. Annotate revision numbers, names,
  duration/date changes and resolution modes; legacy sides may have multiple
  revision annotations. Sum the legs without forcing one duration onto a mixed side.
  Carry the per-legacy-leg companion values and reconciled pinning-effect bridge
  from §2 into the UI, CSV and `src/domain/delta/baseline-report.ts` (Markdown).
- Compare allocations by stable phase, target, basis and stored hours; assignments
  by resource type, stable phase and units. Effective revisions are phase-context
  annotations, not `PHASE_ALLOCATION_CHANGED` or fabricated assignment edits.
  Show phase changes/Change Sets even when owner revision IDs are unchanged.
  In particular, `materialScope` / classification at `compare-baselines.ts:126–144`
  must compare resource phaseId instead of phaseRevisionId to avoid false MODIFIED.
  Do not attribute engineering effort to a phase-only change.
- Captured A/B example: unchanged 0.2 FTE over 9,600 → 14,400 minutes gives
  32 → 48 demand hours, +16 h and zero FTE-unit delta in one row. Allocation hours
  and all five effort metrics stay unchanged. Rename/date-only edits affect
  annotations only; legacy A uses its saved duration, not its phase-list duration.
- `validate-estimate.ts:187–206` reconciliation is unchanged: reject over-allocation
  and reconcile required targets. Duration never rescales allocation hours;
  only phase-reference/context validation around that pure arithmetic changes.
- UI and report labels show resource name and phase name, with readable A/B revision
  annotations, never a raw revision UUID in the label. Full identities remain in
  explicit evidence details. Item `lastChange` currently considers only scope and
  estimate revisions (`scope-workspace-queries.ts:132–149`); show the effective phase
  Change Set/reason/sequence in the FTE popover so a demand change is explained.
  Update DTOs, popovers, editors, delta screen/CSV/Markdown and help together.

## Acceptance and implementation slices for step 2

Ship only after all slices pass in the task's isolated quality container with
`VERIFICATION_MILESTONE=m7 docker compose --profile tools run --rm --build quality`:
lint, typecheck, unit/DB tests, E2E, build, schema check and clean migrations.

1. **Resolution contract/domain:** explicit working/captured/legacy contexts and
   pure aggregation/delta changes. Unit tests cover stable grouping, mixed legacy
   revisions, exact legs/reconciliation, null/zero durations, qualitative and >100%
   units, name/date-only changes, and the 32 → 48 example. Gate: domain tests and
   compatible contracts; no partial production activation.
2. **Persistence/capture:** hand-written additive SQL with matching Drizzle snapshot,
   mode writes/receipt metadata and mode-aware reads/preflight; unchanged sealing.
   Gate: `pnpm db:check`, clean migration and upgrade from pre-change stale-pin
   fixtures; old revisions, associations and memberships unchanged; equality of
   report legs, per-assignment demand, totals and phase ledger. F-8 resource summaries
   are expected to regroup, so regenerated report payload byte equality is not a gate.
   Test §2's `32 + 16 + 0 = 48` (no intervening phase/assignment change) and
   `32 + 16 + 16 = 64` (real phase edit), preserving A's stored 32 h leg; cover
   legacy effects on both sides, mixed pins and unknown durations. Domain mode-switch
   fixtures cover no Change Set in (A,B]; DB fixtures advance B via an unrelated
   project change, preserving baseline uniqueness per project sequence.
   Run a `pg_dump` / `pg_restore` round trip into a fresh isolated database, verifying
   both modes, memberships, seals, exact demand/legs/totals and bridge annotations.
   Test old-runtime baseline inserts fail closed after migration and captured-mode
   reads require a compatible runtime; include the rollback limit in deploy guidance.
   Restricted-role tests reject mode edits, omitted/invalid/legacy new modes,
   missing/cross-project phase membership, incomplete seals, late membership inserts,
   and corrupt latest pointers at COMMIT; existing integrity negatives still pass.
3. **Working reads/writes:** shared sequence resolution and invalidation. DB tests
   save allocations/resources, capture A, then edit phase name/dates/duration without
   re-saving items: one FTE bucket, new demand, identical owner IDs/rows. Read S before
   and after the edit, including a phase commit injected after sequence pinning;
   assert no mixed context. Capture B; re-read A and compare A/B after another phase
   edit. Include legacy/legacy, legacy/captured and captured/captured baselines,
   changed-association stale context 409 at preview/commit, unchanged carry-forward
   despite concurrent phase edits, stale owner 409, replay and cross-project rejection.
   Test effective-context submissions retain old saved pins when values are unchanged,
   while new/changed rows save the current pin; assert no writes on conflicts.
4. **UI/docs/integrated proof:** E2E at 1440×900 and 1280×720 saves an assignment,
   edits its phase, checks updated labels/dates/demand without item save, captures
   and compares baselines, then verifies A unchanged and one annotated resource row
   without UUID labels, the pinning-effect bridge, phase Change Set in the FTE
   popover and the pre-upgrade sequence notice. Test missing-resolution integrity
   errors; no phase-retirement command/control/resolver or speculative rejection test.
   Update docs 04, 06, 07, 09, 10, 14, partially superseded ADR-005,
   `src/domain/calculators/synthetic-regression.test.ts`, `docs/help/CALCULATOR_AND_ALLOCATION_HELP.md`,
   M4B/M5/M6/operator guides, deploy procedure and handoff; orchestrator annotates
   D-021/D-089 in the register. No scheduling/leveling work.

F-19 is a mandatory standing DB gate, extending
`current-estimate-validation.integration.test.ts`: use 3,000 mixed work packages
with estimates, allocations and quantitative assignments across shared phases;
time actual COMMIT separately for import, phase edit and post-edit baseline seal.
Run with normal planning and forced custom plans/stale small-table statistics,
retaining the existing 15-second statement/COMMIT bound and restoring diagnostic
table options in `finally`. Assert a phase edit creates no dependent revisions,
new memberships are complete, and results reconcile. Record total and COMMIT times,
fixture counts, database/runtime versions, base/head and failures in delivery
evidence; investigate regressions without disabling triggers or raising limits.
Also time 3,000-item workspace reads, Daily View bucket derivation and planning FTE
reads before/after phase edit, recording query counts, timings and correctness
against the same fixture; prevent per-assignment database reads and split buckets.

Review: independent **claude-opus-5-5, high effort** for design and implementation;
record actual model/effort, base/head, findings, fixes and re-verification, not self-check.

## Owner questions (answered 2026-10-31)

1. Accept this storage/mode design before step 2? **Recommend yes**: additive mode
   metadata preserves existing baselines while sequence resolution implements D-089.
2. Should phase retirement enter this task? **Recommend no**: V0 excludes it and
   there is no retire-phase command; keep lifecycle work outside this design.
3. Accept re-resolved demand in time-travel views of pre-upgrade sequences, which
   may differ from what was shown then? **Recommend yes**, with a visible notice;
   baselines remain the formal historical record.
4. Should a concurrent phase edit 409 an unrelated estimate/assignment save?
   **Recommend 409 only when that save adds/changes the affected association**;
   unchanged associations retain saved pins; owner base-revision conflicts stay.

