# 14 — Implemented Repository Architecture

## Review clean-ups (M7 maintenance)

Custom CSS is the established styling approach. Tailwind is retained because its
global Preflight reset still supplies inherited heading styles, border defaults,
list resets and line height; the markup uses no Tailwind-only utility classes, so removing
it safely means replacing those Preflight effects and proving no visual change. Dependencies and lockfile are unchanged.
Recorded as the established alternative to the AGENTS.md Tailwind/shadcn default by
D-115 (2026-11-01).

The Machine dimension is recognised by key `machine`; configurable summaries remain deferred (F-15).

Estimate write validation (also used by baseline preflight) requires quoted effort
to equal expected effort plus contingency plus commercial buffer exactly. Historical
rows are never rewritten: when either side violates that identity, QUOTED_EFFORT
uses stored quoted totals for that work package on both sides, with a revision-specific
warning and no component/cause attribution. Valid work packages retain their component
ledger; totals and contribution summaries still reconcile without a balancing residual.
The first estimate on existing scope is classified ESTIMATE_ADDED (ESTIMATE_REMOVED
in reverse). Request IDs are looked up globally after the project lock; reuse in
another project returns an explicit idempotency conflict (409) before the handler.

## D-089 phase context (ADR-045, M7 maintenance)

`phase-resolution-queries.ts` selects one indexed, set-based latest-phase map at S.
Pure `domain/phases/resolution.ts` interprets explicit working/captured/legacy contexts;
`aggregate-fte.ts` asserts one effective revision/duration per stable phase, retaining
an explicit legacy revision-bucket path. Workspace, planning, editing and baseline
DTOs separate saved provenance from effective context. Raw revision history is unchanged.

`0012_d089_phase_resolution_mode` adds baseline interpretation metadata with a constant
fast default and then removes that default. Existing membership/seal functions stay
unchanged. Baseline capture explicitly writes `CAPTURED_PHASE`; old rows are
`LEGACY_PINNED`. Delta, CSV and Markdown preserve exact legs with non-authoritative
legacy companions and a reconciled pinning-effect bridge. Working writes preserve
unchanged pins by semantic values and scope stale-context 409s to changed associations.
See [ADR-045](adr/ADR-045-phase-allocations-follow-current-phase-revision.md).
Earlier working-state/pinned-bucket prose below is superseded.

## Status

This note retains the historical M4A/M4B structure and verification evidence, with
later sections recording M5/M6 boundaries. The user subsequently accepted M4A/M4B/M5
and delegated the complete M6 guide. Current M7 gates and the authorized browser
backup change are recorded in M7_RELEASE_ACCEPTANCE.md.
This architecture note does not itself authorize later ScopeΣ behavior.

## Script layout

- `scripts/ops/`: operator commands for migrations, database verification, backup/restore,
  integrity audits, admin passwords and project creation.
  Shared recovery, database and child-environment modules live here because the application
  runtime also imports them. The restore drill belongs here with its operator procedure.
- `scripts/demo/`: synthetic workspace seeds and the separate demo-instance manager.
- `scripts/dev/`: verification runners, load tests, benchmarks, synthetic resilience drills,
  generators, build helpers, documentation/standalone-output checks and the merged-task
  branch/worktree cleanup (`task-cleanup.sh`, D-156).
- `scripts/release/`: offline installer, Compose template and packaged-tool image tooling.
- The stable entry points `scripts/gate.sh`, `scripts/isolated-dev-env.sh`,
  `scripts/nightly-gate.sh` and `scripts/build-release-bundle.sh` remain at the root for
  agent rules, cron and operator records. Package command names are unchanged.

The development, quality, migration and operations Docker stages copy the source tree, so
they retain the grouped scripts. Release tooling bundles only supported command entry
points from `ops/` and `demo/` into flat JavaScript files; the standalone app traces its
compiled recovery worker from `.recovery-worker/scripts/ops/`.

## Runtime shape

