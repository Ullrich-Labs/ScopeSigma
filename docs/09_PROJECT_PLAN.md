# 09 — V0 Implementation Project Plan

## D-089 phase context (ADR-045, M7 maintenance)

M7 maintenance changes working phase resolution, preserving immutable history. Complete
resolution/domain, additive persistence/capture, working reads/writes, then integrated
UI/docs proof under [ADR-045](adr/ADR-045-phase-allocations-follow-current-phase-revision.md).
The quality gate includes migration/upgrade/restore evidence, stale-pin decomposition,
association-scoped 409s and both-width browser workflows. F-19 records actual import,
phase-edit and post-edit seal COMMIT times under normal and forced-custom/stale plans,
plus 3,000-item workspace/Scope/planning reads and query counts. The standing COMMIT
bound remains 15 seconds. No scheduling or phase retirement is added.
Earlier pinned working-bucket semantics below are superseded by ADR-045.

## Current continuation checkpoint — 2026-10-13

Paperclip dispatch is retired under D-070 / ADR-037. Start from
[DEVELOPMENT_HANDOFF.md](DEVELOPMENT_HANDOFF.md) for current branches, verification
and open work. The [portable planning snapshot](planning/backlog-2026-10-13.json)
preserves 65 task references, including 46 backlog cards (some are group cards or
deferred scope). Its historical statuses do not establish merge, deployment or
owner acceptance. Existing milestone gates below remain applicable.

## Delivery principle

Build the intended engineering workspace and trustworthy baseline comparison. The
censored workbook is context under ADR-024; original-source validation is a separate
pending comparison. Each milestone retains its user/workflow gate.

## Milestone overview

| Milestone | Outcome | Relative size | Hard gate |
|---|---|---:|---|
| M0 | Technical scaffold | Small | Clean install, database connection, shell, tests/build work |
| M1 | Legacy evidence and approved mapping | Medium–Large | User approves mapping and open decisions |
| M2A | Core project, hierarchy, revisions, Change Sets, transaction protocol | Large | Historical reconstruction and concurrency integrity pass |
| M2B | Estimates, components, phases, allocations, baselines schema | Large | Schema matches approved mapping; clean migrations pass |
| M3 | Reproducible calculators and calculation evidence (importer retired D-167) | Large | Accepted by user on 2026-09-30; original-source comparison remains pending |
| M4A | Read-only Daily Scope UI | Medium | User validates usability on real project |
| M4B | Calculation Review UI | Medium | Real cross-item calculation review is practical |
| M5 | Baselines and Delta Analysis | Large | Two real baselines reconcile exactly and explain drivers |
| M6 | Single-item editing, manual phases, conflict handling | Medium–Large | No silent overwrite; revisions/allocations remain coherent |
| M7 | Hardening, backup/restore, release proof | Medium | Complete V0 acceptance matrix passes |

Relative size is planning guidance, not a time commitment.

## M0 — Bootstrap

### Deliverables

- Next.js/TypeScript application;
- package manager and lockfile;
- lint/typecheck/unit/e2e/build scripts;
- Docker Compose runtime containing the application, migrations, and PostgreSQL;
- Drizzle configuration and first smoke migration;
- test database support;
- app shell with ScopeΣ branding;
- identity-provider interface with local unverified implementation;
- CI-ready commands;
- no business schema beyond what the prompt authorizes.

### Gate

- app launches through the same Docker Compose project on supported hosts (M0 target: Windows and macOS; release platform since D-079: the Dell Linux host);
- PostgreSQL connection and migration work;
- quality commands pass;
- browser smoke test passes at desktop and compact-laptop width.

## M1 — Legacy Excel analysis

**Status:** Approved on 2026-08-27.

### Inputs

The real current workbook, approved legacy lookup tables, phase data, expected totals, screenshots, and relevant formulas/Power Query/macros. An earlier issued workbook is optional and is not an M1 gate.

