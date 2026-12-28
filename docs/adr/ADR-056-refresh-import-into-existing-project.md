# ADR-056 — Refresh import into an existing project

Status: Accepted 2026-10-31 for owner-approved D-110 (design). M7 maintenance. Designed by the
T3 design thread (claude-opus-5-5). Decision 1.4 (W12) amended by D-131 /
[ADR-071](ADR-071-refresh-reapplication-warning.md) on 2026-11-05. Amended 2026-11-05 by D-137 / [ADR-075](ADR-075-workspace-shell-and-details-pane-redesign.md) (see the amendment at the end).

- **Round 1:** two independent design reviews in parallel. claude-opus-5-5 ran with requested
  effort xhigh, but the effective effort is unconfirmed. gpt-6-astra ran at xhigh (Fast,
  verified).
- **Round 2:** two re-checks. claude-opus-5-5 ran at xhigh, as attested by the launcher.
  gpt-6-astra ran at xhigh (Fast, verified).

All four returned PROCEED WITH CHANGES, and every change is applied below. The evidence and the comparison are in
`reports/delivery/2026-10-31/refresh-import-design.md`. Implementation plan:
[REFRESH_IMPORT_PLAN.md](../archive/planning/REFRESH_IMPORT_PLAN.md).

## Context

D-110 asks for a newer project version to be loaded into an existing project as one
Change-Set-backed mutation, with a no-write preview of what is added, removed, moved,
renamed and recalculated, matched by stable identity. The full V0 review (F-2, section 2)
names the pilot reality: Excel will probably keep running in parallel, and today the only
way to bring a newer state into ScopeDelta is to edit it by hand.

What exists today:

