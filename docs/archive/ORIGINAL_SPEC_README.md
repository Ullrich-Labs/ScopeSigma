> **Archived 2026-11-11 (#39).** This was the repository `README.md` from 27 August 2026 until release
> `v0.1.0`. The text is unchanged except that relative links were adjusted to this folder. It is a
> historical record: the current README is [../../README.md](../../README.md).

# ScopeDelta — Consolidated V0 Codex Handoff

**Product:** ScopeDelta  
**Maker:** Ullrich Engineering (shown on posters and the manual; the application header shows the wordmark only, D-150)  
**Status:** Authoritative consolidated V0 implementation specification  
**Date:** 27 August 2026

## Authority

This package supersedes the earlier ScopeDelta Codex handoff and every subsequent review, amendment, correction, and closure document. Codex must implement from this package only.

The original product concept is retained under [`docs/reference/ORIGINAL_CONCEPT_BRIEF.md`](../reference/ORIGINAL_CONCEPT_BRIEF.md) as background. It is not authoritative where it describes broader future functionality.

## V0 purpose

ScopeDelta is a database-backed, multi-project engineering scope and effort-estimation web application for custom machinery and industrial automation projects.

V0 exists to prove two things:

1. engineering scope and estimates can be calculated transparently with reproducible, published model versions; and
2. two issued project versions can be stored as coherent immutable baselines and compared reliably at work-package, hierarchy, phase, and project level.

V0 is deliberately not the complete future product.

## Non-negotiable V0 proof

M3 was approved by the user on 2026-09-30 under ADR-024. The censored source is context,
not a requirement to reproduce defects. Validation against the original non-censored
document remains pending. The maintained legacy profile retains these historical
parity checks for the same approved inputs:

- calculator inputs and lookup selections;
- model-specific calculation components;
- expected engineering effort;
- contingency/risk effort where present in the source;
- commercial buffer and quoted-effort values where present in the source;
- phase allocations;
- work-package totals;
- hierarchy rollups at every supplied level;
- final project total;
- net difference between two issued versions.

Every accepted result must be explainable from stored inputs, model version, lookup versions, components, phase allocations, rounding rules, and source evidence.

## Read in this order

1. [`AGENTS.md`](../../AGENTS.md)
2. [`docs/00_AUTHORITY_AND_V0_SCOPE.md`](../00_AUTHORITY_AND_V0_SCOPE.md)
3. [`docs/01_PRODUCT_CONTEXT.md`](../01_PRODUCT_CONTEXT.md)
4. [`docs/02_DECISION_REGISTER.md`](../02_DECISION_REGISTER.md)
5. [`docs/03_ARCHITECTURE.md`](../03_ARCHITECTURE.md)
6. [`docs/04_DOMAIN_MODEL.md`](../04_DOMAIN_MODEL.md)
7. [`docs/05_ESTIMATION_ENGINE.md`](../05_ESTIMATION_ENGINE.md)
8. [`docs/06_VERSIONING_AND_DELTA.md`](../06_VERSIONING_AND_DELTA.md)
9. [`docs/07_UI_UX_SPEC.md`](../07_UI_UX_SPEC.md)
10. [`docs/08_IMPORT_AND_EXCEL_PARITY.md`](../08_IMPORT_AND_EXCEL_PARITY.md)
11. [`docs/09_PROJECT_PLAN.md`](../09_PROJECT_PLAN.md)
12. [`docs/10_TESTING_AND_ACCEPTANCE.md`](../10_TESTING_AND_ACCEPTANCE.md)
13. [`docs/11_OPERATIONS_BACKUP_AND_SECURITY.md`](../11_OPERATIONS_BACKUP_AND_SECURITY.md)
14. [`docs/12_USER_INPUT_CHECKLIST.md`](../12_USER_INPUT_CHECKLIST.md)
15. the ticket you are working on (a GitHub issue; see [`docs/agents/spec-driven-workflow.md`](../agents/spec-driven-workflow.md)).
   The original milestone start prompts are kept in the tag `archive/pre-cleanup-2026-11` under `prompts/`.

The implemented repository structure is recorded separately in
[`docs/14_REPOSITORY_ARCHITECTURE.md`](../14_REPOSITORY_ARCHITECTURE.md).

## Repository layout

```text
src/            application: routes, services, pure domain modules, UI features
drizzle/        committed SQL migrations
scripts/        migration, verification, operations and demo commands
tests/          browser (e2e), recovery and pilot test suites
config/         Vitest, Playwright and Stryker configurations
templates/      import templates; input/ holds ignored confidential inputs
public/         static files served by the application
docs/           authority documents 00–15, handoff, ADRs, topic folders (docs/README.md)
reports/        verification and delivery evidence (reports/README.md)
```

Root files: `AGENTS.md` (agent rules), `DESIGN.md` and `PRODUCT.md` (design context),
`Dockerfile` and `compose*.yaml` (runtime), and the package, TypeScript, ESLint, Next.js,
PostCSS and Drizzle configurations. Material removed from `main` in the 2026-11 cleanup
(hand-off package, start prompts, superseded flyers, bulk evidence) remains in the tag
`archive/pre-cleanup-2026-11`.

## Install on a new Linux server

Use the self-contained release bundle and `./install.sh`: see
[New server installation](../11_OPERATIONS_BACKUP_AND_SECURITY.md#new-server-installation)
and the short [installation guide](../../scripts/release/INSTALL.md). A release bundle is a Linux amd64,
one-host build for plain HTTP on a trusted network; no login or
permissions, and backups remain the operator’s job.

## Run ScopeDelta locally

ScopeDelta runs on the Dell Linux host with Docker Engine and Compose, behind Caddy
on the trusted LAN, serving the built runtime ([ADR-039](../adr/ADR-039-dell-linux-release-and-production-runtime.md)).
Every route checks the request Host against `SCOPEDELTA_ALLOWED_HOSTS` ([ADR-035](../adr/ADR-035-explicit-request-host-validation.md)).
Install Docker Engine and the Compose plugin on Linux; host installations of Node.js, pnpm,
PostgreSQL, and Playwright are not required.

For development, use an [isolated worktree and Compose project](../operations/ISOLATED_DEVELOPMENT_ENVIRONMENT.md).
The commands below use that worktree’s `.env` and assigned loopback port. Never run
the development service in the live checkout. Start PostgreSQL, apply committed migrations, and start the application:

```text
docker compose up -d --build --wait app
```

Open `http://127.0.0.1:<assigned-port>`. Source files are mounted into the application container,
so Next.js development reload remains available. Stop the stack without deleting its
database volume:

```text
docker compose down
```

Use the generated isolated `.env` for task development. `.env.example` and its
`compose.local.yaml` selection describe plain local defaults, not the live release
configuration or an isolated task environment.

Run the complete quality suite and clean-database migration proof inside containers.
Create a new, empty private output folder for each verification run; mount only that
folder so tests cannot access existing backups or overwrite earlier evidence:

```text
docker compose --profile tools run --rm --build -e VERIFICATION_MILESTONE=m7 -e SOURCE_REVISION=<reviewed-commit> -e SOURCE_COMMITTED_AT=<commit-ISO-timestamp> -e SOURCE_DIRTY=<actual-dirty-state> -v <new-private-verification-folder>:/app/reports/m7 quality
docker compose --profile tools run --rm --build database-check
```

Workbook import operations were retired by ADR-089 (D-167), 2026-11-13. The former operator preview, check and commit instructions have been removed. Use the current repository README for supported project creation and JSON project-transfer operations.

## Implementation sequence

M3 is accepted and M4A provides the read-only Scope workspace at
`http://127.0.0.1:3000` (at that milestone). It has a virtual hierarchy grid, search and core filters,
explicit missing values/partial totals, and an item drawer for stored calculations,
phase allocations, tags/dimensions, independent FTE demand, and revision history.
M4A was accepted by the user on 2026-10-01. Calculation Review (M4B) adds a profile
selector, Inputs/Components/Results/All modes, model/lookup provenance, visible
overrides/warnings, direct calculation drill-down, and CSV export of visible rows.
Both views share filters, hierarchy expansion, selection, and one committed snapshot.
Each view remembers its scroll position per project/profile/display mode.
M4B was accepted by the user on 2026-10-02. M5 adds Baselines & Delta with validation,
whole-project snapshot creation, stored-metric comparisons, exact signed contributions,
and a downloadable factual report. The user reported all 15 M5 guided synthetic
workflow tests passed on 2026-10-03; see `reports/m5/user-acceptance.json`. The separate
reviewed source-derived A/B demonstration is now complete in M5-SOURCE-REVIEW using
the user-approved censored-workbook package and rehearsal changes. Original
non-censored validation remains pending. M6 adds single-item editing, calculation
previews, manual phases/allocations, resource assignments and explicit conflict
review. On 2026-10-03 the user delegated the complete M6 guide to automated testing
and authorized continuation. All 14 steps passed at desktop and laptop sizes;
see `reports/m6/delegated-verification-2026-10-03.json` and ADR-028. This records
delegated verification, not a claim that the user personally performed the guide.
M7 local technical verification passed on 2026-10-03: all eight required commands,
131 unit/integration tests and 29 browser tests. A fresh restore on a separate
PostgreSQL instance matched all 36 tables, seven baselines and 25 comparison reports;
performance checks passed and the live application data remained unchanged.
See the M7 release evidence and remaining gates.
Policy A and the requesting owner's backup/recovery responsibility are approved;
independent storage remains deferred under ADR-032. Final release remains open for
delivery of the verified browser-backup changes and owner release
approval. The release platform is the Dell Linux host (D-079 / ADR-039).
Candidate `e539b3a` and its evidence
are linked in `reports/m7/git-delivery-2026-10-03.json`; those historical results do
not cover the subsequently authorized browser backup changes. Those changes passed
a separate eight-command run with 146 unit/integration and 32 browser tests, plus
fresh download/restore checks recorded at `a9d663c` with `sourceDirty=true` before
commit. The delivery record binds those
unchanged tested files to the delivered candidate. Follow the
[Linux continuation guide](LINUX_CONTINUATION.md) when changing computers;
the owner-approved checkpoint archive and checksum were included in `handoff/`
until the 2026-11 cleanup and remain in the tag `archive/pre-cleanup-2026-11`. The
package record supersedes the earlier
separate-transfer requirement under ADR-034. Original-reference
validation remains separately pending. This is not final V0 or subjective user
acceptance. The [M6 guide](M6_USER_TEST_GUIDE.md) remains available for optional
personal review.

To add clearly labelled example projects through the validated services:

```text
docker compose exec app pnpm scope:demo --synthetic
docker compose exec app pnpm scope:review-demo --synthetic
docker compose exec app pnpm scope:delta-demo --synthetic
docker compose exec app pnpm scope:editing-demo --synthetic
```

These commands do not read a source document. They reuse existing `DEMO-LINE` and
`DEMO-REVIEW` projects respectively. The review example has 10 Legacy PSP and 2 Direct
Hours estimates. Follow [the M4B user test guide](M4B_USER_TEST_GUIDE.md).
Browser tests use a separate migrated verification
database and its non-owner application role, including a 3,000-leaf performance
fixture. Migration `0006` bounds affected-row integrity checks without weakening
revision immutability or final-state hierarchy validation (ADR-025).

For M4A verification, set `VERIFICATION_MILESTONE=m4a` when running `pnpm verify`
in the quality container; M3's accepted command manifest is preserved.
For M4B use `VERIFICATION_MILESTONE=m4b`. The query reads immutable estimate inputs,
components, lookups and trace at the same snapshot as the scope hierarchy. No schema
migration or new calculator version is required. Review cells preserve all stored
decimal places (only trailing zeroes are trimmed for display). CSV preserves exact
stored values, labels group rows, and escapes formula-like text. Its rows match the
current filters and expansion; a report export is not a database backup.

For M5 use `VERIFICATION_MILESTONE=m5`. The delta example creates `DEMO-M5` with
immutable `SYNTHETIC-A` (#9) and `SYNTHETIC-B` (#22) baselines. Expected effort is
321.5 → 419 h (+97.5); quoted effort is 340.53125 → 455 h (+114.46875). Re-running the
command reuses the completed pair; an incomplete setup fails without overwriting it.
See [the M5 user test guide](M5_USER_TEST_GUIDE.md). Real-source import remains a
deliberate reviewed preview/commit operation; the example does not read a workbook.
M5 introduces no migration or calculator release. Historical comparisons read exact
baseline membership and stored components, with separate allocation and FTE ledgers.

For M6 use `VERIFICATION_MILESTONE=m6`. The editing example creates `DEMO-EDIT`
with three work packages and an immutable `EDIT-START` baseline (64 expected /
69 quoted hours). Re-running preparation reuses it without resetting edits.
The View/Edit switch in the header opens Edit mode; select or create a
Change Set before editing. Saves keep Edit active until you switch to View. Scope/estimate saves are separate,
calculated outputs come from the server, and stale revisions require explicit
reload/reapply. M6 editing adds no tables or calculator release. Migration `0007`
bounds an existing deferred baseline ownership check exposed by large-project
regression verification; its integrity rules remain unchanged (ADR-027).

For M7 use `VERIFICATION_MILESTONE=m7`. See the
[pilot runbook](../operations/PILOT_RUNBOOK.md) for the built application served behind Caddy and
[recovery runbook](../operations/RECOVERY_RUNBOOK.md) for private backups and fresh-target
restore. The final local evidence is recorded in the quality manifest,
recovery proof,
performance measurements and
live-data preservation check.
The release matrix separates these passed checks
from the remaining source, platform and operating-owner decisions.

The completed source review is described in
private source-review evidence (not distributed) and
the private source evidence (not distributed). Its changes are an approved
software exercise, not an issued customer scope update or original-source validation.

Run the prompts in order and stop at every approval gate:

1. `00_MASTER_START_PROMPT.md` — repository bootstrap.
2. `01_LEGACY_EXCEL_ANALYSIS_PROMPT.md` — inspect and map the actual Excel system.
3. `02A_CORE_IDENTITY_AND_HIERARCHY_PROMPT.md` — projects, hierarchy, revisions, Change Sets, and write protocol.
4. `02B_ESTIMATION_PHASE_BASELINE_SCHEMA_PROMPT.md` — calculation-model, estimate, phase, allocation, and baseline schema after the Excel mapping is approved.
5. `03_LEGACY_CALCULATOR_AND_PARITY_PROMPT.md` — calculator, import adapter, and exact parity tests.
6. `04A_READ_ONLY_SCOPE_UI_PROMPT.md` — Scope/Daily View and item detail.
7. `04B_CALCULATION_REVIEW_UI_PROMPT.md` — model-specific cross-item calculation review.
8. `05_BASELINE_AND_DELTA_PROMPT.md` — coherent baselines and Delta Analysis.
9. `06_EDITING_PHASES_AND_CONCURRENCY_PROMPT.md` — single-item editing, manual phases, and conflict handling.
10. `07_V0_HARDENING_PROMPT.md` — backup, restore, validation, and release proof.
11. `08_V1_BACKLOG_PROMPT.md` — planning only; no V1 implementation.

## V0 scope

### Included

- one web application and one PostgreSQL database containing multiple projects;
- stable UUID identities separated from human-readable PSP/WBS codes;
- versioned hierarchy, titles, codes, sort order, tags, and project dimensions;
- `GROUP` and leaf `WORK_PACKAGE` nodes;
- immutable item, estimate, and phase revisions;
- named Change Sets with reasons and optional customer-safe explanation;
- a coherent project mutation sequence and whole-project immutable baselines;
- direct work-package estimates only;
- reproducible versioned calculators, including the maintained legacy profiles;
- Direct Hours as a simple second estimator profile;
- another profile only where the supplied workbook proves it is needed for parity;
- normalized phase records and component-level phase allocations;
- a deterministic project-specific Excel import adapter with a validation report;
- Scope, Estimates, item details, Phases, Baselines, and Delta Analysis;
- single-item editing with View mode by default;
- technical support for concurrent browsers with serialized project writes and HTTP 409 stale-edit detection;
- PostgreSQL backup and restore scripts;
- a human-readable Baseline Report.

### Explicitly deferred

- high-level control estimates and allocation envelopes;
- arbitrary estimates on hierarchy group nodes;
- automatic phase retirement, bulk phase reallocation, or phase lifecycle workflows;
- generic Excel import mapping UI;
- guided Microsoft Project paste/import UI;
- direct `.mpp` parsing;
- bulk editing;
- reusable project templates and custom-field designer;
- Microsoft Entra ID and production authorization;
- SharePoint integration;
- Jira, ERP, or time-record synchronization;
- actual-hours calibration;
- Monte Carlo, AI/ML estimation, or black-box estimates;
- automatic offers and the guided Change Impact Assistant;
- disaster recovery from project exports (transfer import and refresh are implemented;
  full recovery still requires a database backup);
- split/merge lineage UI;
- a user-programmable formula language.

## Branding

The application header shows the wordmark only (D-150):

```text
ScopeDelta
```

The maker label `by Ullrich Engineering` stays on posters and the quick start manual.
