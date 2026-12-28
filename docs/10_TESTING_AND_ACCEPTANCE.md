# 10 — Testing and V0 Acceptance

Workbook import was retired on 2026-11-13 by [ADR-089 (D-167)](adr/ADR-089-retire-legacy-workbook-import.md). Legacy PSP calculations and stored provenance remain supported; future MCP-based imports are tracked separately in #152.

## Verification gates (D-148)

[ADR-082](adr/ADR-082-tiered-verification-gate.md). Two gates, chosen by
`scripts/gate.sh --base <revision>` from the changed paths and `config/gate/gate-map.json`
(steps: [ISOLATED_DEVELOPMENT_ENVIRONMENT.md](operations/ISOLATED_DEVELOPMENT_ENVIRONMENT.md#tiered-gate)):

- **Full gate:** `pnpm verify`, with path-selected unit coverage plus the recovery and browser
  tests. Record
  `reports/<milestone>/verification-run.json`. Required for every full-gate class (schema,
  services, route handlers, domain, imports, security, operations scripts, Docker, dependencies,
  the gate itself, shared code), unmapped paths, bundle heads and release tags, and nightly on `main`.
- **Fast gate:** lint, typecheck, `db:check`, the unit run without the files on
  `config/gate/slow-unit-tests.json`, one build and the browser specs mapped to the touched area
  plus the smoke set (`app-shell`, `scope-workspace`, `pane-item-editor`) from the independent
  `chromium` Playwright project. Record `reports/<milestone>/gate-run.json` (tier `fast`), which
  `evaluateCommandEvidence` never accepts as a full pass.
- **No application gate** for docs-only and rules-only changes (D-147).

Both tiers use `config/gate/gate-map.json` to select the five gate-tooling files and
the `release-update` and `release-cutover` groups (#442). The release groups also match
changes to their own files and fixture roots in `config/unit-test-groups.json`.
Product-only changes skip these suites. `--full`, release/RC heads and nightly gates
run all three. `scripts/gate.sh --plan` explains each decision.

Keyboard/focus UI paths (scope, shell, editing, help) run the keyboard/accessibility specs
in the fast tier (#142, after #139).

Formerly chained Playwright projects (backup, guided tour, project setup and admin, import,
refresh, configured calculators) run independently, each on its own cloned database and
assigned port (3110–3116). The backup tests start a fresh server process per test on port
3110 and share the backup clone. The fresh-server project uses its unseeded database and port 3102.
The fast gate selects mapped isolated projects in separate invocations after the main chromium
specs; full-gate path classes still select the full suite. A slow-list file must
protect only full-gate areas; `gate-slow-list.test.ts` derives its import closure and fails
otherwise. `gate-tier.test.ts` checks every repository path classifies, that unmapped paths fall
to the full gate and that the map names only independent specs. `gate-slow-list.test.ts` also holds the
fast-class guard, a static check of literal import specifiers (a computed specifier is not
seen): no fast file may carry `"use server"` or import a module that does, or value-import a
server area (services, schema, imports, runtime configuration, identity, route handlers,
scripts, migrations), a database driver or a Node built-in, and a fast file without
`"use client"` may not reach one transitively (type-only imports do not count); route handlers anywhere under `src/app` and the two
server-rendered pages (`src/app/page.tsx`, the baseline report page) are full-gate.

### Unit scheduling and fixture reuse (#8)

`pnpm test` remains the standalone unit command. In the full gate (#272),
`pnpm verify` runs lint, typecheck, `db:check`, `db:migrate:clean` and `audit --prod`
first, stopping on failure. It then runs unit→recovery and build→browser
sequentially on hosts with up to four available CPUs and concurrently on larger
hosts. See the [gate CPU budget](operations/ISOLATED_DEVELOPMENT_ENVIRONMENT.md#gate-cpu-budget-286)
for worker limits and recorded evidence. The verifier excludes the F-19 files
listed in `config/gate/performance-lane.json` from the first unit invocation.
In an unsharded gate, F-19 starts after unit and recovery pass. It can overlap
the browser lane from nine available CPUs and waits for that lane to finish
on smaller hosts. F-19 runs serially below eight available CPUs and uses one
fork and database clone per file from eight CPUs up. The two unit invocations
cover the same tests as a standalone `pnpm test`; neither overlaps another
Vitest run on `TEST_DATABASE_URL`. Recovery uses its own named source/target databases.
A unit or recovery failure leaves F-19 `NOT_RUN`. An e2e failure leaves F-19
`NOT_RUN` only in sequential lane mode. When recovery or sequential e2e blocks
F-19 after the unit step passes, the `pnpm test` row stays `NOT_RUN` and the
failed command records `FAIL`. Both lanes rebuild the recovery worker; its
per-checkout kernel lock has a 120 s wait limit and releases automatically on exit,
so their artifact publication cannot race in the Linux gate containers. Without
`flock` or on non-Linux hosts, standalone builds retain their unlocked behavior.
An unchanged emitted tree is not republished, preserving unlocked readers' directory
and file identities. Full-gate browser commands use per-run application/purge login
names; unit and recovery fixtures retain their original roles and assertions.

The reviewed `parallel` allowlist in `config/unit-test-groups.json` runs first in
three isolated forks without database setup. The opt-in `dbIsolated` allowlist
follows with a separate database per fork and uses the gate CPU budget to size its
pool. The serial projects run after clone workers finish and keep cluster-wide
role and database operations separate. New and unlisted test files go in the
shared one-worker serial project. Standalone `pnpm test` runs the F-19 files in
a final serial invocation. The projects use include lists and honor the fast
gate's CLI `--exclude` arguments.

The DB project migrates/provisions one disconnected template derived from
`TEST_DATABASE_URL` (`<testdb>_tpl`). Its setup file replaces `<testdb>_w<worker-id>` with a fresh clone for every file
and points the test, application and purge connection URLs at that clone before
loading test modules. The suffix uses the unique `VITEST_WORKER_ID` (plus one),
not the recyclable `VITEST_POOL_ID`. Watch reruns can restart the worker counter,
so replacement and ACL replay happen under the same advisory lock; with fork isolation each file has its own
fork/database. PostgreSQL copies schema/object grants but omits database
ACLs: the clone helper replays the template's catalog ACL, with no repeated role
provisioning. Global teardown drops only names matching those derived patterns;
a later run also clears those names before preparing a fresh template. It never
drops the base test database. A privilege-equality test checks the normalized ACL,
CONNECT/TEMPORARY rights for application, purge and PUBLIC, and in-database grants.

`unit-test-groups.test.ts` checks the exhaustive, disjoint partition and rejects
DB allowlist entries containing role/database DDL, role membership/provisioning,
subprocesses, cluster-wide backend/system/tablespace SQL, fixed database names or
DB-name rewrites in test/support code, un-rewritten database environment connections,
shared backup/fixed `/tmp` write paths, and directory traversal (including aliased
filesystem APIs and glob packages).
It follows literal value imports through local helpers and application modules;
type-only references cannot execute. Any supplied runtime application URL is
also rewritten; an absent optional URL stays absent. Fixed-name detection applies
to tests/support because production metadata/redaction patterns also name roles. Computed imports and SQL assembled from dynamic fragments
remain outside this static check, so allowlist changes still require review and
shuffled validation. The pure group retains its existing test-support import guard.

`config/unit-test-sequencer.ts` starts DB files by descending measured duration
from `config/unit-test-durations.json` (the recorded baseline revision and capture
source are recorded there). `--sequence.shuffle --sequence.seed=<seed>` overrides
file ordering with a deterministic seeded permutation and lets Vitest shuffle
tests, while preserving project order. The sequencer reads the original CLI/config
shuffle setting because Vitest 4.1.12 normalizes an object to its `tests` flag:
`--sequence.shuffle.files --sequence.shuffle.tests=false` shuffles files only;
`--sequence.shuffle.tests` alone leaves file ordering unchanged. File shuffle prints
one `[db-isolated shuffle]` line containing the seed and effective file order.
The original CLI setting uses a narrow adapter to Vitest's internal `_cliOptions`;
verify it against the installed source when upgrading Vitest. The serial include list is resolved when
configuration loads; restart watch mode after adding or renaming test files.

The integrity-audit suite builds its committed rich fixture once through services.
Before each case it restores every public table in a committed administrator-only
transaction, with trigger bypass local to that reset. PostgreSQL JSON text travels
directly back to PostgreSQL, preserving exact numerics; a one-time check proves all
seed rows round-trip. Each case receives fresh JavaScript values and service handles.
The existing schema-manifest assertion runs after every case, before the next reset.
Snapshot and CLI cases still observe committed state through separate connections.

The dense refresh performance fixture remains unchanged: data-only copies do not
preserve its statistics and physical history, and a database clone does not preserve
the warmed connection's plans. Both modes, accumulated history, timed work and all
F-19 budgets below stay intact.

Width-independent browser workflows use 1280×720. Geometry, overflow and responsive
tests retain their matrices. Of the 18 audit candidates, the amber focus-ring contrast
test retains both widths and themes because it also enforces a 2px minimum outline
thickness; therefore #8 removes 18 runs rather than 20. The callback bodies and retained
titles are unchanged. The browser dependency chain remains intact.

The gate wrapper copies a full `verification-run.json` into evidence only when its
`sourceRevision` equals the gated head. Missing, malformed or mismatched historical
records are omitted without hiding the gate's exit status.
Post a pre-#325 record from a checkout of that revision, or re-gate the head.

## D-113 vocabulary maintenance verification

`pnpm performance:diagnostic --vocabulary` is the isolated synthetic variant of the existing
runner. It requires the non-owner `APP_TEST_DATABASE_URL` on `scopesigma_m2b_test`,
authors one fresh 3,000-work-package project, accumulates 18 vocabulary revisions,
and measures as-of workspace and comparison reads. It records whole-operation and
actual COMMIT times separately; the existing 15-second bound applies to COMMIT,
including deferred checks. It does not replace the receipt-gated restored-source mode.
Current run: vocabulary-performance.json.

Migration tests cover immutable originals/backfill, guarded current mirrors, sequence
checks, real purge cycles, and pre-0012/0013/0014 backup restore before forward migration.
Historical reads reject ambiguous older import creation evidence rather than guess.
New imports emit stable-ID creation audits, so future dictionary existence is exact.

## D-089 phase context (ADR-045, M7 maintenance)

The current M7 gate adds `d089-resolution.integration.test.ts`,
`d089-upgrade.integration.test.ts`, pure resolution/ledger fixtures and
`d089-phase-follow.spec.ts` at 1440×900 and 1280×720. Cover stable grouping, 32→48 h
without owner saves, immutable captured history, both legacy/captured modes, stale
changed-association 409s, unchanged effective-context carry-forward and missing-resolution
integrity errors. Upgrade evidence checks unchanged old column contents/relfilenode,
old-runtime insert rejection, incompatible old reads and a real pg_dump/pg_restore
round trip preserving legs, bridge annotations, membership and seals.

`current-estimate-validation.integration.test.ts` now measures 3,000 mixed work packages,
estimates, allocations and quantitative assignments across shared phases. Test-only
instrumentation attaches assignments while imported owners are pending; all ordinary
integrity triggers execute. Normal and forced-custom/stale-statistics cases record
import, phase-edit and post-edit seal totals and actual COMMIT times (15-second bound),
workspace/planning query counts and Scope derivation before/after edits. Phase
edits create no dependent revisions. Diagnostic table options are restored in `finally`.
Run the complete isolated M7 quality command; delivery evidence records current results.
See [ADR-045](adr/ADR-045-phase-allocations-follow-current-phase-revision.md).

## F-19 standing large-fixture checks

Every standalone `pnpm test` and the full gate’s deferred F-19 invocation reuse the existing
large synthetic fixtures. Search the gate log for `F-19 `:

| Case | Test file in `src/application/` | Modes | Total budget | DB COMMIT budget |
| --- | --- | --- | --- | --- |
| Single scope edit and single estimate edit through `EditingService.execute` | `current-estimate-validation.integration.test.ts` | forced-custom-stale, normal | 5 s each | 1 s each |
| Baseline after those edits | same file | forced-custom-stale, normal | 30 s | 15 s |
| Dense refresh with accumulated revision history | `project-refresh-performance-forced-custom-stale.integration.test.ts`, `project-refresh-performance-normal.integration.test.ts` | forced-custom-stale, normal | preview 20 s; mutation 60 s | 15 s |
| Copy a 500-item subtree with estimates, allocations and resources | `project-copy-performance.integration.test.ts` | normal | preview 2 s, commit 5 s | — |
| Retire a 500-item subtree with 499 estimates | `project-retirement-performance.integration.test.ts` | normal | 2 s under the project lock, 40 SQL calls (set-based writes, #687) | Included in lock duration |
| Independent baseline seal with preceding small memberships | `baseline-sealing.integration.test.ts` | forced-custom-stale | 30 s | 15 s statement timeout |

Named budgets live in `tests/f19-budgets.ts`. The existing import/phase-edit
15 s COMMIT checks also print `F-19 IMPORT` and `F-19 PHASE_EDIT`. Refresh and
independent baseline-seal limits are unchanged. The current-estimate-validation
baseline total bound of 30 s is new: measured totals around 15 s leave about 2×
headroom. Its 15 s COMMIT bound is unchanged. The new single-item COMMIT bound is
1 s, compared with measured 2.6–12.6 ms. The new single-item total bound is 5 s: initial
shared-host diagnostics measured up to 755 ms for scope and 35 ms for estimate edits,
leaving over sixfold headroom. Timings are local regression checks, not a service guarantee. Each line
distinguishes service time from actual database COMMIT time. Custom mode forces
custom plans with controlled stale statistics (the ten per-row guards pinned by migration
0018 always use generic plans, as in production); normal editing/baseline measurements
use fresh statistics and automatic planning. Diagnostic table settings are restored.
Retirement measures from the successful project-row lock response through the COMMIT
response, including deferred checks. The SQL count covers client calls in that interval,
including COMMIT. Fixture setup and the retirement preview are outside both budgets.
The test also asserts that the project row is locked exactly once.

Investigate a failed budget before another gate attempt. Record host concurrency
(`docker ps`) beside measurements. Reproduce in full-suite database state: a fresh
single-file run lacks column statistics left by preceding tests and can understate
deferred validation cost. `scripts/dev/m7-performance.ts` remains separate diagnostic evidence. `--synthetic` requires the isolated application-role verification database; restored targets require a restore receipt. Workbook parsing/import measurements are retired by D-167. This script does not replace the standing checks.
Historical upgrade fixtures must restore current guard definitions after their
proof, so later performance files exercise the installed runtime rather than old SQL.

## Accepted product and reference policy

M3 was accepted by the user on 2026-09-30 at the verified revision recorded in
`reports/m3/user-acceptance.json`. ADR-024 makes the intended product authoritative;
the censored workbook is context. The source mapping and golden data have been
withdrawn from distribution. The synthetic regression matrix pins current published
code outputs; historical legacy parity checks below describe private evidence, not a requirement to reproduce source defects in the
product. Original non-censored reference comparison is `PENDING_REFERENCE` and must
record a source fingerprint, explicit mapping, and classified differences separately.

M4A browser checks use labelled synthetic PostgreSQL projects through validated
application services, including a 3,000-leaf fixture. Synthetic checks do not establish
original-source parity or customer approval. Desktop and compact-laptop workflows,
sequence-pinned reads, missing estimates, exact effort rollups, resource buckets,
keyboard navigation, project switching, loading/error states, and measured grid
performance must pass before the M4A human usability gate.

**Current H-1/H-2 evidence supplement, 2026-11-07:** the
clean M7 gate record
records exact clean `376cc7e` on `second-build-host`, exit 0; all nine commands PASS,
3,262 unit/integration + 110 recovery + 342 browser tests, clean migrations/schema
integrity and production audit clean. Its report-only overlay deviation is disclosed.
The Dell Linux deployment
records the same clean source, built image identities, 19 applied migrations and
live since `2026-11-07T21:19:47Z`, including R6/R11 release-image verification.
This satisfies H-1's recorded runtime provenance. H-2 remains partly until actual
V0 release-candidate selection/binding; H-6 owner approval and pilot evidence remain
separate. See the current criterion register.
Historical results below retain their original revisions and limits.

## Corrective evidence contract

Official `pnpm verify` records nine commands: `pnpm lint`, `pnpm typecheck`,
`pnpm test`, `pnpm test:recovery`, `pnpm build`, `pnpm test:e2e:gate`, `pnpm db:check`,
`pnpm db:migrate:clean`, and `pnpm audit --prod`. These cover database-backed Vitest,
separate-instance synthetic recovery, Playwright, build, Drizzle metadata validation,
clean migrations/schema integrity, and production advisory checking. Each row adds
its `lane`; the `pnpm test` row contains `steps` for `unit-without-F19` and
`f19-budgets`, with argv, timestamps, status and exit code. It passes only if both
steps pass. The record is written even after a spawn error. Per-lane output is kept
in `reports/<milestone>/lanes/{fail-fast,unit,e2e,f19}.log`, with `[lane]` prefixes on
console lines. The fast tier is unchanged.
Missing database or recovery configuration fails before any command runs; checks
cannot be skipped. Recovery requires `SCOPESIGMA_COMPOSE_PROJECT=scopesigma-dev-*`
and explicit URLs on `postgres` (source) and `recovery-test-postgres` (target/application),
port 5432, maintenance database `postgres`, without URL query overrides. Only
`compose.isolated.yaml` supplies this wiring to `quality` and starts the healthy
gate-only recovery dependency. The persistent `recovery-postgres` used by D-081
drills is never a gate target or dependency. The documented gate refuses base/live
configuration because it lacks that marker and wiring. This assumes a trusted
operator: deliberately injecting the marker and URLs with `-e` is outside the guard.
The same guard runs before a direct `pnpm test:recovery`. Before resetting either
side, setup also checks that the target has no template other than `template0`/`template1` and that every non-template target database other than
`postgres` matches the suite-owned pattern
`^scopesigma_restore_((fail|warn|password|allowed|grants)_)?[0-9a-f]{32}$`.
An unrelated name refuses the whole reset; otherwise only matching target names
and the unchanged five source fixture patterns are dropped. See
[isolated development](operations/ISOLATED_DEVELOPMENT_ENVIRONMENT.md) for disposable target
lifetime and [the recovery runbook](operations/RECOVERY_RUNBOOK.md#repeat-the-synthetic-recovery-proof)
for retaining synthetic artifacts. The restore code still rejects stale purge credentials.
`reports/<milestone>/verification-run.json` records actual command outcomes and
timestamps with `SOURCE_REVISION` and `SOURCE_DIRTY` supplied by the operator.
`VERIFICATION_MILESTONE` defaults to `m7`, the current record; older values only select historical directories. Never treat file existence
or a test filename as proof of execution.

Negative regressions must reject late inserts into revision-owned collections and
sealed baselines, stale/retired membership, incomplete snapshots, fabricated calculator
outputs, mismatched managed lookup contents, and privileged SQL from app credentials.
Pinned-query tests mutate between reads. Independent accepted CSV component goldens
cover both calculator releases; the separate base matrix checks all 50 type/size cases.
Workbook reader, formula-translation and commit-binding regressions were retired with
that importer by D-167. The SQL historical-provenance fixture proves existing projects
still open with their source references through the application read services.

M3 reporting now checks invented domain fixtures: exact calculation replay,
component/phase/project reconciliation, synthetic hierarchy and the command manifest.
An absent command manifest yields NOT_RUN. An executed manifest requires a gate
record with matching head, source revision and performance-lane decision. Missing
or mismatched gate evidence yields FAIL. Synthetic PASS does not establish
original-source comparison, business hierarchy approval, UI acceptance or pilot value.

## Test layers

### Vitest lint and case budget (#438)

ESLint checks assertion presence and shape, duplicate titles, conditional
assertions, and disabled or focused tests in Vitest files. Existing exceptions
are capped per file and rule in `config/gate/vitest-eslint-allowlist.json`.

The gate reports Vitest's runnable case count and never warns about it (D-196). The reviewer guidance is 10
added cases for S tickets and 25 for L tickets. Adding a test requires no baseline-file edit.

A pure calculation test that only asserts repository file text with `toContain` or `toMatch` needs a
`// Safety contract: …` comment naming the invariant. The same source check warns for other tests.
It still rejects expected literals that repeat the current package version.

The gate records measured unit case durations and compares them with `config/gate/test-budget-timings.json`.
It flags cases exceeding both double their baseline and the baseline plus three seconds. See `unit-timings.json`
under the gate evidence directory for fast gates or under its `lanes/` directory for full gates. The F-19 lane
writes `lanes/f19-timings.json`. The wrapper records step durations in `gate-timings.json`. A 60-minute overall deadline bounds a hung gate.

### Verification of user test guides

Before handing over a guide, check its exact labels, button locations, prerequisites,
steps and expected results against the current application. Preserve the numbered
walkthrough as repeatable browser tests where practical. The M6 implementation is
`tests/e2e/m6-user-guide.spec.ts`: every guide step runs through visible controls at
1440×900 and 1280×720, with per-step results and screenshots in isolated practice
projects. Do not reset a user's working project to repeat a guide.

When the user delegates these checks and authorizes continuation, record the actual
automated results and proceed within the approved milestone scope. Keep personal
usability judgment and unavailable external evidence distinct. Retain a concrete
manual guide with starting state, approximate duration, numbered actions/results,
evidence limits and failure-reporting instructions for optional review.

### Template acceptance (#604)

The project access integration suite covers Owner-only template settings, the
attributed revision and replay, implicit read access, hidden templates, and the
route access registry. It also checks that project creation copies the current
scope and phase hierarchy with fresh target identities and creator-only
ownership. The copy preview must reject a changed source before inserting and
accept a new preview of its current state.

`project-template.spec.ts` exercises local mark and unmark, project creation
from a template, library search and insertion at desktop width in light mode
and at compact-laptop width in dark mode.

### Domain unit tests

Pure tests for:

- every calculator formula and lookup path;
- decimal precision and source-defined rounding;
- component total reconciliation;
- percentage allocation residual handling when required;
- hierarchy rollups;
- baseline delta arithmetic;
- driver grouping;
- customer-visible code/path labels;
- reader fuzz/property tests (N4, `*.fuzz.test.ts`, fixed seeds from
  `src/shared/testing/seeded-random.ts`): retained JSON project transfer and refresh
  readers receive truncated/garbled input, wrong types, hostile nesting, limit-boundary
  sizes, invalid Unicode, BOMs and non-canonical numbers. Each input must succeed or
  produce an explicit bounded refusal, without silent numeric coercion. Workbook ZIP/XML
  reader fuzz tests are retired by D-167. Customer XLSX export retains ZIP/XML output tests.

### Schema and migration tests

Verify:

- clean migration up/down policy as supported;
- immutable revision constraints;
- published model/lookup immutability;
- composite project isolation;
- UUID/revision uniqueness;
- one revision per entity/sequence;
- one active estimate per work package;
- no estimate on a group;
- work package remains leaf;
- cycle and active-under-retired rejection;
- allocation uniqueness and phase-revision ownership;
- baseline uniqueness per sequence.

### Application-service integration tests

Verify:

- project lock is acquired first;
- mutation increments one project sequence;
- stale base revision returns 409;
- idempotent retry returns the committed result;
- failed transaction leaves no receipt/revision;
- imports reject stale preview sequence;
- baseline captures one coherent state;
- baseline creation does not mutate working state;
- title-only edit carries tags, dimensions, components, and allocations as applicable;
- retirement subtree is atomic.

### Browser tests

The axe smoke suite uses five entry files under `tests/e2e/`: `axe-smoke.spec.ts`
(workspace), `axe-editors.spec.ts`, `axe-reports.spec.ts`, `axe-admin.spec.ts` and
`axe-diagnosis.spec.ts`. Shared registration in `axe-workflows.ts` retains the
screen/dialog assertions. Main screens run at 1440×900 in both themes; Diagnosis
also covers 1280 and 390 px. WCAG 2.0/2.1/2.2 A/AA axe tags fail on serious or
critical violations. This regression check does not establish WCAG conformance
or replace keyboard and screen-reader testing.

The nightly gate selects all axe partitions with `axe-` and runs 12 audit cases
with best-practice tags (`A2_AUDIT=nightly`): six complete-ledger cases at
1920×1080, 1440×900 and 1280×720 in both themes, plus six Diagnosis cases at
1440, 1280 and 390 px in both themes. Audit mode registers the ledger in the
workspace entry and Diagnosis in its own entry; the other partitions return
without duplicating the ledger. To repeat in an isolated quality container after
`pnpm build`, run
`A2_AUDIT=after A2_AUDIT_DIR=reports/private/axe pnpm exec playwright test --config config/playwright.config.ts axe- --project chromium --workers 1 --retries 0`.
Dismissal follows ADR-075 §5.4: close visible hover/focus help with Escape first,
then require Escape to close the editor (and return focus to Add for both Add
editors). The long run can leave the pointer over Position help at 1280; this is
intentional help-layer behavior, covered in `field-help.spec.ts`.
Keep evidence outside Git. `A2_AUDIT_SCREENS` optionally selects comma-separated
screen names for diagnosis; omit it for acceptance. `A2_AUDIT=before` records
violations without failing and is never the nightly mode. See docs/11 "Nightly
full gate" for scheduling, logs and gate-red reporting.

Verify:

- project selection;
- hierarchy expansion/search/filter;
- Scope/Estimates switching;
- details pane tabs, splitter and persistence;
- Change Set chooser and item editor in the details pane (resume after the choice, Cancel focus,
  inline discard, fixed footer at 1920 light and 1280 dark, one-row amber bar at 1280×720);
- estimate editor in the details pane (`pane-estimate-editor.spec.ts`: 720 px column docked at 1920
  light and in the D1 full-width view at 1280 dark with Back to grid, fixed Preview → Cancel → Save
  footer with 9px gaps and the form link, estimateWidth persistence, Calculation tab after save,
  conflict panel with an override and allocations at 1280×720, lost-response retry); the D-133/D-134
  numeric checks in `editing.spec.ts` run against the pane host;
- phase list, phase editor and retirement review in the details pane (`pane-phases-retirement.spec.ts`:
  wide activity, Close → Add phase, Cancel → Save phase and Refresh preview → Cancel → Confirm retirement
  footers with 9px gaps and form links, fixed footers at 1920 light and 1280 dark, phase saves and Cancel
  returning to the phase list with focus on the saved or launching phase, existing-phase 409 reapply,
  D-089 unchanged item and estimate revisions, guard and read-only draft, retirement subtree with
  revisions, conflict → refreshed preview and renewed acknowledgement, surviving-ancestor focus);
- baseline creation and comparison;
- Baselines layout and pane activities (`baselines-pane.spec.ts`): Baseline details at the viewing
  width and Contributions as the wide activity at 1440×900 and 1280×720, non-modal, focus return,
  binding to project + A + B + metric + selection, Scope pane open state unchanged; Export ▾;
- View/Edit mode;
- single-item save;
- stale-conflict flow;
- manual phase entry/allocation;
- compact-laptop layout.

## Golden Excel parity matrix

| Level | Acceptance |
|---|---|
| Input/lookup | Parsed values and selected lookup rows match approved source evidence |
| Component | Every supplied component result matches at approved scale |
| Work package | Expected, contingency, buffer, quoted, and trace reconcile |
| Phase | Every supplied phase allocation matches |
| Hierarchy | Every supplied node total matches |
| Project | Issued project total matches exactly |
| Baseline delta | ScopeΣ A/B net delta matches the recorded changes between two coherent project baselines |
| Driver reconciliation | Sum of detailed contributions equals every reported summary delta |

## Required calculator boundary cases

At minimum, fixtures cover:

- minimum/maximum T-shirt sizes;
- each work-package type;
- integration and safety combinations;
- reuse 0%, boundary values, and 100% where valid;
- zero, blank, and missing values;
- each overhead/documentation/testing branch;
- risk/likelihood boundaries;
- commercial-buffer options;
- manual overrides;
- locale-specific numbers;
- different phase-import locale/date/duration profiles and ambiguous-value rejection;
- intermediate rounding boundaries;
- phase split across one and several phases;
- percentage splits such as thirds/sixths if the source uses percentage allocation.

## Baseline integrity acceptance

- baseline creation locks project state coherently;
- baseline membership equals the exact active state at `snapshot_sequence`;
- every active work package has its current revision included;
- every active estimate/phase included belongs to the same project;
- every included work package has included active ancestors;
- historical baseline queries never follow mutable current pointers;
- creating another baseline without a project change is rejected.

## Delta acceptance

For each supported metric:

```text
B project total - A project total
= sum of work-package contributions
= sum of major-driver contributions
```

Tests include:

- added work package;
- removed work package;
- value change;
- moved work package with unchanged value;
- renamed and renumbered item;
- model/lookup change;
- phase-allocation-only change;
- commercial-buffer-only change;
- estimate replacement with matching components;
- project total unchanged despite structural move;
- customer code/path changed between baselines.

## Data integrity acceptance

- no hard deletion within a project; only the approved password-gated, backup-first
  purge of a whole hidden project is allowed (D-103/D-107);
- revisions cannot be updated after insertion;
- published definitions cannot be edited;
- cross-project associations fail;
- a display-code change keeps the same stable ID;
- a moved item keeps the same stable ID;
- no active node sits below a retired node;
- a group cannot own an estimate;
- a work package cannot have children;
- phase allocation cannot reference the wrong phase revision;
- resource requirements cannot cross projects or attach to a group;
- quantitative resource assignments pin a phase revision in the same project;
- each positive FTE assignment is accepted independently and is not sum-constrained;
- `PLC 20%` plus `Admin 10%` resolves to `0.3 FTE`, not a validation error;
- a `Service 200%` assignment resolves to `2 FTE`;
- qualitative resource assignments are excluded from numeric FTE totals;
- derived resource-demand hours require authoritative phase working hours;
- calculated outputs cannot be directly edited except approved explicit override;
- import preview never persists project state.

## Concurrency acceptance

Simulate two clients:

1. both load revision R1;
2. client A saves R2;
3. client B attempts save from R1;
4. server returns 409;
5. current R2 is unchanged;
6. client B can reload and deliberately reapply;
7. repeated network request with the same request ID does not create another revision.

Also verify independent projects can commit concurrently.

## UI acceptance

- The Scope tab avoids irrelevant calculator columns;
- The Estimates tab exposes all relevant inputs/results for the selected profile;
- first columns remain readable during horizontal scroll;
- hierarchy is virtualized;
- estimate type is understandable without color;
- selection/filter context survives view switch;
- the docked details pane does not lose grid context;
- application opens in View mode; after a save Edit stays active until View is
  selected (D-100);
- named browser-local attribution is required before Edit; visible assurance labels
  are omitted and the UI never claims authentication (D-097);
- no deferred feature appears as an active control.

## Backup and restore acceptance

- `pg_dump` backup script succeeds;
- restore into a fresh database succeeds;
- restored baselines, memberships, calculations, and reports match source database;
- restore instructions are tested on a database/environment that did not create the backup;
- reports are explicitly labelled as reports, not backups.

## Performance validation

Measure rather than guess.

Use:

- largest supplied project;
- synthetic hierarchy at least several times larger;
- realistic component/allocation counts.

Record:

- coherent project load;
- expand/collapse/filter;
- switch to the Estimates tab;
- single-item recalculation;
- baseline creation;
- A/B comparison;
- import preview/commit.

V0 is accepted when the real project is comfortable on the user's normal laptop and no operation blocks the UI without clear progress/feedback.

## Final V0 acceptance checklist

- [x] Supplied censored-source mapping approved, including explicit root fallbacks (M5 source package)
- [x] M3 calculator/model evidence accepted under ADR-024; original-reference comparison remains separate
- [x] Approved source phase/hierarchy/project mapping verified; no claim of unavailable original-source parity
- [x] Two coherent source-derived baselines created (SOURCE-REVIEW-A/B)
- [x] Delta and drivers reconcile exactly for all five metrics
- [x] Daily View accepted by user (2026-10-01, labelled synthetic examples)
- [x] Calculation Review accepted by user (2026-10-02, labelled synthetic examples)
- [x] M5 guided Baselines & Delta workflow accepted by user (2026-10-03, all 15 synthetic-example steps; approved source-derived A/B demonstration subsequently verified separately)
- [x] Conflict path verified, including actual two-tab conflict and explicit reapplication
- [x] Backup and clean restore verified on a separate PostgreSQL instance
- [x] All eight quality commands pass in the final M7 run
- [x] Known limitations documented in the private operating record
- [x] Initial internal platform scope explicitly approved as Windows with Linux containers (D-063 / ADR-031, 2026-10-03); amended 2026-10-17 to the Dell Linux host (D-079 / ADR-039); local deploy scope is now clarified by D-171 / [ADR-092](adr/ADR-092-local-deploy-on-any-docker-host.md): any Docker host via `scripts/deploy.sh` or `scripts/deploy.ps1`, Windows Docker Desktop supported for local use/testing but **NOT VERIFIED** until the owner's Windows test passes; no macOS support claim
- [x] Backup owner self-appointed and Policy A approved; interim local/downloaded artifacts recorded under D-065 / ADR-032
- [ ] Independent backup storage/retrieval proof — DEFERRED BY OWNER under ADR-032, not verified or silently satisfied; required before pilot approval (D-081)
- [x] Candidate source and generated migrations committed; verification linked to `e539b3a` in `reports/m7/git-delivery-2026-10-03.json`
- [x] Subsequent ADR-033 browser backup workflow verified in a separate run at `a9d663c` with `sourceDirty=true`; the Git handoff binds its later committed candidate and earlier M7 PASS results remain historical
- [x] Final owner release approval and approved release identity recorded — the owner, 2026-11-08, D-144 / H-6 approval of `fe69b66`

The technical checks above passed on Windows with Linux containers on 2026-10-03.
Those historical checks do not themselves declare final V0 acceptance or personal usability/pilot value.
Final V0 approval is recorded separately above under D-144; pilot start remains a separate owner approval.
V0 acceptance was closed on 2026-11-11 (D-152, close-out record); no criterion status changed.
Original non-censored reference validation remains `PENDING_REFERENCE` under ADR-024.

## M5 technical evidence — 2026-10-02

The complete quality run passed lint, typecheck, 98 Vitest unit/integration tests,
20 Chromium browser tests, production build, Drizzle metadata check, clean migrations
and schema integrity, and production dependency advisory checks. The source is HEAD
59ebfe8f6edd962a64a12b0f18f8555174b07c10 plus the uncommitted working changes; the
manifest explicitly records sourceDirty=true. No new migration or dependency was added.

Evidence root:
`reports/private/delivery-evidence/2026-10-03-historical-reference-copy/m5/`

- run3/verification-run.json: actual eight-command outcomes/timestamps.
- run3/browser/delta-reconciliation.json: every summary checked against its exact
  signed legs for all five metrics; reversed/self comparisons and unchanged project
  sequences checked. Tags and Change Sets remain non-additive.
- run3/browser/delta-checks-desktop.json and delta-checks-laptop.json: 1440x900 and
  1280x720 workflow, page identity, visible content, no framework overlay or relevant
  console errors, exact drill-down matches, report download, and no page overflow.
- Browser creation test: named missing-estimate blocker, stale confirmation rejected,
  revalidated creation succeeds, duplicate sequence blocked, working sequence unchanged.
- run3/browser/baseline-performance.json: 3,000-leaf synthetic project preflight
  236 ms, baseline creation 3,250 ms, same-baseline historical comparison 754 ms.
  This measures 3,031 scope nodes and 6,000 signed legs, not a real-project SLA.
- ScopeSigma-M5-synthetic-report.md and live-comparison.json: saved report and exact
  live DEMO-M5 records. The current synthetic regression uses expected delta +97.5 h
  and quoted delta +114.46875 h. No real workbook
  rows were imported. The original-reference and real-project M5 gates remain open.

The flow under test is: project selection → Baselines & Delta → A/B metric selection
→ summary and historical-detail drill-down → exact reconciliation and report.
Browser plugin was not available, so the repository Playwright workflow was used.
The live in-app browser at http://127.0.0.1:3000/ was additionally checked for the
correct selected example, totals, and combined-change exact match, with no error/warn
logs. Its download-capture automation timed out; export was verified in the standalone
Chromium tests, and the same report renderer saved the live record report separately.
These are technical/synthetic checks, not human acceptance or original-source parity.

## M5 user acceptance — 2026-10-03

The user reported all 15 steps in `docs/archive/M5_USER_TEST_GUIDE.md` passed and requested
the next steps. `reports/m5/user-acceptance.json` preserves that declaration with
`LOCAL_UNVERIFIED` attribution. The 2026-10-03 follow-up technical run passed all
eight commands, including 98 unit/integration and 20 browser tests; its manifest is
preserved in `reports/m5/acceptance-verification-2026-10-03.json`. Those commands were
not rerun when recording this acceptance.

This closes the guided synthetic user-workflow review. At that checkpoint the
source-derived A/B demonstration and original-source validation were separately
pending; subsequent evidence is recorded below without rewriting that declaration.

## Approved source baseline demonstration — 2026-10-03

The owner approved a separate censored-source import and coherent A/B demonstration.
Its source values, exercise changes, row-level answer keys and comparison report are
private and are not distributed. The published code regression suite uses invented
inputs and makes no original-source parity claim. Validation against an original
non-censored reference remains a separate pending evidence pass under ADR-024.

## M6 editing evidence — 2026-10-03

The current command outcomes and limits are recorded in
`reports/m6/implementation-verification-2026-10-03.md` and
`reports/m6/verification-run.json`. The synthetic browser workflow exercises scope
carry-forward, server-calculated estimates, preview validation, resources above
100%, qualitative assignments, historical phase pins, explicit overrides, creation,
atomic retirement, real two-tab conflicts, individual-input reapply and lost-response
idempotent retry. Stale retirement refresh requires a new acknowledgement.

`docs/archive/M6_USER_TEST_GUIDE.md` provides the exact 14-step acceptance workflow in the
untouched DEMO-EDIT practice project. The user subsequently delegated execution
and authorized continuation under ADR-028. All fourteen steps passed at both
1440×900 and 1280×720 through actual browser controls, with separately recorded
per-step results and screenshots. See `reports/m6/delegated-verification-2026-10-03.json`.
This is delegated automated workflow verification, not personal human testing.
M7's local technical verification subsequently passed; its remaining release gates
are listed in the private operating record. Deferred distribution-rule/audience-view
features remain unimplemented.

## M7 local technical evidence — 2026-10-03

The final `reports/m7/verification-run.json` records eight passing commands,
including 131 unit/integration tests and 29 browser tests. It includes the fourteen
M6 guide steps at both desktop and compact-laptop widths, keyboard/modal checks,
loading/error/retry states, current-estimate and baseline-closure integrity cases,
schema verification and clean migrations through 0009. Two additional browser tests
passed against the standalone built runtime and restored source project, covering
Daily View, Calculation Review, all five comparison metrics, six comparison views,
exact contributions and an actual report download. No browser writes were attempted.

`reports/m7/recovery-verification-2026-10-03.json` records the final backup and fresh
restore on a separate PostgreSQL instance: all 36 tables, seven baselines and 25
reports match. The synthetic recovery proof also verifies a concurrent later write
is excluded, an existing target is refused, application privileges are restricted,
historical rewrites fail and an existing role password is unchanged. The independent
`reports/m7/live-preservation.json` confirms all live application rows, project
sequences, baseline snapshots and reports survived the integrity migrations unchanged.

`reports/m7/performance.json` records 40 measurement groups on the approved source
copy and a mixed 3,000-work-package fixture. On the source copy, the final browser
project selection/render took 198–248 ms. The larger
fixture imported in 11.8 s and created a baseline in 2.8 s in the normal-planner
service measurement. Service, pure-domain and browser measurements remain distinct;
read samples number three, write samples one, and caches were not reset. These are
local observations, not an SLA or human laptop-comfort acceptance.

See `reports/m7/implementation-verification-2026-10-03.md` for fixes, failed-run
history and exact evidence references. The original run recorded uncommitted changes;
the subsequent delivery record binds that verified code to candidate `e539b3a` without
rewriting historical test metadata. Policy A and the requesting owner's backup/recovery
responsibility were subsequently approved; off-device evidence is explicitly deferred
under ADR-032. The ADR-033 browser workflow subsequently passed the separate checks
recorded below; the subsequent Git handoff
records source delivery. Alternate cover and final release
acceptance remain open. That historical run used Windows/Linux containers under
D-063 / ADR-031; the current release platform is the Dell Linux host under
D-079/D-080 / ADR-039. Windows and macOS are NOT VERIFIED for current revisions. Targeted
keyboard/focus checks do not constitute a comprehensive accessibility certification.

**Current platform scope (2026-11-15, outside this historical record):** D-171 /
[ADR-092](adr/ADR-092-local-deploy-on-any-docker-host.md) permits local deploy on any
Docker host through `scripts/deploy.sh` or `scripts/deploy.ps1`. Windows Docker Desktop is
supported for local use and testing but remains **NOT VERIFIED** until the owner's Windows
test passes. Linux x86_64 remains the verified production and release-bundle platform; no
macOS support is claimed.

## Subsequent M7 browser backup evidence — 2026-10-03

Browser-backup verification
records all eight required quality commands passing, with 146 unit/integration and
32 browser tests, at `a9d663c` with `sourceDirty=true`. Five separate recovery tests
passed; earlier scratch-mount failures remain retained. Actual downloads passed at
1440×900/light and 1280×720/dark on the built non-root runtime and on the active
application at port 3000. The exact downloaded synthetic pair restored on the
separate instance with 36 tables, 12 baselines and 55 comparison reports; the exact
live pair restored with 36 tables, seven baselines and 25 reports and matched the
earlier live recovery manifest. Live provisioning preserved the role and added only
the required read grants; no migration or project mutation ran. Independent storage
remains deferred. These fresh results do not approve the release or start the pilot.

Before running examples, replace angle-bracket placeholders with the installation values
kept in the private site record (available to the operator).
