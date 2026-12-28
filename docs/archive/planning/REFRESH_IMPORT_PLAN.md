# Refresh import — implementation plan (D-110 / ADR-056)

Read [ADR-056](../../adr/ADR-056-refresh-import-into-existing-project.md) first, then
[ADR-050](../../adr/ADR-050-project-export-and-import.md),
[ADR-052](../../adr/ADR-052-project-import-provenance-and-bootstrap.md), AGENTS.md (write protocol)
and `src/contracts/project-transfer.ts`.

## Task frame

| Item | Value |
|---|---|
| Branch | `task/refresh-import` from the latest `origin/main` after T1 (D-108) has shipped (overnight plan W3-8). Record the base. |
| Environment | own worktree and isolated Compose project (`scripts/isolated-dev-env.sh`) |
| Worker | one Codex worker, `gpt-6.1-sol`, xhigh, priority tier, `-s danger-full-access -C <worktree>`. It never commits, pushes, deploys or touches live resources. |
| Migration | **none**, except the bounded index-only contingency in ADR-056 decision 8. Any other migration is a design change: stop and report. |
| Contract | **unchanged**. `src/contracts/project-transfer.ts` and the generated JSON Schema stay as they are. Only the JSDoc comment on `calculatorVersion` gains the refresh rule; the schema-equality test must stay green. |
| Gate | `VERIFICATION_MILESTONE=m7 docker compose --profile tools run --rm --build quality` |
| Review | dual parallel code review: claude-opus-5-5 at xhigh (data integrity and concurrency), gpt-6-astra at high, Fast |

## Slices (in order; ship together as one task)

The UI ships only together with a working commit. A preview-only control would be inert
(definition of done).

### Slice 0 — refactors with unchanged behaviour

1. **Sequence-aware export reader.**
   - Generalise `readProjectExportSnapshot(tx, projectId)` in
     `src/application/project-export-service.ts` to take an optional `sequence`.
   - Scope reads use `HierarchyQueries.atSequence(projectId, sequence)` and phases
     `phasesAtSequence`.
   - Estimates are the latest revision with `project_sequence ≤ sequence` per estimate (the
     `ScopeWorkspaceQueries.snapshot` pattern), kept only when that revision is `ACTIVE`.
     Allocations come from those revisions.
   - Vocabulary is read current (it is add-only and unversioned). The base is therefore the
     revisioned-state projection at S plus the current vocabulary dictionary (ADR-056
     decision 3).
   - Export keeps calling it at the current sequence, and its output must stay byte-identical.
   - The same transaction also returns the **identity index**:
     - every scope item and phase id with its lifecycle, current revision id, stored parent and
       sort order;
     - every vocabulary row with its id and key;
     - the estimate identity and lifecycle per work package at S and at C;
     - the prior association rows with their saved phase revision pins (needed for ADR-045
       pin preservation);
     - the receipt `created_at` and `command_type` for S, and the receipt `created_at` for
       S + 1 (for E14 and W13);
     - the `source_reference` values of the project's change sets (for E27);
     - the `PROJECT_REFRESHED` audit sequences (for W12; amended by D-131: any refresh after S).
2. **Per-estimate resolution.**
   - Extract the per-estimate block of `analyzeProjectTransfer`
     (`src/domain/project-transfer/analyze.ts`) into an exported pure function, for example
     `resolveTransferEstimate(estimate, { ref, path, phaseIndex, parentPhases, issue })`. It
     returns the `ResolvedEstimate`, the before and after hours and the calculation
     difference.
   - Add an option to `analyzeProjectTransfer`, for example
     `{ estimates: "all" | "none", projectIdentity: "create" | "refresh", maxIssues?: number }`.
     Import keeps `"all"` and `"create"` (E2 with creation rules and the existing-code check).
     `"refresh"` skips only the creation-rule check (`projectIdentitySchema`) and the
     existing-code check, because E15 compares the code with the target, and a project created
     by an older CLI may have a code the current creation rules would reject. Contract
     violations of `project.code` or `project.name` still block (reported as E1).
   - Split the estimate block in two:
     - `checkTransferAllocation`: phase refs (E4), duplicate phases (E8), PERCENT total exactly
       100 (E8), and empty rows only for zero effort. It runs for **every** file estimate in
       both modes (ADR-056 decision 3, "Estimate equality" step 1).
     - `resolveTransferEstimate`: the calculator, E10, W3, the HOURS consistency rule,
       redistribution and `validateEstimateValues`. It runs for every estimate in `"all"`
       mode and only for written estimates in a refresh.
   - In `"none"` mode, W2 (resources and allocations), W4 and W5 are not raised by the file
     analysis. The refresh planner raises them only for values it adds or changes. All
     existing import tests must pass unchanged.