Current platform scope (D-079/D-080, 2026-10-17): the initial internal release platform
is the Dell Linux host, serving the built `runtime` image (`compose.pilot.yaml`) behind
Caddy on the trusted LAN ([ADR-039](adr/ADR-039-dell-linux-release-and-production-runtime.md)).
This amends the Windows-only scope of ADR-031. D-171 /
[ADR-092](adr/ADR-092-local-deploy-on-any-docker-host.md) clarifies that any Docker host
may run the local deploy through `scripts/deploy.sh` or `scripts/deploy.ps1`.
Windows Docker Desktop is supported for local use and testing, but remains
**NOT VERIFIED** until the owner's Windows test passes. Linux x86_64 remains the
verified production and release-bundle platform; no macOS support is claimed.
Historical M4A/M4B evidence is not relabelled.

ScopeΣ uses one Docker Compose architecture. The Next.js
App Router process, committed migration job, PostgreSQL, and verification tooling all
run in Linux containers. PostgreSQL access remains connection-string driven through
`DATABASE_URL` inside the Compose network.

```text
Browser
  -> Caddy on the trusted LAN -> live loopback port 3000
     (isolated development uses an assigned loopback port in 3400–3499)
  -> Next.js App Router container
       -> server page with a TanStack Query client Scope workspace
       -> GET /api/health (Node.js route handler)
       -> GET /api/projects and sequence-pinned Scope/item route handlers
       -> TanStack Table/Virtual hierarchy grid and docked details pane
       -> browser-local named profile and explicit HTTP actor headers
       -> pure hierarchy, estimate, FTE, phase, and rollup domain modules
       -> pure legacy PSP and Direct Hours calculators with deterministic traces
       -> M2A–M3 project, planning, definition, import, and baseline services
       -> synthetic calculator replay and reconciliation evidence
       -> coherent current/as-of hierarchy queries
       -> PostgreSQL pool and Drizzle adapter
  -> PostgreSQL container and named data volume
```

## Repository layout

Tracked top-level entries are listed below; `.git`, `.env` and ignored local directories
are excluded. Design and product context live in `docs/DESIGN.md` and `docs/PRODUCT.md`;
import and pilot templates live in `docs/templates/`.

| Entry | Purpose |
|---|---|
| `.dockerignore` | Keeps secrets, local inputs and build output out of image contexts; does not exclude `docs/templates/`, which the quality container's tests read. |
| `.env.example` | Environment defaults, including `compose.local.yaml` for local development. |
| `.gitignore` | Excludes dependencies, secrets, confidential inputs and local evidence. |
| `.impeccable/` | Design-tool configuration and briefs; the tool discovers it at the root. |
| `AGENTS.md` | Project agent rules, scope and verification requirements. |
| `Dockerfile` | Shared development, quality, migration, operations and runtime build stages. |
| `README.md` | Release-user entry point and installation instructions. |
| `compose.yaml` | Base services; stays at the root for deploy, release and script callers. |
| `compose.local.yaml` | Local development override selected by `.env.example`; stays with the base file. |
| `compose.isolated.yaml` | Isolated task and gate override; stays at the root for environment and gate scripts. |
| `compose.pilot.yaml` | Live built-runtime override; stays at the root for deployment callers. |
| `config/` | Drizzle, verification, browser-test and mutation-test configuration. |
| `docs/` | Authority, design/product context, ADRs, guides, plans and templates. |
| `drizzle/` | Committed SQL migrations, snapshots and journal consumed by migration tooling. |
| `eslint.config.mjs` | ESLint's root-discovered configuration. |
| `input/` | Confidential gitignored workbook/phase inputs; stays at the root to preserve existing ignore rules and local files. |
| the private operating record | Consolidated historical delivery, review, deployment and handoff records. |
| `next-env.d.ts` | Next.js-generated TypeScript environment declarations. |
| `next.config.ts` | Next.js build, standalone tracing and runtime configuration. |
| `package.json` | Package metadata, dependencies and command entry points. |
| `pnpm-lock.yaml` | Reproducible dependency resolution. |
| `pnpm-workspace.yaml` | pnpm workspace and dependency-build policy. |
| `postcss.config.mjs` | PostCSS's root-discovered configuration. |
| `public/` | Next.js static assets served directly. |
| `reports/` | Gate output under `reports/<milestone>/` and private backups; stays at the root because live Compose bind-mounts `reports/private/backups` and `BACKUP_DIRECTORY` defaults there. |
| `scripts/` | Development, operations, demo and release tooling. |
| `src/` | Application, UI, contracts, domain logic and database adapters. |
| `tests/` | Browser, recovery and pilot verification. |
| `tsconfig.json` | Root TypeScript project configuration. |

