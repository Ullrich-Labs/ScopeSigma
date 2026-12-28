# Linux CI preview

#544 stages a manual verification workflow for the accepted [multi-architecture release target](../adr/ADR-096-secondary-dell-target-and-multi-arch-release.md).
Every executable job requires a public repository and the repository variable
`SCOPESIGMA_CI_ENABLED=true`. The caller accepts manual dispatch only. The date
around 2026-12-06 is a planning estimate. The existing Linux gate and local amd64
release procedure remain authoritative under [ADR-081](../adr/ADR-081-pull-requests-review-agent-merge-and-bundles.md)
and [ADR-082](../adr/ADR-082-tiered-verification-gate.md). Local releases continue
until the repository is public and the owner approves enabling the separate release
workflow under ADR-096.

## What runs

| Layer | linux/amd64 | linux/arm64 |
| --- | --- | --- |
| Application | Full Node gate with the Docker backend on `ubuntu-24.04` | Same gate on `ubuntu-24.04-arm` |
| Platform | Test bundle with the current release manifest, fresh synthetic install, forward update and injected pre-acceptance failure that must restore the previous installation | Native runtime, migration and operations image archive with a checksum and reload check, followed by the synthetic hardened runtime smoke |
| Installer and updater contract | Current x64 checks and smoke | Deferred to a separate arm64 installer spec under ADR-096 |

[`ci.yml`](../../.github/workflows/ci.yml) runs the platform matrix after both jobs
in [`ci-app.yml`](../../.github/workflows/ci-app.yml) pass.
The app jobs set up a linked worktree and isolated Compose project, then invoke
`node scripts/dev/gate.mjs --base HEAD --full` once. This tests the entire checked-out
revision through the existing lint, typecheck, database, unit, recovery, build,
E2E and audit lanes. The workflow does not own the list or order of these commands.
`--base HEAD --full` runs every full-gate lane, including F-19, regardless of
the path rules in [the gate map](../../config/gate/gate-map.json). Local merge
evidence uses the recorded task base to compute the tier. The map exempts
`.github/README.md` specifically. Workflow files still select the full tier.

[`config/test-platforms.json`](../../config/test-platforms.json) describes the
Linux-only and Linux/x64-only coverage. The full gate in each matrix job runs
the applicable Linux cases as part of the app verification. Existing case-level
platform guards select the x64-only cases on amd64. Mixed files keep their
portable cases. The platform workflow relies on that coverage and adds native
package and runtime checks without running the unit suite again.

[`ci-platform.yml`](../../.github/workflows/ci-platform.yml) verifies both the
host and Docker engine architectures. It uses native Docker builds with no
emulator. The amd64 lane creates two unpublished, same-schema test versions on
the same source revision. It verifies the archive checksums and uses the existing
installer and updater to exercise install, update and rollback on loopback with
synthetic data. This smoke covers the package contract and data continuity for
same-schema updates. Historical-version and migration-recovery validation still
use the established release procedures.

The arm64 archive is a local Docker image archive. The accompanying
[`hardened-release-smoke.sh`](../../scripts/dev/hardened-release-smoke.sh) builds
and runs the corresponding native targets in a disposable synthetic project and
checks migration, app, backup and restore. The arm64 installer, updater and
redistributable bundle stay pending under ADR-096. When that contract exists,
run its install/update/rollback scenario on the same native arm64 lane.

## Permissions and release boundary

Each job checks out the selected revision with credential persistence disabled.
The verification jobs use `contents: read`. The Node gate still finalizes its
local evidence. Its GitHub commit-status helper runs without a GitHub credential
in the hosted job, so the Actions check and the existing `scopesigma/gate`
status are independent. CI uses disposable Compose data and keeps generated
credentials, installation logs, backups and archives on the runner. There is no
artifact upload, registry login or deployment. The publish stub requires a
release event. Its caller accepts manual dispatch only. The stub has no token
permissions or publication implementation. Enabling publication requires
explicit owner approval under ADR-096.

Checkout v6.0.2 was resolved through the GitHub commit API. On an action
refresh, review the exact source revision and use the peeled commit SHA from
`gh api repos/OWNER/ACTION/commits/TAG --jq .sha`.

Both jobs install Node with [the same script](../../scripts/dev/ci-install-node.sh).
It checks the native archive against [committed SHA-256 values](../../config/ci-node-sha256.txt)
before extraction and adds the new Node to the runner path only after verification.
For v24.22.2, both entries were checked against the upstream `SHASUMS256.txt`
after verifying its detached signature with the Node release key fingerprint
`5BE8A3F6C8A5C01D106C0AD820B1A390B168D356`. Repeat that check when refreshing
`.node-version` and the two checksums.

Both Dockerfile frontends use the Docker Hub multi-platform index digest for
`docker/dockerfile:1.7`. Node and PostgreSQL base images and the Playwright
browser source resolve by OCI digest. Refresh the browser source with the
lockfile's Playwright version. The build checks the pnpm tarball and PGDG
signing-key hashes before use. npm installs the verified pnpm tarball offline.
APT verifies signed repository metadata and
package checksums, and pnpm installs from the frozen lockfile with package
integrity checks. Those APT package selections track the signed repositories'
updates. The jobs use Docker and BuildKit from the runner and install no
separate BuildKit image. Image tags produced within each job refer to local
builds.

## Local arm64 dry run

