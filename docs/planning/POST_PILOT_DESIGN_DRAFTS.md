# Post-pilot design drafts — F-005 to F-008

**Status: Historical design drafts. F-005 to F-007 remain proposed and unscheduled. For F-008, see the accepted ADR-099.**

Date: **2026-11-03**. Recorded base: **`f4ab3ee`**. Evening-run task 11, documentation only.
No implementation, migration or live operation is part of this draft; review evidence is in
the task record.

These drafts elaborate the [operator requests](../09_PROJECT_PLAN.md#f-003-to-f-008--operator-review-requests-2026-10-30).
They were written during M7/pilot preparation under the [frozen V0 boundary](../00_AUTHORITY_AND_V0_SCOPE.md).
On 2026-11-24, D-190 / [ADR-099](../adr/ADR-099-sign-in-and-project-access.md) accepted
D-128 / ADR-068 with amendments and governs the post-pilot sign-in and project-access scope.
The original proposals, estimates and open questions below reflect the recorded base.

## Shared constraints and evidence

Repository paths below were checked at the recorded base. Proposed contracts, routes and storage are explicitly
labelled; none of the four features is implemented as described here. Existing capabilities are distinguished below.

- [AGENTS.md](../../AGENTS.md), invariants 1–27, remains binding: PostgreSQL is authoritative; server UUIDv7
  identifies new entities/revisions; placement, order, codes, lifecycle and associations are revisioned. Revisions
  never change after insertion. Every material mutation has a Change Set and at most one revision per entity
  per project sequence. Stable identity never comes from display text, paths, spreadsheet rows or external IDs.
- `src/db/schema/core.ts` defines `change_sets`, `audit_events`, `project_mutation_requests`, scope identities
  and revisions. The receipt request ID has a global unique index as well as its project/request primary key.
  Parent and Change Set foreign keys include `project_id`; `drizzle/0001_m2a_core.sql` enforces immutability,
  next-sequence inserts, committed-sequence consistency and terminal retirement.
- `src/application/project-write-protocol.ts` (`runProjectWrite`; new projects `runProjectBootstrap`) implements `READ COMMITTED`, bounded lock
  timeout, project-row lock as the first project read/lock, receipt replay, candidate validation, conditional
  pointers, audit/receipt and sequence advancement. A stale submitted revision produces 409; lock expiry is
  retryable. New commands must preserve this order, including replay before stale-preview rejection.
- `src/db/schema/planning.ts` stores model/lookup references, inputs, component outputs, totals, warnings,
  trace and allocation pins. Its baseline membership tables pin exact revisions;
  `src/application/baseline-service.ts` locks the project and validates a whole-project snapshot without
  advancing working state. Baselines, memberships and seals remain immutable, including after restore/revert.
  `drizzle/0010_bp2_current_revision_consistency.sql` prevents moving a current pointer back to an old revision.
- Groups remain pure rollups with no active estimate; work packages remain leaves with at most one active
  estimate. Phase allocations remain records; FTE resource percentages remain independent units, including
  values above 100%. No design changes formula versions, stored rounding or the meaning of effort metrics.
- `src/application/local-attribution.ts`, `src/application/baseline-http.ts` and
  `src/features/attribution/browser-actor.ts` implement explicit browser actor headers and a named local profile.
  Stored assurance is `LOCAL_UNVERIFIED`; email/initials stay browser-local. View/Edit is accident protection,
  not authorization. Do not infer a user's identity from a local name, browser UUID or admin password.
- [Operations](../11_OPERATIONS_BACKUP_AND_SECURITY.md#v0-operating-model),
  [ADR-035](../adr/ADR-035-explicit-request-host-validation.md) and
  [ADR-039](../adr/ADR-039-dell-linux-release-and-production-runtime.md) retain F-20: trusted LAN, no
  authentication, accepted risk. A reachable client can read/edit every project and capture all-project backups.
  Host, Origin, Fetch-Site and JSON checks are request protections, not user permissions.
  [ADR-004](../adr/ADR-004-local-identity-then-entra.md) requires Entra before production authorization or
  trustworthy shared attribution. New external services and a wider access boundary need owner approval.
- No ordinary application hard deletion is introduced. The only exception remains the hidden-project,
  password-gated, verified-backup-first purge through its dedicated login:
  `drizzle/0013_hidden_projects_admin_purge.sql`, `drizzle/0014_install_admin_password.sql`,
  `src/application/admin-purge-service.ts`, and [ADR-049](../adr/ADR-049-hidden-projects-and-super-admin-project-purge.md)
  / [ADR-053](../adr/ADR-053-install-time-admin-password-and-purge-login.md).

Pure validation/planning belongs in domain TypeScript; transactions, archive I/O and identity belong in services.
Routes validate, dispatch and serialise. Clients use the existing workspace/TanStack Query architecture and never
access the database. No event-sourced reconstruction, SQL calculation triggers, new service or queue is proposed.

<a id="f-005"></a>
## F-005 — Restore into a new project and single-project backup

### Problem and verified current state

An operator needs to recover one project without discarding later work in other projects, and project users
need a recovery artifact that does not disclose the whole instance.

| Existing capability | Verified source and limit |
|---|---|
| Full database download | `src/app/api/backups/download/route.ts`, `src/application/backup-download-http.ts` and `backup-download-service.ts`: POST captures a fresh full dump plus matching metadata in an archive; no project filter, actor persistence or admin-session check. This is capture, not a project mutation. |
| Consistent capture and recovery | `scripts/ops/database-recovery.ts`, `scripts/ops/recovery-manifest.ts`, `scripts/ops/db-backup.ts`, `scripts/ops/db-restore.ts`: snapshot-bound dump/manifest, checksum and stored-data verification; restore creates a fresh database and refuses an existing target. It does not create a project inside the current database. |
| Project transfer | `src/contracts/project-transfer.ts`, `src/application/project-export-service.ts`, `project-export-mapping.ts`: one current working-state document, active scope, phases, vocabulary, estimates, allocations and resources. No revision history, baselines, Change Sets, audit events or receipts. |
| Import/refresh | `src/application/project-import-service.ts` recalculates new-project estimates with the current calculator; `project-refresh-service.ts` / `project-refresh-write.ts` update an existing project through reviewed merge/retirement. Neither is a lossless recovery path. |
| Hidden/purged projects | `src/application/project-visibility-service.ts` changes list visibility, not access. `src/application/project-purge-tables.ts` enumerates project tables; the purge log is project-independent. Hidden projects remain in full backups. |

D-088 changes full-backup filenames only. D-104/D-106/D-110 and ADR-050/052/056 describe transfer, not history
recovery. The [recovery runbook](../operations/RECOVERY_RUNBOOK.md#recover-an-accidentally-purged-project) currently requires
separate-database inspection. Live recovery still requires explicit owner approval under D-093 / ADR-043.
Single-project backup and restore-to-new-project are **not implemented**.

### Options and recommendation

| Option | Trade-off |
|---|---|
| Call the existing transfer export a backup; import under a new code | Smallest change, but loses history/baselines and can recalculate totals. Unsuitable as a recovery promise. Keep it labelled Export/Import. |
| Full dump to an isolated recovery database, then extract a selected project | Reuses verified full recovery; useful for old archives. Requires privileged, trusted operations and temporarily handles every project's confidential data. Never run uploaded SQL in the live database. |
| New versioned, data-only project archive plus validated reconstruction into a fresh project | Larger implementation and compatibility burden, but supports project-only downloads and exact historical recovery without granting ordinary writers SQL restore privileges. |

**Recommend the third option**, with the second as an owner-operated bridge for existing full dumps. The initial
archive should contain the selected project's complete stored recovery state, including retired entities and
vocabulary history, Change Sets, audit evidence, baseline memberships/seals, allocation pins and saved calculation
artifacts. Include only the referenced immutable calculator/lookup definitions and necessary actor attribution;
never unrelated projects, unused global definitions, credentials, Entra sessions or role grants. Legacy import
provenance is included; original workbook bytes are not promised unless actually stored and inventoried.

Capture all rows in one read-only snapshot, record the source project/sequence, format/schema/application versions,
counts and per-section digests. A checksum detects damage relative to trusted metadata; it does not authenticate
the archive's author. Bound bytes, expansion, entries, depth and diagnostics before allocation-heavy validation;
set project-history limits from measurements, rather than borrowing current-state transfer limits silently.

### Restore semantics and expected data/migration impact

This is a proposed reconstruction path, not a call to `pg_restore` against live or a bypass of revision guards:

1. No-write analysis verifies format, closure, schema compatibility, all referenced evidence and supported model
   definitions. Preview shows source sequence, history/baseline counts, artifact digest, chosen new code/name,
   identity remapping and any incompatibility. Refuse unsupported history; never trim it or recalculate it silently.
2. Allocate a new project and all new stable/revision/association/Change Set/baseline identifiers with server
   UUIDv7. Keep an immutable source-to-target identity map as provenance, not cross-project foreign keys.
   Existing calculator/lookup versions may be reused only after exact immutable-definition verification;
   differing definitions with the same published identity block restore. Never execute archive-supplied code.
3. Reconstruct in source sequence order with one committed transaction per sequence, preserving one revision
   per entity per sequence. Bootstrap is the ADR-019 exception; all later steps lock the new project first,
   check a restore-step receipt, validate the complete candidate, append revisions and advance the sequence.
   Original receipt payloads/IDs are evidence only; they must not become globally replayable live requests.
   Remap every typed reference, including audit subjects and baseline memberships; do not rewrite arbitrary JSON
   strings by search/replace. Unknown embedded identity formats block compatibility acceptance.
4. Copy historical inputs, outputs, rounding/trace, lookup/model pins and phase-resolution mode exactly, modulo
   declared identity remapping. Recreate each source baseline at its corresponding sequence under whole-project
   validation and sealing. Never substitute a baseline of only the restored active rows.
   `validate_baseline_snapshot()` (`drizzle/0012_d089_phase_resolution_mode.sql`) rejects every new
   `LEGACY_PINNED` baseline (ADR-045), so pre-D-089 baselines cannot be recreated with their original mode
   through existing inserts. That needs a narrowly bounded recovery-only exception to ADR-045 (separate
   accepted design, a migration changing that function for the staged-restore path only, tests that ordinary
   baseline creation still rejects legacy mode); until then such archives are refused, never re-moded. Source actor/time/
   assurance evidence stays immutable and visibly imported; current restore operations record the initiating
   actor separately. Imported identities confer no permission and never inherit an authenticated session.
   Source assurance is retained as source evidence, not newly verified identity in the destination.
   `users` is global with a unique `external_key` (`src/db/schema/core.ts`): reuse a user row only on an
   exact match of ID, key, name and identity source, otherwise create a new imported-user row with provenance;
   never overwrite or merge users. A same-instance and a foreign-instance restore are both tested.
5. Keep the new project in an explicit proposed **recovery staging state**, inaccessible through ordinary
   workspace/list/export/mutation paths until complete. `hidden` alone cannot do this. Verify all mapped stored
   facts and baseline memberships, append a final closed recovery Change Set/audit/receipt at the next sequence,
   then make it available atomically in View. No source or other project is changed. A failed reconstruction is
   retained in staging for inspection/resume with the same bound request, never automatically deleted.

Expected additive migrations: recovery staging/publication metadata, immutable restore provenance and ID mapping,
step receipts if the existing receipt shape cannot safely express them, and narrowly scoped restore grants for
writing validated historical calculation artifacts. Names and schema are **not defined yet**. Existing deferred
guards compare inserted revisions to the committed sequence (`0001`), so a single bulk insert of every historical
sequence would fail; do not disable triggers to make it work. Prove sequence-by-sequence reconstruction, including
source creation provenance and baseline sealing, before committing to this option. Any necessary exception to
current grants or guards needs a separate accepted design before coding; it is not authorised by this draft.
Compatibility must also prove historical creation/association ordering where older audit evidence is sparse;
do not invent missing sequence provenance to make an archive restorable.

New project code/name are explicit destination metadata; preserve the source values in provenance. Source manual
Change Sets are usually still open (no command closes them; only import, refresh, legacy import and visibility
services insert closed sets). Reconstructed sets are inserted open while staged and all closed at publication; the
source open/closed state and `closed_at` are kept in provenance, not invented. This is a restore-specific rule,
not D-120 / ADR-062. New edits need a new manual set. The archive is project data,
not a transfer document, and Refresh must refuse it. A supplied full dump is restored only in an isolated,
owner-approved operations context; select one project there and produce the same data-only artifact.

### Proposed API/UI, tests and acceptance

Proposed contracts, not existing endpoints: a project-scoped backup download; restore analysis/preview; a bound,
idempotent new-project reconstruction command; read-only progress/status. Decide route names during implementation.
Do not add a file-upload-to-SQL endpoint or expose an all-project dump to a project user for client-side filtering.
The UI distinguishes **Export current state**, **Back up project** and **Back up all projects**. Restore offers
only a new code/name, never an existing target selector. Show staging/failure status and an explicit final result.
**Departure for owner decision:** F-005 says the restored project can be "inspected and compared with the live
project". The recommended first slice delivers inspection only (both projects side by side in View);
identity-based cross-project comparison is not implemented today (baseline comparison works within one project).
Comparison option: a read-only restored-versus-live current-state diff keyed by the immutable source-to-target
map, reusing the existing delta presentation where possible; **M, about 5–8 engineering days, on top of** the
restore estimate below. Recommended as the slice after restore.

Acceptance outline:

- Round-trip synthetic projects with old calculator versions, exact decimals, overrides, retired items,
  vocabulary revisions, both baseline phase modes, associations and imported provenance. Verify historical
  values/memberships after declared ID remapping; no current-calculator recomputation or original row updates.
- Prove another project's rows, sequence and baseline state are unchanged; all remapped foreign keys are local.
  Project archives contain no other project data, secrets or grants, including via referenced global/user rows.
- Refuse duplicate-code races, damaged/truncated archives, incompatible definitions, missing dependencies,
  excessive expansion/complexity, SQL payloads and unsupported embedded references before publication.
- Interrupt at each replay step; retry with the same actor/artifact/request returns the same staged/result
  project, a changed payload returns 409, and ordinary APIs cannot read or edit partial state. Lock timeout is
  retryable; no existing project can be selected or overwritten. Failed staging uses only approved purge rules.
- Run migration/schema/grant and recovery tests, full isolated M7 gate, desktop and 1280×720 keyboard/browser
  flows, and measured archive/restore budgets on accumulated history before any implementation acceptance.

### Risks, effort and dependencies

**L — 20–35 engineering days**, assuming same supported schema family, managed calculator definitions, one
engineer, synthetic fixtures and existing Linux operations tooling; includes reconstruction proof, migrations,
review fixes and recovery/browser tests. It excludes arbitrary-version conversion, new comparison features,
off-device provisioning, identity implementation, the comparison option (+M above) and the recovery-only ADR-045
exception for legacy baselines (a further S if accepted). A failed reconstruction proof requires a revised estimate.

Main risks: incomplete table/dependency inventory, embedded references, disclosure through shared definitions,
untrusted archives, growing history, staged-project visibility and treating copied attribution as authentication.
Depends on a schema/grant feasibility spike and owner agreement on exact history restoration. Before F-008,
capture may be proposed under F-20 with a clear no-permissions warning; restore remains owner-operated with
case-specific approval. Self-service project-user recovery and privacy enforcement wait for F-008.

<a id="f-006"></a>
## F-006 — Global change log and compensating revert

### Problem and verified current state

Operators need one read-only record across projects and a safe way to compensate a mistaken set of edits without
rewriting history or overwriting subsequent work.

- `src/db/schema/core.ts`: a Change Set has its creation sequence and one-way `closed_at`, not a single
  mutation's complete before/after snapshot. Multiple later revisions can share that Change Set.
  Audit summaries are JSON; `project_mutation_requests` stores replay evidence, not a universal inverse.
- `src/application/scope-history-queries.ts` reads scope/estimate revisions and predecessors, with bounded,
  possibly incomplete field/collection presentation. This cannot be used as the authoritative revert input.
  `src/features/scope/item-history.tsx` presents item history, not an application-wide log.
- `src/application/manual-change-set.ts` excludes file-provenance sets even when old rows remain open;
  `project-import-service.ts` and `project-refresh-write.ts` insert file sets closed under D-120/ADR-062.
  `drizzle/0001_m2a_core.sql` permits only one-way closing; current editing commands expose creation, not closing.
- `src/application/project-service.ts` rejects retirement reversal. Vocabulary retirement is also terminal
  (`src/application/vocabulary-service.ts`, `drizzle/0016_vocabulary_revisions.sql`). There is no global log
  route, general revert command or complete inverse manifest in the inspected schema/API tree.

### Options and recommendation

| Option | Trade-off |
|---|---|
| Read-only global log only | Useful, smallest risk and independently deliverable; does not satisfy the revert request. |
| Restore pointers/delete audit rows, or restore a whole database | Violates immutable/latest-revision rules or loses unrelated work. Rejected. |
| New compensating Change Set with explicit eligibility and all-or-nothing conflict checks | Preserves provenance and baselines; requires full affected-state discovery and a declared boundary for irreversible operations. |

**Recommend a read-only log first, then the third option for supported closed Change Sets.** Every log row is
read-only; Revert is a separate deliberate Edit operation with a reason and preview. Log all sets/events, including
unsupported ones, and explain why Revert is unavailable. No partial revert of a mixed set and no force option.

### Compensation rules and expected data/migration impact

1. A target must be closed and fixed. Add a deliberate close operation for manual sets, using the project
   lock, request replay, an attributed lifecycle Change Set/audit/receipt and sequence advancement; closing
   itself is not a reversible content edit. No reopening or further revisions under a closed set. Under D-100
   other Edit sessions may still hold the closed set as selected: their next write is refused without writing
   by the existing eligibility check, and the UI says the set was closed and asks for another set, keeping
   the draft. Tested explicitly.
2. Resolve the complete target footprint from immutable rows, not only `created_sequence` or truncated item
   history. For each entity edited repeatedly under that set, take its state before its first target edit and
   its state after its last target edit. If another set intervened on that entity, refuse as an interleaved
   conflict; never roll back the unrelated edit. Flatten compensation to one new revision per entity.
3. First eligibility: changes to existing active scope fields/associations, existing active estimates and
   phases, vocabulary renames, and F-007 moves whose full order footprint is known. A node-type change is
   eligible only when the entire final candidate still satisfies leaf/estimate rules. Creation, retirement,
   bootstrap/import with new entities, purge, baselines, model publication and permission/policy operations
   are initially unsupported. In particular, retirement cannot be reversed; compensating creation by retiring
   it would not itself be revertable. The broader request needs a separate lifecycle decision, not an implicit
   un-retire feature. Unsupported historical sets remain fully readable. Sets inserted closed are classified:
   transfer import/refresh (D-120 / ADR-062) and legacy workbook import (retired by D-167; historical sets only, ADR-063)
   create or retire entities and are unsupported initially; project hide/unhide sets
   (`project-visibility-service.ts`, ADR-049) are list organisation, logged but never revertable here.
4. Preview returns the target identity, full affected revision IDs and dependency footprint, observed project
   sequence, before/after values, impact/totals and a bound fingerprint. Commit uses `READ COMMITTED`, project
   row lock first, receipt replay, then validates that sequence/fingerprint, target closure and all submitted
   base IDs. Require current pointers to equal the target's last written revisions for affected entities;
   even a later edit back to equal text is a conflict. Check dependent parent/phase/vocabulary/estimate and
   sibling-order state as well. A stale preview or any later conflicting state returns **409 with no writes**.
   Unrelated later work may survive a fresh preview; do not reset the whole project to an earlier sequence.
5. Build and validate the complete candidate, including cycles, group/leaf/estimate constraints, active
   associations, phase allocations and retired-choice carry-over. Copy the exact preceding stored estimate
   artifact and its published model/lookup pins into a new revision; do not run it through the current-version
   authoring calculator. If the old artifact cannot be validated, block the whole revert. Re-check the restored
   inputs against today's write guards without recalculating, including the D-119 / ADR-061 blank-type/
   unknown-size guard (invariant 23); an artifact saved before a guard existed that fails it blocks the revert.
   Phase allocations and resource assignments keep ADR-045 §4: a compensating write pins the **current**
   revision of the same stable phase (`planning-service.ts` rejects stale pins) and records the historical pin
   in the footprint; a phase retired since is a 409. Exactly restoring old pins would need a separate ADR-045
   exception, not proposed. A candidate made
   invalid by later reference, allocation or name changes is also a 409 conflict, never a partial compensation.
6. Append one closed compensating Change Set, new revisions/owned rows and conditional pointers, an audit event
   and receipt, then advance the project exactly once. Store an immutable same-project relation to the target
   and full before/after footprint. Compensation is itself eligible for the same algorithm; reverting it adds
   another set, never removes the link. Refuse duplicate compensation against an already superseded chain
   position and reject no-op sets. Replay of a committed request precedes those checks.

Expected additive migration: immutable compensation relation/footprint with same-project composite keys,
uniqueness and query indexes; narrowly granted one-way close capability if adopted, plus exact-artifact append
validation/grants. These are proposed structures, not current tables. Older sets qualify only if their complete
footprint and reversibility can be proved from stored revisions; otherwise show a concrete unsupported reason.
Do not backfill invented inverse data or change old attribution, receipts, set membership or baseline seals.
Include new project-owned records in backup, restore inventory and the existing bounded purge.

### Proposed API/UI, tests and acceptance

Proposed read contracts: bounded keyset-paged global Change Set list with project/time/actor/reason filters,
per-set audit/revision detail and explicit sequence ranges. Use timestamp plus unique ID for global ordering;
project sequences are not a global clock. Keep an initial page horizon stable so new writes do not duplicate or
skip older rows. Do not expose receipt payloads as a public log. Global purge records remain a separate admin
record; they are not made reversible or copied into a project's Change Set log.

Proposed write contracts: close a manual set; revert preview; revert commit with target, bases, request ID,
observed sequence, fingerprint and reason. Route names are undecided. Keep View as default, preserve workspace
filters/selection, show the compensating chain and conflicts in plain text, and return to current data after 409.

Acceptance: pagination under concurrent writes; hidden-project labelling; no truncated inverse; repeated/interleaved
edits; scope/estimate/phase/vocabulary dependencies; unchanged historical baselines and old calculator artifacts;
compensate then compensate that compensation; current-guard refusal of an old blank-type/unknown-size artifact;
allocation re-pinning to the current phase revision (also after an unrelated phase edit and through
inverse-of-inverse); import/visibility sets shown as unsupported; later-edit/base/sequence conflicts; duplicate and changed-payload
retries; rollback after any failed validation; 503 lock timeout; no cross-project target/link. Test mixed unsupported
sets, creation/retirement refusal and no-op refusal explicitly. Once F-008 exists, test permission filtering before
counts/pagination and re-check permission at commit/replay. Run full isolated gate, migration/integrity tests and
both browser widths for implementation acceptance.

### Risks, effort and dependencies

**L — 12–20 engineering days** (log alone **S — 3–5**, included), assuming the bounded eligibility above,
same-project operations and stored artifact validation without formula changes; includes migrations, integration,
browser tests and review fixes. General reversible retirement/creation, broad field-wise merging and multi-project
transactions are excluded. The main risks are incomplete footprints, mutable target membership, exact estimate
copy compatibility and a misleading universal Undo promise.

Depends on owner agreement on eligibility and closing, and shared exact-artifact validation with F-005 where useful.
After the pilot and separate approval, the read-only log could ship under F-20. Compensation before F-008 needs an
explicit owner-approved trusted-LAN operating scope, a named local profile and explicit actor; a local name/admin
password is never presented as permission. Recommend waiting for F-008 for general multi-user revert.

<a id="f-007"></a>
## F-007 — Move dialog for reorder and re-parent

### Problem and verified current state

Users should choose a group and a before/after position without managing numeric ranks.

- `src/features/editing/scope-editor.tsx` already offers **Parent group** and numeric **Position**, excludes
  descendants from parent choices and disables changing the existing root's parent. It submits `scope.revise`.
- `src/application/editing-command-schemas.ts`, `editing-service.ts` and
  `src/app/api/projects/[projectId]/editing/route.ts` already expose revisioned parent/sort-order patches.
  `src/application/project-service.ts` has `moveScopeSubtree`, a wrapper around `reviseScopeItem`, with base-ID
  checks, full candidate hierarchy validation, new revision and carried-forward associations/resources.
- `src/db/schema/core.ts` / `drizzle/0001_m2a_core.sql` store integer non-negative `sort_order`, parent and outline
  code on revisions. There is no sibling-rank uniqueness constraint. `src/domain/workspace/project-view.ts` and
  `src/application/hierarchy-queries.ts` break equal-rank ties by stable ID. Numeric editing can therefore leave ties.
- `src/domain/hierarchy/validate-hierarchy.ts` rejects cycles, invalid roots, missing parents, work-package
  children and active descendants under retired parents. Dedicated before/after Move UI and an atomic
  sibling-renumber command are **not implemented**. Refresh has its own order planner in
  `src/domain/project-refresh/order.ts`; it is evidence to reuse carefully, not a Move API.

### Options and recommendation

| Option | Trade-off |
|---|---|
| Dialog writes only the moved item's existing numeric rank | Smallest UI change; cannot always express before/after with tied or adjacent integer ranks. |
| Integer sibling ordering, revised atomically for affected lists | Reuses storage and gives deterministic results; wide sibling lists may produce many revisions. |
| Fractional ranks or drag and drop first | Can reduce renumbering or improve pointer use, but introduces rank migration/compaction or a larger accessibility surface. Defer both. |

**Recommend the second option**, as a clearer frontend for existing placement plus a batch order command.
The dialog selects one existing active non-root scope item, target active group and either first/last or
before/after an active direct child. The anchor cannot be the moved item. Whole subtrees move by changing only
the moved root's parent; descendants keep stable identity, relative placement and estimates. No cross-project move,
phase move, node retyping or automatic outline-code renumbering is included. Display codes remain unchanged.

### Algorithm, API/UI and expected data/migration impact

Proposed `scope.move` contract on the existing editing route: request ID, Change Set, moved item/base revision,
target group/base revision, placement/anchor ID, observed project sequence and affected sibling base revisions.
The server, not the client, computes the final order. This action name is proposed; current schema has no such action.

After normal request/actor validation, use the shared project mutation protocol: lock project first, replay,
check observed sequence and all submitted bases, verify target/anchor membership and active lifecycle, and derive
source/target sibling lists in current `(sort_order, id)` order. Remove the moved root, insert at the requested
position, and assign contiguous integer ranks from zero to the **active** siblings of each affected list.
Retired siblings keep their stored rank and get no revision (`reviseScopeItem` refuses retired items). Revise only items whose parent or
rank changes, flattening the moved root's changes to one revision at the new sequence. No-op placement writes
nothing. Bound the maximum operation size explicitly after performance measurement; refuse an oversized move
with a clear message rather than split it across commits.

Validate the complete candidate before insertion; copy every unchanged association and resource pin. Estimate
revisions/calculations remain unchanged, while group rollups and paths are read from the new hierarchy. Conditional
pointer updates, audit summary of old/new parent and order footprint, one receipt and one sequence complete the
transaction. Base/sequence/anchor changes return 409 without writes; lock timeout is retryable. Baselines retain
their old exact placement and sort order. F-006 can compensate the move only with the full sibling footprint.

**Expected migration: none** for parent/order storage. A batch service is necessary: calling single-item revise
once per sibling would consume several sequences and leave a partial move. Any later index/grant need must be
measured and separately reviewed; no rank-type change is assumed. Keep the numeric editor and dialog on consistent
validation rules; removing old fields is an owner UI choice, not a prerequisite.

UI: keyboard-reachable Move action in Edit with a named profile and eligible selected Change Set. Searchable
target groups, explicit before/after text, current/new path and affected-count summary; confirmation uses the same
bound snapshot. Keep D-100 Edit intent and selected set after save; retain selection/filters, and explain when the
selected item falls outside the current filter. Cancel discards no unrelated draft. No colour-only indicators.

### Tests, risks, effort and dependencies

Acceptance: moves within/between groups, first/last/before/after, existing tied ranks, mixed active/retired
sibling lists, no-op, wide sibling lists,
moving a group with descendants and a work package with an estimate/resources; one revision per changed entity,
one sequence and receipt. Refuse root movement, self/descendant parent, retired/cross-project target, non-child
anchor, stale target/sibling/base/sequence, archived project and lost Change Set eligibility. Prove exact baseline
history, unchanged calculation outputs and atomic rollback under concurrency/timeout/retry. Browser at desktop
and 1280×720: keyboard focus, search, cancel, confirmation, 409 recovery and persistent Edit. Full isolated gate
and schema-integrity regression checks apply when implemented, despite no planned migration.

**M — 4–7 engineering days**, assuming one-item/subtree moves, existing dialog primitives, integer ranking and
bounded list sizes; includes pure planner, batch transaction, browser/integrity tests and review fixes. Excludes
drag and drop, multi-selection, cross-project copy/move (F-003), automatic code numbering and phase moves.
Risks: revision volume, misleading codes after a move, stale anchors and accidental selection loss. No dependency
on F-005/F-008 to operate in the existing F-20 boundary after pilot/owner approval; later F-008 must enforce edit
permission server-side. Coordinate the footprint with F-006 before that revert implementation ships.

<a id="f-008"></a>
## F-008 — Sign-in, roles and project editing policies

This section records the original proposal. Use [ADR-099](../adr/ADR-099-sign-in-and-project-access.md)
for the accepted sign-in and project-access decisions.

### Problem and verified current state

Protect full-instance backups and per-project operations with actual authenticated identity and server-side roles.
F-008 explicitly depends on backlog item 2, **Entra ID and project authorization**.

- `src/identity/identity-provider.ts` defines an abstraction and assurance names, including `ENTRA_VERIFIED`.
  `src/db/schema/core.ts` accepts that assurance but `identity_source` currently contains only `LOCAL`;
  `src/application/project-command-schemas.ts` accepts only `LOCAL_UNVERIFIED` actors. These are extension
  points, not an Entra implementation. No membership/role/policy tables or Entra session/callback routes exist.
- `src/application/local-attribution.ts` accepts user-supplied browser headers;
  `src/application/baseline-http.ts` stores a local actor. A changed local name gets a new browser key.
  Neither matching a name/email nor reusing a browser key can prove identity.
- `src/application/admin-session.ts` / `admin-http.ts` and `src/app/api/admin/session/route.ts` verify an
  install-time shared password, with in-memory bearer sessions and expiry/rate limits. This capability protects
  purge; it does not make a named user an administrator or protect the existing full-backup route.
- `src/features/scope/workspace-screen.tsx` and `src/features/editing/editing-workbench.tsx` implement
  editing UI; `docs/07_UI_UX_SPEC.md` records D-100 persistence. D-090's per-project Allow multi-edit and per-user
  switch were **superseded**, not shipped. Do not call persistent Edit a batch/multi-item mutation.

### Options and recommendation

| Option | Trade-off |
|---|---|
| Treat profile names or the shared admin password as roles | Little effort but spoofable attribution and no project membership. Cannot satisfy ADR-004 or F-008. |
| Entra sign-in with server sessions and local project grants | Matches ADR-004 and backlog item 2; requires tenant/operator setup, permission coverage and recovery planning. |
| Local password accounts or a second identity provider | Could suit other hosts, but adds credentials/recovery and changes the agreed identity direction. Separate owner decision; not assumed here. |

**Recommend Entra sign-in plus a small server-side capability model and per-project grants**, delivered as one
complete authorization boundary. Separate system administration from project access. Avoid shipping a protected
button while another API, export, global log or legacy header still exposes the same data.

### Proposed permissions and policy semantics

This is a proposed initial matrix, not the larger future role catalogue already listed in operations:

| Capability | System administrator | Project editor member | Project viewer member | No project grant |
|---|---|---|---|---|
| Full-instance backup | Yes | No | No | No |
| Project read, history, export and project backup | Only with project grant, or explicit owner-approved admin override | Yes, assigned projects | Yes, assigned projects | No |
| Project content edit / move / eligible revert | Same explicit project access rule | Yes, subject to policy | No | No |
| Grant/revoke access; set per-project editing policy | Yes | No | No | No |
| Restore into a new project | Admin initially; assign destination grants explicitly | Later explicit create/restore capability only | No | No |
| Hidden-project purge | Admin plus existing password/backup/purge safeguards, pending owner decision | No | No | No |

An administrator necessarily sees every project's data in a full dump; disclose this even if ordinary browsing
needs an explicit project grant. Hiding remains list organisation, never permission. Global log results, counts,
filters and details are restricted to accessible projects before pagination. Purge logs remain admin-only.

Preserve View default and current D-100 persistent Edit as the initial policy. If the owner wants a restricted
per-project policy, propose **persistent Edit allowed** versus **return to View after a save**, administered
through an attributed project mutation. This newly constrains UI session intent; it is not a revival of the
unimplemented D-090 switches, nor a server permission to batch edits. Server edit permission is independent of
that preference. A true multi-item edit capability needs its own separately accepted workflow/design.

### Identity, API/UI and expected data/migration impact

Proposed Entra flow: server-mediated OIDC authorisation-code flow with PKCE/state/nonce, strict issuer/tenant,
audience and token validation, maintained library and protected server session cookies. Tenant app registration,
secret/certificate custody, HTTPS callback and first-admin bootstrap need owner agreement; no registration or
external connection is created by this draft. Stable principal identity comes from verified tenant/object IDs,
not email, display name or browser headers. Choose and verify current protocol/library details at implementation.

Require authentication for protected reads as well as writes. Enforce capabilities in application services and
HTTP routes, including import/refresh previews, exports/reports, baselines, global log, download artifacts and
admin paths; CLI/operations credentials need a documented, separately authorised operator boundary. Keep existing
Host/same-origin/content checks and CSRF protection; Entra does not replace them. Authorise before revealing
receipt results and recheck current membership/policy under the project write lock before mutation/replay.
Use a documented lock order for global grants, project grants and project mutations to avoid revocation races.
Project-grant/policy changes lock the project first; do not perform external identity calls while holding it.

Every material write still requires an explicit valid actor. In authenticated mode the server derives and binds
it to the verified session; reject spoofed local-header identities rather than accepting client assurance.
Historical local users/revisions remain `LOCAL_UNVERIFIED`, unlinked by name/email. New verified writes may use
`ENTRA_VERIFIED` only after session verification. This is a future, explicit amendment to the local-only actor
contract, not permission to relabel history. No visible assurance labels or claims that old local profiles were
authenticated. Any optional legacy local mode must be a separate, visibly unprotected deployment configuration;
recommend no local-write fallback in an authenticated instance.

Expected additive migrations: verified principal mapping/identity-source support, system administrator grants,
composite project membership keys, immutable permission-change evidence, versioned project policy with current
pointer and optional session storage if the chosen library needs it. Proposed structures are not existing tables.
Project membership/policy mutations use the Change Set/sequence/replay protocol and base-policy or membership
revision 409s; system-wide admin-grant changes need a separately serialised, attributed global audit transaction,
not a fake project. Preserve immutable old users and actor foreign keys; do not mutate users to rename history.
Baseline content and calculations do not acquire policy/permission membership. F-005 archives carry historical
attribution but not live role grants/sessions. Restore must initialise destination access deliberately.

Proposed UI: sign-in/out and session-expiry states; project lists contain only authorised projects; editing
controls reflect permission and retain View/Edit accident protection; admin pages manage grants/policy and label
full-backup privacy. New API names and role schema await accepted design. Reject unauthenticated requests with
401 and denied operations with 403 or a uniform non-disclosing 404 for inaccessible project IDs. On sign-out,
clear project query caches/download access and drafts deliberately; never silently save under another identity.
Do not repurpose the ADR-053 shared-password session as an Entra session or an authorization bypass.

Cutover and rollback: authentication becomes active in one recorded deploy that enforces every protected path at
once, with probes that unauthenticated and unprivileged requests are refused. The previous runtime serves
unauthenticated reads and full downloads (`backup-download-http.ts`), so the ADR-043 immediate rollback to the
previous image/`.env` must not return to it once the audience has access. The rollback target is the last
authorization-enforcing image or, on a failed first cutover, an access shutdown at the proxy until a fixed image
ships. This needs an owner-approved amendment of the ADR-043 rollback rule and a rehearsal before cutover.

### Tests, risks, effort and dependencies

Acceptance: verified tenant/issuer/audience/nonce/state/expiry; session fixation, logout and CSRF checks;
no header spoofing or local fallback; role matrix through direct HTTP and services, not just hidden buttons.
Test every project read/write/export/report/import/log/backup/replay path, global-list counts, hidden projects,
revocation during preview/commit/capture, policy conflicts, missing grants, admin bootstrap/recovery and purge
separation, cutover probes and the rehearsed rollback/access shutdown. A project user's backup contains only
permitted project data; existing full-download paths reject
them. Old actor assurance and baseline/calculation rows remain byte-for-byte unchanged. Test migrations/grants
against clean and representative restored databases, full isolated gate and both browser widths. A configured
non-production Entra tenant rehearsal is necessary; mocks alone do not prove sign-in or deployment readiness.

**L — 15–25 engineering days**, assuming one approved Entra tenant/app registration, working HTTPS callbacks,
a maintained supported library and the small role matrix; includes identity integration, permission audit,
migrations, tests and review fixes. Excludes tenant procurement, external/customer exposure, delegated project
administrators, complex groups/approval workflows and multi-provider/self-hosted account support. Calendar time
depends on owner/tenant availability. Main risks: missing an existing read path, fallback bypass, lock/revocation
races, administrator lockout and leaking project names or archived user data.

Depends on accepted scope for Entra and project authorization, owner-approved external service configuration,
role/policy semantics and an operator recovery plan. F-005 project-user recovery and enforceable admin-only full
backup wait for this boundary. F-006/F-007 must consume its shared server-side capability checks when enabled.

## Cross-feature dependencies, order and owner decisions

### Dependency graph and suggested order after the pilot

```text
Pilot feedback + explicit feature acceptance/scheduling (D-096 still applies)
  +--> F-007 Move planner/dialog ---------------------> F-006 move compensation footprint
  +--> F-006 read-only log --> closed-set/footprint proof --> bounded compensation
  +--> F-005 archive/reconstruction feasibility --> project backup + owner-operated recovery
  +--> Entra/project authorization (backlog item 2) --> F-008 roles/policies
                                                        +--> enforceable backup privacy (F-005)
                                                        +--> general multi-user revert (F-006)
                                                        +--> authorised Move (F-007)
```

This is a suggested sequence, not a schedule. Start with pilot feedback and acceptance of these proposals.
Then deliver F-007 and the F-006 read-only log as small, independent slices, agreeing the shared footprint first.
Run the F-005 reconstruction feasibility work before promising recovery scope/dates. Prioritise the Entra/F-008
boundary before general self-service recovery and multi-user compensation; complete the bounded F-006 inverse
and F-005 publication flows with that boundary. Exact-artifact validation and archive inventories can be shared;
neither feature requires event sourcing or makes F-003/F-004 part of this task.

| Potential delivery after separate owner approval | Before F-008 under F-20? | Limit |
|---|---|---|
| Read-only global log | Could ship | All reachable clients still see all projects, including hidden ones; no privacy claim. |
| Move dialog | Could ship | Existing named-profile/explicit-actor, Change Set and concurrency rules; no authorization claim. |
| Single-project archive capture | Could ship | Data-minimising artifact only; existing full backup remains reachable, so no enforced project privacy. |
| New-project restore | Owner-operated only initially | Explicit case-specific live-data/restore approval remains; trusted artifacts and isolated full-dump extraction. |
| Bounded compensating revert | Technically possible, recommend waiting | Requires explicit owner scope/risk acceptance and actor/Edit safeguards if brought forward. |
| Admin-only full backup, project-user restore/backup permissions, admin-only policies | Must wait | Depend on Entra and complete project authorization; password/profile/UI switches are insufficient. |

No draft changes D-093 restore approval, D-096 freeze, off-device storage approval, pilot launch or release gates.
Future implementation needs its own approved scope, independent review, applicable quality/recovery evidence and
handoff.

### Assumptions and decisions needed from the owner

1. **F-005 recovery fidelity:** accept full-history archives and sequence-by-sequence new-project reconstruction
   as the target, subject to a feasibility proof, or choose a smaller current-state copy explicitly labelled as
   such? Recommendation: preserve history; keep Export/Import separate. Confirm archive compatibility window,
   maximum tested history size and actor-data retention. Accept refusing archives with `LEGACY_PINNED`
   baselines until a recovery-only ADR-045 exception is designed.
   **Comparison (departure from the approved F-005 wording):** accept inspection-only for the first slice and
   the map-based comparison as the next slice (+M), or require comparison in the first slice?
2. **F-005 access/approval:** keep restore owner-operated/case-approved until F-008 and later decide who may
   create destination projects? Recommendation: yes; initialise grants afresh, preserve the originals.
3. **F-006 eligibility:** accept an initial reversible-edit subset, no partial/force revert, explicit closure
   and visible refusal of terminal lifecycle/import/bootstrap/purge operations? Recommendation: yes; do not
   amend terminal retirement merely to make a universal Undo claim. Confirm closure UI and conflict strictness.
4. **F-007 scope:** retain existing outline codes, single subtree selection and atomic integer sibling
   renumbering? Recommendation: yes; defer drag and drop, phase moves and automatic renumbering.
5. **F-008 identity/roles:** approve tenant/bootstrap/custody arrangements, initial admin/editor/viewer matrix,
   full-dump administrator disclosure, default project access and whether any local deployment mode remains?
   Recommendation: no local fallback in authenticated mode; system admins need explicit browsing grants unless
   the owner accepts an override. Decide eventual purge password/break-glass treatment separately. Approve
   amending the ADR-043 rollback rule for authenticated deployments (no rollback to an unprotected runtime).
6. **F-008 editing policy:** retain D-100 as the default and add an admin policy only if pilot evidence supports
   it? Recommendation: yes; distinguish persistent Edit from future multi-item editing, which is not designed here.
7. **Order and estimates:** select independently useful slices only after the pilot, name an implementation
   priority and accept the estimate assumptions. No engineering-day range here reserves calendar time or expands V0.

Related decisions: [ADR-065](../adr/ADR-065-restore-into-new-project-and-single-project-backup.md),
[ADR-066](../adr/ADR-066-change-log-and-compensating-revert.md), and
[ADR-067](../adr/ADR-067-move-dialog-reorder-and-reparent.md) remain proposed.
[ADR-068](../adr/ADR-068-sign-in-and-roles.md) was accepted with amendments in
[ADR-099](../adr/ADR-099-sign-in-and-project-access.md).