3. **Issue cap.** `transferIssueCollector` accepts the cap as a parameter. The default stays
   `MAX_TRANSFER_ISSUES`.

### Slice 1 — pure merge engine `src/domain/project-refresh/`

No database, clock, React or network. Files (suggested):

- `identity.ts`:
  - identity-ref parsing, fail-closed for both identity-like patterns of ADR-056 decision 2.1,
    with the E16 message that suggests `new-…`;
  - the class table (new, unknown, active, local-new, retired-after-base,
    retired-before-base);
  - E16, E17 and E18; E24 against the identities active at S, with the empty-base exception;
  - base plausibility: E14 when S is too high (receipt of S more than 10 s after
    `exportedAt`) or too low (receipt of S + 1 more than 2 min before `exportedAt`), and
    `W13:/source` always;
  - E27, and W12 (amended by D-131: any refresh after S).
- `units.ts`: the unit extractors and equality for every unit in ADR-056 decision 3:
  - `nodeType` as a unit;
  - the phase dates as one unit;
  - estimate equality, always against the side being compared (F vs B, F vs L): PERCENT rows
    converted against that side's effort after `checkTransferAllocation`; an omitted
    `calculatorVersion` means unchanged; the B-versus-L comparison also compares estimate
    identity;
  - W11 only when f = b and the file's `calculated` differs from B's totals.
- `merge.ts`:
  - the three-way rule per unit, and conflicts detected from (B, L, F) only;
  - removal scope M (R plus local-only items whose L parent is in M, applied transitively)
    and subtrees as the disjoint connected components of M; items present in F never retire;
    sort-only local changes do not make an existence conflict;
  - governance exactly as ADR-056 decision 3 defines it: (a) the parent conflicts of items F
    contains whose L parent is a member, and (b) the children-order conflicts of members;
  - precedence: existence first, and FILE decides the governed conflicts;
  - the required set, the effective resolutions and `ignoredResolutions`;
  - vocabulary union;
  - FILE against a retired or missing estimate creates a new estimate;
  - E19 and E20 evaluated after resolutions;
  - the D-113 gate E28 (any vocabulary rename or retirement after S): implemented when D-113
    has shipped; until then a guarded no-op with a test hook.
- `order.ts`:
  - the sibling-order merge with effective order `(sortOrder, id)`, over active members only;
  - reorder detection for every parent in L or F, on members present in B, and a conflict
    for post-S members placed differently on both sides;
  - stored keys exactly as ADR-056 decision 3 step 5 specifies: unchanged lists keep their
    keys (ties included); a changed relative order of retained members renumbers 0..n−1;
    otherwise newcomers get midpoint keys, and the list is renumbered only when no integer
    fits or the 32-bit range would overflow.
- `classify.ts`: the change rows with labels and origin, `keptLocalChanges`, totals and phase
  hours before and after, and counts.
- `plan.ts`:
  - the full candidate validation of ADR-056 E22: both hierarchy validators on the whole
    candidate including retired items, the ownership rules (a GROUP owns no active estimate
    or resource rows; a WORK_PACKAGE has no children of any lifecycle; at most one active
    estimate; active estimates and resources only on active work packages), depth ≤ 64,
    phase dates and the external pair, E6 and E12 on merged entities, association
    resolution, numeric storage bounds, and `validateEstimateValues` for written estimates;
  - the candidate and write-set limits (E13);
  - warnings W7 (per subtree plus `W7:/summary`), W8–W13, the extended W1, and W2, W3, W4, W5
    and W6 restricted to written values;
  - the deterministic write plan, with pin preservation per ADR-045, and the fingerprint
    input.