- **Import always creates a new project** (ADR-050 decision 4, ADR-052). The legacy workbook
  import accepts only the first import into a project (`legacy-import-service.ts`, "M3
  accepts the first approved source import only"). It is CLI-only, and its row key
  `WPs:R<row>:ID<legacy id>` contains the spreadsheet row number (`psp-adapter.ts:337`).
- **The export is already an identity-carrying base.** Refs are `s-<scope item uuid>` and
  `p-<phase uuid>` (`project-export-mapping.ts`), and `source` records `projectCode`,
  `changeSequence` and `exportedAt`. Project codes cannot change after creation.
- **Revisioned state can be rebuilt exactly.** Revisions are immutable and stamped with the
  project sequence. Scope (`HierarchyQueries.atSequence`), phases (`phasesAtSequence`) and
  estimates (the sequence-pinned read in `ScopeWorkspaceQueries`) are already read at a
  given sequence. Tags, dimension values and resource assignments hang off scope revisions,
  and allocations, components and lookups hang off estimate revisions. Vocabulary is
  add-only and has no sequence column, so it is read as of now.
- **The import pipeline:** the pure analysis (`src/domain/project-transfer/analyze.ts`, rules
  E1–E13 and W1–W6), preview binding (file SHA-256, preview fingerprint, exact warning ids),
  replay before analysis, and batched inserts of at most 250 rows per statement.
- **The project write protocol** (AGENTS.md) and its implementation
  `ProjectService.runProjectMutation`: project row lock first, receipt replay, sequence + 1,
  conditional pointer updates, one receipt (`project_mutation_requests`, with `created_at` per
  committed sequence).

## Decision

### 1. Sources

1. **In scope: a transfer file that starts from an export of the target project.** This covers
   format 1.1, and 1.0 relabelled with W6. It includes an export that a person or an AI
   model edited. The file must keep the export's `source` block and the refs of existing
   items unchanged. A refresh needs:
   - `source.changeSequence` = S, the **base sequence**, with 1 ≤ S ≤ the current sequence C;
   - `project.code`, and `source.projectCode` when present, equal to the target project's code
     (compared with `normalizeControlledName`).

   `source.kind` may be `EXPORT` or `DRAFT`.
2. **The base is checked for plausibility, not proven.** A wrong S in either direction can
   overwrite ScopeDelta edits:
   - **Too high:** edits made between the real export and S look like the base, so the file
     reverts them.
   - **Too low:** for example, a local revert after the export looks like "unchanged", so the
     file's older value is applied.

   The checks use the receipt `created_at` (the transaction *start*) and `source.exportedAt`.
   The application and the database share the host clock.
   - **E14 (S too high)** when the receipt of S was created more than 10 seconds after
     `exportedAt`. An export at S runs after S committed, and the transaction started before
     it committed.
   - **E14 (S too low)** when the receipt of S + 1 exists and was created more than 2 minutes
     before `exportedAt`. Within the performance budget a write transaction takes well under 2
     minutes, so S + 1 had committed before the export.
   - **What escapes.** A wrong S whose neighbouring transactions fall inside these windows,
     and an edited `exportedAt`, are not detected. This residual risk is accepted and stated
     to the user.
   - **W13 is always raised** (`W13:/source`). The user must acknowledge that the base comes
     from the file and was only checked for plausibility, and that ScopeDelta edits are
     protected only if the `source` block is unchanged. The message also says when the check
     was impossible (`exportedAt` absent, or no receipt for S).
   - The preview header shows S, its commit time and command type, and C.
   - The AI spec forbids editing `source`.
3. **Out of scope: baseless drafts.** A file without `source.changeSequence` has no base, so
   local edits cannot be told apart from file edits. It is rejected (E14) with the advice to
   use *Import project*, which creates a new project.
4. **Re-application is guarded, not merged.** Entities a file adds have file-local refs. After
   the commit those refs are not stored anywhere (invariant 3), so applying the same file
   again would add the same items a second time.
   - **E27** blocks a file whose SHA-256 is already the `source_reference` of a change set of
     this project.
   - **W12 (amended by D-131 / ADR-071)** warns whenever a refresh (`PROJECT_REFRESHED`
     audit sequence) committed after S, whether or not this file adds entities:
     "A refresh committed after this base. This file may repeat changes from that refresh,
     undo later edits back to it, or add items that duplicate items it added. Export again
     and start from the current state."

   The supported cycle is: export → edit → refresh → export again before the next round.
5. **Deferred: legacy workbook refresh.** Today it would not be safe:
   - The adapter's row key contains the row number. Inserting one row in Excel renumbers every
     key below it, so matching by that key would retire and re-add items (identity loss).
     Matching by outline code or title is forbidden (invariants 3 and 23).
   - The legacy ID column is not guaranteed to be non-blank or unique.
   - Hierarchy placement needs a reviewed mapping document.
   - The adapter is CLI-only, and original-workbook validation (F-2, D-108) is still pending.

   A later ADR may add it under these preconditions: a non-blank, unique legacy ID per
   work-package row used as an explicit key, a reviewed mapping from legacy ID to stable
   scope item, D-108 shipped and the original workbook validated, and a UI. Such a refresh
   should convert the workbook into a transfer document with refs from that mapping and reuse
   this merge engine.

   **Interim pilot workflow while Excel runs in parallel:** this is a manually reviewed
   transfer preparation, not deterministic workbook matching or source parity.
   1. Export the project.
   2. Give an AI model the export, the newer workbook and the updated AI spec.
   3. The model keeps existing refs only where the match is certain. It must not turn an
      uncertain match into a definite addition. Instead it lists each uncertain row and asks
      the person to confirm "same item" (keep the ref) or "new item", and only then produces
      the file. Confirmed new items are noted in `reviewNotes`.
   4. Refresh with the returned file.

   The preview shows every change before anything is written. W8 is a heuristic aid and does
   not catch every identity mistake, for example an item that was renamed at the same time.

### 2. Identity and matching

The order is fixed. Nothing else matches.

1. **Stable identity for scope items and phases.**
   - A **valid identity ref** is `s-` or `p-` followed by a canonical lowercase uuid. It must
     name a scope item (`s-`, at any lifecycle) or a phase (`p-`) of the target project.
   - Refs are **fail-closed**. A ref is *identity-like* when it matches either pattern below.
     It must then be a valid identity ref of the right kind in this project; otherwise it is
     E16, never a new entity.
     - (a) `^[a-z]-[0-9a-f-]{8,}$`: a letter, a hyphen and only hex digits and hyphens, at
       least 8 characters. This catches shortened or truncated uuids.
     - (b) `^[a-z]-[0-9a-z]{8}-[0-9a-z]{4}-[0-9a-z]{4}-[0-9a-z]{4}-[0-9a-z]{1,12}$`: the uuid
       group structure with any lowercase letter or digit. This catches non-hex corruption and
       a shortened last group.

     The E16 message says that a new item needs a ref such as `new-…`. Some legitimate slugs,
     such as `s-feed-bed` or `s-2026-11-01`, also give E16. That is the accepted price of
     failing closed.
   - Every other contract-valid ref, for example `new-gripper` or `s-cell-plc`, is file-local
     and denotes a **new** entity. The AI spec recommends `new-<slug>`.
2. **Explicit database keys for vocabulary.** Vocabulary has no refs. Each entry matches by
   the unique key exactly as stored:
   - resource type `key`;
   - tag `category` plus `storedTagName(name)`;
   - dimension `key`;
   - value `key` within its dimension.

   A matching key is the same entry.
3. **Never outline code, title, phase code, phase name or external id.** These are not
   unique (there is no database constraint) and are display data (invariant 3). They are
   used only to warn about probable identity loss (W8), never to match.
4. **Estimates are identified by their work package.** The server-side metadata (not the
   file) carries the estimate identity and lifecycle at S and at C. If C has a different
   estimate identity than S, ScopeDelta replaced the estimate. That counts as a local change
   of the estimate unit even when the values are equal.

Identity classes for a file scope item (phases analogous, without retirement):

| File ref | In project | Active at S (base) | Active at C (now) | Treatment |
|---|---|---|---|---|
| file-local | — | — | — | new item (added) |
| identity-like or identity | no | — | — | E16 unknown identity |
| identity | yes | yes | yes | three-way merge (decision 3) |
| identity | yes | no | yes | created in ScopeDelta after the export: two-way, every differing unit is a conflict |
| identity | yes | yes | no (retired after S) | stays retired; file changes to it are discarded with W9 |
| identity | yes | no | no | E17: retirement is terminal; use a new ref to add a new item |

Two more identity rules:

- **The root is fixed.** If the project has an active root, the file's root must be that root
  (E18). If the project has no scope, a file root with a file-local ref is added. A file
  without `scope` while the project has an active root is E18.
- **Origin check (E24).** If B has scope items or phases but no identity ref in the file
  resolves to an entity that was active at S, the result is E24 ("this file is not an export
  of this project"). A base without scope and phases is exempt.

### 3. Base and three-way merge

**The three sides.**

- **The base B** is the *revisioned-state projection* at S: the same `mapProjectExport` over a
  snapshot whose scope, phases, estimates, allocations and associations are read at S. It is
  combined with the *current vocabulary dictionary*, because vocabulary is add-only,
  immutable and has no sequence. Export metadata (`source`, `exportedAt`,
  `applicationRevision`) is not part of the merge.
- **Local L** is the same projection at the current sequence C.
- **F** is the file.

The base, the local side and the identity index are read in one `REPEATABLE READ`, read-only
transaction (the export reader, generalised to a sequence). All three sides are documents in
one contract, keyed by ref, and the merge is a pure function of
(B, L, F, identity index, resolutions). If B or L cannot be mapped (`ProjectExportError`),
the result is E26.

**Merge units.** Each unit is compared on its own:

| Entity | Unit | Value compared | Conflict choices |
|---|---|---|---|
| Scope item | each of `title`, `outlineCode`, `description`, `discipline`, `statusCode` | exact string; omitted = null | FILE / LOCAL |
| Scope item | `nodeType` | GROUP or WORK_PACKAGE | f ≠ b and f ≠ l is E19; a local change is kept; f = l writes nothing |
| Scope item | parent | parent identity | FILE / LOCAL |
| Children of one parent | sibling order | see "Sibling order" | FILE / LOCAL |
| Scope item | each tag (category + stored name) | membership | never conflicts |
| Scope item | each dimension (by key) | set of value keys | FILE / LOCAL |
| Work package | each resource row (type key + phase ref or none) | present, and percent by numeric value | FILE / LOCAL |
| Work package | estimate | see "Estimate equality" (plus estimate identity between B and L) | FILE / LOCAL |
| Removed subtree | existence | present vs absent from F | FILE = retire / LOCAL = keep |
| Phase | each of `name`, `phaseCode`, external pair (`externalSource` + `externalId`), `workingDurationMinutes` (numeric), `calendarName`, `notes` | exact | FILE / LOCAL |
| Phase | dates (`startDate` + `finishDate` as one unit, so a merge cannot produce finish < start) | exact | FILE / LOCAL |
| Phase | parent | parent identity | FILE / LOCAL |
| Children of one phase or of the phase root | sibling order | as for scope | FILE / LOCAL |
| Vocabulary entry | by key (decision 2) | add-only union | none |

**Rule per unit** (b = base value, l = local value, f = file value):

| Case | Result |
|---|---|
| f = b | keep l. This is a local change, or no change. |
| f ≠ b, l = b | apply f (file change) |
| f ≠ b, l ≠ b, f = l | no write; both sides made the same change |
| f ≠ b, l ≠ b, f ≠ l | **conflict**: blocks until the user chooses FILE or LOCAL |
| entity absent at S, f ≠ l | conflict (entity created in ScopeDelta after the export) |

Phases created in ScopeDelta after S that are absent from the file are kept. Phases have no
retirement in V0.

**Estimate equality.**

1. **Every file estimate is checked first**, whether or not it will be written. Its phase refs
   must resolve (E4). No phase may repeat (E8). `PERCENT` rows must total exactly 100 (E8).
   Rows may be empty only when the compared effort is 0 (E8). Only the calculator run and the
   checks that depend on it (E10, W3, the HOURS-to-effort consistency of E8, redistribution
   and `validateEstimateValues`) are limited to estimates the refresh writes.
2. **Two estimates are equal** when all of these hold:
   - the `model` is equal;
   - the inputs are equal field by field: decimals by numeric value, strings exactly, an
     omitted optional input equal to null, and `direct_hours.sourceKind` omitted equal to
     `DIRECT`;
   - the allocations are equal: the same phases with numerically equal hours, row order
     ignored. File `PERCENT` rows are converted first with the largest-remainder rule against
     the compared side's expected effort, after the check in step 1;
   - the file's `calculatorVersion`, **if present**, equals the compared side's version.

   **Every comparison uses the side being compared.** F against B for "did the file change
   it", F against L for "same change" and for two-way units. This applies to the version, the
   PERCENT conversion and the totals. `calculated` and `rationale` are ignored for equality.
   An omitted `calculatorVersion` with unchanged inputs therefore keeps the stored estimate,
   and a 260722-v1 estimate is not silently upgraded. The contract comment and the AI spec
   state this refresh rule.

   W11 is raised only when f = b (the file left the estimate unchanged) and the file's
   `calculated` differs from **B's** totals. Totals always come from inputs, so the stored
   estimate is kept. A ScopeDelta re-estimate after the export (f = b, l ≠ b) therefore raises
   no W11.
3. **A written estimate** (added, or file-changed and not kept LOCAL) is resolved exactly as
   the import resolves one: with `CURRENT_CALCULATOR_VERSION`, E8, E10, the W3 recalculation
   and redistribution rules and `validateEstimateValues`. Unchanged estimates are never
   recalculated (invariant 16).
4. **Choosing FILE when the current estimate is retired**, or when the work package has none,
   creates a new estimate (a new stable row). A retired estimate is never reactivated.
5. **The file removes an estimate** from a work package that stays: E19 if L still has an
   active estimate; if L has none, nothing changes.

**Sibling order.**

1. **Effective order** is `(sortOrder, id)`, the tie-break that export and the UI use. Lists
   contain active members only. Retired items keep their keys and get no placement revision.
2. **Reorder detection** runs for every parent present in L or F, so it depends on
   (B, L, F) only. A side *reordered* the parent's children when the relative effective order
   of the members present both in B and on that side differs from B. Members absent from B
   (created after S) do not take part in this test. If such a member appears in both L and F
   under this parent with different preceding siblings, the order is a conflict.
3. **Order source:**
   - F if only the file reordered;
   - L if only ScopeDelta reordered, or if neither side did;
   - the user's choice in `C:children:<parent>` if both reordered them differently.
4. **Placement in the candidate list.** Members of the order source keep that relative order.
   The other members (added or moved in by the other side) are placed in that side's list
   order, each right after its nearest preceding sibling in its own list that is already
   placed. If no such sibling exists, it goes first.
5. **Stored keys**, in this order:
   - If the candidate membership and effective order equal L, every stored key stays,
     ties included, and nothing is written.
   - If the relative effective order of the *retained* members (members of L that stay in
     this list) changed, the whole list is renumbered 0..n−1.
   - Otherwise retained members keep their keys. Each *newcomer* (added, or moved in from
     another parent) gets an integer strictly between its neighbours' keys:
     `floor((prev + next) / 2)`, or `next − 1` (if ≥ 0) at the front, or `prev + 1` at the
     end. An empty list starts at 0. If any required integer does not exist, or would exceed
     the 32-bit range, the list is renumbered 0..n−1.
   - Only members whose stored `(parent, sortOrder)` changes get a placement revision.

Resource rows follow file order when the file defines the unit, otherwise stored order. Row
order alone is not a change.

**Removal is decided per removed subtree, on L's tree.**

1. The *removed set* R holds the items that are active at S and at C and absent from F.
2. **Removal scope M.** M contains R and every *local-only* item (active at C, absent at S,
   absent from F) whose L parent is in M, applied transitively. Items present in F are never
   in M, so they never retire.
3. **Subtrees** are the connected components of M under L's parent links. Each is rooted at
   the one member whose L parent is not in M, and that root is always a removed item. The
   components are disjoint by construction. For example, removed G → local-only N → removed H
   is one subtree rooted at G.
4. A subtree is a **plain retirement** (W7, acknowledgement) unless one of these holds. Then
   it is an **existence conflict** `C:scope:<root>:existence`:
   - it contains a local-only item;
   - any of its members has a local change since S in any unit other than sibling order,
     including its estimate;
   - an item that F contains has a member as its L parent, and ScopeDelta moved it there.
5. The choices are:
   - **FILE:** retire every member, including the listed ScopeDelta additions. Items that F
     contains and whose L parent is a member take their file parent.
   - **LOCAL:** keep every member with its ScopeDelta values.
6. Retirement uses `retiredReason = SCOPE_REMOVED`. Active estimates of retired work packages
   are retired in the same mutation, with their stored evidence copied exactly, as
   `retireScopeSubtree` does.

**Conflicts, governance and precedence.**

- **Conflicts are detected from (B, L, F) only**, never from resolutions. Their ids and the
  plain-versus-existence classification are therefore stable:
  - `C:scope:<ref>:<unit>`, where `<unit>` is the field name, `parent`, `dimension:<key>`,
    `resource:<type key>|<phase ref or ->` or `estimate`;
  - `C:phase:<ref>:<unit>`;
  - `C:children:<ref|scope-root|phase-root>`;
  - `C:scope:<ref>:existence`.
- **Governed conflicts.** An existence conflict governs exactly these:
  - (a) the `parent` conflict of every item that F contains and whose L parent is a member of
    the subtree;
  - (b) `C:children:<m>` for every member m.

  No other conflict is governed. In particular, the other unit conflicts of (a) items stay
  independent.
- **Precedence.**
  1. Existence conflicts apply first.
  2. FILE decides every governed conflict: (a) items take their file parent, and (b) is moot
     because the member retires. The preview shows them as "decided by `<existence id>`".
  3. LOCAL, or no choice yet, leaves every governed conflict needing its own choice.
- **The required set** is every conflict except those governed by an existence conflict
  whose submitted choice is FILE.
- **Effective resolutions** are the submitted choices for ids in the required set. Choices for
  other ids are dropped and listed as `ignoredResolutions`: governed ids under FILE, and ids
  that are no longer conflicts.
  - The preview, the fingerprint and the receipt use only the effective resolutions.
  - The UI always sends the effective resolutions of the last preview.
  - While any required conflict lacks a choice, the result is E21. There is no default.
- **Errors after resolutions.** All errors and warnings that depend on the candidate (E19
  for written values, E20, E22, W2, W3, W5, W7, W8) are computed *after* the resolutions are
  applied.
- **Bulk helpers.** The UI offers "use file for all" and "keep ScopeDelta for all" helpers.
  They still send one choice per id, and the normalisation above makes a bulk submission
  committable.

### 4. What blocks (errors)

ADR-050's rule table still applies to the file itself, with these exceptions:

- E2 is replaced by E15;
- the calculator-dependent estimate rules apply only to written estimates (decision 3);
- W2 and W4 are raised only for values the refresh adds or changes, and W5 only for work
  packages it adds.

| Id | Rule |
|---|---|
| E14 | No usable or no plausible base: `source.changeSequence` is missing; S is not 1 ≤ S ≤ C; or a plausibility check of decision 1.2 fails (S too high or too low). |
| E15 | `project.code`, or `source.projectCode` when given, differs from the target project's code. |
| E16 | An identity-like ref (decision 2.1) that is not a valid identity ref of the right kind in this project. The message suggests a `new-…` ref for a new item. |
| E17 | An identity of an item that was not active at S and is retired now; retirement is terminal. |
| E18 | Root identity: the file root is not the project's active root, or the file omits `scope` while the project has one. |
| E19 | Unsupported change, applied after resolutions: a file node type change that ScopeDelta did not also make (f ≠ b and f ≠ l); an estimate removed from a work package that stays while L has one; a phase present at S and absent from F; a dimension whose `isMultiValue` differs from the project's; a retired vocabulary definition without `retired: true`, or `retired: true` on an active or new definition (ADR-059 decision 8). |
| E20 | After resolutions, an item (new or moved by the file) would sit under a parent that is retired in ScopeDelta. |
| E21 | One error `E21:/conflicts` while any required conflict has no choice. The conflict list itself is complete and uncapped. |
| E22 | **Full candidate validation** after resolutions; any failure blocks. The checks are: `validateHierarchy` and `validatePhaseHierarchy` on the whole candidate including retired items; **ownership** (E7 on merged entities: a GROUP owns no active estimate and no resource rows; a WORK_PACKAGE has no children of any lifecycle; at most one active estimate per work package; active estimates and resources only on active work packages); nesting depth ≤ 64 for both trees; phase finish ≥ start and the external pair; E6 (single-value dimensions, unique resource type + phase per work package) and E12 on merged entities; every association resolving to the candidate vocabulary and phases; retired vocabulary associations carried only from the same item’s current local revision L (resource types across phases, ADR-059 decision 8); numeric storage bounds (NUMERIC(18,6) hours, FTE with 4 decimal places); `validateEstimateValues` for every written estimate. Every database check and trigger condition that the write could hit is validated here. A clean preview can therefore fail at commit only through a concurrent change (409) or a storage limit that cannot be predicted, such as an index entry that is too long (54000 → 422). A message for a cycle from two non-conflicting moves names the ScopeDelta move to undo. |
| E24 | Origin check failed (decision 2). |
| E26 | The base or the current state cannot be projected as a transfer document. |
| E27 | This exact file (SHA-256) was already applied to this project (decision 1.4). |
| E28 | D-113 compatibility gate (decision 12): any vocabulary entry of the project was renamed or retired after S. |
| E13 | Also covers the candidate: more than 5,000 **active** scope items or 1,000 phases after the merge, or a write set above 5,000 scope revisions, 5,000 estimate revisions or 1,000 phase revisions. |

A refresh that writes nothing is not an error. The preview returns `noChanges: true`, and
commit returns 422 `REFRESH_NO_CHANGES`. An unmodified export of the current sequence, or of
an older sequence while ScopeDelta changed things since, previews as `noChanges`.

Warnings need acknowledgement by id, exactly as in ADR-052:

| Id | Warning |
|---|---|
| W7 | Retirement: one per subtree that will be retired, with item count and expected effort; retirement is terminal. In addition, `W7:/summary` with the headline "Retires N items (W work packages, H expected hours, P % of active scope)" whenever anything is retired. |
| W8 | Possible identity loss: an added item shares a non-null outline code or a normalised title with an item this refresh retires, or with an active ScopeDelta item absent from the file. Also: a new phase shares its name, phase code or external pair with an existing phase. Acknowledging means "these are different items". To keep identity, use the existing ref. |
| W9 | File changes ignored: the item was retired in ScopeDelta after the export. |
| W10 | Label kept: an existing vocabulary key has a different name or label in the file, or `project.name` differs. Refresh never renames vocabulary (D-113) or the project. |
| W11 | Stored totals kept: the file left an estimate unchanged (f = b), but its `calculated` differs from B's totals. |
| W12 | A refresh (`PROJECT_REFRESHED` audit sequence) committed after S, whether or not this file adds entities (decision 1.4, amended by D-131 / ADR-071). |
| W13 | Always raised (`W13:/source`): the base comes from the file and was only checked for plausibility (decision 1.2). The message also says when the check was impossible. |
| W1 | Extended: a new vocabulary entry collides after normalisation with an existing project entry. |
| W2, W3, W4, W6 | As in ADR-050, restricted as stated above. |
| W5 | As in ADR-050, only for work packages the file adds. |

The issue list cap for a refresh is
`4 × maxScopeItems + 2 × maxPhases + (vocabulary entries in the file) + 500`:

- each item can carry W2, W3, W4 and W8;
- each phase can carry W2 and W8;
- each vocabulary entry can carry W1 or W10;
- 500 entries are left for summaries and errors.

A truncated list stays a blocking error, as in ADR-052.

### 5. The preview (writes nothing)

`POST /api/projects/[projectId]/refresh/preview` returns:

- **binding:** `sha256`, `fingerprint`, `baseSequence` S (with its commit time and command
  type), `observedSequence` C and `sourceFormatVersion`;
- **headline:** the number of items added, retired (with the W7 summary figures), moved and
  changed, and the estimates re-estimated or recalculated;
- **`changes`:** one row per changed entity, from the current state to the candidate, with
  every applicable label (not exclusive, as in doc 06):
  - scope: `ADDED`, `RETIRED`, `MOVED`, `RENAMED` (title), `RENUMBERED` (outline code),
    `RESORTED` (relative order changed; "sort key only" when only the stored integer changes),
    `MODIFIED` (description, discipline, status), `TAGS`, `DIMENSIONS`, `RESOURCES`,
    `ESTIMATE_ADDED`, `RE_ESTIMATED` (inputs, model or allocation) and `RECALCULATED` (W3);
  - phases: `ADDED`, `RENAMED`, `MOVED`, `RESORTED` and `MODIFIED`;
  - vocabulary: `ADDED` per resource type, tag, dimension and dimension value.

  Each row carries:
  - the before and after values of the changed units;
  - the before and after totals (expected, contingency, buffer, quoted) and phase hours for
    estimates;
  - the origin: `FILE`, or the conflict id whose choice produced it.

  The list is complete and not capped.
- **`keptLocalChanges`:** the units ScopeDelta changed since S that the file did not, which
  therefore stay. This is informational.
- **`conflicts`:**
  - id, subject (kind, ref, title or name, path), unit, and the base, local and file values;
  - `governedBy`;
  - whether it is in the required set;
  - for existence conflicts, the affected items and the ScopeDelta additions.
- **`resolutions` and `ignoredResolutions`:** the effective resolutions (decision 3), and the
  submitted choices that were dropped, with the reason ("decided by `<existence id>`" or
  "no longer a conflict").
- **totals:** project totals before and after for the four metrics, and hours per phase
  before and after.
- **counts:** a count per label, plus the revisions to be written per entity kind.
- **other fields:** `calculationDifferences`, `errors`, `warnings` and `truncatedIssueCount`,
  `reviewNotes`, `rationales`, the file's `changeSet` (to prefill the form) and `noChanges`.

Preview validates the D-097 actor header only (`requestBrowserActor`), as import preview does,
and writes no row, not even the local user row.

For integration testing against the existing Baseline/Delta comparison
(`compare-baselines.ts`), the preview labels map to its classes as follows:

| Preview labels | Delta class |
|---|---|
| `ADDED` | ADDED |
| `RETIRED` | REMOVED |
| `MOVED` | MOVED |
| `RENAMED` | RENAMED |
| `RENUMBERED` | RENUMBERED |
| `MODIFIED`, `TAGS`, `DIMENSIONS`, `RESOURCES`, `RESORTED` with a stored key change, `ESTIMATE_ADDED`, `RE_ESTIMATED`, `RECALCULATED` (including a rewrite caused only by the version, with equal totals) | MODIFIED |

### 6. The commit is bound to the preview

`POST /api/projects/[projectId]/refresh/commit` takes:

- `requestId`, `content`, `sha256`, `fingerprint`, `observedSequence`;
- `acknowledgedWarningIds`, `resolutions`;
- `changeSet { reasonCode, internalReason, customerExplanation? }`.

Reason codes are `transferReasonCodes`. The internal reason is required; the file's
`changeSet` only prefills it.

The **fingerprint** is the SHA-256 of `canonicalJson` of:

- `projectId`, S and C;
- `managedModels` and `managedLookups`;
- the sorted effective resolution entries;
- the sorted issue ids and conflict ids;
- the deterministic **write plan**: per entity its kind, its identity (stable id, or file ref
  for new entities), its base revision id and its canonical target values; per written
  estimate its totals and resolved allocation rows. New UUIDs are not part of it, because
  they are generated at commit.

The receipt payload (`REFRESH_PROJECT`) holds:

- the actor, `projectId`, `sha256`, `fingerprint`, `observedSequence` and S;
- `acknowledgedWarningIds`, sorted and de-duplicated;
- the effective resolutions as sorted `[id, choice]` pairs;
- `changeSet`.

It never holds the file.

The response, both first time and on replay, is
`{ projectId, changeSetId, committedSequence, replayed, counts }`. A replay rebuilds it from
the receipt, the change set with code `REFRESH` at `committedSequence`, and the counts in the
`PROJECT_REFRESHED` summary.

Order of checks:

1. Parse the request and actor.
2. **Replay first.** If a receipt exists for `requestId`:
   - command `REFRESH_PROJECT` with an equal payload and the same SHA-256 of `content` → return
     the stored result with `replayed: true`, without analysis;
   - otherwise 409 `IDEMPOTENCY_KEY_REUSED`.
3. If the SHA-256 of `content` ≠ `sha256` → 409 `REFRESH_PREVIEW_STALE`.
4. Ensure the managed definitions outside the write transaction
   (`createApprovedLegacyDefinitions`, as in the import).
5. Run the analysis again on a fresh read-only snapshot. If its C ≠ `observedSequence`, or
   its fingerprint differs → 409 `REFRESH_PREVIEW_STALE` (re-preview). Before returning any
   stale 409, re-check the receipt and replay if one now exists.
6. Then:
   - acknowledged ids ≠ warning ids → 409 `REFRESH_WARNINGS_CHANGED`;
   - a required conflict without a submitted choice, or a submitted id outside the conflict
     list → 409 `REFRESH_RESOLUTIONS_CHANGED`. Submitted choices for governed ids under FILE
     are dropped, not rejected (decision 3);
   - any error → 422 `VALIDATION_FAILED` with the issues;
   - `noChanges` → 422 `REFRESH_NO_CHANGES`.
7. Write through `ProjectService.runProjectMutation(payload, "REFRESH_PROJECT", handler)`
   (decision 7).

### 7. One Change Set, one revision per entity, one transaction

`runProjectMutation` supplies protocol steps 1–3, 6, 11 and 12:

- `READ COMMITTED` and a bounded `lock_timeout`;
- `SELECT … FOR UPDATE` on the project row as the first project-scoped read;
- the receipt check;
- sequence = C + 1;
- the receipt insert and the conditional sequence update.

The handler then does the following:

1. **Sequence guard.** `sequence − 1 === observedSequence`, otherwise 409
   `REFRESH_PREVIEW_STALE`. Every project mutation increments the sequence under this lock.
   Equality therefore proves that the analysed state is the current state (vocabulary and
   hidden-flag writes are project mutations, and baselines do not change working state). This
   is the observed-sequence guard required for batch imports (AGENTS.md).
2. Verify the managed model and lookup versions (`requireManagedModel` and
   `requireManagedLookup`).
3. Insert the change set at `sequence`:
   - code `REFRESH` and source type `MANUAL`;
   - `source_reference = project-transfer:sha256:<64 hex>`;
   - the user's reason fields.

   It stays open, like every change set (amended by D-120 / [ADR-062](ADR-062-import-and-refresh-change-sets-closed-at-insert.md): inserted closed and never eligible for manual edits).
4. Insert the vocabulary additions. Resource types and dimension values continue their sort
   order after the current maximum, in file order.
5. Phases:
   - new stable rows and revisions;
   - revised phases: a revision with `revisionNumber + 1`, then a conditional pointer update.
6. Scope items:
   - new stable rows and revisions;
   - revised items, including retirements: a revision with `revisionNumber + 1`, then a
     conditional update of `currentRevisionId` and the `lifecycleState` mirror.

   Every new scope revision gets its complete association rows: tags, dimension values and
   resource assignments.
7. Estimates:
   - new estimates: stable row, revision, components, allocations and lookup links;
   - revised estimates: a revision with `revisionNumber + 1` and its owned rows, then a
     conditional pointer update;
   - estimates retired with their work package: the stored revision is copied with
     `lifecycleState = RETIRED`, `retiredReason = SCOPE_REMOVED`. Its components,
     allocations (**including their saved phase revision pins**) and lookups are copied
     exactly.
8. **Phase revision pins** (ADR-045 §4, `planning-service.ts:649-655`). In every new revision,
   an association row that is semantically unchanged from the prior revision of the same
   entity keeps its saved pin:
   - allocations: same target, stable phase, basis type and numerically equal basis and
     resolved hours;
   - resource rows: same resource type, stable phase and numerically equal units.

   New or changed rows pin the phase revision that is current after this refresh (the new
   revision if this refresh revises that phase).
9. One `PROJECT_REFRESHED` audit event (subject `PROJECT`). Its summary holds:
   - the file `source`, `sourceFormatVersion`, S and C;
   - the counts per label and the recalculation count;
   - the acknowledged ids, and the resolution counts and ids.

   History is carried by the revisions and the change set (invariant 7). There are no
   per-entity audit rows, as in the legacy and project imports.

Rules for every entity:

- **One revision per entity.** All units that change on one entity (rename + move + tags +
  resources) are flattened into **one** revision. A work package and its estimate are two
  entities.
- **Conditional pointer updates.** They are batched as
  `UPDATE … FROM (VALUES …) WHERE project_id = $p AND id = v.id AND current_revision_id = v.base`,
  at most 250 rows per statement. The returned row count must equal the batch size,
  otherwise the result is a `ConflictError` (409) and a full rollback. This is protocol
  steps 5 and 9, as defence in depth behind the sequence guard.
- **Batched inserts.** Every insert is batched at ≤ 250 rows per statement, and estimate
  groups are flushed after 100 estimates (ADR-036).
- **Failure.** Any failure rolls back everything, including the change set and the
  vocabulary.
- **Errors.** 55P03 → the existing retryable `ProjectLockTimeoutError` (503). 54000 → 422,
  as in the import.

### 8. Limits and the performance budget

- **File limits** are unchanged (`PROJECT_TRANSFER_LIMITS`: 10 MiB, 5,000 scope items, 1,000
  phases, depth 64).
- **Candidate and write-set limits:** see E13.
- **Transport:** the request body cap and transport are the import's: `IMPORT_BODY_LIMIT`,
  `Content-Length` required, 411 and 413, and `readImportBody`. `proxyClientMaxBodySize` is
  already raised.
- **Performance budget.** This is an acceptance condition, not an established property: the
  existing 3,000-item tests cover import, phase edits and baseline sealing, not a large
  UPDATE workload on existing stable rows.
  - **The fixture:** a project with 3,000 work packages (+ groups), estimates, resources and
    10 tags per item. It has **accumulated history**: at least three earlier revisions per
    item, including moves. It runs under the restricted application role, with realistic
    statistics, in forced-custom-stale and normal plan modes (as in the D-089 test).
  - **The refresh:**
    - re-estimates every work package and renames 1,000;
    - moves 300 to other groups;
    - retires 300 with their estimates;
    - adds 300 with estimates;
    - adds 5 phases and revises 5.
  - **The limits:**
    - preview < 20 s;
    - commit < 60 s in total;
    - the database COMMIT < 15 s (the deferred integrity triggers, F-19);
    - exact row counts: one revision per changed entity, none for unchanged entities;
    - baseline preflight passes.

  No trigger is disabled, bypassed or relaxed, and no timeout is raised to pass.
  **Bounded fix:** if the budget fails and `EXPLAIN` shows a missing access path, for example
  the estimates of a scope item looked up regardless of lifecycle by the deferred ownership
  check, one **additive, index-only** migration (`CREATE INDEX`, no data, constraint or
  trigger change) is allowed. It keeps image rollback possible. Record it in an amendment
  note in this ADR and in the review evidence. Any other migration, or a budget still failing
  after that fix, stops the task.

**Bounded index contingency exercised (2026-11-01).** The full gate on `0cc9dbc`
failed the forced-custom-stale COMMIT budget at 16.6315 s. Full-suite reproductions kept
60 earlier column-statistics entries despite zero relation row estimates. The deferred
all-lifecycle ownership probe chose a project-only index scan, discarded 3,299 estimates
per call and touched 6,043 buffers. Adding `estimates_scope_item_index` on
`estimates(project_id, scope_item_id)` reduced that probe to four buffers and the measured
COMMIT from 14.2225 s to 12.3158 s. Both reproductions retained the restricted role, stale
statistics, fixture, triggers and 15 s bound; concurrent quality containers were recorded.
The bounded fix is one additive index-only migration, `0015_refresh_estimate_ownership`.
No data, constraint, trigger or timeout changes are included. Latest-pointer probes already
use the entity/sequence indexes. Those two reproductions overlapped another task's quality
run. The canonical full gate after the fix passed at 14.056 s (944 ms margin; normal plan mode
2.541 s), and a later probe in another stale-statistics state still saw the planner ignore the
index, so the margin depends on statistics. A later budget failure is a defect to investigate:
the limit is never raised and a failing gate is never rerun until it passes. All measurements
are listed in the review record
(`reports/delivery/2026-11-01/refresh-import-review.md`).

**Implementation clarifications (2026-11-01, W3-8 code review; no design change).**

- *Compared effort for the empty-row rule (decision 3, "Estimate equality" step 1).* A written
  estimate is judged only by the import resolution with its resolved effort, so a change to 0
  hours with no rows is valid. Every other file estimate uses the stored expected effort of the
  side whose model and inputs (allocations and `calculatorVersion` ignored) equal the file's, B
  first, then L. If neither side matches, the file's own `calculated.expectedEffortHours` is used
  when present; otherwise only the structural rules (E4, repeated phase, PERCENT total) run,
  because the calculator runs only for written estimates and such an estimate is never stored.
- *Sibling order (decision 3, "Sibling order" step 2).* "Members absent from B" means members
  absent from this parent's list in B: an existing item moved into the parent by both sides
  with different preceding siblings is an order conflict, like an item created after S.

### 9. Migration, provenance and receipt

**No migration** (apart from the bounded index contingency in decision 8). The existing pieces
suffice:

- `change_source_type` `MANUAL` and the `project-transfer:sha256:` reference (ADR-052
  decision 1);
- change set `code`, audit `event_type` and receipt `command_type` are text;
- `retired_reason` already has `SCOPE_REMOVED`.

Image rollback to the previous release stays possible: the previous image reads refreshed
projects normally, because they contain only existing row types. A refresh is identified by
the change set code `REFRESH`, the reference prefix, the `PROJECT_REFRESHED` event and the
`REFRESH_PROJECT` receipt.

The transfer contract and its generated JSON Schema stay unchanged. Only the JSDoc comment on
`calculatorVersion` gains the refresh rule.

### 10. Access and UI

- **Access.** Both routes apply the import's write-request checks (same origin, JSON content
  type) and require a valid D-097 actor header. Commit persists the actor
  (`baselineActor`). The usual rules apply: archived projects reject mutations, and a missing
  project is 404.
- **Action.** "Refresh from file" sits in the project title actions next to *Export*. It is
  visible only in Edit mode with a named profile, is keyboard-reachable, has field help
  (`projectRefreshFile`) and fits at 1280×720.
- **Flow:**
  1. Choose the file.
  2. The preview shows the base line (S with its commit time and C) and "N changes made in
     ScopeDelta since the export are kept". It shows the headline (with the retirement
     summary), totals and phase hours before and after, the change list grouped by label
     (with a filter, virtualised or paged), kept local changes, conflicts (governed ones
     marked), warnings and errors.
  3. Pick FILE or ScopeDelta for each required conflict, with the bulk helpers. Then
     *Update preview* re-runs the preview with the resolutions. The commit sends the
     effective resolutions that this preview returned.
  4. Tick every warning, including the retirement summary.
  5. Enter the change-set reason; it is prefilled from the file's `changeSet` when present.
  6. *Refresh project*. On success the workspace reloads at the new sequence, with the notice
     "Project refreshed: N changes. Export again before the next round of edits".

  The commit is disabled while there are errors, required conflicts without a choice,
  unticked warnings, resolutions changed since the last preview, or `noChanges`. A 409 stale
  response tells the user to preview again.