### Deliverables

The mapping documents listed in `docs/08` plus completed fixture templates.

### Gate

The user explicitly approves:

- formula interpretation;
- model/version count;
- lookup versions;
- component keys;
- numeric scales/rounding;
- work-package and hierarchy mapping;
- phase allocation basis;
- commercial formula;
- project-total definition;
- known exceptions/overrides;
- independent FTE assignment-unit semantics and their phase time basis;
- parity cases.

No M2B or M3 without this approval.

## M2A — Core identity, hierarchy, and history

**Status:** Accepted on 2026-08-28 after the clean migration and complete quality gate passed.

### Deliverables

- projects and local users;
- Change Sets and audit events;
- project sequence and write protocol;
- stable scope items and immutable revisions;
- group/work-package invariants;
- tags and project dimensions;
- retirement/subtree service;
- coherent as-of queries;
- optimistic base-revision detection;
- idempotent mutation receipt;
- migrations and repository/service tests.

### Gate

- reconstruct two seeded historical trees at exact sequences;
- cycle, cross-project reference, active-under-retired, and non-leaf work-package constraints reject invalid data;
- title-only revision carries tags/dimensions forward;
- two stale saves produce one success and one 409;
- one revision per entity/sequence is enforced;
- all schema/migration tests pass.

## M2B — Estimation, phases, allocations, and baselines schema

**Status:** Accepted by the user on 2026-08-28 after the clean migration and complete
Docker quality gate passed.

### Precondition

M1 mapping is approved.

### Deliverables

- published calculation-model and lookup-version schema;
- stable estimates and immutable revisions;
- normalized components with approved keys;
- exact numeric types/scales from M1;
- phase and phase-revision schema;
- phase-allocation schema and constraints;
- controlled resource types and revision-owned, phase-scoped FTE assignments after
  D-044 approval;
- FTE aggregation by resource type and pinned phase;
- whole-project baselines and membership tables;
- project-isolation composite FKs;
- baseline transaction service without UI.

### Gate

- clean database migration works;
- published model/lookup content cannot be modified;
- one active estimate per work package enforced;
- group estimates rejected;
- allocation uniqueness, project isolation, phase-revision identity, and over-allocation checks pass;
- baseline membership exactly equals project state at its snapshot sequence;
- a baseline cannot be torn under concurrent mutation tests.

## M3 — Legacy calculators, importer, and parity

**Status:** Accepted by the user on 2026-09-30 after the corrective verification pass.
Verification is recorded in reports/m3/verification-run.json and acceptance in
reports/m3/user-acceptance.json. ADR-024 makes the censored workbook contextual.
Optional source-import placement review and original-source validation remain
separate from product advancement.
Historical source validation and its row counts, totals and placement evidence are
kept privately. The public regression suite uses invented inputs and does not claim
independent workbook parity.

Workbook import was retired on 2026-11-13 by [ADR-089 (D-167)](adr/ADR-089-retire-legacy-workbook-import.md). Legacy PSP calculations and stored provenance remain supported; future MCP-based imports are tracked separately in #152.

The original M3 gate below is historical. Current maintenance verifies calculator reproducibility, synthetic service seeding and historical provenance reads.

### Deliverables

- pure calculator implementation(s);
- lookup seeds/versions;
- workbook adapter retired by D-167;
- historical source evidence retained without an executable workbook path;
- invented domain fixture seeded through application services;
- golden calculator tests;
- parity reports for calculator, work-package, phase, hierarchy, and project levels;
- deterministic trace rendering data;
- approved manual-override behavior where required.

### Gate — primary V0 go/no-go

- accepted rows match exact component outputs;
- work-package totals match;
- phase allocations match;
- hierarchy totals match;
- project total matches;
- the synthetic service fixture creates one coherent baseline;
- a later ScopeΣ change can create a second coherent baseline for delta proof;
- every discrepancy is resolved/classified and approved.

