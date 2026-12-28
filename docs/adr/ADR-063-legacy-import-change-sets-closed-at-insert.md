# ADR-063 — Legacy workbook import change sets are closed at insert

> Workbook-import operations and implementation requirements: **Superseded by ADR-089 (D-167)**, 2026-11-13. [Retirement decision](ADR-089-retire-legacy-workbook-import.md). Calculator behavior, historical evidence and stored-provenance compatibility remain in force.

Status: Accepted 2026-11-02 after dual design review (claude-opus-5-5 and gpt-6-astra, both
PROCEED WITH CHANGES, changes applied; record
`reports/delivery/2026-11-03/legacy-import-sets-closed.md`) (owner-approved as D-122: night plan 2026-11-03 item A1, chat
2026-11-02 ~20:40 UTC, recommended in the 2026-11-02 day report). Amends
[ADR-062](ADR-062-import-and-refresh-change-sets-closed-at-insert.md) decision 5 (Legacy workbook
import change sets out of scope) and extends its decision 3 rule. M7 maintenance, D-096 freeze
amendment for this feature only. **No migration, no live-data change.**

## Context

ADR-062 (D-120) closed transfer import and refresh change sets at insert and made every *file
change set*, old or new, ineligible for manual edits through one audit-provenance rule
(`eligibleForManualEdits()` in `src/application/manual-change-set.ts`), used by the write guard
(`ProjectService.requireOpenChangeSet`) and the editing snapshot's Change Set list
(`editing-queries.ts`). Its decision 5 left Legacy workbook import change sets out of scope with
the same provenance concern, for a separate owner decision. The owner approved closing them on
2026-11-02 (night plan A1).

A Legacy workbook import (`LegacyImportService.commit`, CLI `scripts/legacy-import-commit.ts`;
also fixture and performance seeders: `synthetic-review-workspace.ts`, `synthetic-delta-workspace.ts`,
`tests/e2e/seed-data.ts`, `scripts/m7-performance.ts`, `scripts/m7-vocabulary-performance.ts`) writes, at one project sequence:

- one change set with `code = LEGACY-<sourceVersion>` (not a fixed text), `reason_code =
  LEGACY_IMPORT`, `source_type = LEGACY_IMPORT`, `source_reference = <adapterVersion>:<package
  sha256>`, internal reason "Commit approved legacy import preview", `closed_at` null;
- one `legacy_imports` row naming that change set;
- one `LEGACY_IMPORT_COMMITTED` audit event with the same `project_id`, `change_set_id` and
  `project_sequence`.

A user who picks that change set in the editor and edits by hand writes revisions that history,
item history and the Delta report present as part of the workbook import (P-1 for Legacy).

Facts the design relies on (in addition to those listed in ADR-062):

- Only `LegacyImportService.commit` writes `LEGACY_IMPORT_COMMITTED` (checked 2026-11-02,
  `grep` over `src/` and `scripts/`). The manual create-change-set API accepts any `code` and
  `sourceType` including `LEGACY_IMPORT` (`project-command-schemas.ts`) but writes
  `CHANGE_SET_CREATED`, so neither code nor source type alone identifies a workbook import.
- Legacy refresh stays deferred (ADR-056): after its commit, nothing in the application writes
  under a Legacy import change set again. Receipt replay runs inside the locked transaction before
  the mutation's guards and ignores change set eligibility. N7 also gives the CLI (after a command-shape check) a read-only
  receipt replay before re-analysis or global writes, matching the project, command, reviewed
  preview hash, source-byte hash and local actor; new CLI requests check
  project existence read-only, then preview/source binding, blocking issues, hierarchy and
  advisory D-119/sequence/duplicate/first-import reads before global user/definition writes, retaining the locked transaction's full receipt comparison.
- The Legacy commit inserts its change set, `legacy_imports` row, mappings, revisions and audit
  event directly and never calls `requireOpenChangeSet` or `assertOpenChangeSet`
  (`legacy-import-service.ts`), so inserting the set closed cannot reject the import's own writes;
  the `change_sets_closed_after_creation` check accepts `closed_at = created_at`.
- The rule binds the event to the change set by `change_set_id = change_sets.id`, so it does not
  depend on creation sequences being unique (no database constraint enforces that; one mutation
  per sequence does). The `source_type` condition is redundant with the event check but keeps the
  pair shape of ADR-062.
- Guided-tour practice projects do not use the Legacy importer
  (`tour-practice-service.ts` → `synthetic-editing-workspace.ts`).