Moving the Compose files is on the roadmap; that change must update the deployment,
release bundle and script callers together. The folder detail below expands this table.

## Current folders

```text
src/
  app/                  Next.js routes, root layout, error/not-found handling
  config/               validated process-environment boundary
  db/
    schema/             core, planning, baseline, and import-provenance schema
  application/          project/planning commands, definitions, import, baselines, queries
  domain/               pure hierarchy/planning validation and versioned calculators
    fixtures/           invented calculation, hierarchy and phase datasets
  features/
    scope/              shared workspace, virtual grid, details pane, query provider
    editing/            input forms, Change Set chooser, editor session and guard, modal/pane editor host, server preview, conflict review
    projects/           project selection, visibility, transfer import/export and refresh
    baselines/          capture, comparison, Markdown and customer reports
    plan/               read-only phase planning view
    setup/              project creation and vocabulary setup
    backups/            all-project browser backup download
    attribution/        browser-local named profile for Edit
    admin/              hidden projects and super-admin purge
    calculations/, help/, tour/, about/, appearance/
                        calculator review, field help, guided tour, About dialog, theme
  contracts/            serializable workspace DTOs; no database imports
  identity/             identity-provider contract
scripts/                migration, verification, operations and demo commands; docs link check
drizzle/                committed generated SQL and Drizzle migration metadata
config/                 Drizzle, Vitest, Playwright and Stryker configurations (paths anchored at the repository root)
tests/e2e/              Playwright workspace and error-state browser tests
tests/recovery/, tests/pilot/
                        synthetic recovery proofs; synthetic browser checks
docs/templates/         import, project-transfer and pilot measurement templates
input/                  ignored confidential-input folders
public/                 static files served by the application
docs/                   numbered authority documents 00–15, handoff, ADRs and topic folders
                        (index: docs/README.md); runbooks and pilot packs in docs/operations/
                        (tests read them by path), superseded guides in docs/archive/
logs/                   private historical Markdown, JSONL and handoff snapshots
                        (omitted from public snapshots)
reports/                runtime verification output and two retained executable inputs
                        (see reports/README.md)
reports/private/        ignored local evidence; never committed
Dockerfile              shared development, migration, operations, quality, build, runtime stages
compose.yaml            application, migration, database, and tool-job orchestration
compose.local.yaml      loopback development defaults from .env.example
compose.isolated.yaml   task-specific users, ports, images and volume permissions
compose.pilot.yaml      built runtime service (pilot)
```

Test commands select their configuration explicitly (`pnpm test` uses
`config/vitest.config.ts`, `pnpm test:e2e` uses `config/playwright.config.ts`, and so on in
`package.json`); a bare `vitest` or `playwright test` at the root finds no configuration.
Older hand-off packages, milestone start prompts, superseded flyers and bulk delivery evidence
were removed from `main` in the 2026-11 cleanup and remain in the tag
`archive/pre-cleanup-2026-11` (`git show archive/pre-cleanup-2026-11:<path>`).

M4A exposes only GET workspace routes. Scope, estimates, associations, phase revisions,
and drawer history all use the same committed sequence. Calculator outputs are read
from immutable storage; reads do not run calculators. Filtered rollups sum matching
work packages once, retain hierarchy ancestors, and mark missing estimates as partial.
FTE units remain independent phase-scoped assignments; qualitative requirements do
not contribute numeric demand. Demand hours require pinned working duration.