### 11. Out of scope

- legacy workbook refresh (decision 1.5) and baseless drafts;
- a durable mapping from a file ref to a generated id, so the same file cannot be applied
  twice (decision 1.4);
- vocabulary rename or retirement (D-113 / ADR-059) and project rename: label differences only
  warn (W10);
- phase removal, un-retiring items, node type changes by the file, and removing an estimate
  from a work package that stays;
- choosing a subset of non-conflicting file changes;
- a manual matching editor that maps a file-local ref onto an existing item. The remedy for
  W8 is to keep the existing ref in the file.
- identity across instances, and history, baselines or the hidden flag;
- scheduled or automatic refresh, and CSV or Microsoft Project sources.

### 12. Compatibility gate with D-113 (vocabulary rename and retire)

The base pins item and phase revisions at S and uses the current vocabulary dictionary.
That dictionary is exact for the base only while vocabulary is add-only; E28 protects
rename/retire compatibility. Exports carry the whole vocabulary, including unused entries.
D-113 / ADR-059 implements the compatibility gate after the W3-8 rebase:

- if **any** vocabulary entry of the project was renamed or retired after S, the preview is
  E28 ("export again"). This also covers unused entries, whose old key in the file would
  otherwise come back as a new entry;
- a file definition matching a retired entry must keep `retired: true`; omitting the flag
  is E19. The flag on an active or new entry is also E19: refresh cannot retire or un-retire
  vocabulary. Guidance is "Retire or rename choices in Project setup, then export again.";