- `index.ts`: `planProjectRefresh({ file, base, local, identity, resolutions })` →
  `RefreshAnalysis`.

Inputs:

- `base` and `local` are `ProjectTransferDocument`s from `mapProjectExport`.
- `identity` is the identity index described in slice 0.
- `file` is the parsed plan from `analyzeProjectTransfer(..., { estimates: "none" })`.

Written estimates are resolved through `resolveTransferEstimate`.

### Slice 2 — service `src/application/project-refresh-service.ts`

1. **`preview(projectId, { content, resolutions })`:**
   - one `REPEATABLE READ`, read-only transaction reads C, the snapshot at C, the snapshot at
     S and the identity index;
   - then the file analysis and `planProjectRefresh`;
   - the fingerprint is the SHA-256 of `canonicalJson` of the inputs listed in ADR-056
     decision 6;
   - it returns `RefreshPreview` without the write plan;
   - E14 is checked before reading the base.
2. **`commit(input)`:** the check order of ADR-056 decision 6, then
   `ProjectService.runProjectMutation(payload, "REFRESH_PROJECT", handler)` with the handler
   steps of decision 7.
   - Use a small shared batch helper: ≤ 250 rows per insert, estimate flush after 100.
   - Conditional pointer updates go through raw SQL `UPDATE … FROM (VALUES …)`, checking the
     returned count per batch.
   - Copy the evidence of retired estimates in batched reads (`inArray` per ≤ 250 revision
     ids).
3. **Errors.** Map them as the import does:
   - 409 `REFRESH_PREVIEW_STALE`, `REFRESH_WARNINGS_CHANGED`, `REFRESH_RESOLUTIONS_CHANGED`
     and `IDEMPOTENCY_KEY_REUSED`;
   - 422 `VALIDATION_FAILED` and `REFRESH_NO_CHANGES`;
   - 503 for a lock timeout; 54000 → 422.

### Slice 3 — routes

- `src/app/api/projects/[projectId]/refresh/preview/route.ts` and `…/commit/route.ts`
  (`runtime = "nodejs"`, `dynamic = "force-dynamic"`).
- `src/application/project-refresh-http.ts` reuses `readImportBody`,
  `projectImportResponse`-style error mapping, `validateBaselineWriteRequest` (error codes
  remapped to `REFRESH_*`), and `requestBrowserActor` for preview and `baselineActor` for
  commit.
- Add the routes to the required-actor route test.

### Slice 4 — UI

- `src/features/projects/refresh-project-dialog.tsx`, opened from the project title actions
  next to Export. It is shown only in Edit mode with a named profile.
- The flow and texts follow ADR-056 decision 10:
  - conflicts as radio pairs ("Use file" / "Keep ScopeDelta") with the bulk helpers and
    *Update preview*;
  - warnings as checkboxes;
  - a long change list rendered with TanStack Virtual or paged at 200 rows per page.
- The commit button is disabled while there are errors, unresolved conflicts, unticked
  warnings, a stale preview (resolutions changed since the last preview) or `noChanges`.
- Field help: `projectRefreshFile`, plus `projectRefreshConflict` and `projectRefreshKept` if
  they are useful.
- It must fit at 1280×720 and be keyboard-reachable.

### Slice 5 — documents

- `docs/06_VERSIONING_AND_DELTA.md`: a short "Refresh import" section (one Change Set,
  revisions, retirement reason).
- `docs/08_IMPORT_AND_EXCEL_PARITY.md`: transfer refresh exists; legacy refresh is deferred
  under ADR-056 decision 1.3; the interim AI workflow.
