# 00 — Authority and V0 Scope

Workbook import was retired on 2026-11-13 by [ADR-089 (D-167)](adr/ADR-089-retire-legacy-workbook-import.md). Legacy PSP calculations and stored provenance remain supported; future MCP-based imports are tracked separately in #152.

## Authoritative status

This document and the other top-level V0 documents in this package are the only implementation authority for ScopeΣ V0.

This package supersedes:

- the original Codex handoff;
- independent-review reports;
- amendment and correction documents;
- closure documents created during review.

Those documents must not be copied into the implementation repository. Their useful conclusions have been consolidated here; their speculative machinery has not.

The original concept brief is retained under `docs/reference/` as non-authoritative product background.

## V0 thesis

> Create a useful engineering scope and estimation workspace, store project states as coherent immutable baselines, and explain numerical differences through exact work-package contributions.

This is the product target. The censored workbook is explanatory context, not a
requirement to reproduce its defects or layout. M3 was approved by the user on
2026-09-30 under ADR-024. Validation against the original non-censored document is a
separate pending evidence pass. V0 is not an enterprise project-controls platform.

## Initial internal release platform

On 2026-10-17 the owner set the initial internal release platform to the Dell Linux
host (Docker Engine and Compose), serving the built runtime behind Caddy at
`scopesigma.example.internal` to the trusted LAN (D-079/D-080 /
[ADR-039](adr/ADR-039-dell-linux-release-and-production-runtime.md)). This amends the
Windows-only scope approved on 2026-10-03 (D-063 / ADR-031). The common Compose
architecture remains. This scoped platform decision does not approve pilot launch or
final V0 release and does not resolve backup operations.