- **Live, read-only check 2026-11-02 ~23:35 UTC** (served checkout, `psql` in the live postgres
  container inside `BEGIN READ ONLY … ROLLBACK`): three Legacy import change sets exist, all
  open, all `LEGACY-260722` at sequence 2 with both the audit event and the `legacy_imports` row:
  `DEMO-M5`, `DEMO-REVIEW`, `M5-SOURCE-REVIEW`. None has any audit event at a later sequence
  naming it (no hand edit was ever saved under them). Each project keeps at least one other open
  change set (DEMO-M5 3, M5-SOURCE-REVIEW 2, DEMO-REVIEW 1).

## Decision

1. **New Legacy import change sets are inserted closed.** The Legacy commit sets
   `created_at = transaction_timestamp()` and `closed_at = transaction_timestamp()` on its change
   set insert, as ADR-062 decision 1 does for import and refresh. Code, reason, source type and
   reference, the `legacy_imports` row, mappings, revisions, audit event, receipt and replay are
   unchanged.
2. **The file-change-set rule gains the Legacy pair.** A change set is a file change set when an
   audit event exists with the same `project_id`, `change_set_id = change_sets.id`,
   `project_sequence = change_sets.created_sequence` and one of the pairs
   (`PROJECT_IMPORTED`, `code = IMPORT`), (`PROJECT_REFRESHED`, `code = REFRESH`) or
   (`LEGACY_IMPORT_COMMITTED`, `source_type = LEGACY_IMPORT`). The Legacy pair uses the fixed
   source type because the code varies with the source version. The rule stays in the one shared
   helper and is still used at exactly the two eligibility points (write guard: same
   closed-change-set error, nothing written; editor list: eligible sets only).
3. **Existing Legacy import change sets** (the three live ones, and any created by an older
   runtime during the deploy window or after an image rollback) become ineligible for manual
   edits without writing anything. Their stored `closed_at` stays null; history, baselines, item
   history, reports and receipts are unchanged. Users edit those projects under a manual change
   set (select an existing one or create one with a reason), as after a transfer import.
4. **Not file change sets:** manually created change sets whatever their code, reason or source
   type (including `source_type = LEGACY_IMPORT` without the audit event) and `BOOTSTRAP` change
   sets keep their behaviour.
5. **No migration, no live-data change, no new notice.** No schema object or row changes; image
   rollback to the previous release stays possible without a restore (the old runtime would again
   offer open Legacy sets until this release is redeployed). The Legacy importer is CLI-only and
   prints its receipt; the editor simply no longer lists the set, and a write naming it gets the
   existing message ("Closed Change Sets cannot receive mutations. Select or create another
   Change Set.").
6. **Tests.** Integration tests prove: a Legacy commit leaves its change set closed with
   `closed_at = created_at`; a Legacy import change set seeded open (pre-release shape) is absent
   from the editing snapshot and rejected for estimate, scope, phase, setup and vocabulary writes
   with nothing written; a manual change set with `source_type LEGACY_IMPORT`, reason
   `LEGACY_IMPORT` and code `LEGACY-…` (no audit event) stays eligible; replay of a committed
   Legacy import still returns its receipt; a manual edit committed under an open Legacy import
   set before the release still replays its receipt for the same request id with nothing written,
   a new request naming that set is rejected, and its revisions keep their change set; existing ADR-062 cases still hold. No existing test, script
   or fixture writes under a Legacy import's change set (checked by both design reviews); any found
   during implementation creates its own manual change set. `tests/e2e/download-backup.spec.ts`
   picks the first offered Change Set on DEMO-REVIEW without writing; it now gets `BOOTSTRAP`.
   An e2e or API assertion checks that DEMO-REVIEW's editing snapshot lists no `LEGACY-…` set and
   still lists `BOOTSTRAP`.

## Alternatives

- **Identify by the `legacy_imports` row instead of the audit event.** Equally unforgeable (only
  the importer writes it), but a second provenance source next to ADR-062's audit rule. Rejected
  for one rule shape; live data has both for every Legacy set.
- **Data migration closing the three live sets.** Same deploy-window/rollback gap ADR-062
  rejected, plus a live-data rewrite needing separate approval. Rejected; the rule needs none.
- **Match `code LIKE 'LEGACY-%'`.** Code text is free in manual creation and not the import's
  identity. Rejected.

## Consequences

- Workbook imports keep exact provenance; hand edits carry their own reason.
- On `DEMO-M5`, `DEMO-REVIEW` and `M5-SOURCE-REVIEW` the Legacy import set disappears from the
  editor's Change Set list after deploy; their other open sets remain.
- ADR-062 decision 5 and D-120 carry a pointer to this ADR; `docs/06_VERSIONING_AND_DELTA.md`,
  `docs/14_REPOSITORY_ARCHITECTURE.md` and the handoff describe Legacy sets as closed at insert.
- Operator guide (L-9a): no text change needed; it touches a Legacy project only read-only
  (optional DEMO-M5 comparison).