- `templates/ai-project-intake/AI_PROJECT_INTAKE_SPEC.md` and `README.md`, section "Updating an
  existing project":
  - start from the latest export, and export again after every refresh;
  - never edit `source`;
  - keep `project.code` and every existing ref unchanged;
  - give new items and phases refs such as `new-…`, never a letter, a hyphen and hex digits;
  - edit the export with code or a structured tool. Never omit an item that is not
    deliberately removed: an omitted item is retired, and retirement is terminal.
  - when unsure whether a workbook row is an existing item, do not decide. List the uncertain
    rows, ask the person to confirm "same item" (keep the ref) or "new item", and only then
    produce the file. Record the confirmed new items in `reviewNotes`.
  - never delete phases and never change an item's type;
  - when changing estimate inputs, drop `calculated` and `calculatorVersion` and give
    `PERCENT` rows. They are converted against the recalculated effort, because a model
    cannot run the calculator to produce matching HOURS.
  - an omitted `calculatorVersion` with unchanged inputs keeps the stored estimate.
- The JSDoc comment on `calculatorVersion` in `src/contracts/project-transfer.ts` states the
  refresh rule. The generated JSON Schema must not change.
- `src/features/help/field-help.ts`, `docs/adr/README.md` if it lists ADRs, and the
  `docs/DEVELOPMENT_HANDOFF.md` entry.

## Test list

Domain unit tests (`src/domain/project-refresh/*.test.ts`):

1. **Identity.**
   - Export-form refs resolve.
   - These are E16, with a message that suggests `new-…`:
     - a truncated uuid (`s-0192abcd-12ab-7cde`);
     - a uuid with a non-hex character (`…-…-…-…-0123456789ag`);
     - an unknown uuid, a phase uuid used for a scope item, a foreign-project uuid, and an
       identity-like ref with another letter;
     - the accepted false positive `s-2026-11-01`.
   - `s-cell-plc` and `new-x` are new.
   - A retired-before-base item is E17.
   - A new root while an active root exists, and a missing `scope`, are E18.
   - E24 when B has entities and nothing resolves; no E24 for an empty base followed by a
     local phase addition.
2. **Base plausibility.** These tests set `exportedAt` and the receipt times explicitly.
   - The receipt of S created more than 10 s after `exportedAt` (S raised by one, with a local
     edit at that sequence) gives E14.
   - The receipt of S + 1 created more than 2 min before `exportedAt` (S lowered) gives E14.
   - Times inside both windows pass.
   - `W13:/source` is always present; its message changes when `exportedAt` is missing.
3. **Re-application.** The same SHA-256 already applied gives E27. A different file from the
   same or an older S after a refresh later than S gives W12, even without added entities
   (amended by D-131: any refresh after S).
4. **The three-way rule** for every unit kind: file-only change applied; local-only change
   kept; same change on both sides makes no write; different changes conflict; an entity
   created in ScopeDelta after S is two-way.
5. **Resolutions.**
   - FILE and LOCAL per unit; a missing required choice gives E21; unknown ids are dropped
     in preview; resolutions change the fingerprint.
   - Governance: an existence conflict with FILE makes its governed parent conflict not
     required. With LOCAL, the governed conflict becomes required.
   - Example: B has X under H; L moves X into G; F deletes G and moves X to K. Test both
     choices on G: FILE puts X under K with no choice on X's parent; LOCAL requires a choice
     on X's parent.
   - Normalisation:
     - "use file for all", including governed ids, previews and commits;
     - switching an existence choice from FILE to LOCAL makes the governed conflicts required
       again;
     - ignored choices are listed and do not enter the fingerprint or the receipt;
     - a replay with the same effective resolutions succeeds.
   - Conflict ids do not depend on resolutions.
6. **Associations.** Tags merge per element without conflicts. Dimensions conflict per
   dimension. Resource rows per (type, phase), with a numeric percent compare.
7. **Estimates.**
   - Decimal formatting differences are equal.
   - An omitted `calculatorVersion` with unchanged inputs keeps a v1 estimate (no W3, no E10,
     even when the current calculator would reject its inputs).
   - PERCENT rows equal to the stored hours are unchanged.
   - A single `10` PERCENT row on an otherwise unchanged estimate is E8.
   - A duplicate phase row on an unchanged estimate is E8.
   - A `calculated`-only difference with f = b gives W11. An unmodified older export after a
     ScopeDelta re-estimate (f = b, l ≠ b) gives `noChanges` and no W11.
   - A changed estimate is recalculated with W3 and redistribution exactly as in the import.
   - A local estimate replacement with identical values plus a file change gives a conflict.
   - FILE against a locally retired estimate creates a new estimate.
   - A file estimate removal is E19 only while L has an active estimate.
