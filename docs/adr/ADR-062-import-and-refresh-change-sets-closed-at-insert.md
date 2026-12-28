# ADR-062 — Import and refresh change sets are closed at insert

Status: Accepted 2026-11-02 (owner-approved as D-120: pre-pilot review finding P-1, chat
2026-11-02 ~17:10 UTC, `reports/delivery/2026-11-02/day-plan.md` "Added ~17:10"). Design checked
by two parallel independent reviews before coding (claude-opus-5-5 and gpt-6-astra, both PROCEED
WITH CHANGES); the first draft's data migration was replaced by the eligibility rule in decision 3
after both found the deploy-window race (record:
`reports/delivery/2026-11-02/import-sets-and-editor-fixes.md`). Amends
[ADR-052](ADR-052-project-import-provenance-and-bootstrap.md) decision 2 ("The import change set
stays open, as the bootstrap does") and [ADR-056](ADR-056-refresh-import-into-existing-project.md)
commit step 3 ("It stays open, like every change set"). M7 maintenance, D-096 freeze amendment
for this feature only. **No migration.**

## Context

A project import (ADR-050/052) writes one change set with code `IMPORT`, source type `MANUAL`,
`source_reference = project-transfer:sha256:<file hash>` and the reason code, internal reason and
customer explanation taken from the file or entered in the dialog, plus one `PROJECT_IMPORTED`
audit event at the same sequence naming that change set. A refresh (ADR-056) writes one change set
with code `REFRESH`, the same kind of reference and one `PROJECT_REFRESHED` audit event. Both
change sets were left open (`closed_at IS NULL`).

The editing workbench offers every open change set in its Change Set picker
(`src/application/editing-queries.ts`), newest first. After an import or refresh the newest open
change set was the file's. A user who picked it and edited by hand wrote revisions under a change
set that says the change came from file `<hash>` with the file's customer explanation; the
customer Delta report and item history then present those hand edits as part of the file. The
pre-pilot review (T1, P-1) confirmed this; it followed the accepted ADR-052 design.

Facts the design relies on:

- `change_sets_protect` (migrations `0001`, `0013`) allows exactly one update: `closed_at` once
  from null; every other column is immutable. No database rule reads `closed_at` (no revision,
  audit or receipt trigger checks openness); openness is enforced only in the application.
- Every application mutation that names a change set checks it through
  `ProjectService.requireOpenChangeSet` (directly, or via `assertOpenChangeSet` from the planning,
  setup and vocabulary services). Import and refresh insert their own rows and never call it.
- The manual create-change-set API accepts any `code`, `sourceType` and `sourceReference`
  (`project-command-schemas.ts`), so those columns cannot identify file change sets. Only the
  import and refresh services write `PROJECT_IMPORTED` / `PROJECT_REFRESHED`; manual creation
  writes `CHANGE_SET_CREATED`.
- The visibility service already inserts its `SYSTEM` change set closed
  (`created_at = closed_at = transaction_timestamp()`).

## Decision

1. **New import and refresh change sets are inserted closed.** The import commit
   (`project-import-service.ts`) and the refresh commit (`project-refresh-write.ts`) set
   `created_at = transaction_timestamp()` and `closed_at = transaction_timestamp()` on their
   change set insert. All other columns, the rows written under the change set, the audit event,
   the receipt and the replay lookups (which ignore `closed_at`) are unchanged.
2. **Hand edits need their own change set.** After an import or refresh the user selects an
   existing manual change set or creates one (with a reason) before the first manual edit. The
   "Project imported" notice and the refresh success notice say so; the closed-change-set
   rejection message names the remedy ("Select or create another Change Set.").
3. **File change sets are never eligible for manual edits (eligibility rule, no data change).**
   A change set is a *file change set* when an audit event exists with the same `project_id`,
   `change_set_id = change_sets.id`, `project_sequence = change_sets.created_sequence` and the pair
   (`event_type`, `change_sets.code`) equal to (`PROJECT_IMPORTED`, `IMPORT`) or
   (`PROJECT_REFRESHED`, `REFRESH`). A change set is **eligible for manual edits** only when
   `closed_at IS NULL` and it is not a file change set. One shared helper defines this and is used
   at exactly the two places that decide eligibility:
   - `requireOpenChangeSet` rejects an ineligible change set with the same closed-change-set
     error (no write, as today);
   - the editing snapshot's Change Set list (`editing-queries.ts`) lists eligible change sets only.

   Effects: change sets created by imports and refreshes **before** this release, and any created
   by an older runtime during the deploy window or after an image rollback, are treated as closed
   for editing without writing anything. Their stored `closed_at` stays null; history, baselines,
   item history, reports, receipts and replay read provenance, not eligibility, and are unchanged.
   Revisions already written under such change sets (including earlier hand edits) keep their
   change set; history is not reinterpreted.
4. **No migration, no live-data change.** No schema object or row is changed by the deploy;
   image rollback to `bbd9ad3` stays possible without a restore. After such a rollback the old
   runtime would again create open file change sets and offer them; redeploying this release
   makes them ineligible again by decision 3.
5. **Out of scope.** `BOOTSTRAP` change sets (project creation, no file provenance), manually
   created change sets (whatever their code text) and Legacy workbook import change sets
   (`LEGACY_IMPORT`, D-108) keep their current behaviour. The Legacy case has the same provenance
   concern; it is recorded for a separate owner decision. **Amended 2026-11-02 by D-122 /
   [ADR-063](ADR-063-legacy-import-change-sets-closed-at-insert.md):** Legacy workbook import change
   sets are now closed at insert and covered by the decision 3 rule.
6. **Tests.** Integration tests prove: an import and a refresh commit leave their change set
   closed with `closed_at = created_at`; a file change set seeded open (the pre-release shape)
   is absent from the editing snapshot and rejected for estimate, scope, phase, setup and
   vocabulary writes with nothing written; a manual change set with code `IMPORT` or `REFRESH`
   (no file audit event) stays eligible; replay of a committed import or refresh still returns its
   receipt; baselines/history are unaffected. Every existing test and e2e flow that edits under an
   import's change set (`project-refresh.integration.test.ts`, `tests/e2e/project-refresh.spec.ts`,
   seed data, round-trip, vocabulary and legacy-guard tests) creates its own manual change set.
   An e2e flow imports a project, finds no file change set in the picker, creates a change set and
   saves an edit.

