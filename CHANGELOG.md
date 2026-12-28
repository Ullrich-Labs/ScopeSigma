# Change log

Notable changes are grouped by release, newest first, in Keep a Changelog style.
Links lead to the release notes or the recorded release entry.

## [v0.8.4](docs/releases/v0.8.4.md)

### Added

- Billing packages, inherited assignments, remaining effort and forecast at finish (#1043).
- Manual weekly close and re-close, plus weekly time-sheet and remaining-effort copy for the customer workbook (#1042, #1052, #1044).
- Company logos and selectable screen and print sections on customer reports (#1058, #1059).

### Changed

- Customer reports show whole hours. Excel keeps the underlying precision (#1058).
- Progress calculates completion when blank and shows delay verdicts on phase and level 1 rows (#1041).
- Jira export separates Export and Epic, lists work left without an Epic, and adds expandable groups (#1040).
- Project setup explains its fields. Baselines supports switching to Editing. Diagnosis logs download as .txt (#1036).

### Fixed

- Scope phase filters use the selected phase allocations for expected hours. Group rows are easier to distinguish (#1038, #1039).
- History shows the previous and new phase dates (#1037).
- Hours by week explains the empty state and disables unavailable date controls (#1065).

## [v0.8.3](docs/releases/v0.8.3.md)

### Added

- Progress can show weekly hours by discipline and scope and export them to CSV.
  When weekly tracking is on, Jira imports ask which week they cover, and a
  missing import blocks the report for last week (#1021).
- The release bundle updater supports Docker Desktop with WSL 2 on Windows
  when run from a WSL 2 distribution (#1027).

### Changed

- Progress shows an expandable Gantt chart with clearer labels and a status date.
  Expand a phase to see its work in the plan (#1020).

### Fixed

- `update.sh restore <id>` failed with Permission denied on every platform.
  Backup files now stream from the operator's shell, and each file is checked
  before a restore can use it (#1027, D-220).
- The nightly verification test includes the MS Project export browser tests
  in its list of untagged specs (#1016).

## [v0.8.2](docs/releases/v0.8.2.md)

### Added

- A standalone [MS Project export guide](docs/manuals/ms-project-export.html)
  in the manual library (PR #1012).

### Changed

- Customer reports, their Excel exports and the Progress view use clearer
  labels, instructions and explanations (PR #1011).
- The in-app project manager manual and other paged guides have updated
  steps and screenshots (PR #1012).

## [v0.8.1](docs/releases/v0.8.1.md)

### Changed

- The Jira logged-time preview shows how many epic rows had their own logged
  time skipped (#848).
- Creating a baseline requires Editing for the first baseline and every later
  baseline (#849).

### Fixed

- The nightly verification tests preserve the command name when calling the
  host's `date`, so the stub works with uutils as well as GNU coreutils (#1002).

## [v0.8.0](docs/releases/v0.8.0.md)

### Added

- Built-in Service and Admin duration calculators.
- Department/Expertise, calculated Staffing for every project, and an Excel
  export with data for pivots and formulas for what-if analysis.
- Excel export for Microsoft Project with a stable task match key.
- Work-package Contract type, phase removal and finish milestones.
- Bundle installation steps for Windows with Docker Desktop and WSL 2.
  Fresh installs only. The owner has yet to verify the procedure on Windows
  (#976).

### Changed

- New projects start with a named root group. Add tags and resource types from
  the work-package editor.
- Plan phases in working days, choose the Plan and Progress timeline scale,
  and allocate expected effort by percentage or remaining hours.
- Updated the guide editions and acceptance exercises and improved development
  checks.
- Adds migrations 0032–0035 and exports project transfer format 1.8. The
  Linux bundle continues to use PostgreSQL 19.0.

### Fixed

- Show full project codes, trim extra zeros in numbers, and keep Phase visible
  while scrolling the Plan table.
- Keep long waterfall labels readable in printed Delta reports.
- The bundle verifier accepts binary checksum records (`*filename`) made on
  Windows (#976).

## [v0.7.1](docs/releases/v0.7.1.md)

### Security

- Updated the `cross-spawn` dependency to fix a Windows command injection vulnerability.

### Fixed

- Screen readers announce Refresh, Columns and Import by name without repeating
  the label. The buttons look the same.

### Changed

- Refreshed the user and operations guides for v0.7.0.
- Made the phase editor test more reliable and added a verification mode that
  selects checks based on the files changed.

## [v0.7.0](docs/releases/v0.7.0.md)

### Added

- Record work-package completion and use Progress to compare work done, actual
  hours and time used with a saved baseline.
- Preview a Jira CSV in Editing mode and save selected logged-effort totals
  to work packages. Export scope through Rovo or Jira's CSV importer.
- Sign in with Microsoft Entra ID when configured, and share projects with
  Owner, Editor or Viewer access.
- Use the built-in PERT calculator, copy scope between projects, and reuse
  template projects or individual template groups.
- Open project History, compare group effort across saved baselines, and
  bookmark or share the address of a workspace view or item.

### Changed

- Workspace text is larger. Toolbars show clearer labels and indicate when
  columns are out of view. Empty screens offer the next available action.
- Linux bundles use publisher signatures. The update adds seven migrations
  and keeps PostgreSQL 19.0 and the unprotected local default.

### Fixed

- Back and Forward respect unsaved edits. Staffing avoids showing stale
  figures while refreshing. Printed reports use more readable text.
- The printed customer report no longer splits long hour numbers across lines, and
  waterfall values no longer touch when there are eight or more drivers.
- An archived project with no baselines no longer asks editors to switch to
  Editing, and the Jira Import menu is usable while editing data loads.

## [v0.6.1](docs/releases/v0.6.1.md)

### Fixed

- The public source snapshot no longer carries a former demo name on the engineer
  poster, and its publication policy covers three test files that mention
  private paths.

### Changed

- No application feature or database change from v0.6.0. Use the Linux bundle's
  updater from v0.6.0. There are no new migrations or environment keys.

## [v0.6.0](docs/releases/v0.6.0.md)

### Added

- Staffing shows the phase-by-department hours and required FTE, with a closable
  details pane and a machine timeline. The view reads operator-mounted evidence.

### Fixed

- Customer Baseline/Delta reports keep their screen colours when printed or
  saved as PDF, including the saved-baseline trend.
- The editor returns focus to the grid after guarded navigation.

### Changed

- Release and gate tooling updates the Linux verification workflow and checks
  explicitly configured test database endpoints. No new database migrations.

## [v0.5.0](docs/releases/v0.5.0.md)

### BREAKING CHANGES

- PostgreSQL 19 is now required (#473). v0.4.x installations use PostgreSQL 18,
  and `update.sh` refuses the major change. Install v0.5.0 as a separate
  installation and keep the v0.4.x installation and its backups. v0.4.x backups
  cannot be restored into v0.5.0.

### Added

- The customer Baseline/Delta report shows change drivers, the five largest
  work-package changes and a whole-project trend over saved baselines
  (#490, #491, #492).

### Changed

- Customer report visual refresh: answer block with KPI tiles, one waterfall
  chart, an appendix for detail tables and new report styling (#498, #499–#502).
- Recovery tools take libpq settings only from the configured URL;
  `sslmode=verify-*` requires `sslrootcert` (#368, #388, #407).

There are no new migrations or environment keys.

## [v0.4.1](docs/releases/v0.4.1.md)

### Fixed

- The one-time cutover tool recognises restore-era database names with the old
  prefix (source cutover; bundle installations still use the helper from the
  v0.4.0 bundle, see the [self-hosting reference](docs/operations/SELF_HOSTING_REFERENCE.md#cutover-from-v030)).
- Calculator catalogue lookups return rows in a deterministic order (#301).

### Changed

- Standalone output uses a release file allowlist (#314, #306). Database connection
  pool settings share one definition with the existing values (#316).
- Development-only dependency overrides (#322) and internal verification tooling receive updates.
- Separate [installation guides](docs/install/README.md) cover Linux servers and Windows PCs (#350).

Use the Linux bundle's updater from v0.4.0. There are no new migrations or
environment keys. v0.3.0 requires the one-time cutover to v0.4.0 first.

## [v0.4.0](docs/releases/v0.4.0.md)

### BREAKING CHANGES

ScopeΣ / ScopeSigma, formerly ScopeDelta, now uses ScopeSigma identifiers throughout.
There is **no backwards compatibility** (D-172, #255). Read this before upgrading.

- Browser-local profiles, appearance, column layouts and tour state reset. **Enter
  your profile name again** before editing. Browser settings are not migrated.
- Old `.scopedelta.json` exports and old backup archives/dumps **cannot be imported
  or restored in v0.4.0**. Keep them with the old installation for rollback. Take a
  **fresh v0.4.0 backup after cutover**. New transfer/intake formats are
  `scopesigma.project-transfer` / `scopesigma.project-intake`, with
  `source.application: "ScopeSigma"` and `.scopesigma.json` exports.
- A v0.3.0 installation **must run the one-time cutover below**, instead of
  `update.sh`. Do not start v0.4.0 against old volumes or use a fresh installer over
  an existing installation. Old containers and volumes stay intact as rollback.

#### Environment names

Every old key maps to the same suffix under `SCOPESIGMA_`. Old keys have no effect
on v0.4.0. This is the complete pre-rename inventory from
`git grep -ohE 'SCOPEDELTA_[A-Z0-9_]+' -- . ':!logs' ':!docs/archive' | sort -u`.
The entries ending in `_` are family markers found in documentation/tests, not
standalone variables. Retired bug-report provider/token options and test-only
options remain retired or test-only; this table does not activate them.

| v0.3.0 name | v0.4.0 name |
|---|---|
| `SCOPEDELTA_ADMIN_PASSWORD_HASH` | `SCOPESIGMA_ADMIN_PASSWORD_HASH` |
| `SCOPEDELTA_ALLOWED_HOSTS` | `SCOPESIGMA_ALLOWED_HOSTS` |
| `SCOPEDELTA_ALLOW_LOCAL_DEFAULT_PASSWORDS` | `SCOPESIGMA_ALLOW_LOCAL_DEFAULT_PASSWORDS` |
| `SCOPEDELTA_BACKUP_LABEL` | `SCOPESIGMA_BACKUP_LABEL` |
| `SCOPEDELTA_BIND_ADDRESS` | `SCOPESIGMA_BIND_ADDRESS` |
| `SCOPEDELTA_BUG_REPORT_` | `SCOPESIGMA_BUG_REPORT_` |
| `SCOPEDELTA_BUG_REPORT_PROVIDER` | `SCOPESIGMA_BUG_REPORT_PROVIDER` |
| `SCOPEDELTA_BUG_REPORT_REPOSITORY` | `SCOPESIGMA_BUG_REPORT_REPOSITORY` |
| `SCOPEDELTA_BUG_REPORT_SHOW_LINK` | `SCOPESIGMA_BUG_REPORT_SHOW_LINK` |
| `SCOPEDELTA_BUG_REPORT_TEST_API_ORIGIN` | `SCOPESIGMA_BUG_REPORT_TEST_API_ORIGIN` |
| `SCOPEDELTA_BUG_REPORT_TOKEN` | `SCOPESIGMA_BUG_REPORT_TOKEN` |
| `SCOPEDELTA_BUG_REPORT_URL` | `SCOPESIGMA_BUG_REPORT_URL` |
| `SCOPEDELTA_COMPOSE_PROJECT` | `SCOPESIGMA_COMPOSE_PROJECT` |
| `SCOPEDELTA_DEPLOY_SITE_FILE` | `SCOPESIGMA_DEPLOY_SITE_FILE` |
| `SCOPEDELTA_DEV_ORIGINS` | `SCOPESIGMA_DEV_ORIGINS` |
| `SCOPEDELTA_E2E_TMP` | `SCOPESIGMA_E2E_TMP` |
| `SCOPEDELTA_EVIDENCE_DIR` | `SCOPESIGMA_EVIDENCE_DIR` |
| `SCOPEDELTA_GATE_LOCK` | `SCOPESIGMA_GATE_LOCK` |
| `SCOPEDELTA_GID` | `SCOPESIGMA_GID` |
| `SCOPEDELTA_INSTALL_` | `SCOPESIGMA_INSTALL_` |
| `SCOPEDELTA_INSTALL_BIND_ADDRESS` | `SCOPESIGMA_INSTALL_BIND_ADDRESS` |
| `SCOPEDELTA_INSTALL_DEMO` | `SCOPESIGMA_INSTALL_DEMO` |
| `SCOPEDELTA_INSTALL_DIR` | `SCOPESIGMA_INSTALL_DIR` |
| `SCOPEDELTA_INSTALL_HOSTNAME` | `SCOPESIGMA_INSTALL_HOSTNAME` |
| `SCOPEDELTA_INSTALL_PORT` | `SCOPESIGMA_INSTALL_PORT` |
| `SCOPEDELTA_INSTALL_PROJECT_NAME` | `SCOPESIGMA_INSTALL_PROJECT_NAME` |
| `SCOPEDELTA_INSTALL_YES` | `SCOPESIGMA_INSTALL_YES` |
| `SCOPEDELTA_OPERATIONS_IMAGE` | `SCOPESIGMA_OPERATIONS_IMAGE` |
| `SCOPEDELTA_OPERATOR_UAT` | `SCOPESIGMA_OPERATOR_UAT` |
| `SCOPEDELTA_PORT` | `SCOPESIGMA_PORT` |
| `SCOPEDDELTA_PORT` (legacy typo) | `SCOPESIGMA_PORT`; cutover rejects conflicting old/new port aliases |
| `SCOPEDELTA_SERVED_CHECKOUTS` | `SCOPESIGMA_SERVED_CHECKOUTS` |
| `SCOPEDELTA_SNAPSHOT_PRIVATE` | `SCOPESIGMA_SNAPSHOT_PRIVATE` |
| `SCOPEDELTA_TIME_ZONE` | `SCOPESIGMA_TIME_ZONE` |
| `SCOPEDELTA_TRUSTED_PROXIES` | `SCOPESIGMA_TRUSTED_PROXIES` |
| `SCOPEDELTA_UID` | `SCOPESIGMA_UID` |
| `SCOPEDELTA_UPDATE_TEST_` | `SCOPESIGMA_UPDATE_TEST_` |
| `SCOPEDELTA_UPDATE_TEST_FAIL_AT` | `SCOPESIGMA_UPDATE_TEST_FAIL_AT` |
| `SCOPEDELTA_UPDATE_TEST_KILL_AT` | `SCOPESIGMA_UPDATE_TEST_KILL_AT` |

Generated secrets stay byte-identical. The cutover changes known default
`scopedelta_*_local_only` passwords and database identifiers/URLs only; site
hostnames and paths are preserved. Never share `.env`.

#### Other renamed contracts

| v0.3.0 | v0.4.0 |
|---|---|
| Database `scopedelta` | `scopesigma` |
| Roles `scopedelta_owner`, `scopedelta_app`, `scopedelta_purge` | `scopesigma_owner`, `scopesigma_app`, `scopesigma_purge` |
| Source-layout default owner `scopedelta` | `scopesigma` (when used by that layout; discovered from the running container) |
| Default passwords `scopedelta_*_local_only` | `scopesigma_*_local_only` (same suffix; generated passwords unchanged) |
| Release project `scopedelta` | `scopesigma` |
| Dell project `scopesigma-site-main` | `scopesigma-site-main` |
| Default new install directory `~/scopedelta` | `~/scopesigma`; existing directory stays in place during cutover |
| Source volume keys `scopedelta_postgres_data`, `scopedelta_node_modules`, `scopedelta_next_cache`, `scopedelta_pnpm_store`, `scopedelta_recovery_postgres_data` | Same keys with `scopesigma_` prefix; physical names use the new Compose project |
| Release volumes `<old-project>_database`, `<old-project>_backups` | `<new-project>_database`, `<new-project>_backups` |
| Images `scopedelta-release-*`, `scopedelta-operations` | `scopesigma-release-*`, `scopesigma-operations` |
| Dump names `scopedelta-*.dump` | `scopesigma-*.dump`; purge filename guard updated by a new migration |
| Health JSON `service: "scopedelta"` | `service: "scopesigma"` |
| `X-ScopeDelta-Actor-Key`, `X-ScopeDelta-Actor-Name`, `X-ScopeDelta-Export-Warnings`, `x-scopedelta-client-address` | `X-ScopeSigma-Actor-Key`, `X-ScopeSigma-Actor-Name`, `X-ScopeSigma-Export-Warnings`, `x-scopesigma-client-address` |
| Browser keys `scopedelta.*`, `scopedelta:local-actor` | `scopesigma.*`, `scopesigma:local-actor`; no settings migration |
| Served marker `.scopedelta-served-checkout` | `.scopesigma-served-checkout`; both guard the served tree until old volumes are removed |
| Deploy site file `~/.config/scopedelta/deploy-site.env` | `~/.config/scopesigma/deploy-site.env` (override: `SCOPESIGMA_DEPLOY_SITE_FILE`) |
| Gate locks `/tmp/scopedelta-gate.lock`, `~/tmp/scopedelta-gate.lock` | `/tmp/scopesigma-gate.lock`, `~/tmp/scopesigma-gate.lock` |
| Evidence archive `~/scopedelta-evidence` | `~/scopesigma-evidence` |
| Isolated projects `scopedelta-dev-*`, `.env` marker `# scopedelta-isolated-dev-env` | `scopesigma-dev-*`, `# scopesigma-isolated-dev-env`; recreate other task environments after merge |

The browser key reset includes `appearance.v1`, `calculationReview.columnSizing.v1`,
`dailyGrid.columnSizing.v1`, `dailyGrid.shownOptionalColumns.v1`,
`detailsPane.layout.v1`, `fieldHelp.v1`, `guided-tour.v1`, `shortcuts.v1` and the
local actor profile. Product spelling changes case-preservingly in tooling and code.
The private repository remains `Ullrich-Labs/ScopeSigma`; historical records and
applied migration files remain unchanged. Host settings such as USB mount, DNS/TLS
hostname, served checkout and T3 worktree directories require separate owner changes;
cutover does not relocate them.

#### Mandatory one-time cutover

Verify the v0.4.0 archive checksum and extract it outside the existing installation.
From that extracted bundle (replace the existing installation path if different):

```bash
./cutover-scopesigma.sh --layout install --install-dir "$HOME/scopedelta" --old-project scopedelta --new-project scopesigma --dry-run
./cutover-scopesigma.sh --layout install --install-dir "$HOME/scopedelta" --old-project scopedelta --new-project scopesigma
```

The existing directory is **not moved**. The script loads the verified bundle images,
keeps `compose.yaml.pre-v0.4.0` and `.env.pre-v0.4.0`, copies every labelled old volume,
renames the database/roles only in the copy, resets and verifies role passwords over
TCP, starts the new project and probes health/database/service and Host rejection.
Project count, each project's maximum `change_sequence` and baseline count must match.
Evidence and the backup SHA-256 are under the installation's `.cutover-v0.4.0/` and
`backups/pre-v0.4.0/` (or `--backup-dir`); in the served layout both live under the required
`--state-dir`, outside the checkout, so the served checkout stays clean. Keep evidence private.

Role passwords (`POSTGRES_PASSWORD`, `APP_DB_PASSWORD`, `PURGE_DB_PASSWORD`) must be printable ASCII; otherwise the cutover refuses in preflight, before anything is stopped (see INSTALL.md).

For a served Dell checkout, follow the ordered [served cutover runbook](docs/operations/SCOPESIGMA_CUTOVER.md)
for marker and site-file preparation, exact image tags, cutover, probes and the first normal deploy.

### Verification, rollback and later removal

Stop edits during cutover. On success inspect `data-before.json`, `data-copy.json`
and `data-after.json` in the recorded evidence directory, then use the application
and take a fresh v0.4.0 backup. Re-enter your profile name. Retain old resources
until the owner accepts the result.

Any failure after stopping the old stack removes only resources created by that run,
restores environment and replaced installation files, restarts the **same old
containers**, and checks old health. `ROLLBACK OK` means the old stack is serving
again; `ROLLBACK INCOMPLETE` requires operator investigation with preserved evidence.
INT/TERM/HUP use the same rollback; SIGKILL, host loss and Docker outages require
manual recovery. Do not delete retained old volumes or restart both applications. Follow the
[SIGKILL/host-loss recovery commands](docs/operations/SCOPESIGMA_CUTOVER.md#sigkill-or-host-loss-recovery).

For a later owner-approved rollback, stop the new project, restore the private env
from `.env.pre-v0.4.0` and (install layout) `compose.yaml.pre-v0.4.0`, then start the
recorded `old-running` container IDs with `docker start`. Do not use Compose `up`
against a newer checkout to reconstruct the old stack. This discards writes made
since cutover; that data-loss decision requires explicit owner approval. Probe the
old URL with its configured Host and expect `service: "scopedelta"` and database
`available`. Keep the new volumes for investigation. The pre-cutover dump is an
additional v0.3.0 recovery artifact, not a v0.4.0 restore source.

For an install-layout rollback, after the owner accepts losing post-cutover writes:

```bash
INSTALL_DIR="$HOME/scopedelta"
STATE=$(cat "$INSTALL_DIR/.cutover-v0.4.0.done")
while IFS= read -r id; do docker stop "$id"; done < "$STATE/created-containers"
cp -p "$INSTALL_DIR/.env.pre-v0.4.0" "$INSTALL_DIR/.env"
for file in compose.yaml manifest.json INSTALL.md LICENSE LICENSING.md THIRD_PARTY_NOTICES.md installation.json; do
  if [ -f "$STATE/previous/$file" ]; then cp -p "$STATE/previous/$file" "$INSTALL_DIR/$file"; else rm -f "$INSTALL_DIR/$file"; fi
done
while IFS= read -r id; do docker start "$id"; done < "$STATE/old-running"
curl --fail --show-error -H 'Host: <configured-host>' 'http://127.0.0.1:<configured-port>/api/health'
```

For served layout, stop the recorded new containers, restore the `--env-file` from
its `.pre-v0.4.0` copy, then start the recorded `old-running` IDs and probe with the
site file's `SITE_HOST` / `SITE_APP_URL`. No checkout or site-file rewrite is needed.

Only after acceptance, explicitly remove the stopped old resources. The removal
command checks the done marker, exact old project confirmation and healthy new stack:

```bash
./cutover-scopesigma.sh remove-old-volumes --layout install --install-dir "$HOME/scopedelta" --old-project scopedelta --new-project scopesigma --confirm scopedelta --dry-run
./cutover-scopesigma.sh remove-old-volumes --layout install --install-dir "$HOME/scopedelta" --old-project scopedelta --new-project scopesigma --confirm scopedelta
```

For served layout, use the same served options above, add `remove-old-volumes` and
`--confirm scopesigma-site-main`. Cutover never calls removal automatically.

### Changed

- Full ScopeSigma rename and release label v0.4.0 (#255, D-172).
- One-time copy-based installation cutover with automatic failure rollback.

## [v0.3.0](docs/releases/v0.3.0.md)

Release date: the date of the owner's `v0.3.0` tag and GitHub release.

### Added

- Record the hours actually spent on a work package, with history and exports (#155).
- A diagnosis page that lists recent errors and lets you download the log for a bug report (#111, #112, #113, #199, #200, #221).
- Scripts to run a personal copy on a computer with Docker (Linux; Windows is **NOT VERIFIED**) (#223).
- Database protection against damaging changes to configured calculation methods (#169, #198).

### Changed

- Report a bug opens a prefilled GitHub form that you submit yourself (#206).
- The steps for updating the live pilot server are kept as scripts in the repository (#201, #219).
- Platform guidance describes the local scripts; Windows stays **NOT VERIFIED** (#231).
- About shows v0.3.0; release notes and this change log are kept in the repository (#244).

### Fixed

- The local start scripts refuse a checkout marked as the live server's and the live installation's reserved name, reject unknown options and give clearer errors on Windows (#229).
- Internal build and test improvements with no visible change (#197, #168, #170).

### Security

- Limits on request rate, request size and slow database work, plus tighter container and browser settings (#118, #182).
- Backup downloads need a minute between downloads, stop when disk space is low and leave no duplicate archive on the server (#118, D-169).
- Stronger automatic checks keep private records and confidential workbook values out of any future public copy (#171, #177, #181, #186, #203, #220).

## [v0.2.0](docs/releases/v0.2.0.md) — 2026-11-14

### Added

- Installation-wide configured calculators with immutable published versions (#76, #110).
- Release updater with verified backup, status, resume and operator-confirmed restore before acceptance (#97, #98, #99).
- Licence and third-party notices in release archives and images (#81, #115).

### Changed

- ScopeΣ name and AGPL-3.0-or-later licensing, with a commercial licence available by arrangement (#70, #66, #81, #107).
- Keyboard navigation, compact-window layout, focus and accessibility improved (#122–#126, #147).
- Legacy workbook importer retired; existing project history remains readable (#151).
- README addresses release users (#39).

### Fixed

- Release build inputs, Docker Desktop installer directory handling and editor focus (#166, #61).

### Security

- Pinned base images and self-hosting guidance (#116, #117).

## v0.1.0 — 2026-11-11

### Changed

- First pilot release approved; About, the status bar and bug reports show v0.1.0 (#18, D-154, D-155).
- Package version and current-label documentation agree; install guide describes the actual installer checks (#18).

## v0.1.0-rc.1 — 2026-11-10

### Added

- Recorded Linux release-bundle candidate and fresh-install procedure, preceding the first pilot release.