- the merged item may carry a retired choice only when its current local revision L
  already has it. A new assignment is E22 and names the item; resource carry-over is
  checked by type across phases. This is part of full candidate validation after resolutions;
- label changes stay W10.

The query runs inside the same REPEATABLE READ snapshot as the base. Commit retains the
existing observed-sequence check under the project row lock. Tests include unused entries,
all three vocabulary kinds, retirement before S and invalid new associations. A finer gate
that allows renames or retirement after S needs its own reviewed design.

## Interaction with other overnight work

- **W2-M (standing 3,000-item performance check, F-19):** the refresh performance test joins
  that mechanism if it exists by then.
- **T1 (D-108)** changes only the legacy adapter and does not touch this engine.

## Consequences

- A project can be updated from an edited export or an AI-updated export, with an exact
  preview, explicit conflict choices and one Change Set. ScopeDelta edits made after a
  truthful base are kept unless the user chooses otherwise per conflict. An implausible base
  is blocked. Because the base cannot be proven, the user must always acknowledge W13.
- An unmodified export previews as `noChanges`. Applying the same file twice is blocked
  (E27), and any file whose base precedes a committed refresh is flagged (W12), even without
  added items. The cycle is: export → edit → refresh → export again.
- Matching never uses display data. An AI that drops refs produces visible W8, W7 (with the
  retirement summary) and possibly E24 issues, never silent re-identification. Damaged
  identity refs fail closed.
