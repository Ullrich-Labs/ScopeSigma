# ADR-059 — Rename and retire controlled vocabulary entries

Status: Accepted 2026-11-01 for owner-approved D-113. Design checked by two parallel
independent reviews (claude-opus-5-5 xhigh; gpt-6-astra high, Fast): both PROCEED WITH
CHANGES; all changes applied (record: `reports/delivery/2026-11-01/vocabulary-rename-retire-review.md`). Amends D-098 /
[ADR-046](ADR-046-project-setup-screen-and-vocabulary-batch.md) decision 3 (add-only).
Completes the compatibility gate of [ADR-056](ADR-056-refresh-import-into-existing-project.md)
decision 12 (E28) when the refresh import is on `main`. M7 maintenance.

## Context

Tags, dimension values (for example a Machine value) and resource types are immutable,
unrevisioned rows (`tags`, `project_dimension_values`, `resource_types`, each protected by
`reject_immutable_row_change`). Scope item revisions, baselines and the Delta ledger point at
them by stable id. A typo in a name is permanent and a wrong entry can only stay unused
(ADR-046). D-113 asks for rename and retirement through Change Sets while history, baselines
and deltas stay exact.

What must stay exact today:

- **Baselines and baseline comparisons** read vocabulary labels by joining the live rows
  (`baseline-queries.ts`, `baseline-service.ts`). That is exact only because the rows never
  change.
- **The Delta ledger and the customer report** group by stable id (`compare-baselines.ts`:
  machine buckets by value id, tag summaries by tag id, resource summaries by resource type id)
  and take display labels from the sides.
- **Transfer exports** carry the whole current vocabulary; the refresh import (ADR-056) matches
  vocabulary by stored key and uses the *current* dictionary as its base.

## Decision

### 1. Scope

Renamable and retirable: **tags**, **dimension values** and **resource types**. Project
dimensions themselves (for example `machine`) are out of scope: renaming or retiring a
dimension changes the Machine column contract (F-15) and is not needed for typo fixes.
Phases, scope items and estimates keep their existing editing.

What a rename changes:

| Entry | Renamed field | Fixed (identity / technical) |
|---|---|---|
| Tag | `name` | `category`, stable id |
| Dimension value | `label` | `dimension_id`, `key`, sort order, stable id |
| Resource type | `name` | `key`, sort order, stable id |

Technical keys stay fixed because the transfer format and the refresh import match by them and
the UI already hides them under *Technical details*. A tag has no separate key: its stored
matching key is `category` plus `storedTagName(name)`, so a tag rename changes its transfer
matching key (covered by E28, decision 8).

### 2. Revisioned definitions with a current mirror

Each of the three tables gets a revision table:
`tag_revisions`, `project_dimension_value_revisions`, `resource_type_revisions`.

- Columns: `id` (server UUIDv7), `project_id`, the entry id, `change_sequence` (bigint > 0),
  `change_set_id`, the renamable field (`name` / `label`; tags also `normalized_name`),
  `lifecycle_state` (`ACTIVE` | `RETIRED`), `created_by`, `actor_assurance`, `created_at`.
- Composite foreign keys `(project_id, entry_id)` to the stable row and
  `(project_id, change_set_id)` to `change_sets` keep project isolation.
- `UNIQUE (project_id, entry_id, change_sequence)`: at most one revision per entry per sequence.
- Revision rows are immutable (`reject_immutable_row_change`, with the existing ADR-049 purge
  exception).
- Each revision table gets the same two sequence checks as the existing revision tables
  (0001 `validate_scope_revision_sequence` / `validate_scope_revision_pending_sequence`
  pattern): before insert, `change_sequence` must be the project's next sequence; deferred to
  commit, it must equal the committed `projects.change_sequence`.
- A deferred constraint trigger checks at commit that every inserted revision is its row's
  `current_revision_id`, so the current mirror always equals the latest revision.

The stable rows get:

- **Immutable originals:** `original_name` (tags, resource types) / `original_label`
  (dimension values), backfilled from the current value by the migration. A before-insert
  trigger on each stable table sets the original from the inserted current value and rejects
  an insert with `lifecycle_state <> 'ACTIVE'` or a non-null `current_revision_id`, so all
  insert paths (setup batch, planning/project services, legacy import, project import) stay
  correct without each setting it.
- **Current mirror:** the existing `name` / `normalized_name` / `label` columns become the
  current value. New `lifecycle_state` (default `ACTIVE`) and `current_revision_id` (nullable;
  null means "never revised", so the originals are current), with a composite deferrable
  foreign key `(project_id, id, current_revision_id)` to the revision table like
  `scope_items_current_revision_fk`.