D-171 / [ADR-092](adr/ADR-092-local-deploy-on-any-docker-host.md) clarifies the current
platform scope: runs anywhere Docker runs. Any Docker host may run the local deploy
through `scripts/deploy.sh` or `scripts/deploy.ps1`. Windows (Docker Desktop, Linux
containers) is supported for local use and testing, but remains **NOT VERIFIED** until
the owner's Windows Docker Desktop test passes. Linux x86_64 remains the verified
production and release-bundle platform; the Dell runtime (D-080) and `install.sh`
are unchanged. `update.sh` also runs from a WSL2 distro with Docker Desktop's WSL2
engine (D-220). See the [WSL2 localhost installation reference](operations/SELF_HOSTING_REFERENCE.md#wsl2-with-docker-desktop-localhost).

The owner accepted the Trim scope on 2026-11-23. Development continues in parallel on
Linux servers and macOS. The [Mac gate host](operations/MAC_GATE_HOST.md) uses
Lima for its Linux Docker VM. The [Mac bootstrap script](operations/MAC_BOOTSTRAP.md)
checks the OrbStack toolchain for the separate local development setup.
[ADR-094](adr/ADR-094-native-macos-development-runtime.md) covers Linux-only test
classification, the Node gate wrapper with its Docker backend, and verification database
validation for an explicit loopback host:port. The Linux Docker gate remains authoritative
for merges and releases, and the nightly full gate stays on Linux. The native fast gate
(with a PostgreSQL major 19 pin), six-cluster supervisor and native full gate are
deferred and each requires a separate owner go-ahead.
See [ADR-095](adr/ADR-095-native-full-gate-authoritative.md) for gate authority.

[ADR-096](adr/ADR-096-secondary-dell-target-and-multi-arch-release.md) keeps the Dell
Linux host as a supported secondary target and sets the release target to Linux amd64 and
arm64 images built natively in hosted CI. The Linux full gate remains required on release
and release-candidate tags and before major releases (changes to the `0.y` part of the
version). Hosted verification can run once enabled. Local Linux amd64 releases continue
with the Linux full gate until the repository is public and the owner approves enabling
the separate release workflow. Each publication also requires explicit owner approval.
The existing bundle and updater stay amd64 until a separate spec changes them.
[ADR-097](adr/ADR-097-macos-production-profile-later.md) records a later additive macOS
production profile that requires its own approved spec. Linux amd64 remains the verified
production platform until arm64 passes the Linux full gate.

On 2026-11-04 the owner additionally approved private Tailscale Serve access at
`https://host.example-tailnet.ts.net` (D-129 /
[ADR-069](adr/ADR-069-private-tailscale-access.md)). Tailnet access rules govern
network admission; admitted clients have the same application access as trusted
LAN clients. This adds no application authentication or public internet endpoint.

## V0 product boundary

V0 supports:

- multiple projects;
- a versioned scope hierarchy;
- leaf work packages with direct estimates;
- named, versioned calculation profiles;
- reproducible versioned calculators, including maintained legacy profiles;
- normalized phases and explicit phase allocations;
- controlled, phase-scoped multi-resource FTE demand assignments on work packages;
- coherent whole-project baselines;
- baseline-to-baseline delta analysis;
- a compact Scope view and a transparent Estimates view;
- a read-only [calculated Staffing view](adr/ADR-110-calculated-staffing-view.md) (department × phase hours and FTE; replaces the evidence view of ADR-098);
- single-item edits with conflict detection;
- named local attribution;
- hiding projects from the project list and a password-gated super-admin project purge (D-102/D-103/D-107);
- backup, restore, and human-readable reports;
- an open diagnosis page with a bounded operational log of errors, requests and named user actions, never field values (D-165).

## Simplifications made intentionally

### Hierarchy

V0 has two node types:

- `GROUP`: structural node, may have children, cannot own an active estimate;
- `WORK_PACKAGE`: leaf node, may own one active estimate.

This removes parent/descendant double counting. If the legacy workbook contains genuine local work at a parent row, Prompt 01 must identify it and propose an explicit child work package mapping for approval.

### Estimate roles

V0 implements only direct estimates attached to work packages. A group value is a computed rollup.

The following are future concepts and must not be implemented in V0:

- control estimate;
- allocation envelope;
- high-level estimate attached to a group;
- automatic reconciliation between top-down and bottom-up estimates.

### Phase lifecycle

Phases use immutable revisions. D-212 allows terminal removal of a phase once its current effort allocations and resource assignments are cleared. Direct child phases move up one level in the same Change Set. A revision can mark a milestone at the phase finish date. Baselines and history preserve earlier revisions. Automatic reallocation and bulk phase lifecycle operations remain outside scope.

### Imports

V0 builds a deterministic adapter for the supplied legacy `WPs` table. It does not build a generic mapping designer or a Microsoft Project integration. `PSP Full` and `PSP IS-SW Full` are consolidation/read-model outputs and are not import sources of truth.

The other departmental source sheets are evidence for possible future profiles, not V0 parity targets. Their formulas must not be implemented implicitly by the accepted-source adapter.

### Identity

V0 identity is an attribution aid only. It is not authentication or authorization.
D-097 / ADR-044 requires a named browser-local profile before Edit and explicit valid
actors for HTTP writes, without default attribution. Optional email and initials stay
in the browser. Stored assurance remains unchanged; visible assurance labels are omitted.

### Project hiding and removal

D-102 / [ADR-049](adr/ADR-049-hidden-projects-and-super-admin-project-purge.md): a
project can be hidden from the project list and unhidden again; hiding deletes nothing.
D-103 adds the only V0 hard deletion: a super-admin purge of a whole **hidden** project,
gated by an install-time admin password (a shared secret, not authentication; D-107 / ADR-053), preceded
by a verified full backup and recorded in a project-independent purge log. Removal of
anything inside a project remains terminal retirement.

### Exceptions

V0 has no baseline-waiver framework. A baseline is created only when all required validation passes.

### Hashes and tamper evidence

V0 does not depend on content-addressed entity hashes for correctness. Identity, immutability, exact values, model/lookup provenance, and baseline memberships are authoritative. File checksums may be used for imported source files. A formal canonical hashing framework may be added later if a real requirement appears.

## Evidence-driven branches

Prompt 01 may prove that the current accepted source needs:

- more than one legacy calculator version;
- explicit manual overrides;
- percentage-based rather than hour-based phase allocation;
- a direct-hours path for source rows that bypass the standard formula.

The user has additionally requested resource-type requirements such as PLC, SW, and
Admin for FTE planning. The M1 mapping must obtain approval for independent,
phase-scoped assignment units where `20% = 0.2 FTE`; resource assignments are not
required to total 100%. This adopts the useful core meaning of Microsoft Project
assignment units without claiming its automatic scheduling, calendars, or leveling.

The calculator branches above are acceptable V0 additions when required for parity.
Resource demand is a separate product extension and must not change legacy totals. All
must be documented in the approved M1 mapping before schema or calculator
implementation.

Prompt 01 must not reactivate control/envelope behavior. A source parent formula is mapped as a rollup or restructured into approved leaf work packages for V0.

## Source-validation boundaries

Pause the affected source-validation/import path and request evidence when:

- a formula cannot be interpreted unambiguously;
- workbook cached values conflict with formulas;
- external links or unavailable macros affect issued totals;
- a parent row appears to contain both a rollup and separate local effort;
- the project total cannot be identified from source evidence;
- a difference is being “fixed” rather than reproduced.

Do not fill source evidence gaps by engineering intuition or silently import bad
values. These gaps do not block independent product development. Differences in the
original-source comparison must be explained; they need not be eliminated when the
product deliberately uses a separately approved model or a corrected structure.

## Pilot-first scope freeze (D-096)

Presentation and polish are frozen until pilot start, except where a later owner
decision amends the freeze for one feature. Pre-pilot priorities from the
2026-10-31 full review (orchestrator triage, not an owner scope decision): review
findings, D-089, recovery readiness, onboarding decision. The owner
still needs to name the pilot project, participants and dates.

Owner decisions that amend this freeze, each for the named feature only (see the
[decision register](02_DECISION_REGISTER.md)):

- D-098: minimal project setup screen (create a project, add vocabulary).
- D-099: field help explainers.
- D-100: persistent Edit mode; supersedes the deferred D-090 multi-edit setting and switch.
- D-102: hide projects (D-103 adds the bounded super-admin purge of a hidden project; D-107
  changes its gate).
- D-104: project export and import (provenance and bootstrap in D-106).
- D-109: customer-ready Baseline/Delta report.
- D-110: refresh import into an existing project.
- D-111: plain-language pass.
- D-120: import and refresh change sets closed at insert (ADR-062).
- D-121: refresh select-all excludes W7/W12; blank Work package type option.
- D-122: Legacy workbook import change sets closed at insert (ADR-063, amends ADR-062).
- D-123: accessibility defect fixes before pilot start (ADR-064); defects only, no visual
  redesign, no new features.
- D-130: built-in calculators provisioned on project creation (ADR-070); fix for a fresh
  server only, no new feature.
- D-151: "Report a bug" header button (ADR-084), requested in the 2026-11-10 product review: one
  dialog and one route that files an issue in the configured GitHub tracker;
  writes no project data and attaches none; no schema, migration, calculation or stored-data change.
  The outbound call to the tracker is an owner-approved external service.
- D-168: recorded actual effort per work package (ADR-090), requested 2026-11-13 (#155): one optional running total
  in hours on the work-package revision (additive migration), edited in the item editor, an optional hidden-by-default
  grid column chosen in the toolbar Columns dialog, details pane and history, project export format 1.2 and one
  work-package-only column in the Visible rows CSV. D-020 stays: no calculator input and no estimate-versus-actual
  comparison.
- D-200: project progress view (ADR-104), requested 2026-11-28 (#762): one read-only Progress tab that shows planned
  expected effort from a chosen baseline against recorded actual effort and a new optional completion percentage per
  work package (additive migration), per phase and over time. Amends D-020 and D-168 for this view only; no
  calculator input, no scheduling, no export of the view.
- D-201: logged effort from a Jira file (ADR-105), requested 2026-11-29 (#746): a person uploads a CSV file from
  Jira's issue export; the logged time of the issues of each work package replaces its recorded actual effort after
  a preview. Amends D-168 for the source of the total only; no connection to Jira, no timesheets, no migration.
- D-165: diagnosis log and diagnosis page (ADR-087), requested 2026-11-13 (#108): one server logger without a new
  service, table `diagnostic_events` (migration `0021_diagnostic_events`) pruned to 7 days and 100,000 rows and excluded from backups and
  project export, not project history; a 30-minute verbose switch; database restart detection shown on the page and in
  the status bar; `.jsonl` export and an opt-in log extract in bug reports (amends ADR-084). Open to anyone who can
  reach the app (owner decision); it records action names, project ids and profile names, never payloads or field
  values. Amends invariant 11 for this log's retention only.
- D-145: read-only calculator version catalogue (ADR-079, F-010 first step): one read-only Calculators
  tab and one additive read-only route; no schema, migration, calculation or stored-data change.
- D-143: walkthrough feedback (ADR-078): one-click mode toggle and hotkey, stay in Edit after Create
  project, red `*` on required fields, keyboard shortcuts concept, calculator default and allocation
  prefill; no schema, calculation or stored-data change (one additive read-only API field).
- D-137: workspace shell and details-pane redesign (ADR-075): presentation and interaction per
  `docs/archive/planning/UI_REDESIGN_PLAN.md` §2–§5, §8 (D1–D5) and §9, multi-select column filters and the
  Estimate filter; only domain change is the client-side filter logic; no schema, migration, API,
  calculation or stored-data change.
- D-135: persistent workflow actions across modal dialogs (ADR-074), extending D-134.
- D-134: persistent estimate footer, control sizing and two-decimal entry defaults
  with exact-value exceptions (ADR-073 amendment), requested during owner validation.
- D-133: percentage presentation and restricted numeric entry (ADR-073), explicitly
  approved during owner validation; existing calculation and storage contracts stay intact.
- D-131: refresh re-application warning (ADR-071); W12 for every file whose base precedes
  a later refresh (trigger and wording only); no new feature, no migration.
- D-189: read-only Staffing view using operator-mounted evidence (ADR-098); no
  project writes, schema or estimate-model changes.
- D-112: the operator-guide rebuild moves to before pilot start (D-096 had deferred it
  until after pilot start); delivered as W3-10.
- D-190: post-pilot Microsoft Entra ID sign-in and project access
  ([ADR-099](adr/ADR-099-sign-in-and-project-access.md)).
- D-191: post-pilot configured calculator authoring verification, a documented extension
  path, and built-in PERT v1 ([ADR-100](adr/ADR-100-pert-calculator-and-calculator-type-extension.md)).
- D-205: built-in Service and Admin duration calculators v1 and project transfer format 1.5
  ([ADR-108](adr/ADR-108-service-and-admin-duration-calculators.md)).
- D-207: phase duration in working days (Mon–Fri, inclusive, derived from phase start and end dates) and date-based
  resource demand hours (`working days × 7.1 h/day × FTE`; undated legacy phases fall back read-only to stored
  `working_duration_minutes`, phases with neither show "Set phase dates"; history, baselines and transfer keep stored values).
- D-192: post-pilot subtree copy between projects and template projects
  ([ADR-101](adr/ADR-101-copy-between-projects-and-template-projects.md)).
- D-198: Jira export as a file package for selected groups, without a connection to Jira
  ([ADR-103](adr/ADR-103-jira-export-package.md)).
- D-199: read-only Project history of one project (ADR-066 decision 1 only;
  [amendment](adr/ADR-066-change-log-and-compensating-revert.md#amendment-2026-11-28-read-only-project-history-accepted-d-199));
  revert stays proposed.

Related pre-pilot work that is not itself a freeze amendment: D-108 importer
robustness (review finding F-2, a pre-pilot priority), D-113 vocabulary rename and
retire (amends D-098), and D-114, which conditionally allowed an early start of the
D-094 limited AI-agent API (amends D-094 timing; its condition lapsed and the work has not
started).

(Updated 2026-11-03 to match the register: D-120 to D-123 added; 2026-11-05: D-130 and D-131 added; D-137 added the same day; 2026-11-08: D-143 and D-145 added; 2026-11-10: D-151 added; 2026-11-13: D-165 added.)

Before running examples, replace angle-bracket placeholders with the installation values
kept in the private site record (available to the operator).
