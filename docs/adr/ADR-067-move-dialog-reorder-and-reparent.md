# ADR-067 — Move dialog for reorder and re-parent

Status: Proposed 2026-11-03 (not accepted; D-127 / F-007, evening-run task 11; post-pilot design only).

Not scheduled or authorised for implementation. D-096 and the frozen V0 boundary are unchanged.
Recorded base: `f4ab3ee`. Detail, estimates and acceptance outline:
[post-pilot draft, F-007](../planning/POST_PILOT_DESIGN_DRAFTS.md#f-007).

## Context

F-007 asks for a Move dialog choosing a target group and before/after position. Numeric rank editing makes
ordinary rearrangement harder than necessary. The underlying revisioned placement already exists:

- `src/features/editing/scope-editor.tsx` exposes Parent group and numeric Position, excludes descendants
  from parent choices, disables root re-parenting, and submits `scope.revise`.
- `src/application/editing-command-schemas.ts` / `editing-service.ts` and
  `src/app/api/projects/[projectId]/editing/route.ts` accept parent/sort-order revision patches.
  `src/application/project-service.ts` includes `moveScopeSubtree`, a wrapper around `reviseScopeItem`.
- `src/db/schema/core.ts` / `drizzle/0001_m2a_core.sql` store integer non-negative sort order and parent on
  immutable revisions. Sibling sort order is not unique; `src/domain/workspace/project-view.ts` and
  `src/application/hierarchy-queries.ts` break ties by stable ID.
- `src/domain/hierarchy/validate-hierarchy.ts` rejects cycles, missing parents, work-package children and
  active nodes below retired parents. Refresh ordering exists in `src/domain/project-refresh/order.ts`.

There is no dedicated before/after Move dialog or atomic sibling-renumber command. This proposal improves the
existing editing path; it does not introduce stable identity based on placement or extend to cross-project moves.

## Decision (proposed)

1. **One selected scope subtree.** Offer Move for an active, non-root group or work package in Edit with a
   named profile and eligible selected Change Set. Choose an active target group and first/last or
   before/after a direct child. Exclude self and descendants as parents and the moved item as anchor.
2. **Keep integer storage.** Derive current source/target lists in `(sort_order, id)` order, remove the selected
   root, insert at the chosen point and assign contiguous ranks from zero in each affected list. Revise only
   rows whose rank or parent changes. A group moves through its root's parent; descendant placement stays
   relative to it. No-op placement creates no revision or sequence.
3. **One batch mutation.** Add a proposed `scope.move` command to the existing editing route. It carries
   request ID, Change Set, item/base revision, target/base revision, anchor/placement, observed project
   sequence and affected sibling base revisions. The server computes order; the client never submits
   authoritative replacement ranks. Current editing schemas do not yet define this action.
4. **Keep the write protocol.** `READ COMMITTED`, bounded timeout, project-row lock first, replay, then
   base/sequence/target/anchor validation. Check active project, target and anchor membership, eligible set,
   cycles, root rules, leaf work packages and group estimate restrictions on the complete candidate.
   Any stale base, target, anchor or observed sequence returns 409 with no writes; timeout is retryable.
5. **Append exact revisions.** At the next sequence, create one revision per changed item, combining the
   selected root's parent/order changes. Carry forward all associations/resources and phase pins unchanged.
   Update pointers conditionally, record the old/new parent and complete order footprint in audit evidence,
   insert one receipt and advance once. Do not call single-item revise independently for each sibling.
   Renumber **active** siblings only: retired siblings keep their stored rank and get no revision
   (`reviseScopeItem` refuses retired items, `project-service.ts`; retirement is terminal). Active ranks are
   contiguous among active siblings; a mixed active/retired list is tested explicitly.
6. **Preserve history and meaning.** Outline codes stay as stored; no automatic code/path-derived identity or
   renumbering. Estimates, model/lookup versions, inputs/outputs/trace and allocation records do not change.
   Current rollups follow the new tree. Old baseline memberships retain the exact old placement/order.
7. **Accessible UI.** Use a keyboard-reachable dialog with target search, plain before/after text, current/new
   path and affected-count summary. Retain item selection, filters, D-100 Edit intent and selected Change Set
   after save; explain a moved item disappearing under a filter. Cancel changes nothing. Colour is not the
   sole cue; desktop and compact-laptop focus/overflow behaviour are acceptance criteria.

Expected migration: **none** for placement/order. A pure batch planner and application transaction are needed;
an index or grant change would require measured evidence and separate review. Establish a tested operation-size
limit before shipping; oversized moves are refused clearly, not split into partially committed batches.

## Options considered

- **Dialog over a single numeric patch:** smallest change, but tied or adjacent integer ranks cannot always
  express before/after exactly. Keep the existing editor, but do not use this as the full Move algorithm.
- **Atomic integer sibling renumbering:** recommended. Uses current fields and deterministic order, with
  extra revisions proportional to affected sibling lists.
- **Fractional ranks or drag and drop first:** may reduce re-ranking or improve pointer interaction, but
  needs rank migration/compaction or additional accessibility work. Deferred; drag and drop may reuse this command.

## Consequences

- No hard deletion, estimate recalculation, cross-project reference or baseline rewrite. Groups remain pure
  rollups and work packages remain leaves. Source and destination are in the same project only.
- Excludes multi-selection, phase moves, node-type changes, F-003 cross-project copy/move and automatic
  outline numbering. Those are separate decisions, not implied by existing schema extensibility.
- More siblings can mean more revisions. Coordinate full order footprints with ADR-066 so compensation can
  prove every affected base and avoid overwriting later rearrangements.
- Could ship after pilot feedback and separate acceptance under F-20, retaining named local attribution and
  explicit valid actors with `LOCAL_UNVERIFIED`. View/Edit and the profile are not authorization; F-008 must
  later enforce project edit permission in the server service as well as the UI.
- Estimate: **M, 4–7 engineering days**, assuming integer ranks, bounded lists and existing dialog primitives;
  includes batch/concurrency/integrity/browser tests and review fixes, excludes drag and drop and F-003.
- Acceptance proves first/last/before/after, tied ranks, within/between-group moves, subtree identity, unchanged
  estimates/baselines, one revision per entity/sequence, 409s for stale/invalid anchors, atomic rollback,
  request replay and timeout handling. Full isolated gate and both browser widths apply when implemented.

## Open questions for the owner

1. Accept unchanged outline codes and a single-subtree dialog first? Recommended: yes.
2. Retain numeric Parent group/Position fields alongside Move, or replace them after pilot usability evidence?
3. Accept atomic sibling renumbering and a measured maximum move size? Recommended: yes.
4. Which pilot rearrangement examples should define acceptance before scheduling implementation?

Related: [ADR-066](ADR-066-change-log-and-compensating-revert.md), [ADR-068](ADR-068-sign-in-and-roles.md), and
[dependency/owner decisions](../planning/POST_PILOT_DESIGN_DRAFTS.md#cross-feature-dependencies-order-and-owner-decisions).