- The immutability trigger on each stable table is replaced by a guard trigger: an UPDATE may
  change only the mirror columns, `lifecycle_state` and `current_revision_id`; the new
  `current_revision_id` must name a revision of the same row, stamped with the project's next
  sequence, whose stored field and lifecycle equal the new mirror values; a `RETIRED` row cannot
  change at all (retirement is terminal); DELETE stays rejected except under the ADR-049 purge
  authorisation.

Keeping the existing columns as the current mirror means every current-state read (workspace,
editor, filters, exports) shows the current name without change, and the existing unique
tag constraint (`tags_project_category_name_unique` on `storedTagName`) backs up tag
uniqueness. Resource type names and dimension value labels have no database uniqueness; the
application checks them under the project row lock (decision 3). No backfill revision is needed: an entry without
revisions has had its original value since creation.

**As-of resolution (exactness).** The label and lifecycle of an entry at project sequence S are
those of its revision with the greatest `change_sequence ≤ S`, or the originals with `ACTIVE`
if there is none. Revisions are immutable and stamped with the sequence of the mutation that
wrote them under the project row lock, so no revision with sequence ≤ S can appear after S
is committed. One pure domain function (`resolveVocabularyAsOf`) implements this; it is
unit-tested and used by every historical read. Baselines therefore need no new membership
table: `snapshot_sequence` plus immutable sequence-stamped revisions determine the labels
exactly. **Invariant 8** (a baseline references exact revision ids) is kept for the revisioned
scope, estimate and phase state it governs. Vocabulary revisions are display metadata of
stable ids that those revisions already reference; the guards above (next-sequence insert,
commit-sequence check, forward-only current pointer to the latest revision, terminal
retirement, originals fixed on insert) make the as-of lookup a pure function of
`snapshot_sequence`, so it identifies exactly one vocabulary revision (or the original) per
entry. An entry created after S has no associations at S and is not shown at S; the resolver
returns "absent" for entries whose creation sequence is unknown only when asked for an entry
that no revision at S references, which cannot happen.

**Every read pinned to a sequence resolves labels as of that sequence**; the current mirror
serves only pickers, the setup screen, write validation and uniqueness. Reading labels as of
the pinned sequence also closes the race where a rename committed after the pin would show a
newer label. The label lookup is loaded once per read, not per item.

| Read | Labels used |
|---|---|
| Pickers, setup screen, write validation, export (reads current state in one snapshot) | current mirror (with a *Retired* marker) |
| Workspace and scope reads pinned to a sequence (`HierarchyQueries.atSequence`, `/scope?sequence=`, `/scope/{id}?sequence=`, `/plan?sequence=`, planning rollups) | as of that sequence |
| Baseline snapshot and detail, baseline comparison sides, Delta ledger, customer report (screen, xlsx, Markdown, CSV) | as of each baseline's `snapshot_sequence` |
| Item History | as of the viewed sequence |

**Delta grouping and labels.** Grouping stays by stable id, so a rename never splits a group,
never creates an added/removed leg and never changes any amount. A summary row's label is
the label on the later side (B) if the entry exists there, otherwise the A label. When A and B
labels differ, the screen and the customer report show `B label (renamed from A label)` using
the shared plain-language glossary. A and B are the comparison's sides, not
necessarily chronological, so the wording is neutral: `B label (called "A label" in A)` where A
is the A baseline's display name. Each side's label comes from that side's dictionary as of its
sequence whether or not the entry is assigned there; if the entry did not exist at B's sequence
(B older than A), the A label is used. Every summary carries side-specific labels; the customer
report uses them instead of rebuilding tag labels. The rule lives in the pure comparison domain function
(today labels are picked by array order) and is unit-tested. For combined labels (resource ·
phase; machine values joined with " + ") the rule applies to the whole combined label of side B
versus side A. Phase rename display is unchanged. Retirement does not change grouping or
amounts.

### 3. Commands and the project write protocol

Two single-item editing commands, each one project mutation under the existing write protocol
(row lock first, request id, base check, `new_sequence`, one revision, conditional mirror
update, audit event, receipt, sequence bump):

- `vocabulary.rename { changeSetId, kind: TAG | DIMENSION_VALUE | RESOURCE_TYPE, id,
  baseRevisionId: uuid | null, name }`
- `vocabulary.retire { changeSetId, kind, id, baseRevisionId: uuid | null }`

`baseRevisionId` is the entry's `current_revision_id` the user saw (null = never revised).
A mismatch is HTTP 409 without writing. The Change Set must be open. Audit events
`VOCABULARY_RENAMED` / `VOCABULARY_RETIRED` with `subject_revision_id` = the new revision and
a summary holding kind, id, old and new value. Attribution follows D-097 (explicit actor).

Validation (422 with field issues, never coerced):