M4B uses the same snapshot route and cache entry. The query batches component and
lookup reads by exact estimate revision; no per-row requests or calculator execution
are needed to switch views. The pure calculation-review module selects profile-specific
columns, preserves decimal text, and exports safe CSV. Both views share scope filters,
expanded IDs and selection. Separate scroll positions are stored per project/view and,
for the Estimates tab, profile and display mode. No new schema, route, or package is required.

Browser verification uses its own migrated database and the non-owner application
role. The example command is explicit (`pnpm scope:demo --synthetic`); application
startup never seeds data. Original source comparison remains pending under ADR-024.

## M4A verification evidence

Source revision `f16a82bb9b81de0c97a1b38a31213b22d7c017a4` passed all eight commands
in the recorded manifest: lint, typecheck,
unit/integration tests, browser tests, production build, migration metadata checks,
clean migration/schema verification, and production dependency audit. There were
72 domain/integration tests and 12 Chromium browser tests. Browser workflows covered
1440×900 and 1280×720, including filtered ancestor rollups, project switching, pinned
calculation/history details, independent FTE assignments, qualitative requirements,
known and unknown working durations, keyboard/focus restoration, and retry states.
The running development app also passed search/drawer/reset checks at both widths
after rebuilding its stale generated `.next/dev` route cache.

One synthetic 3,000-leaf run measured 232 ms project load, 22 ms filtering, and
239 ms drawer loading. The hierarchy contained 3,031 rows, with 22 rows mounted at
the measured viewport. Creating the example projects and large database fixture
through normal validated services took 23,982 ms. These measurements describe one
Chromium/Linux-container run on the Windows host; they are not an SLA or original
customer-data validation. macOS and other browsers remain unverified.

The manifest truthfully records `sourceDirty=true`: unrelated untracked promotional
and document work was present and excluded from the implementation commit. The
verified application source is the revision above. At that checkpoint M4A's human
usability gate and the original non-censored comparison were pending. M4A was later
accepted by the user; the original-reference pass remains PENDING_REFERENCE under ADR-024.

## Environment boundary

- `src/config/environment.ts` validates runtime input with Zod.
- Compose always configures `DATABASE_URL` for the running web application.
- The web shell retains its explicit missing-database behavior for isolated tests and
  configuration failure reporting.
- Database commands use the stricter database environment parser and fail before connecting if `DATABASE_URL` is absent or not PostgreSQL.
- `LOCAL_ACTOR_ID` and `LOCAL_ACTOR_NAME` are required CLI-only actor arguments for
  `scripts/ops/project-create.ts`. Missing, blank or
  invalid values exit non-zero before file/database access; neither command defaults
  the actor. HTTP ignores them and requires explicit actor key/name headers (D-097 / ADR-044); Compose does not pass
  a default actor. Email/initials remain browser-local.

## Database and migrations

- `config/drizzle.config.ts` generates PostgreSQL SQL migrations from `src/db/schema/`.
- `pnpm db:migrate` applies committed migrations to `DATABASE_URL`.
- `pnpm db:check` checks committed Drizzle migration metadata for consistency.
- `pnpm db:verify` proves the current table/trigger set, the deferred stable-pointer
  foreign keys, required integrity indexes, and approved numeric precision/scales.
- `pnpm db:migrate:clean` recreates a separately configured `scopesigma_*` database,
  applies all migrations, and verifies the current schema. It refuses the main/admin
  database names.
- `compose.yaml` is the shared development runtime (live uses `compose.pilot.yaml`, D-080). It starts PostgreSQL, waits
  for database health, runs committed migrations to completion, and then starts the
  application.
- The database port is not published to the host. The application port binds to
  loopback by default.
- `database-check` and `quality` are explicit Compose tool jobs; no host Node.js,
  pnpm, PostgreSQL, or Playwright installation is required.