8. **Sibling order.**
   - File-only reorder.
   - Local-only reorder with file additions inserted after their predecessors.
   - Both sides reorder (conflict).
   - A post-S member placed differently on both sides (conflict).
   - Tied keys stay unchanged and give `noChanges`.
   - L = [A:0, B:10] with candidate [B, A] renumbers to 0..1.
   - Sparse keys give a midpoint insertion for a newcomer and for a moved-in member; an empty
     list starts at 0; no free integer, or 32-bit overflow, renumbers.
   - Retired siblings keep their keys and get no revision.
   - No revision when only membership elsewhere changes.
9. **Removal.**
   - A plain retirement gives W7 and `W7:/summary`.
   - A subtree with a local change, a local addition or a local move-in gives an existence
     conflict. A sort-only local change does not.
   - FILE retires the local additions too, and items still in the file take their file
     parent and never retire.
   - LOCAL keeps the subtree.
   - The bridge case removed G → local-only N → removed H is one subtree rooted at G, with one
     existence conflict.
   - Estimates of retired work packages are retired.
10. **Locally retired items.** File changes give W9. A new or moved child under them is E20
    after resolutions, and no E20 when the parent conflict is resolved LOCAL.
11. **Unsupported changes** (all E19): a file node type change; a phase removal;
    `isMultiValue` differs. A local node type change is kept. The same type change on both
    sides (f = l ≠ b) writes nothing.
12. **Full candidate validation (E22):**
    - a cycle from two non-conflicting moves (the message names the local move);
    - an active item under a kept retired one;
    - combined depth above 64;
    - phase dates: L changes the start to 8 January and F changes the finish to 5 January,
      which conflicts on the dates unit instead of producing an invalid merge;
    - single-value dimension and resource-pair violations after the merge;
    - ownership: ScopeDelta turned an estimate-free work package into a GROUP, and the older
      export adds a resource row (applied because l = b) or an estimate (FILE): E22, never a
      commit-time 23514;
    - numeric bounds.
13. **Vocabulary.** New keys are added with continued sort orders; a differing label gives
    W10; a normalisation collision with the project gives W1; the project name differs (W10);
    the E28 hook rejects a refresh after any rename or retirement since S, including one of
    an unused entry.
14. **W8** for a retire and add pair with the same outline code or normalised title, and for a
    new phase that resembles an existing one.
15. **No changes:** an unmodified export of the current sequence, and an unmodified export of
    an older sequence with later local edits (including a ScopeDelta re-estimate), both give
    `noChanges`, with no warning other than `W13:/source`.
16. **One revision per entity:** a rename + move + tag + resource change on one item gives one
    scope revision in the write plan.
17. **Pins:** an unchanged allocation or resource row in a new revision keeps its saved pin; a
    changed or new row pins the post-refresh phase revision; a retirement copy keeps every
    pin; a phase revision, an estimate change and a retirement in one refresh.
18. **Issue cap:** W2 + W3 + W4 + W8 on 5,000 items, plus phase and vocabulary warnings,
    stays below the cap, and a truncated list blocks.

Integration tests (`src/application/project-refresh.integration.test.ts`, isolated PostgreSQL,
restricted application role where the existing suites use it):

1. The base reader at S equals the export produced at S after later revisioned mutations,
   apart from `exportedAt`, `applicationRevision` and vocabulary added after S. At the
   current sequence it equals the current export byte for byte.
2. Preview writes no row in any table, including `users`.
3. A full refresh writes:
   - one change set (`REFRESH`, `MANUAL`, reference) and one `PROJECT_REFRESHED` event;
   - one `REFRESH_PROJECT` receipt and sequence C + 1;
   - one revision per changed entity and none for unchanged entities;
   - lifecycle mirrors and pointers advanced;
   - retired estimates whose components, allocations (with their pins) and lookups are
     copied exactly;
   - pins preserved per ADR-045.