## Alternatives

- **Data migration closing existing open file change sets (first draft).** Both design reviewers
  found that the previous runtime keeps serving during `migrate`, so an import or refresh
  committed after the migration's update (or during an image rollback) would stay open forever,
  because a recorded migration never reruns. Fixing that needs downtime plus a post-deploy check,
  and still misses rollback windows; the migration also had to argue an exception from the
  project write protocol (no sequence, no audit). Rejected in favour of decision 3, which covers
  all these cases with no data change.
- **Leave existing open sets as they are.** Every project imported or refreshed before the deploy
  would keep the P-1 defect indefinitely (the app has no close action). Rejected.
- **Eligibility rule only, without closing new sets at insert.** Works, but leaves new rows
  claiming to be open. Closing at insert records the truth for new rows; the rule covers old ones.
- **A user "close change set" action.** New mutation and UI surface under the freeze; the first
  hand edit could still land under the file's set. Rejected.

## Consequences

- Imported and refreshed files keep their exact provenance; hand edits carry their own reason.
- One extra step (select or create a manual change set) before the first manual edit after an
  import or refresh.
- Pre-release file change sets stay stored as open but are ineligible; sets closed at insert are
  distinguishable by `closed_at = created_at`.
- ADR-052 decision 2 and ADR-056 commit step 3 carry a pointer to this ADR.