- 260722-v1 estimates that the file leaves unchanged stay v1. Only estimates the refresh
  writes are recalculated (W3 when the version or totals differ). Malformed allocations are
  rejected even on unchanged estimates.
- The export reader gains a sequence parameter, and the import analysis exposes its
  per-estimate resolution and allocation checks as reusable functions. The import's
  behaviour is unchanged.
- Excel parallel running is served by a manually reviewed AI preparation step until a legacy
  refresh ADR satisfies the preconditions in decision 1.5.

## Note — 2026-11-01 (W2-M maintenance)

Decision 8 is unchanged: it bounded W3-8 to one index-only migration (0015), and that
bound still holds. The later forced-custom-stale COMMIT margin was corrected separately
by migration `0017_maintenance_deferred_lookups`, an integrity-equivalent deferred-guard
query correction recorded in [ADR-036](ADR-036-bp2-current-pointer-and-summary-consistency.md)
("Maintenance correction 2026-11-01"). It changes no refresh product decision or budget.

## Amendment 2026-11-05 — D-137 / ADR-075

Launcher only: **Refresh from file** moves from the project title actions to the project switcher's Edit-only project actions (a write, so not under Export). It remains keyboard reachable, keeps field help `projectRefreshFile`, fits at 1280×720 and is a guarded transition when an editor holds unsaved work. The refresh dialog and all refresh rules are unchanged. See [ADR-075](ADR-075-workspace-shell-and-details-pane-redesign.md); the text above is kept as the historical record.