M3 approval authorizes M4A. The matrix above remains evidence for the maintained
legacy profile, not a requirement to reproduce contextual-source defects in the final
product. Original-source validation remains pending until the reference is supplied.

## M4A — Read-only Scope UI

**Status:** Accepted by the user on 2026-10-01 after all eight guided usability steps
passed on the labelled synthetic examples. Acceptance and the passing quality manifest
are recorded under `reports/m4a/`. Original-source validation remains pending. M4B is authorized.

### Deliverables

- project selector;
- Scope/Daily View hierarchy grid;
- virtualization and fixed code/title columns;
- search and core filters;
- direct/rollup indicators;
- read-only item drawer with Overview, Calculation, Phases, Tags/Dimensions, and History;
- coherent sequence-based data load.
- machine/MVP markers and controlled resource/phase demand filters, including missing
  or unassigned values.

### Gate

User verifies that a real project is clearer than the Excel daily view and that essential fields are visible without excessive scrolling.

## M4B — Calculation Review

**Status:** Accepted by the user on 2026-10-02 after all guided tests passed on the
labelled synthetic examples. The full quality run passed 75 unit/integration tests and
15 browser tests, including desktop/laptop context preservation and CSV export.
Acceptance is recorded in `reports/m4b/user-acceptance.json`. M5 is authorized.
Original-source validation remains separate and pending.

### Deliverables

- calculator-profile filter;
- Inputs/Components/Results/All modes;
- profile-specific columns;
- read-only calculated values;
- drill-down to item trace;
- context preservation when switching views.

### Gate

User can review and double-check many software work packages without opening each row or hiding/showing Excel columns.

## M5 — Baselines and Delta Analysis

**Status:** The user reported all 15 guided synthetic workflow tests passed on
2026-10-03 and requested the next steps. This user acceptance is recorded in
`reports/m5/user-acceptance.json`. All eight quality commands passed in the latest
2026-10-03 technical run, including 98 unit/integration tests, 20 browser tests, and
clean migrations/schema checks. The preserved command manifest is
`reports/m5/acceptance-verification-2026-10-03.json`; recording acceptance did not
rerun those commands. No new migration is needed.
The labelled DEMO-M5 example is available locally: expected effort 321.5 → 419 h
(+97.5), quoted effort 340.53125 → 455 h (+114.46875). Follow
`docs/archive/M5_USER_TEST_GUIDE.md`. The reviewed source-derived A/B demonstration is now
complete using the explicitly approved censored-workbook package and B01–B08
rehearsal changes in M5-SOURCE-REVIEW. All five metrics and every contribution summary
reconcile; desktop/laptop checks passed. Expected effort, buffer and quoted effort
change as reviewed. See
the private source evidence (not distributed) and
private source-review evidence (not distributed). Original-source validation is separately pending.
The user subsequently
authorized M6 and completion of the real-project evidence path under ADR-026.
Earlier verification evidence is under
`reports/private/delivery-evidence/2026-10-03-historical-reference-copy/m5/run3/`.

### Deliverables

- baseline preflight and creation UI;
- baseline list and totals;
- A/B comparison;
- add/remove/move/rename/renumber classification;
- component and phase changes;
- hierarchy rollups;
- driver grouping;
- exact reconciliation;
- human-readable Baseline/Delta Report.

### Gate

Using two coherent real-project baselines, ScopeΣ explains the net feature/work-package change at the customer-visible level and every summary drills to exact contributions. A second historical Excel issue is not required.

## M6 — Editing, manual phases, concurrency