4. Local edits after the export are kept. A conflict blocks until resolved, and both choices
   commit the expected state.
5. Binding:
   - a SHA-256 mismatch, a fingerprint mismatch and a sequence change between preview and
     commit (a concurrent edit) give `REFRESH_PREVIEW_STALE`;
   - wrong acknowledgements give `REFRESH_WARNINGS_CHANGED`;
   - a missing required choice, or an id outside the conflict list, gives
     `REFRESH_RESOLUTIONS_CHANGED`. Extra choices for governed ids are ignored, not
     rejected.
   - an unchanged file gives `REFRESH_NO_CHANGES`;
   - the same file again gives E27.
6. Replay:
   - a lost-response retry after commit returns the same response with `replayed: true`,
     without analysis, although the sequence moved;
   - a changed payload gives `IDEMPOTENCY_KEY_REUSED`;
   - a concurrent duplicate replays.
7. An injected failure after inserts rolls back every row, including the change set and the
   vocabulary.
8. Concurrency: an edit committing between the analysis and the lock gives a stale 409 and
   nothing written. The project lock timeout gives 503.
9. After a refresh, baseline preflight passes, a baseline can be created, and the existing
   Baseline/Delta comparison against a pre-refresh baseline reconciles exactly. Its classes
   match the preview labels through the mapping table in ADR-056 decision 5.
10. The round trip: export → AI-style edit (a new item with a `new-` ref, a deleted item, a
    changed estimate with PERCENT rows, a moved item) → refresh → export equals the edited
    file. The exceptions are refs of new entities (now `s-`/`p-` + uuid), `source`, retained
    W10 labels and recalculated estimate fields (totals, HOURS rows instead of PERCENT).
11. **Performance (ADR-056 decision 8):** the fixture has accumulated history and is
    association-heavy, and runs in forced-custom-stale and normal modes. Preview < 20 s,
    commit < 60 s, COMMIT < 15 s, exact counts and valid baseline preflight. Log the timings
    as the D-089 test does.

HTTP tests: Content-Length 411 and 413; same-origin and JSON checks; the actor is required;
preview creates no user row; error mapping.

End-to-end test (Playwright): export a project, edit the file in the test (add, delete, move,
re-estimate), make one conflicting edit in the UI, then open *Refresh from file*:

- the preview shows the base line, headline, labels, kept local changes and the conflict;
- resolve it, *Update preview*, tick the warnings (including the retirement summary), enter
  the reason, commit;
- the workspace shows the new state and the history shows the `REFRESH` change set;
- the dialog at 1280×720 needs no horizontal scrolling.

## Acceptance checks

- All slices are implemented. The full gate passes on the final rebased content, including
  the performance test and e2e.
- There is no migration (or only the recorded index-only contingency) and no contract
  change. Import and export behaviour and their tests are unchanged.
- The D-113 gate (ADR-056 decision 12) is implemented and tested if D-113 has shipped.
  Otherwise its hook test exists and the handoff names it for the D-113 task.
- Dual parallel code review has no open blocker. Single-reviewer findings are verified in
  the code, and the comparison is recorded under `reports/delivery/<date>/`.
- A live dry run after deploy: preview only, with no commit on live data. The current export
  of each live project previews as `noChanges` with 0 errors and only `W13:/source`. Record
  any project whose W13 says the check was impossible (no receipt for S). Record the result
  in the deployment record.
- The handoff entry and documents are updated (slice 5). The isolated environment is
  destroyed after the deploy.

## Stop conditions

- A required behaviour needs a migration (other than the bounded index-only contingency) or a
  contract change.
- The performance budget fails after bounded query fixes and the index-only contingency.
- A trigger or integrity check would have to be relaxed.
- A reviewer returns REDESIGN.
- **Time box:** the overnight plan ends at 07:00 Europe/Berlin. If the final rebased content
  has not passed the full gate and the dual code review by then, do not ship. Deadline
  pressure never replaces the full gate or the independent review.

In each case leave the worktree, record the state in the handoff on the task branch, and
report.
