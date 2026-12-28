# Refresh "already applied" check (E27): investigation and proposal

Status: **investigation note (2026-11-05, night-run reserve task R1).** It answers the open pre-pilot
item in the handoff (*"the refresh 'already applied' check compares every change set's
`source_reference`"*). The comparison itself needs no decision. The investigation found a related,
pre-existing re-application gap (scenario 4b). Its fix is drafted as
[D-131](../../02_DECISION_REGISTER.md) / [ADR-071](../../adr/ADR-071-refresh-reapplication-warning.md) (accepted
by the owner and implemented on 2026-11-05: W12 now fires for every file whose base precedes a later
refresh; record). Evidence and dual review: the
R1 record.

## What the code does (base `3e2825a`)

- `readRefreshIdentity` (`src/application/project-refresh-queries.ts`) loads **all change sets of the
  project being refreshed** (`where project_id = <projectId>`). It passes every non-null
  `source_reference` on as `identity.sourceReferences`. The query runs inside the analysis's
  repeatable-read, read-only snapshot.
- `checkIdentity` (`src/domain/project-refresh/identity.ts`) raises **E27** at `/source` when that list
  contains exactly `project-transfer:sha256:<sha>`. Here `<sha>` is the SHA-256 of the uploaded text,
  computed by `project-refresh-service.ts`. The dialog decodes the file as UTF-8 and strips a leading
  BOM first. The message is *"This exact file was already applied. Export again before the next round
  of edits."*
- E27 is evaluated only for a structurally valid file whose base passes E14 (`plan.ts:50-53`). Other
  files are already blocked by those errors.
- E27 is a blocking error:
  - The refresh dialog lists it under **Errors block refresh**, and **Refresh project** stays disabled.
  - At commit the analysis runs again. If E27 appeared after the preview, the fingerprint (which
    includes the issue ids) no longer matches, so the commit fails with 409 `REFRESH_PREVIEW_STALE`.
    A direct API commit that reuses a fresh preview which already contains E27 reaches the error check
    and gets 422 `VALIDATION_FAILED`. The UI never submits such a preview.
  - Nothing is written in either case.
- This is exactly ADR-056 decision 1.4 (*"a change set of this project"*). Code and ADR match.

## Which change sets have a `source_reference`

| Writer | Value | Can it equal `project-transfer:sha256:<sha>` of a refresh file? |
|---|---|---|
| Refresh commit (`project-refresh-write.ts`) | `project-transfer:sha256:<sha>`, written after the strict `changeSet` spread | Yes. This is the intended match. |
| Project import (`project-import-service.ts`) | Same form, also written after the spread | Only in the project the import created. That project gets new UUIDs, so its own import file is blocked there by E14 (no base, or a base above the new project's sequence 1). Otherwise it is blocked by E16/E24, and E27 is an extra error with a truthful message. |
| Legacy import (D-122, `legacy-import-service.ts`) | `psp-xlsm/260722-v3:<sha>` (adapter version checked against the constant) | No. The prefix is different. |
| Project creation bootstrap (`project-service.ts`), visibility, tour | None or a fixed non-transfer value | No. |
| Manual change set over HTTP (`changeSet.create`, `editing-command-schemas.ts`) | None. The strict schema has no `sourceReference` field, and `editing-service.ts` sets only `sourceType: "MANUAL"`. | No. |
| `ProjectService.createChangeSet` called from server code (seeds, demos, scripts, tests) | Free text (`optionalTrimmedText`, `project-command-schemas.ts`) | Only if that code passes this exact string. No current caller does (`SYNTHETIC / …`, `User approval: …`). |

`change_sets_protect` makes `source_reference` immutable after insert.

ADR-062 says the manual create-change-set API "accepts any `code`, `sourceType` and
`sourceReference`". That holds for the **service** schema only. The HTTP command cannot set
`sourceReference`. The earlier note *"a manual change set given a transfer reference by hand could
block a refresh"* (`reports/delivery/2026-11-02/import-sets-and-editor-fixes.md`) therefore does not
apply to users.

## Scenarios

1. **False refusal of a legitimate refresh: none through HTTP or the UI.** It is possible only if
   server-side code writes `project-transfer:sha256:<sha>` for a file that was **not** applied to this
   project. Workaround: export again, as the message advises.
2. **The same text again after a refresh:** E27, as intended. The existing integration test asserts it
   at preview only (`project-refresh.integration.test.ts`, "blocks applying a file twice").
3. **Concurrent commits or retries of the same file:**
   - With different request ids, the later commit fails the `sequence - 1 !== observedSequence` guard
     under the project row lock, or the fingerprint check before it, and gets `REFRESH_PREVIEW_STALE`.
     A new preview then shows E27.
   - With the same request id, the commit replays the first result.
   - Preview and commit hash the same text. No false accept was found.
4. **The same content with different bytes after a refresh** (re-saved, reformatted, different line
   endings, or regenerated by an AI): **E27 does not fire.** The file's base S is lower than the
   earlier refresh's sequence, and the value-based three-way merge (`merge.ts:14-19`) then decides:
   - **a. The file adds items** (`new-…` refs): **W12** warns that they may duplicate items from that
     refresh. *Select all other warnings* leaves W12 out, so the user must tick it individually.
     Ticking it does create the duplicates, as designed ("guarded, not merged").
   - **b. Existing-item changes after a local revert: false accept (pre-existing, not yet named).**
     Example: the export has title `A`, refresh F sets `B`, and a user deliberately sets `A` again. A
     re-saved copy of F then sees local = base = `A` and applies `B` again. There is **no conflict**,
     and **no W12** when the copy adds no items. The change appears only in the preview's change list,
     next to the generic W13. No data is lost (revisions are immutable and the revert stays in
     history), but a deliberate undo can be reversed unnoticed. ADR-056 decision 2 names this
     value-based weakness only for a wrong S. Here S is truthful and the file is simply stale.
     Mitigation: Proposed D-131 / ADR-071.
   - **c. Existing-item changes where the user edited to a third value:** an explicit conflict. With no
     local edit, the change is a no-op. A copy with only such changes previews `noChanges` (commit
     refused with `REFRESH_NO_CHANGES`) or shows conflicts.
5. **The same file in a different project:** E27 is per project. E15 (project code) and E24 (no base
   identity) block it.
6. **Manual edits, legacy imports, visibility or system change sets:** none can collide with E27 (see
   the table). Manual edits affect only the merge result (4b, 4c).

**Defect assessment for the coordinator:** E27 itself has no false accept and no false refusal
reachable by users. **Scenario 4b is a pre-existing false-accept gap:** a stale copy can silently
re-apply a change that was deliberately reverted. It is not new data loss. It is not fixed here
(design-only task).

## Options for the comparison (the open item)

| Option | Behaviour change | Size | Assessment |
|---|---|---|---|
| **A. Keep the comparison as is (recommended)** | None. Close the handoff item with the corrected premise above. | Docs only | E27 already does what ADR-056 decided. The only false refusal needs server code that writes a fake reference, and none does. |
| B. Narrow it to file change sets | Build `sourceReferences` only from change sets that satisfy the **positive form of ADR-062's predicate** in `src/application/manual-change-set.ts` (audit event on the same project, change set and `created_sequence`, with `PROJECT_IMPORTED` + `IMPORT` or `PROJECT_REFRESHED` + `REFRESH`; legacy excluded). Extract that predicate and reuse it; do not write a new join. | S: one query, a predicate extraction and integration tests. No migration, schema or API change. | Optional hardening after the pilot. It gives no user-visible benefit today. Tests: duplicate-file **commit** rejected with project state unchanged; a service-created change set (also one coded `REFRESH`) with the transfer reference of F does not give E27; an import-created project refreshed with its import file under a plausible base still gives E27; a matching hash in another project only does not; legacy and historical open file change sets are unaffected; the concurrency and replay tests stay unchanged. |
| C. Match on content, not bytes | Add a canonical-content fingerprint next to the byte SHA, so re-saved copies also give E27. | M: a new reference format or column. Works only for refreshes made after the change. Needs an ADR-056 amendment. | Not recommended. It would not catch a copy with even a small edit. Scenario 4b is better addressed by D-131 (base-relative, covers every stale file). |

For scenario 4b, see D-131 / ADR-071 (accepted and implemented 2026-11-05): raise W12 whenever a refresh committed after the base,
not only when the file adds items.