Use a disposable Linux arm64 runner in Lima or OrbStack on the Mac. Run the
workflow's shell steps directly in the guest, with its local Docker engine so
bind-mounted paths are visible on both sides. Use synthetic data and a clean
local clone of the candidate SHA. The guest needs Docker Engine with Compose
and Buildx, Git, Bash, curl, Python 3, XZ, GNU tools, `jq`, `flock` and `ss`.
Use a guest with enough disk for the quality build,
image archive and test data. See the [isolated development guide](ISOLATED_DEVELOPMENT_ENVIRONMENT.md#tiered-gate)
for measured Linux VM sizing. Review its timing limitation before interpreting
results.

1. Use a disposable guest account with no GitHub, registry or operator
   credentials. Supply the required base images and dependency downloads from
   preloaded local caches if running offline. Leave the hosted CI switch unset.
2. Confirm `uname -s` prints `Linux`, `uname -m` prints `aarch64` and
   `docker info --format '{{.OSType}}/{{.Architecture}}'` prints
   `linux/aarch64`. From the candidate checkout, run the app step's shell body
   with the following local values. Run the verified Node step first, then
   prepend the resulting bin directory to the local path.

   ```bash
   export RUNNER_TEMP="$(mktemp -d)"
   export GITHUB_RUN_ID=local GITHUB_RUN_ATTEMPT=1 EXPECTED_MACHINE=aarch64 TZ=UTC
   export GITHUB_SHA="$(git rev-parse HEAD)" GITHUB_PATH="$RUNNER_TEMP/github-path"
   scripts/dev/ci-install-node.sh
   export PATH="$(cat "$GITHUB_PATH"):$PATH"
   ```

3. From the clean checkout, run the arm64 archive and synthetic runtime smoke
   step bodies with the same variables. Record the candidate SHA, native
   architecture checks, gate exit and evidence path, archive check and final
   smoke result. Keep these results local. A plan-only run or an emulated
   runner does not satisfy the dry-run acceptance.
4. After saving evidence, discard the disposable guest and its synthetic
   Compose resources. These steps prove the runner payload. Check the GitHub
   dispatch and visibility expressions in the first approved hosted run.

### OrbStack evidence (2026-11-23)

The disposable Ubuntu 24.04 guest and its Docker daemon both reported native
Linux/aarch64. The guest's nested Docker daemon used
`{"features":{"containerd-snapshotter":false},"storage-driver":"vfs"}` after the
default overlay mount failed. At 12 visible CPUs, all 442 browser tests passed
but two repository guard cases exceeded their timing caps under concurrent load.
The rerun used a four-CPU cgroup in the disposable guest
(`systemctl set-property --runtime system.slice AllowedCPUs=0-3`) so the
existing scheduler ran the unit and browser lanes sequentially under the
standard test and timing configuration.

Commands ran from a clean candidate using `bash -euo pipefail` on the workflow
step bodies and the environment above. The four timed phases were the verified
Node install, the app worktree's `node scripts/dev/gate.mjs --base HEAD --full`,
the platform step's `docker build --platform linux/arm64` and checksum-verified
archive reload, and `scripts/dev/hardened-release-smoke.sh`.

**PASS** at `a01c01906b0c423e3c13c12eae5e46bf88018f83`. The app and platform
step bodies match that candidate after the rebase. A subsequent amd64 gate
stalled in npm's local tarball install. The final Dockerfile installs the same
verified tarball with npm's offline option and disables audit and funding
requests during that install. A separate native OrbStack arm64 build of the
base target passed with those flags. The built image reported Node v24.22.2
and pnpm 11.28.9 when run with networking disabled.

| Phase | Elapsed | Result |
| --- | ---: | --- |
| Verified Node install | 2 s | SHA-256 match. A separate corrupt-archive check refused to register Node on the path. |
| Application full gate | 509 s | Exit 0. All 442 browser tests and the F-19 lane passed. The existing x64-only exclusions were recorded. |
| Arm64 archive | 49 s | Checksum verified. Runtime, migration and operations images reloaded and each reported `linux/arm64`. |
| Hardened runtime smoke | 44 s | Synthetic migration, demo, health, browser admin login, backup and verified restore passed. |

Total timed execution was 10 min 4 s. Raw evidence stayed local and the guest
and its synthetic Compose resources were removed. The guest fetched upstream
dependencies during the run. Hosted dispatch and publishing remained disabled.

## Switch-on checklist

1. Confirm the target repository is public, D-185 is accepted and the owner has
   explicitly approved the first hosted run. Check that the reviewed workflow
   files and all referenced inputs are present on the target repository's
   default branch, including after any public snapshot export.
2. Record a passing local arm64 dry run. Verify the native runner labels and
   available disk against the job requirements, including the current
   installer free-space preflight. Run `actionlint` and recheck action pins,
   token permissions, dispatch conditions and log contents.
3. Set `SCOPESIGMA_CI_ENABLED` to `true` for that repository. Manually dispatch
   the reviewed default branch. Verify the full gate and package smoke in both
   architectures, the expected x64-only coverage, and the skipped publish job.
   Clear the variable to stop further jobs from starting. Cancel in-flight
   runs separately.
4. Keep the current merge and release gates. A later change to triggers or
   required checks needs its own review. Implement multi-arch publication under
   a separate spec. First release-workflow enablement and each registry or
   GitHub Release publication require explicit recorded owner approval.