- Rename: trimmed name 1–200 characters (stored as submitted after trimming, like add);
  must differ from the current value as stored (a case-only or spacing-only fix is allowed).
  It must not collide after `normalizeControlledName` with the
  **current** value of any other entry in the same scope (tag category; dimension; project for
  resource types), including retired entries. The check runs after the project row lock. The
  same rule (with retired entries) applies to the add batch. Names freed by an earlier rename may
  be reused by another entry; history stays exact because resolution is by id.
- Scope of comparison: tags compare within the category under `normalizeControlledName`;
  dimension values within their dimension; resource types within the project. Existing
  normalized collisions that imports already allowed (W1) are left as they are; a rename never
  creates a new one and never merges entries.
- Retired entries cannot be renamed or retired again (409 `VOCABULARY_RETIRED`, terminal), so a
  retired entry's name stays reserved; field help says "rename before retiring" if the name is
  needed again.
- Retire is allowed while the entry is in use.

### 4. Retired entries and assignments

- A retired entry **cannot be newly assigned**: a scope item create or update, or a resource
  row create or update, that adds an association to a retired entry which the base revision
  did not already have is 422.
- **Carry-over is allowed, per item and entry (resource rows: per item and resource type, any
  phase including none):** an edit of an item whose base revision already
  carries a retired entry may keep it, so retirement never forces mass edits and never blocks
  unrelated edits. For resource types, a row of a retired type that the base revision already
  had may change phase or percent, and the item may gain a further row of that type. The user can
  remove it; removing it from the item is final (re-adding is "newly assigned"). Quantity and
  phase-version changes on a carried-over resource row stay allowed.
- The check runs after the project row lock, in the shared association writer of
  `project-service.ts`, and returns 422 with a field path.
- Retirement creates no scope item revisions and no automatic removal. Existing assignments,
  baselines and history stay readable and unchanged.
- Pickers omit retired entries except ones already selected on the item, which are shown with
  a *Retired* marker. Filters keep retired entries that are still used, marked *Retired*.
- The rule is enforced in the application services (the hot association insert path gets no
  new trigger, so the 3,000-item paths are unchanged).
- Imports: the legacy importer reuses existing dimension values by key and `legacy_mvp` tags by
  normalized name. Reusing a **retired** entry is rejected (blocking issue, test). A renamed
  entry already fails safely through the existing name and label equality checks. The project
  import into a new project (ADR-050/052) reproduces exported state, so it may assign entries
  that the file marks retired (decision 7).

### 5. Baselines

Baseline creation is unchanged: retired entries are valid on carried-over assignments and do
not block a baseline. Baselines capture no vocabulary rows; labels resolve as of
`snapshot_sequence` (decision 2).

### 6. Delta ledger and customer report

Amounts and classification are unchanged by renames and retirements. Labels follow decision 2.
The Change Set summary is built from scope, estimate and phase revisions only, so a Change Set
with only vocabulary edits does not appear in it. The customer report states nothing new beyond the "renamed from" labels.

### 7. Transfer format (export and import)

- Export writes the current mirror values. Each tag, dimension value and resource type
  **definition** gets an optional `retired: z.literal(true)`; it is omitted for active entries.
  Item references (`tags`, `dimensionValues` on scope items, `resourceType` on resources) and the
  legacy intake format reject the flag. The AI transfer spec is updated. Omission for active
  entries means files without retired entries are byte-compatible with the current format and `formatVersion` is unchanged. Rename history
  is not exported (transfer carries current state only, ADR-050). Older application revisions
  with the strict parser reject a file that contains `retired`; only one instance runs the
  current revision, so this is documented, not versioned.
- Project import into a new project creates each entry with the file values as originals; an
  entry with `retired: true` is then retired at the same import sequence (one revision). Its
  existing associations in the file are imported (carry-over of exported state).

### 8. Refresh import (ADR-056 E28)

Implemented in W3-11 round 2 after rebasing onto W3-8 (`origin/main` at `6a1dc04`):

- **E28** (blocking, "export again"): any `tag_revisions`, `project_dimension_value_revisions`
  or `resource_type_revisions` row of the project with `change_sequence > S` (the file's export
  sequence). This covers unused entries.
- Exports include retired entries with `retired: true`. A file entry matching a retired entry
  is accepted only when the file marks it `retired: true`. A file entry matching a retired entry
  without the flag (an un-retire attempt) is an error, and so is a flag on an active or new entry
  (refresh never retires).
- Associations: the merged result may keep a retired entry on an item only if the current local
  revision of that item (side L) already has it; judged against L, not the base at S.
- Refresh never authors retirement or un-retirement; both are errors with the guidance
  "Retire or rename choices in Project setup, then export again." Existing E19 covers
  invalid definition retirement flags; E22 covers newly assigned retired choices on the
  merged candidate, naming the affected item. No new rule IDs are introduced.