- `runtime` copies a stripped rootfs into a scratch stage, then the standalone
  build; no package managers, their caches or curl remain in shipped layers.
  It preserves the Node entrypoint, non-root user and PostgreSQL 19 clients plus
  tar/gzip for browser backups. `migration` retains pnpm but removes npm, corepack,
  yarn and curl from its final filesystem (shared base-layer bytes remain).
  The separate `operations` image retains its PostgreSQL/Node/pnpm toolset.
- `quality` runs the nine-command gate including `pnpm test:recovery`. Its recovery
  wiring exists only in `compose.isolated.yaml`; the gate and recovery suite refuse
  a missing/non-development project marker or endpoints outside `postgres` and
  the disposable `recovery-test-postgres`. The persistent `recovery-postgres`
  remains reserved for drills/inspection and is not a quality dependency or target.
  The documented gate refuses base/live configuration because the marker is absent;
  deliberately injecting the marker/URLs with `-e` is outside this trusted-operator guard.
  See [testing](10_TESTING_AND_ACCEPTANCE.md#corrective-evidence-contract).

M2A adds `users`, `projects`, `change_sets`, `project_mutation_requests`,
`scope_items`, `scope_item_revisions`, revision-owned tags/dimensions, and
`audit_events`. PostgreSQL constraints and deferred constraint triggers enforce
immutable revisions and associations, composite project isolation, terminal
retirement, coherent current pointers, hierarchy integrity, and project-sequence
consistency.

M2B adds immutable published calculation-model and lookup definitions, stable estimates
with immutable revisions and owned components, normalized phases with immutable
revisions, exact phase allocations, controlled project resource types, revision-owned
FTE assignments, and immutable whole-project baselines with exact scope/estimate/phase
memberships. PostgreSQL enforces publication immutability, one active estimate per work
package, group/leaf ownership, composite project isolation, matching phase/revision
identity, one revision per entity/project sequence, and baseline uniqueness and
membership validity. No supplied workbook rows are seeded or imported.

Historical M3 storage retains immutable import batches, row evidence, and stable source mappings after workbook-import retirement (D-167). PostgreSQL
triggers prevent committed provenance from being modified and require the batch's
observed project sequence to agree with the guarded import commit. Package and
authoritative-content fingerprints are stored separately so harmless OOXML package
changes cannot be mistaken for changed calculation evidence.

## M2A transaction and history boundary

- New stable entities and revisions use server-generated UUIDv7 values from the
  maintained `uuid` package.
- Brand-new project creation uses the approved atomic bootstrap exception: project,
  sequence-1 Change Set, audit event, and mutation receipt commit together. Both the
  UI route `POST /api/projects` and `scripts/ops/project-create.ts` use ADR-019.
- Every later project mutation starts `READ COMMITTED`, sets a bounded lock timeout,
  locks the project row before project-scoped reads, checks idempotency and base
  revisions, validates the complete candidate hierarchy, inserts immutable history,
  advances the stable pointer conditionally, writes audit/receipt records, and advances
  the project sequence last.
- `HierarchyQueries` reconstructs each stable item from its latest revision at or below
  a requested committed project sequence, including the associations owned by that
  exact revision.
- `seedM2AProof` creates synthetic-only, disposable proof data. It never reads or copies
  the supplied legacy workbook.

## M2B planning and baseline boundary

- Planning mutations reuse the M2A project-row lock, idempotency, Change Set, audit,
  receipt, and one-sequence commit coordinator.
- Exact decimal arithmetic uses `decimal.js`; stored hours use `NUMERIC(18,6)` and FTE
  assignment units use `NUMERIC(9,4)`.
- The only active V0 phase-allocation basis is `HOURS`. The approved allocation target
  is non-additive `EXPECTED_TOTAL`; commercial buffer is never phase allocated.
- Quantitative resource assignments independently express phase-long FTE demand and do
  not sum to 100%. Qualitative assignments retain a controlled resource assignment without entering FTE
  totals. Derived hours are emitted only when the pinned phase revision has a working
  duration.
- Baseline preflight takes a project-row share lock. Baseline creation takes the project
  row `FOR UPDATE`, validates complete current state after the lock, stores exact current
  revision memberships without advancing working state, and rejects a second baseline
  at the same project sequence.
- Baseline reconstruction reads only the stored memberships and their revision-owned
  tags, dimensions, resource assignments, components, lookups, and allocations.

## M3 calculation and import boundary

- `src/domain/calculators/` implements the approved Legacy PSP and Direct Hours models
  with `decimal.js`, explicit rounding, versioned lookup dependencies, warnings, and
  deterministic trace steps. Commercial buffer stays separate from expected effort.
- Workbook import is retired by ADR-089 (D-167); no reader, preview, commit service or operator command remains.
- `src/domain/fixtures/synthetic-project.ts` holds invented small/large datasets. `src/application/synthetic-project.ts` uses the normal atomic project-refresh service to seed an empty synthetic project; no workbook provenance is fabricated.
- Historical import tables and source references remain readable. A SQL storage fixture verifies application snapshot/detail reads and retained provenance without the removed importer.
- Customer XLSX report export retains its ZIP writer and XML output (`src/application/customer-report-xlsx.ts`); its tests unzip that report. JSON project transfer/refresh is unchanged.

## Test boundaries

- Vitest covers environment/identity, UUIDv7 generation, pure hierarchy and exact
  decimal planning validation, coherent history, stale edits, idempotent replay,
  hierarchy and project isolation, subtree/estimate retirement, publication and
  revision immutability, allocation reconciliation, independent FTE units below and
  above 100%, resource carry-forward, exact baseline membership, historical baseline
  reconstruction, baseline/project-mutation concurrency, calculator golden cases,
  localized source parsing, deterministic real-source preview, component/work-package/
  phase/project reconciliation, atomic synthetic seeding, provenance, idempotency,
  stale-preview rejection, cross-project isolation, and coherent baseline creation.
- Playwright verifies the shell and health endpoint at 1440×900 and 1280×720.
- Type checking is separate from the Next.js build so CI failures are explicit.

## Historical M4A/M4B deferred boundaries

The paragraph below records that milestone’s boundary. M5/M6 and the later
project-setup/transfer routes described below supersede its UI and import status;
current delivery state is in [DEVELOPMENT_HANDOFF.md](DEVELOPMENT_HANDOFF.md).

This historical milestone boundary is superseded by later project transfer/editing and by workbook-import retirement (D-167). Original-source comparison remains pending.

## Corrective integrity and operator boundary

Workbook import operations were retired by ADR-089 (D-167).

## M5 baseline and delta boundary

- BaselineService validates a whole-project snapshot under the project lock. A stale
  observed sequence or duplicate snapshot is rejected; working sequence is unchanged.
- BaselineQueries reads exact membership IDs, pinned allocations, resource phase
  versions, and immutable revision context. Historical comparisons never follow
  mutable current pointers; cross-project baseline identifiers are rejected.
- domain/delta pairs stable work-package identity plus qualified component keys.
  One signed stored-value ledger supplies effort summaries; interacting estimate
  causes share one combined numerical driver and rounding stays explicit.
- Phase-target allocations and resource/phase-version demand have separate ledgers.
  Missing authoritative duration remains unknown. Tags and Change Set context overlap;
  nested hierarchy rows overlap as well.
- features/baselines supplies list, preflight/confirmation, comparison, historical
  input/marker details, Baseline details and the exact Contributions ledger as details-pane
  activities (D-137), Export ▾ and complete Markdown reports.
- POST routes require same-origin JSON and explicit validated browser-local actor headers. This
  prevents accidental cross-site writes; it does not provide authentication.
- scope:delta-demo --synthetic uses synthetic application-service seeding and normal mutation
  services. The M5 synthetic human workflow is accepted; the approved source review
  now has its own completed A/B reconciliation and browser evidence. Original
  non-censored validation remains separate.

## M6 editing boundary

- `contracts/editing.ts` defines input-only edit commands and coherent snapshot DTOs.
- The project editing route validates strict JSON, same-origin mutations and explicit
  browser-local actor headers, then delegates to `EditingService`. It rejects supplied
  derived totals, components, traces and actor identities.
- `EditingQueries` reads current editable inputs, controlled references and immutable
  historical phase pins at one coherent project sequence.
- `EditingService` uses existing project/planning services and maintained calculators.
  Every save retains the project-row lock, optimistic base IDs and idempotent receipt.
- `ProjectService.retireScopeSubtree` requires exact current scope and active-estimate
  base maps, then atomically appends retirement revisions and carries their component,
  allocation, lookup and resource records forward. It never recalculates history.
- `features/editing` supplies separate forms, server preview, explicit override and
  conflict review. Reapply is a deliberate client proposal based on freshly loaded
  revisions; the server still rejects any intervening change.
- Existing baseline membership is never altered by working-state edits. Unchanged
  pinned allocation/resource rows may carry forward; newly changed rows must use
  current phase revisions. No new calculator release or editing tables are introduced.
- Migration 0007 bounds the pre-existing deferred baseline ownership seal with
  materialized work-package and estimate-owner sets (ADR-027). This preserves exact
  membership/completeness checks while avoiding repeated scans under skewed statistics.

- `POST /api/projects`, alongside `scripts/ops/project-create.ts`, uses the ADR-019 atomic
  bootstrap transaction with an explicit named local actor. The route validates code and
  name before resolving the actor. Project creation and transfer import share a bounded
  per-code advisory lock and an in-transaction normalized-code check (case, width, spacing).
  Both return retryable `PROJECT_CREATE_BUSY` on lock timeout and 409 on a duplicate code.
- `POST /api/projects/import/preview` validates a header-only actor and writes no rows.
  `POST /api/projects/import/commit` replays receipts before analysis, binds the file SHA-256
  and preview fingerprint, requires every warning acknowledgement, and inserts the complete
  new project at sequence 1 in one transaction (ADR-052). Its `IMPORT` Change Set uses
  `MANUAL` provenance with a checksum reference and a `PROJECT_IMPORTED` event. Import,
  refresh and historical Legacy workbook import Change Sets are closed at insert (ADR-062, ADR-063). The
  shared manual-edit eligibility predicate also excludes older open file sets using their
  creation-sequence audit event; manual edits need a separate Change Set.
- `ProjectSetupService` handles `projectSetup.add` (ADR-046) through the existing
  project mutation protocol: one lock, sequence and receipt, and one audit event per
  new vocabulary definition. Single-entry seed services share the insertion helpers.

## Post-V0 configured calculators (#110)

[ADR-088](adr/ADR-088-installation-wide-configured-calculators.md) adds a fixed pure evaluator/definition validator
in `src/domain/calculators/`, global draft/publication service and artifact admission in `src/application/`,
bounded commands in `src/contracts/configured-calculators.ts`, and thin Node handlers in `src/app/api/calculators/`.
The existing catalogue, estimate preview/commit and historical parity paths share executable-artifact admission;
published database JSON alone is insufficient. No published built-in source/artifact is rewritten.

Migration `0019` adds configured definition/draft revision to global model versions and immutable attributed
`calculator_definition_events`. Global authoring uses bounded locks, draft CAS and request receipts independently
of project sequences; estimate application still locks its project and creates a normal Change Set revision.
The new schema participates in role provisioning, integrity fingerprints and whole-database backup/recovery.

The Calculators form and configured estimate inputs use existing modal/field/session components. Catalogue/Edit
queries expose the complete bounded definition, with shared publication admission across projects. New versions
never update existing estimates. Project export refuses configured estimates with an actionable backup message;
refresh analysis carries that refusal before commit, while strict transfer input validation rejects unsupported
models. Portable configured definitions are deferred rather than converted or omitted.

The demo probe reads the expected migration count from its clean recorded runtime journal, so a new schema
migration is checked correctly while older recorded demo revisions retain their own expected count.