**Status:** Authorized by the user on 2026-10-03 and implemented under ADR-026.
The initial read-only readiness review is recorded in
`reports/m6/readiness-2026-10-03.md`. It identifies the service/API/UI work and
acceptance checks. Editing adds no tables or calculator version change. A forward
integrity-performance migration, 0007 under ADR-027, bounds the existing baseline
ownership seal after the 3,000-item regression exposed repeated membership scans.
Current technical results are recorded in `reports/m6/verification-run.json` and
`reports/m6/implementation-verification-2026-10-03.md`. The user subsequently
delegated all fourteen guide steps to automated verification and authorized
continuation under ADR-028. Both desktop and laptop walkthroughs passed; see
`reports/m6/delegated-verification-2026-10-03.json`. Personal human test results
remain unreported. The live DEMO-EDIT project was preserved. The approved M5 source
demonstration is complete; original non-censored evidence remains separate.

### Deliverables

- View/Edit mode;
- Change Set selection/creation;
- single scope-item/estimate edit;
- explicit override workflow where approved;
- manual phase create/edit;
- manual component phase allocation;
- carry-forward behavior;
- 409 comparison/reload/reapply UI;
- no bulk editing.

### Gate

- every edit creates immutable revisions;
- current pointers/lifecycle mirrors stay consistent;
- unrelated values/associations do not disappear;
- concurrent stale edit never overwrites current data;
- phase changes never alter existing estimate revisions silently.

## M7 — Hardening and release proof

**Status:** Local technical verification passed on 2026-10-03; final release remains
open. M7 was authorized after delegated M6 guide verification passed (D-060 / ADR-028).
Scope is local recovery, validation/accessibility, measured performance, the built
pilot runtime and evidence-linked operating guidance. D-066 / ADR-033 subsequently
authorizes a browser backup button within this scope. No future product features or
calculator versions are authorized.

The final quality manifest records all eight
required commands passing, including 131 unit/integration tests and 29 browser tests.
The separate-instance restore proof
matches all 36 tables, seven baselines and 25 comparison reports. The final
performance measurements passed, and the
preservation check confirms that live rows,
baseline snapshots and comparison reports remained unchanged.

The M7 release matrix retains the open requirements:
delivery of the updated candidate and final release approval. The requested browser
backup workflow has passed new local checks
and is active at the existing application address.
The user is the backup owner and explicitly deferred independent storage under
D-065 / ADR-032; that requirement remains unsatisfied and visible in release scope.
D-063 / [ADR-031](adr/ADR-031-windows-only-initial-internal-release.md)
recorded the user's Windows-only initial internal release scope; D-079 /
[ADR-039](adr/ADR-039-dell-linux-release-and-production-runtime.md) replaced it on
2026-10-17 with the Dell Linux host. Actual Windows and macOS host verification is
required before claiming support there. Candidate `e539b3a`, including generated
migrations, is committed; `reports/m7/git-delivery-2026-10-03.json` binds its code to
the verified image and preserves the historical test metadata. The subsequent
browser backup changes passed new applicable checks at `a9d663c` with
`sourceDirty=true`; the subsequent Git handoff
binds the tested source to its delivered candidate. Owner release approval remains open. Original
non-censored reference validation remains separately pending under ADR-024.
Automation establishes neither subjective user acceptance nor final V0 completion.

**Current platform scope (2026-11-15, outside this historical record):** D-171 /
[ADR-092](adr/ADR-092-local-deploy-on-any-docker-host.md) permits local deploy on any
Docker host through `scripts/deploy.sh` or `scripts/deploy.ps1`. Windows Docker Desktop is
supported for local use and testing but remains **NOT VERIFIED** until the owner's Windows
test passes. Linux x86_64 remains the verified production and release-bundle platform; no
macOS support is claimed.

The release approval package
now gathers the remaining decisions. [Backup Policy A](operations/M7_BACKUP_POLICY.md) is
approved under D-064; the user is the responsible owner, and off-device storage/proof
are explicitly deferred under D-065. D-066 / ADR-033 authorizes a fresh browser backup button.
The [bounded internal pilot plan](operations/INTERNAL_PILOT_PLAN.md) remains a draft awaiting
owner choices and evidence. No unattended schedule, pilot launch or final release approval
follows from preparing these documents or approving the initial platform scope.

