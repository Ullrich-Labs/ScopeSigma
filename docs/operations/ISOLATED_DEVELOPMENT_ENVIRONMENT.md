# Isolated development environment

[ADR-039](../adr/ADR-039-dell-linux-release-and-production-runtime.md) separates
development worktrees from the built live runtime. Use this workflow in a linked
Git worktree outside the served checkout. It creates a separate Compose project,
network, PostgreSQL storage and operations image. No live images or database are
used. There is no product or schema change.

The [Mac gate host](MAC_GATE_HOST.md) runs the gate from its Linux VM. The isolated
setup script also supports macOS system Bash 3.2, BSD `stat` and `netstat` with a
local Docker endpoint. Task cleanup remains Linux-only. The application runs anywhere Docker runs. Windows (Docker Desktop,
Linux containers) is supported for local use and testing through `scripts/deploy.ps1`;
Linux x86_64 remains the verified production and release-bundle platform (D-171 /
[ADR-092](../adr/ADR-092-local-deploy-on-any-docker-host.md)). Windows local deploy is
**NOT VERIFIED** until the owner's Windows Docker Desktop test passes. For that
separate local path, see [Local deploy](../../README.md#local-deploy-any-docker-host).

## Initialize and inspect

Run from the development worktree root, with Docker Engine, Compose, Python 3, Git with
`git worktree list --porcelain -z` support, and `ss` (Linux) or `netstat` (macOS). pnpm 11.28.9 comes from the images; no host pnpm install is needed.
Development and quality retain their tooling; migration and operations retain
pnpm for their package commands. The standalone `runtime`/`pilot` has no package
managers or curl: use Node `fetch` for its in-container HTTP checks, and host curl
for host probes. Browser backups use its PostgreSQL 19 clients and tar/gzip.
The working PostgreSQL 19 database uses `scopesigma_postgres19_data`, and the
recovery drill uses `scopesigma_recovery_postgres19_data`. These project-owned
volumes are separate from the volumes used by PostgreSQL 18.
Clear exported Compose settings so they cannot override the worktree's `.env`:

```bash
unset COMPOSE_PROJECT_NAME COMPOSE_FILE COMPOSE_PROFILES
unset SCOPESIGMA_PORT SCOPESIGMA_UID SCOPESIGMA_GID SCOPESIGMA_OPERATIONS_IMAGE
unset SCOPESIGMA_ISOLATED_OWNER_TOKEN
scripts/isolated-dev-env.sh init
scripts/isolated-dev-env.sh check
docker compose config
```

`init` writes a gitignored, mode-600 `.env` with local-only credentials and honest
`UNRECORDED` / `UNKNOWN` source metadata, and creates the private backup directory
as the host user before Docker can create it as root. The project is
`scopesigma-dev-<sanitized-worktree-basename>`; use unique worktree basenames on the
host. A fresh `init` refuses a name already in use by a Docker container, volume
or network, even when no containers are running. It also checks for competing
worktrees registered in the same repository. Choose another basename or clean up
the old environment from its owning worktree before retrying.
`init` selects the first port in 3400–3499 absent from both listening sockets and
container publications. `init --port 34xx` selects a specific available port.
`init --force` replaces only a file bearing `# scopesigma-isolated-dev-env` and
checks that any existing resources belong to that worktree. To reuse resources
without owner labels, it requires a local Docker endpoint and a container with
the current worktree's path.
Main checkouts are refused independently. Served trees are refused by the local
`.scopesigma-served-checkout` marker (also the pre-cutover `.scopedelta-served-checkout`) or the host-shell `SCOPESIGMA_SERVED_CHECKOUTS`
override ([setup and deploy check](../11_OPERATIONS_BACKUP_AND_SECURITY.md#served-checkout-guard-marker)).
The marker is per working tree and is never copied into linked task worktrees. Port checks are a snapshot;
another process can claim the selected port before startup.

`init` also creates absent `node_modules` and `.next` mountpoint directories as the host user, refuses symlinks, and warns with manual cleanup instructions when an existing directory belongs to another UID.

Check that the project name starts with `scopesigma-dev-`, the app publishes only
the chosen loopback port, PostgreSQL has no host port, and the operations image is
`<project>-operations:local`. Never substitute `scopesigma-site-main`, port
3000, live override files or live image tags. Keep these commands in this worktree;
do not pass alternate `-p`, `-f` or `--env-file` arguments.

## Start and verify

For an environment created before owner labels were added, interactive
`docker compose up` may offer to recreate a volume because its labels changed.
**Answer no.** Answering yes deletes the existing volume and its data.
`init --force` warns when it finds legacy resources it can verify.

```bash
docker compose up -d --build --wait app
VERIFICATION_MILESTONE=m7 docker compose --profile tools run --rm --build quality
```

Open `http://127.0.0.1:<port>` using the port printed by `init`.

For two-device full verification and the shared quality dependency cache, see
[Sharded gate](SHARDED_GATE.md).

### Tiered gate

The unit test runner uses [the test platform inventory](../../config/test-platforms.json)
to distinguish portable tests, rewritten tests and the Linux platform layer. Its 35
entries cover all 21 distinct suite failures from prototype #537 and related files
reviewed for Linux references. The operating system and architecture are those of
the Node process running Vitest. Docker on macOS therefore runs the Linux selection.

Declare a whole-file OS dependency in the inventory with `class: "inherently-linux"`
and `requires: "linux"` or `"linux-x64"`. Vitest removes an unavailable file from
its project's includes before setup. On mixed files, use `platformCasesUnavailable`
with the inventory entry and mark just the affected cases with Vitest's `skipIf`.
Keep data assertions in the portable suite when the requirement belongs to a fixture.
A missing Linux prerequisite on a supported host still fails its test.

Platform exclusions emit JSON lines with `status: "NOT_RUN"`, file, requirement, and
detected host. Whole-file exclusions describe the eligible platform layer and appear
in the combined grouped-unit JSON under `platformSkips`. Mixed files also show the
skipped assertions in Vitest's normal summary. Native test runs give partial coverage.
Use `TZ=UTC` for native verification to match the Docker test timezone. The
Retry-After asctime case depends on that timezone. The authoritative gate remains the Linux Docker gate. Its x86_64 run covers release
preflight, cutover, the two updater preflight cases and the installed production
license closure.

The quality image does not install PowerShell (`pwsh`), so the PowerShell execution
cases in `src/verification/local-deploy-scripts.test.ts` are host-only and run only on
POSIX hosts with `pwsh` on `PATH` (static contract and Bash execution tests always run
in the gate). When `pwsh` is absent, the gate prints a one-line notice naming the
skipped PowerShell test count and reason, and records it under `hostOnlySkips` in
`gate-run.json` and `verification-run.json`. To run the PowerShell deploy-script
coverage on a host with `pwsh` installed:

```bash
pnpm vitest run src/verification/local-deploy-scripts.test.ts
```

The Docker gate reads the Linux container's CPU and memory budget. For optional
per-host caps, measured memory budgets and retries, see [Gate host profile](GATE_HOST_PROFILE.md).

The documented command for agents (D-148 / [ADR-082](../adr/ADR-082-tiered-verification-gate.md)),
from the task worktree with the task's recorded base. The host needs Node.js
(from the repository's supported range), Git, Bash, Python 3 and Docker Compose.
On Windows use Git Bash with `python3` on PATH, or run from WSL 2. The same host
prerequisites apply to nightly and sharded workers. Windows host execution has
not yet been verified.

```bash
scripts/gate.sh --base <recorded base>            # computed tier: none, change or full
scripts/gate.sh --base <recorded base> --plan     # print the tier and reasons only
scripts/gate.sh --base <recorded base> --full     # bundle heads and release tags
```

Before starting verification, the gate checks repository file names and contents for
known former product names, the former GitHub handle and private host names (D-173,
#268). It scans tracked files and non-ignored additions in the worktree, including
case variants inside longer strings. It reports the path, line and category, masking
a matched identifier in a file name. The check also applies to records-only changes
and sharded verification. `--plan` runs this inventory check and prints the tier and selection.

The former-name policy records whole-path
exceptions in `allowedRecords`. These cover the changelog, decision register,
handoff, ADRs, archived docs, private installation record, past release notes and
logs. These are SHA-256 digests of repository-relative paths with a trailing
slash for directories and no trailing newline. The policy is private to this
repository and omitted from public snapshots (#711); when it is absent, the gate
skips the former-names check with a clear message.

Other pre-existing references, including the private repository URL and cutover
compatibility identifiers, are pinned in `existingLines`. The key is the digest
of the repository-relative file path. Each value permits one occurrence of the
exact line, hashed without its LF or CRLF terminator. Remove the corresponding
digest in the same change as cleaning up, moving or deleting the line or file.
The gate fails on unused digests, including ones for missing files.

Keep new denied values in the policy as the first two lowercase ASCII characters,
the identifier length and the SHA-256 of the full lowercase identifier with no
trailing newline. The digest avoids embedding a literal in Git. It is a matching
mechanism for known values. The release snapshot has its own publication checks.

The quality image has no `.git`, so the script computes the changed paths on the host
(`git diff --name-only <base>...HEAD`, uncommitted and untracked paths) and passes them,
with `SOURCE_REVISION`, `SOURCE_COMMITTED_AT` and `SOURCE_DIRTY`, into
`quality pnpm verify:tiered` through `-e`. Before any Docker call that can start a
container it refuses: a base that is not an ancestor of `HEAD`; any inherited variable from
the `unset` list above (and `DOCKER_HOST`, `DOCKER_CONTEXT`, `DOCKER_CONFIG`) instead of silently unsetting
it; a checkout without this environment's marked `.env`; a failing
`scripts/isolated-dev-env.sh check` (linked worktree, not the served checkout, exact project,
files and profiles); and an effective project from `docker compose config` that differs
from the `.env`. Every Compose call pins `--project-name`, `--env-file` and both files. The full tier runs `pnpm verify`: lint, typecheck, `db:check`,
`db:migrate:clean` and `audit --prod` fail fast. Unit and recovery run in one
lane. The other lane runs the recorded `pnpm build` once, then runs
`pnpm test:e2e:gate` against that standalone output. Use `pnpm test:e2e` for manual runs,
or run a fresh `pnpm build` before invoking the browser-only command. The full verifier
schedules overlap between lanes, recovery and isolated forks from the
[resource budget](#gate-resource-budget). It excludes budget-importing F-19 files
from the first unit run. In an unsharded gate with F-19 enabled, unit and recovery
must both pass before F-19 can start. With sequential lanes it also waits for
the browser lane to pass. With concurrent lanes it may overlap browser work if the
budget permits, or wait for the browser lane to finish. The F-19 step in
`verification-run.json` records the mode, CPU count, threshold and reason.
Both modes verify that each configured file
ran and passed without skipped assertions, and record elapsed time per file.
The full console output, including budget measurements, is in `lanes/f19.log`. The nine command rows remain in place. The `pnpm test` row lists
both invocations under `steps`.

The recovery-worker builder serializes its shared artifact with a per-checkout
`flock` (120 s bounded wait, automatic release on exit). Standalone builds retain
their unlocked behavior on non-Linux hosts or where `flock` is unavailable.
Under the lock, byte-identical worker trees discard staging instead of republishing,
so concurrent gate readers keep the same published paths. Browser commands receive
per-run application/purge login names, separate from unit/recovery role mutations.
The shared isolated PostgreSQL service allows 293 connections. Before running gate
commands, full verification checks the peak planned demand against the non-reserved
slots on each selected lane's PostgreSQL service. The shared server budgets browser
pools, the peak of unit and F-19 demand while browser work can overlap, and the worktree dev app.
Each dedicated serial and recovery service is checked separately, including when
recovery runs alongside the grouped unit runner.
The change tier can overlap static checks, selected unit work and the build within the resource budget.
The build lane runs typecheck after the build generates its types. Playwright then
runs smoke cases and tagged cases in mapped specs. Changed specs and mapped specs
without runnable tagged cases run whole. A selected spec with no runnable cases fails the lane.
Browser global setup prepares the selected projects. Unit selection uses the core inventory,
static imports, literal repository inputs and explicit triggers. Recovery and F-19 run when their
paths match. See [Gate tier](../agents/spec-driven-workflow.md#gate-tier)
for the complete tier and evidence rules.

The change gate runs the smoke cases Playwright discovers and skips recorded
timing comparisons when their inventory drifts. The nightly gate checks the
smoke inventory and recorded lane selections. After adding, removing or
renaming an `@smoke` case, refresh timing evidence and regenerate
[`browser-smoke.json`](../../config/gate/browser-smoke.json) from the worktree root.
Playwright lists declarations without starting servers or browsers.

```bash
env -u E2E_GROUPS -u SCOPESIGMA_E2E_WORKERS -u PLAYWRIGHT_JSON_OUTPUT_FILE pnpm exec playwright test \
  --config config/playwright.config.ts --list --reporter=json --grep '(^| )@smoke( |$)' |
  node --input-type=module -e '
    import { readFileSync, writeFileSync } from "node:fs";
    import { browserReportCases, browserSmokeInventory } from "./src/verification/browser-cases.mjs";
    const inventory = browserSmokeInventory(browserReportCases(JSON.parse(readFileSync(0, "utf8"))));
    writeFileSync("config/gate/browser-smoke.json", JSON.stringify(inventory, null, 2) + "\n");
  '
```

The log, `gate-run.json`, change and full `lanes/*.log`, and full-tier `verification-run.json` land in `reports/private/gate/<head>-<time>/` through a per-run bind mount.
`gate-run.json` records the backend (`docker`) and host architecture. The full verification record is kept only when its
`sourceRevision` matches the gated head. Full-tier lane logs are copied with that record. An early failure may leave only the gate record
and log instead of copying the image's historical record. `--milestone` defaults to `m7`. The one-shot
`workspace-permissions` service assigns only this project's dependency, Next.js
cache and pnpm store volumes to the host UID/GID before the app starts. The app
and backup operations run as that UID/GID with `HOME=/tmp`, so worktree files and
`reports/private/backups` remain host-owned. Services do not restart automatically.

The quality image runs `pnpm verify` (the full gate) and records current work in `reports/m7/`; the
default `VERIFICATION_MILESTONE` is `m7`, and the value only selects the `reports/<milestone>/` record. It uses this project's own disposable
`scopesigma_m2b_test`, `scopesigma_m4a_e2e` and `scopesigma_m2b_verify` databases.
They share only the isolated project's PostgreSQL server.

Before running checks, a full gate with a browser lane or a change gate that
selects the backup spec checks the backup filesystem inside the quality
container. It requires twice the browser backup's minimum reserve (8 GiB today)
and reports available and required space if the Docker host is low on disk.

Both gate tiers validate the shared PostgreSQL URLs and require separate unit,
clean, seeded browser and fresh browser databases, including checks for derived
clone names. A change-tier preflight failure stops the run before its first command.
Standalone Playwright setup and V0 acceptance setup validate their URLs before
recreating any database. Use the isolated quality container's explicit
`postgres:5432` URLs and leave `PGHOST`, `PGHOSTADDR`, `PGPORT`, `PGSERVICE`
and `PGDATABASE` unset.

The URL validator also accepts an independently supplied, task-owned endpoint
such as `127.0.0.2:5434` or `[::1]:5434`. It requires the URL to name that exact
endpoint. Native endpoints use literal `127.0.0.1` through `127.0.0.254` or
`[::1]`, with an explicit port from 1 to 65535 excluding the live app port
`3000` and the default PostgreSQL port `5432`. Credentials are required, and
the reserved `scopesigma` database, URL queries, fragments and libpq connection
overrides are refused for native endpoints. Use one literal `@` to separate
credentials from the endpoint. Percent-encode `@` or other reserved characters
in credentials. Use a lowercase PostgreSQL scheme and a single database path
segment. Pass the validator's returned URL to the connection driver. The caller must get the expected
endpoint from the isolated cluster allocation and keep that cluster synthetic
and task-owned. The validator checks the URL syntax and destination. Existing
gate callers still supply their Compose services on port `5432`. The native
cluster supervisor is deferred under [ADR-094](../adr/ADR-094-native-macos-development-runtime.md).

Browser global setup closes all seed connections, then clones the seeded e2e
verification database with PostgreSQL `TEMPLATE` before any application server
connects. The backup, guided-tour, project-setup (including pane-empty-project),
project-admin, project-import, project-refresh, configured-calculators, staffing, and
Entra auth groups use separate databases named `<seeded-e2e-name>_<group_with_underscores>`
and standalone servers on ports 3110–3118 respectively. Entra auth uses a loopback mock
OIDC provider started and stopped by global setup. The backup tests start a fresh
server process per test on port 3110 and share the backup clone. Clone creation accepts only
verification e2e source names and derived targets on the same PostgreSQL server;
application and purge access is provisioned on each clone. The full verifier supplies per-run application/purge logins through
`e2eGateEnvironment`; clone URLs preserve those logins and setup grants them access
on each clone. No second role-naming mechanism is applied. Direct database
consumers use the same group URL helper as setup. Global setup starts the shared,
fresh, and isolated standalone servers concurrently. Both global setup and the backup tests check
each server's first redirect response and anti-framing headers. Setup still
prepares every project unless the caller supplies a project selection. Each backup test stops
its own server, and global teardown stops the remaining servers. The disposable
databases are recreated at the next run.

The main browser server remains on 3100, the empty fresh-server database on
3102, and install-time admin configuration tests use 3101 against the admin
clone. Browser projects run independently on their respective databases and
servers. With a full-gate budget of at least seven Playwright workers, the
long keyboard, axe, editing and guide specs enter the queue first on the shared
server. The isolated projects queue next, then the rest of Chromium can use all
available slots. Smaller budgets and the standard Playwright config keep the
one-slot reserve. No project depends on another.

<a id="gate-cpu-budget-286"></a>

### Gate resource budget

D-203 / [ADR-107](../adr/ADR-107-adaptive-gate-runner.md) budgets browser workers,
serial groups and database forks from CPU and cgroup memory. Check
`gate-run.json` for attempts and `verification-run.json` for the full verification
schedule. A combined manifest keeps per-device decisions under `shardConcurrency`.

For caps, calibration, diagnostic overrides and retry behavior, see
[Gate host profile](GATE_HOST_PROFILE.md). F-19 uses the shared serial Vitest project
on smaller hosts and database forks within the resource budget on larger ones. For
a focused comparison in the isolated quality container, run
`GATE_LANES=f19 GATE_F19_MODE=serial pnpm verify` and repeat with
`GATE_F19_MODE=concurrent`.

Playwright's main runner logs the available CPUs, resolved global cap, configured
chromium cap and budget source once per execution in global setup. A different global cap selected with `--workers`
is attributed to that option. Global setup lowers
the browser parent to below-normal CPU priority; its servers and workers inherit
that priority, yielding CPU to the concurrent unit/recovery lane.

The main Chromium server shares one loopback client address across workers. Its
Playwright launcher passes `SCOPESIGMA_E2E_CLIENT_EVENT_WORKERS` using the resolved
worker count, so each worker's diagnostics traffic contributes to a combined test
budget. Client-event ingestion honors it only with `PLAYWRIGHT_TEST=1` on
`127.0.0.1`. The production budgets remain 450 events per client and 600 events
per server in a sliding minute. Backup and other route limits are unchanged.

A focused ingestion stress run can repeat the editing, pane-session and bug-report
specs with `SCOPESIGMA_E2E_WORKERS=7` and `--repeat-each 10`. Editing tests that
write real revisions create a fresh hidden practice project for each repeat or
retry. The bug-report spec posts a real client event to the same ingestion endpoint.

Axe smoke coverage is partitioned into workspace, editors, reports, admin and diagnosis spec entry
files; their shared registration retains the same tests and assertions.

The nine recorded commands are lint, typecheck, `test`, `test:recovery`, build,
`test:e2e:gate`, `db:check`, `db:migrate:clean` and `audit --prod` (each through `pnpm`).
`quality` also starts and waits for this project's `recovery-source-postgres` and
`recovery-test-postgres`. Its recovery
URLs and `SCOPESIGMA_COMPOSE_PROJECT` marker come only from `compose.isolated.yaml`;
verification refuses missing configuration, non-`scopesigma-dev-*` projects, and
hosts other than `recovery-source-postgres` (source) / `recovery-test-postgres` (target and app), including
URL connection overrides. The direct recovery command has the same guard. The
documented gate therefore refuses base/live configuration; this assumes a trusted
operator, and deliberately injecting the marker/URLs with `-e` is outside the guard.

Both gate recovery services exist only in the isolated override, under profile
`tools`, with no published ports and a 1 GiB tmpfs per service. After validating
all recovery endpoints, each `pnpm test:recovery` resets the previous run at START:
the target must contain only `template0`, `template1`, `postgres`, and suite-owned names matching
`^scopesigma_restore_((fail|warn|password|allowed|grants)_)?[0-9a-f]{32}$`.
Any other non-template database refuses the entire reset before either side drops
anything. Otherwise it force-drops only those matching target names; on the
dedicated source it drops only exact names matching
`^scopesigma_(recovery_proof|pre12|pre13|pre14|password_proof)_[0-9a-f]{32}$`.
The app, ordinary gate, and restore/drill databases belong to other services.
The just-finished run's databases remain inspectable until the next recovery run;
bind-mounted proof artifacts are never removed by this reset.

The databases and roles on each recovery service are lost when that container stops. All application
and purge role usernames/passwords participate in its Compose configuration, so
changing any of them (including `init --force` regenerating the purge password)
recreates only the gate target on its next start. No restore credential check is
relaxed. Serialize independent invocations in the same project under the host gate lock.

The separate `recovery-postgres` service and its named volume are unchanged from
the base configuration. D-081 drills and recovery inspection continue using that
persistent cluster; the gate neither starts nor writes to it. `init --force`
resets only the gate target through its changed service configuration and does
not reconcile credentials for a retained drill cluster. `destroy` includes all
profiles, removing both gate recovery containers along with the task's other services.
Their tmpfs mounts add no named volumes.

### Unit projects (#284)

`pnpm test` prepares the recovery worker once and uses the parallel slot for
`pure` (121 files, three forks) followed by `db-isolated` (30 files, one database
clone per fork). The shared `serial` project waits for DB clone cleanup. On
9+ CPUs the other slots can start before that cleanup, since their projects
have separate resources. On 6 CPUs, one dedicated cluster group can use the
serial slot during the DB clone phase. The CLI dispatches these projects through
`scripts/dev/unit-test-runner.ts`:

| Project | Files | Resources |
| --- | --- | --- |
| `serial-release-update`, `serial-release-cutover`, `serial-deploy-scripts`, `serial-restore-drill`, `serial-task-cleanup` | One named subprocess file per project | Mocked external tools; a unique temporary directory and backup path per project |
| `serial-integrity-audit` | integrity-audit.integration, recalculation-parity.integration | `unit-integrity-audit-postgres`, suffixed database/application/purge roles, unique temporary and backup paths |
| `serial-integrity-audit-guards` | integrity-audit-guards.integration | `unit-integrity-audit-guards-postgres`, suffixed database/application/purge roles, unique temporary and backup paths |
| `serial-write-protocol` | write-protocol.integration | `unit-write-protocol-postgres`, suffixed database/application/purge roles, unique temporary and backup paths |
| `serial` | Every other/new unit file, including F-19 when selected | Existing shared verification resources |

Two cases set local deadlines for full-gate contention (#374). The stateful stub in
`serial-release-cutover` uses 120 s for both the Vitest case and its Bash subprocess.
In `db-isolated`, the case that seeds and exports all synthetic workspaces uses 15 s.

Each dedicated PostgreSQL service is tools-only, has no published port and uses a
1 GiB tmpfs. They belong to this worktree's Compose project; `destroy` removes them.
The cluster suites receive only their redirected connections before importing test
modules. Process suites receive no shared database/recovery URLs. Independent groups disable
Python bytecode writes, so imported script helpers cannot write shared source caches. The static guard
checks value-import and re-export closures for incompatible database environments,
fixed connections, cluster SQL and shared writes. The closure also includes statically
resolved Node and tsx entry points and repository preloads launched by a test or its
helpers. Missing filenames and computed entries at these launch boundaries fail with
the source file and line. Keep the entry and loader arguments explicit so the guard can
check them. The guard resolves `Pool` and `Client` to `pg` through lexical bindings.
It detects re-exported and mutable aliases and requires reviewed connection evidence
at the call. Cluster constructors use verified options objects. Group-host URL literals
require explicit port 5432, using the same endpoint check as runtime preflight.
The scan includes literal URL text after template interpolations and treats
unresolved wrapper getters as possible database constructors. Reviewed forwarding
calls bind the declaration and call range to the URL supplier, including its local
schema module. Opaque launches bind the declaration, diagnostic and local caller
sites with their argument text. Node environment keys are case-sensitive.

The filesystem check follows Node fs bindings, including renamed CommonJS imports
and aliases. It evaluates composed paths, module-relative paths and file URLs,
and checks both arguments of rename, link and symlink. Mutable roots and
unresolved arguments cannot establish a private destination. Existing runtime
paths in synthetic fixtures have separate reviews pinned to their source bytes
and exact unresolved argument ranges. Known shared paths and database/subprocess
checks still run independently of those reviews.

The /dev/shm reservation scans JavaScript and TypeScript writes across the unit
projects, including statically imported path constants. The restore drill retains
its exact reviewed mkdtemp destination. N9 alone reads
`SCOPESIGMA_N9_TMPFS` and checks the canonical mount path before creating a
capture directory. Shell and Python filesystem effects are reviewed at the
subprocess fixture boundary. The repository-wide /dev/shm scan covers statically
resolvable paths, while runtime-derived paths depend on the group's isolated
temporary-directory environment and fixture review.

The worker runtime imports the TypeScript-independent verification constants in
[`serial-group-protocol.ts`](../../src/verification/serial-group-protocol.ts).
Syntax-tree inspection lives in
[`serial-group-syntax.ts`](../../src/verification/serial-group-syntax.ts).

Each process group's `fixtureRoots`
is an exact file-to-SHA-256 map. The guard derives literal filesystem source reads,
spawn inputs (including literal arguments to test helpers), imported fixture helpers,
finite copy lists and repository-root shell
inputs (including `cp` brace lists). A copied directory expands to its individual
source files; directory/tree hashes are never accepted. Generated Python bytecode
is ignored. Unrelated files under `scripts/` or `tests/` do not invalidate a group.
An exact reviewed process fixture digest also covers literal fixture metadata, emitted
SQL and the release test's inline Node fault injection. The guard still checks these
JavaScript fixtures for database consumers and follows their static imports. Opaque
subprocess commands and paths outside the supported forms require isolation review and
an explicit derivation adaptation, as with #274.

When a bound file changes or a new literal input appears, the refusal names its
group, path, current SHA-256 and exact `pnpm test:fixtures:refresh <group>` command.
The normal test runner never refreshes these bindings automatically:

1. Review each named input and its helpers for isolation: private temp/backup paths,
   mocked external tools and no shared database/cluster access.
2. Refresh only that reviewed process group. In the task worktree's quality container,
   bind the config file back to the worktree so the explicit update is retained:

   ```bash
   docker compose --profile tools run --rm --no-deps --build \
     -v "$PWD/config/unit-test-groups.json:/app/config/unit-test-groups.json" \
     quality pnpm test:fixtures:refresh release-update
   ```

   With local dependencies installed, the exact printed `pnpm` command works directly.
   Refresh derives the narrow list, writes its per-file digests and prints every binding.
3. Inspect the config diff (including added/removed paths), then rerun the checks.
   A shared helper may require the printed refresh command for more than one group.

The serial projects use the [gate resource budget](#gate-resource-budget). The runner
disables the Vitest results cache for overlapping children so they cannot write
the same `results.json`.

Normal runs write each child log/JSON report plus `groups.json` to an ignored
`reports/private/unit-groups/<run>/` directory, with per-group and total timings.
The `[unit groups] durationMs=` log line measures the grouped unit phase before the separate F-19 run.
`SCOPESIGMA_UNIT_LOG_DIR` selects another evidence directory. A plain
`--outputFile=<file>` or `--output-file=<file>` receives the combined JSON report. The grouped runner
accepts the `default` and `json` reporters and the `--outputFile.json` alias. It
accepts `--no-reporter` and `--no-coverage` as no-ops while keeping its own
child reporters and evidence files. It refuses other reporters, other
reporter-specific output files, enabled coverage or coverage sub-options,
blob replay (`--merge-reports`), and `--reporter=json` without an output file.
Use direct Vitest for those modes.
Focused file, project and shard selections already pass through to Vitest.
Direct `vitest` and watch invocations keep all projects ordered sequentially.
Plain `pnpm test` defers its F-19 budget files to a quiet final serial invocation.
The full gate schedules F-19 as described above.
For unit-lane order-dependency checks, retain the gate's F-19 exclusions:

```bash
mapfile -t f19_files < <(jq -r '.files[]' config/gate/performance-lane.json)
f19_excludes=()
for file in "${f19_files[@]}"; do f19_excludes+=(--exclude "$file"); done
pnpm test --sequence.shuffle --sequence.seed=28401 "${f19_excludes[@]}"
```

Every unit project logs its seed and effective file order, including the shared
group. F-19 runs separately, and its fixtures do not support arbitrary test-case
shuffling.

For individual checks:

```bash
docker compose --profile tools run --rm --build quality pnpm lint
docker compose --profile tools run --rm --build quality pnpm typecheck
docker compose --profile tools run --rm --build quality pnpm test
docker compose --profile tools run --rm --build quality pnpm test:recovery
docker compose --profile tools run --rm --build quality pnpm test:e2e
docker compose --profile tools run --rm --build quality pnpm build
```

Use the same `quality pnpm <cmd>` form for other package commands. Quality outputs
stay in the disposable container; synthetic backups use `/tmp`, not host backups.

A new migration must regenerate the integrity-audit guard manifest with
`docker compose --profile tools run --rm -v "$PWD/src/application:/app/src/application" quality pnpm db:integrity-manifest`
and commit `src/application/integrity-audit-manifest.json` with it.
The generator creates a unique `scopesigma_integrity_manifest_<nonce>` database;
its migration/drop guard requires that exact name and cleanup runs only if this
invocation created it. It never replaces a pre-existing database.

Backup diagnostics run in a capture-scoped Node worker; database reads remain on
the exporting snapshot connection. `pnpm recovery:build-worker` uses the existing
TypeScript toolchain to generate ignored `.recovery-worker/` files, including the
installed Decimal CommonJS implementation and its license. Image builds
bake these files into development, operations and quality images; `pnpm build`
includes them in standalone output. `pnpm dev`, `pnpm test` and `pnpm test:watch`
also prepare them. For a direct `tsx scripts/ops/db-backup.ts` run outside those
images, run `pnpm recovery:build-worker` first. Recovery and operations commands
use the baked files without recompiling, including when run as the host UID.
After editing diagnostics or their domain dependencies in a running dev/watch
session, rerun `pnpm recovery:build-worker` or restart that command before capture.

For D-081 copy/restore drills, use `scripts/ops/restore-drill.sh` and [launch checklist L-5](pilot/launch-checklist.md#l-5--d-081-off-device-copy-and-restore-drill); use its guarded `prepare` before `drill --keep-inspection`, then `stop-inspection` after the human check; it starts only recovery and a separate inspection container.

## Stop or remove

```bash
docker compose stop
```

**Teardown when the task ends (D-093):** run this in the task worktree after
deployment, or when the task is abandoned:

```bash
scripts/isolated-dev-env.sh destroy            # add --keep-build-cache to skip the prune
```

It refuses:
- an unmarked `.env`;
- a project name outside the isolated development namespace;
- a Docker override in `DOCKER_HOST`, `DOCKER_CONTEXT` or `DOCKER_CONFIG`;
- any container, volume or network with an owner token different from the marked `.env`;
- any Compose volume named outside the project. Checking this needs `jq`.

`init` generates a random owner token in the marked `.env`. The isolated Compose
override labels the project's containers, volumes and network with that token.
`init --force` preserves an existing token and the recorded project name. Keep
that file with a moved worktree. Existing resources retain their labels.
After a basename change, teardown uses the
recorded project name and requires matching tokens on its resources. If the
inventory is already empty, teardown succeeds without removing Docker resources
or images once it confirms no other registered worktree claims that project.

For legacy containers without a token, teardown checks that the recorded
working directory resolves to the current worktree. A foreign or vanished
recorded directory blocks teardown by default. When you can confirm the
legacy resources belong to this worktree, use the exact old absolute path on
the local Docker daemon:

```bash
scripts/isolated-dev-env.sh destroy --adopt-vanished-path <old-path>
```

The old path must be absent and match every legacy container's recorded
directory. After a basename change, the old basename must derive the project
name recorded in the marked `.env`. Another registered worktree with a matching
project name, including a missing or prunable registration, blocks adoption.
Resolve the registration before retrying. Adoption requires a legacy container
label and still checks all owner tokens.

If a renamed legacy worktree has only unlabelled volumes or networks left, there
is no container path to adopt. First confirm the leftovers belong to that
worktree, save any data you need, and check that the original path is vacant.
From a current checkout of the same repository, set `renamed` and `old` to the
absolute worktree paths and run:

```bash
git worktree move "$renamed" "$old" && scripts/isolated-dev-env.sh destroy --worktree "$old" --keep-build-cache
```

For a merged task, run the normal task cleanup afterward to archive evidence and
remove the worktree and branch.

A worktree in a separate clone with neither an owner token nor containers has no
discoverable claim on a leftover legacy volume.

Task cleanup runs the teardown script from its own checkout against the
target worktree's Compose settings. You can run it after manually tearing down
a moved worktree, including after explicit legacy adoption. Its sweep prunes
deleted worktrees and cleans up eligible branches under D-156.

Teardown removes:
- the project's containers in every profile;
- its volumes;
- its Compose network;
- its locally built images, matched by exact name, so a sibling worktree such as
  `<name>-2` is never matched;
- unused Docker build cache, which is shared, so other environments' next builds are
  slower.

This deletes the isolated databases, dependencies and caches. Bind-mounted files
in the worktree, including private backups, remain. Never run teardown from the
served checkout or with the live project name.

After the task merges, run `scripts/dev/task-cleanup.sh --remote <branch>` from
another checkout (preview with `--dry-run` first). After destroy, it removes only
merged, clean, unlocked task worktrees and their branches; served checkouts and
`main` stay protected. Ignored evidence, including `reports/private/`, is copied
and byte-verified under `~/scopesigma-evidence/<branch-with-slashes-replaced-by-hyphens>/`
before removal; credentials, dependencies and build caches are excluded. Conflicts
or failed copies keep the worktree. `KEEP <branch>: foreign-owned files: <paths>`
also keeps it when a path has another owner, a directory lacks read/write/execute
access, the worktree's parent lacks write/execute access, or the filesystem scan fails. This check runs before destroy and archiving
(including `--dry-run`) and again immediately before removal. See the
[cleanup step](../agents/spec-driven-workflow.md#pull-request-review-and-merge)
for the owner's sudo recovery options. `--sweep --report <file>` lists retained
branches/worktrees for the owner; nightly runs the remote sweep automatically.

## Tooling validation — 2026-10-17

Static: shell syntax, YAML parsing and mocked script scenarios (port conflicts,
`.env` overwrite guard, symlinks, main-checkout refusal) passed; shellcheck was
unavailable. On the Dell host, base `a26656c` plus this tooling: the resolved
`docker compose config` used only `scopesigma-dev-t3-009cb90c` containers,
volumes, network and images, published only `127.0.0.1:3400` and referenced no
live resource. `docker compose up -d --build --wait app` became healthy
(`/api/health` 200, foreign Host 403; pnpm 11.19.0, frozen lockfile).
`VERIFICATION_MILESTONE=m7 docker compose --profile tools run --rm --build quality`
passed lint, typecheck, `pnpm test` 451/451, Playwright 44/44, build, `db:check`,
clean migration and `pnpm audit --prod`. Live containers were not restarted.
`VERIFICATION_MILESTONE` must be one of `m3`, `m4a`, `m4b`, `m5`, `m6` or `m7` (default `m7`).

For a development tunnel, set `SCOPESIGMA_DEV_ORIGINS` to comma-separated hostnames
(no scheme, port or path). Defaults are loopback and `app`; production request-host
validation is configured separately with `SCOPESIGMA_ALLOWED_HOSTS`.