- Label differences stay W10.
- The refresh commit already re-checks that the project sequence equals the analysed sequence
  under the row lock, so no rename or retirement can slip in between preview and commit.

Tests cover a rename after S, a retirement after S, the unused-entry case, a retired entry
without the flag, and a round trip where the retirement happened before S.

### 9. UI

The Project setup screen lists existing entries with **Rename** and **Retire** actions (Edit
mode, named profile, an open Change Set), each saved on its own through the commands above,
separate from the staged add batch. Wording uses `src/shared/plain-language.ts` and field
help (ADR-047): rename keeps history ("Old baselines and reports keep the old name"), retire is
final ("Retired choices stay on items that already use them and cannot be chosen again; this
cannot be undone"). The add-only sentence of ADR-046 is replaced. Color never carries the
*Retired* state alone.

### 10. Migration

One migration (next free number on `main` at ship time):

1. add the originals, `lifecycle_state` and `current_revision_id` columns; backfill originals
   from current values with the immutability triggers disabled inside the migration; set
   `NOT NULL`;
2. create the three revision tables, constraints, indexes `(project_id, change_sequence)` and
   immutability triggers;
3. replace the stable-row immutability triggers with the guard triggers of decision 2;
4. `CREATE OR REPLACE` the current (0014) `admin_purge_project` so it deletes each stable
   vocabulary table and its revision table in one statement (the existing cycle pattern, because
   of the deferrable `current_revision_id` key) and reports their counts; extend `table_names` in
   C collation order (`tag_revisions` before `tags`), `projectPurgeTables` and the
   catalog-coverage test;
5. application-role grants live in `scripts/application-role.ts`: INSERT/SELECT on the three
   revision tables and column-level UPDATE on the mirror columns, `lifecycle_state` and
   `current_revision_id` (the first UPDATE grant on vocabulary); update `docs/11_OPERATIONS.md`
   and the role tests.

No data is rewritten except the additive backfill of the originals. Image rollback past this
migration is not possible (the old image would write rows without originals); recovery is the
pre-deploy backup.

## Consequences

- Typos in tag names, dimension value labels and resource type names can be fixed, and wrong
  entries retired, with exact history.
- As-of resolution is batched per read (one query per vocabulary kind, indexed by
  `(project_id, entry_id, change_sequence)`), never per item. The 3,000-item workspace and
  comparison performance check runs with accumulated vocabulary history (renamed and retired
  entries) and stays within the existing budgets (including ADR-056 timing limits when refresh
  is on `main`).
- `04_DOMAIN_MODEL`, `06_VERSIONING_AND_DELTA`, `11_OPERATIONS`, the UI spec and ADR-046's status
  are updated.
- Historical reads must use as-of resolution; a historical read that joins the live mirror
  would show the current name. Tests pin baseline detail, comparison, customer report and
  export behaviour across a rename.
- Technical keys, tag categories and dimensions stay fixed. Un-retiring is not possible.
- Refresh after any rename or retirement since the export needs a new export (E28).

## Implementation clarifications (W3-11)

- The legacy tag equality assumption in decision 4 is insufficient after a rename:
  matching uses the current normalized name, so the old name is free. The importer
  explicitly rejects a source marker matching the immutable original of a renamed
  legacy tag, preserving the intended fail-closed behavior.
- To distinguish unused definitions from definitions born after an older comparison
  side, new imports emit per-entry creation audits just like setup. The batched label
  reader uses immutable creation events keyed by stable ID. Older imported definitions
  use their exact transaction timestamp only when its audit evidence places creation
  unambiguously before or after the requested sequence. Ambiguous older evidence is
  treated as present, so historical reads remain available; only unused definition
  presence can be affected. Timestamps are never treated as unique identity.
  Audit evidence is loaded after definitions to close concurrent-insert visibility races.
  Labels and lifecycle themselves still come from immutable originals/revisions.
- The operations document is `11_OPERATIONS_BACKUP_AND_SECURITY.md` in this repository.
- `HierarchyQueries`, planning rollups and `/plan` expose only stable vocabulary
  identities/technical keys or phase labels, so no vocabulary mirror label is read there.
  Workspace and baseline label readers each load their own dictionary once at the pinned
  sequence; this preserves the existing planning query-count budget.
- Insert triggers also initialize originals when an older column set is submitted;
  rollback remains unsupported because an older runtime reads mutable mirror labels
  for historical snapshots. Recovery remains the pre-deploy backup, as decision 10 requires.
- Retirement copies a tag's existing stored `normalized_name`; only rename computes
  a new `storedTagName`. Older legacy imports used lower-casing without NFKC, so
  recomputing during retirement could collide with another historically allowed form.