### Deliverables

- full validation audit;
- backup and restore scripts;
- restore test into a clean database;
- Baseline Report export;
- performance measurement on real and synthetic projects;
- error handling and empty states;
- accessibility review;
- documentation and runbook;
- sanitized demo dataset if permitted.

### Gate

All acceptance criteria in `docs/10` pass, with the remaining release decisions and
external evidence explicitly resolved in M7 release acceptance.
The local technical PASS alone does not close this gate.

## V0.5 / V1 backlog

After V0 acceptance, prioritize from measured pain:

1. guided Microsoft Project TSV/CSV phase import;
2. Entra ID and project authorization;
3. bulk edit and richer conflict resolution;
4. reusable project/calculator templates;
5. high-level control and allocation-envelope estimates;
6. guided Change Impact Assistant;
7. SharePoint document integration;
8. actual-hours import and calibration (manual recording of one actual-effort total per work
   package shipped with D-168 / #155);
9. commercial output generation;
10. reusable phase-effort distribution rules with updates to linked items (F-001 below);
11. simpler UI views for different audiences and detail needs (F-002 below);
12. copy a group/work package subtree to another project (F-003, ADR-101);
13. template projects and a library of their top-level groups (F-004, ADR-101);
14. restore from a backup as a new project, and single-project backup (F-005);
15. global change log with revert of a Change Set (F-006);
16. reorder and re-parent items with a Move dialog (F-007);
17. sign-in and project roles, including admin-only full backup (F-008, ADR-099);
18. limited AI-agent API / MCP access in the next project phase after V0 (F-009);
19. calculator version catalogue (F-010, D-143; read-only first step in V0 by D-145);
20. project-wide commercial settings with visible per-item overrides (F-011, D-143).
21. open-source follow-ups, deferred from the 2026-11-12 readiness plan (#63): GitHub Actions CI (the inert
    `.gitlab-ci.yml` was removed by #64; needs an approval for any paid minutes); renaming internal identifiers (Compose project,
    volumes, database, `SCOPESIGMA_*` variables, release image names, `X-ScopeSigma-*` headers, browser storage keys,
    the frozen export value `source.application: "ScopeSigma"`) after the visible rebrand to ScopeΣ (D-162), with a
    migration path for running installations and existing files; moving the Compose files into a `deploy/` folder; scheduled automatic backups built into the
    release; an in-app update notice; a documentation site; signed release bundles.

    **Amended by D-172 (2026-11-16):** #255 closes the internal-identifier rename part
    with ScopeSigma v0.4.0 and a one-time installation cutover; compatibility with old
    exports/backups and browser settings is deliberately dropped. Other follow-ups remain.

No future feature should be scheduled merely because it appeared in the original concept brief.

Optional and mutually exclusive features (integrations, sign-in methods, instance-specific analyses) are designed as
per-instance modules or slot options under D-149 / [ADR-083](adr/ADR-083-one-build-switchable-modules-and-slots.md).

### F-001 — Reusable phase-effort distribution rules

**Status:** Requested by the user on 2026-10-03; recorded for V0.5 / V1 planning.
Not scheduled or authorized for implementation. M5 acceptance and the manual
single-item scope of M6 remain unchanged. See D-056 in the decision register.

**Purpose:** Define an effort-distribution rule once, select it when creating or
editing a work package, and reuse it without manually entering the same allocation
for every item. Items retain a link to the rule rather than only copying its values.

**Planned behavior:**

- Maintain named rule sets describing how an item's total effort is distributed
  among phases. Percentage splits are one example; supported formula types and
  inputs will be agreed during feature design.
- Allow different teams/projects to use different rules and phase names. A reusable
  rule maps explicitly to each project's own phase identities; a phase name is a
  label, not an identity or an automatic cross-project match.
- Offer rule selection in both item creation and editing. Show the selected rule,
  version, and resulting phase hours. Recalculate a linked item's allocations when
  its total effort changes, using the applicable rule.
- Let a user change a shared rule centrally and apply that new version to **all
  existing active items still linked to that rule**, including across projects that
  use it, without editing items individually. Show affected projects/items and
  before/after allocations before applying the change. Unlinked items and items
  using a different rule retain their allocations.
- Record the rule update and its application through Change Sets and new immutable
  revisions. Retain the exact rule version, mapped phase revisions, inputs, resolved
  hours, and rounding used. Existing revisions, baseline memberships, and historical
  reports retain their original values; new working-state revisions reflect the
  updated distribution.
- Validate mappings, full allocation totals, rounding, and concurrent edits. A
  blocked or incomplete application must identify affected items and must never be
  reported as a completed global update. Preserve coherent project snapshots.

**Future acceptance example:** Create a rule allocating 20% to Design, 50% to
Implementation, and 30% to Verification. Apply it to two items of 100 h and 200 h:
their allocations are 20/50/30 h and 40/100/60 h. Change the shared rule to 30/40/30%:
both linked items update to 30/40/30 h and 60/80/60 h in one user workflow, while their
total effort and a baseline captured before the change remain unchanged. Repeat
with a second project's explicitly mapped phase names, and confirm a different
rule and manually allocated items are unaffected. Changing an item's total must
also update its distribution without re-entering the rule.

**Design before implementation:** Agree rule ownership/sharing, supported formulas
and the effort metric being allocated, component-level resolution, how manual
adjustments detach or otherwise affect the link, and cross-project application and
retry behavior. Phase-effort shares are separate from independent resource/FTE
assignments; this feature does not redistribute resource demand or change estimate
calculator formulas. Any future expansion of accepted scope requires a separate
decision and ADR; adding this backlog item does not change D-021 through D-023,
ADR-005, or the frozen V0 boundary.

### F-002 — Simpler UI views for different audiences

**Status:** Requested by the user on 2026-10-03; recorded for V0.5 / V1 planning.
Not scheduled or authorized for implementation. M5 acceptance and the current V0
milestones remain unchanged. See D-057 in the decision register.

**Purpose:** Reduce the technical detail that PMs, management, and everyday users
must navigate to understand scope, estimates, and changes. Keep engineering and
audit detail available to people who need it.

**Planned behavior:**

- Provide task-focused views or detail presets for everyday work, project review,
  management overview, and technical investigation. These are provisional audience
  descriptions; validate the final names and grouping with users.
- Use plain language, fewer default columns, and relevant actions for each view.
  Prioritize what is in scope, total effort, what changed, why it changed, and
  anything requiring attention. Explain unfamiliar terms where they are needed.
- Put internal identifiers, exact revision memberships, pinned model/lookup
  versions, raw inputs, and calculation traces behind clearly labelled detail
  controls in simpler views. Make the path from a summary to its supporting
  evidence easy to find; technical views retain full inspection capability.
- Keep material warnings, incomplete/partial totals, overrides, reconciliation
  failures, and source/attribution limitations visible in understandable language.
  Simpler views must preserve the distinction between effort metrics and resource
  demand, and must not imply that synthetic data or local attribution is verified.
- Let users switch detail levels and remember their preference. Preserve the
  selected project, item, baseline pair, metric, and relevant filters when switching.
  All views use the same underlying values, calculation rules, and historical data.
- Treat the choice of view as a presentation preference. It neither grants nor
  removes access permissions and must not be presented as an authorization role.

**Future acceptance checks:** Use one project and baseline comparison in every
view. A PM or management reviewer can find the total, explain a major change, and
recognize incomplete or invalid results without interpreting technical IDs or raw
trace data. An everyday user can complete the agreed routine item task with clear
labels and relevant controls. An engineer can open the exact supporting evidence
from the same summary. Switching views preserves context and yields identical
totals; essential warnings remain visible. Validate these tasks with representative
users at desktop and compact-laptop sizes.

**Design before implementation:** Review the Scope, Estimates and Baselines tabs,
item details, and editing forms to decide which information is essential, optional,
or technical for each task. Agree default views, terminology,
preference storage, and whether team/project defaults are useful. Record proposed
changes to the accepted UI specification before implementation; this backlog entry
does not alter the existing V0 interface or authorize new reporting or permission
systems.

### F-003 to F-008 — Operator review requests (2026-10-30)

**Status:** The owner approved these requests as future scope on 2026-10-30. On 2026-11-24 the owner
accepted F-003 (copy only) and F-004 as D-192 /
[ADR-101](adr/ADR-101-copy-between-projects-and-template-projects.md), and accepted
[ADR-068](adr/ADR-068-sign-in-and-roles.md) for F-008 with amendments in D-190 /
[ADR-099](adr/ADR-099-sign-in-and-project-access.md).

F-005 to F-007 remain proposed and unscheduled. See the
[post-pilot design drafts](planning/POST_PILOT_DESIGN_DRAFTS.md) and
[ADR-065](adr/ADR-065-restore-into-new-project-and-single-project-backup.md),
[ADR-066](adr/ADR-066-change-log-and-compensating-revert.md) and
[ADR-067](adr/ADR-067-move-dialog-reorder-and-reparent.md).

- **F-003 Copy a subtree to another project.** Copy creates new stable entities and
  revisions in the target project in one Change Set, with source provenance and no
  cross-project references. Estimates retain their calculator version. A preview
  shows phase and resource type mappings before the copy is committed.
- **F-004 Template projects.** An Owner can flag a project as a template. Every
  signed-in user can read templates, create a new project from one (including
  its phases), or insert a group into a project they can edit. The template
  library lists top-level groups from all template projects. Copies use the
  template project's current state.
- **F-005 Restore and single-project backup.** Restore a backup only into a new
  project, never over an existing one, so it can be inspected and compared with
  the live project. Add a single-project backup for project users. Selective
  merge-conflict style restore is deferred as high risk.
- **F-006 Global change log and revert.** An application-wide read-only log of
  Change Sets and audit events, then a revert that saves the previous values as a
  new compensating Change Set (itself revertable), rejected with 409 when later
  changes conflict. Revisions are never rewritten.
- **F-007 Reorder.** A Move dialog (select item, choose target group and insert
  before/after) on the existing revisioned parent/sort-order fields; drag and drop
  may later reuse the same operation.
- **F-008 Sign-in and project roles.** ADR-099 defines Entra sign-in, System admin
  and per-project Owner, Editor and Viewer roles, and sharing by email. Full
  application backup is restricted to System admins. The View/Edit switch
  continues to prevent accidental edits.

### F-009 — Limited AI-agent API / MCP access

**Status:** Requested by the owner on 2026-10-31 for the next project phase after
V0 acceptance (V0.5 / V1 planning). Planned future feature; implementation is not
authorized in V0. See D-094 in the decision register.

**Purpose:** Let AI agents perform a limited set of ordinary project tasks through
an explicit interface, using the same validation and application services as the UI.

**Planned core scope:**

- Read and find permitted projects, phases, groups, work packages, resource types
  and assignments, including stable IDs, settings and current revision IDs.
- Create and revise phases and their settings: hierarchy, order, code, name,
  dates, recorded working duration, calendar label and notes.
- Create and revise groups and leaf work packages, including their settings,
  parent placement and sort order. Coordinate move/reorder behavior with F-007.
- Create project resource types such as PLC, SW and Admin. Resources in this
  feature mean types, not named employees or availability calendars.
- Add, update and remove phase-scoped resource assignments on work packages.
  Preserve independent assignment units: `20% = 0.2 FTE`; assignments may exceed
  100% and need not sum to 100%. Keep resource demand separate from estimate hours.
- Create/select Change Sets and record change reasons. Provide validation and
  previews so the agent can inspect proposed changes before saving.

**Scope decisions before implementation:** Decide whether work-package settings
also include estimate inputs, calculation previews and estimate phase-effort
allocations. Allocating estimate hours is separate from resource/FTE assignments.
Decide whether terminal scope retirement is permitted for correcting mistakes;
there is no hard deletion. Resource-type revision/retirement, tag or dimension
definition management, named staff, capacity calendars and bulk transactions are
outside the initial scope unless separately approved.

**Access and implementation direction:**

- Prefer a small MCP interface over restricted application operations, reusing
  existing HTTP/JSON APIs and application services where appropriate. The current
  application has no MCP server; resource-type creation exists in the service but
  is not exposed by the editing endpoint. Final transport and API contract need
  design before implementation; direct database access is not an agent interface.
- Enforce a project and action allowlist on the server. Hiding MCP tools alone
  does not enforce permissions: agent access must not bypass restrictions through
  existing broader HTTP endpoints. Deny project creation, baseline creation,
  imports, backups/restores and calculator-definition changes in the initial scope.
- Settle agent credentials, revocation, project authorization and attribution
  before enabling writes. Current `LOCAL_UNVERIFIED` names and View/Edit mode grant
  no permissions. Coordinate with Entra/project authorization and F-008; ADR-004's
  production identity requirement remains in force. Distinguish the agent from a
  human in recorded attribution without claiming verified identity prematurely.
- Preserve the project-row-lock-first write protocol, immutable revisions,
  Change Sets, audit events, request replay protection and HTTP 409 conflicts.
  Retry must not create duplicate entities or silently overwrite a concurrent edit.
  Use phase-resolution rules accepted at implementation time and preserve exact
  historical revisions and baseline values.

**Future acceptance checks:** An allowed agent can read the selected project's
current state, create a phase, group, work package and resource type, revise
settings, and add/update/remove a resource assignment. The UI shows the resulting
values and attributed Change Sets. Requests outside the project/action allowlist
are rejected through both MCP and HTTP, including existing broader routes.
Invalid references and values write nothing; stale revisions return 409; replaying
a committed request does not duplicate a mutation. Historical revisions and
baselines retain their values. Optional estimate or retirement operations require
their own acceptance checks if selected.

**Preliminary effort:** 5–10 engineering days for a tested, documented local/LAN
integration with restricted access, resource creation, MCP tools, independent
review and deployment. This is an initial estimate, not a delivery commitment;
re-estimate after access design and optional scope are settled. Remote access and
full shared-user authentication require separate scoping. No new external service,
schema change, internet exposure or V0 milestone advancement is authorized by this
planning entry; record the design decision and ADR before implementation.

### F-010 — Calculator version catalogue

**Status:** Requested by the owner on 2026-11-08 (D-143) for future plans. **Read-only first step approved
for V0 on 2026-11-08 (D-145 / [ADR-079](adr/ADR-079-read-only-calculator-version-catalogue.md))**: the Calculators tab.
Post-V0 authoring/publishing is approved by D-166 / [ADR-088](adr/ADR-088-installation-wide-configured-calculators.md) and implemented by #110, parent #76. Version comparison remains future.
A screen listing calculator versions with their inputs, lookups and publication state. Start
read-only. Published versions stay immutable and reproducible (invariant 16); creating or
changing a formula needs a separate, versioned decision.

### F-011 — Project-wide commercial settings with visible overrides

**Status:** Requested by the owner on 2026-11-08 (D-143) for future plans; not V0.
Project-level defaults such as commercial buffer % apply to all estimates; a per-item override
stays possible and is shown in Estimates with a text or icon marker, not colour alone (invariant 20).
Before implementation, decide how the settings are revisioned and what a default change does to existing
estimates (for example, new revisions in one Change Set for non-overridden items; history is never rewritten).
