# Gate host profile

The Docker gate sizes browser workers, serial unit groups, and database forks in
the quality container. It reads CPU affinity and quota, and uses the tightest
visible memory limit from its cgroup and parents. With an unlimited cgroup it uses
the memory visible to Linux in the Docker VM. The reserve covers the build, pure
tests, and PostgreSQL services that share the VM. Pure Vitest forks use the
serial group count up to three. Runtime budgets and effective counts appear in
the gate log and `gate-run.json`. The change tier can reduce its automatic
browser allocation to leave room for overlapping lanes.

A profile is optional. The wrapper reads
`${XDG_CONFIG_HOME:-$HOME/.config}/scopesigma/gate-profile.json` on the gate host.
Set `SCOPESIGMA_GATE_PROFILE` to use an absolute path outside the worktree. The
profile can contain any of the optional fields below. Memory values are in MiB.

```json
{
  "schema": 1,
  "hostRole": "mac-gate-host",
  "reserveMiB": 6144,
  "workerMiB": { "browser": 1792, "serial": 1024, "database": 1536 },
  "caps": { "browser": 3, "serial": 2, "database": 2 },
  "overrides": { "serial": 1 }
}
```

Set `hostRole` to the label for this host in `config/gate/lane-budgets.json`.
The wrapper passes it to the change gate to select the recorded timings. A
missing label is reported and recorded timings are skipped.

Caps set ceilings. Overrides supply a preferred count within the caps, CPU
affinity and memory limits. For a diagnostic, the caller can set
`SCOPESIGMA_E2E_WORKERS` or `SCOPESIGMA_UNIT_CPUS`. The latter requests half
the supplied CPU count, rounded down to at least one serial group. Diagnostic
preferences are still bounded by resource limits and profile caps. Each shard
reads the profile on the device that runs it.

## Measure a device

Run this from an initialized isolated worktree with the device reserved for one
gate. Use a fresh evidence directory and the task's recorded base.

```bash
gate_samples=reports/private/gate/profile-calibration
GATE_MEASURE_WORKERS=1 GATE_EVIDENCE="$gate_samples" scripts/gate.sh --base <recorded-base> --full &&
  node scripts/dev/gate-profile.mjs measure "$gate_samples"
```

The measurement run executes complete verification with one worker of each kind
and without lane overlap. It samples the browser command, serial Vitest groups,
and the isolated database test forks separately. The measurement command uses
the highest observed increase over each starting memory sample, adds 25% and
rounds up to 64 MiB. The measurement includes the quality-container work for a
kind. Keep headroom in the reserve for PostgreSQL services outside that cgroup.
The command writes the three budgets to the profile and preserves other fields.
Calibration produces local evidence and leaves the revision's commit status alone.

## Refresh change-gate lane references

Use an idle reference host and an [isolated Compose worktree](ISOLATED_DEVELOPMENT_ENVIRONMENT.md).
Build the quality image once with `docker compose --profile tools build quality`.
Measure each of the following paths as the only changed path,
with the host's normal limits and profile.

| Scenario | Changed path |
| --- | --- |
| `plain-product` | `src/application/about-service.ts` |
| `scope` | `src/features/scope/workspace-screen.tsx` |
| `editing` | `src/features/editing/editing-workbench.tsx` |

The following Bash commands measure the Scope selection. Set `scenario` and
`GATE_CHANGED_PATHS` for each of the other two selections. Use a fresh evidence
directory for a later refresh.

```bash
revision=$(git rev-parse HEAD)
export GATE_BASE="$revision" GATE_HEAD="$revision" SOURCE_REVISION="$revision"
export SOURCE_DIRTY=false GATE_HOST_ROLE=mac-gate-host
if [[ -n "$(git status --porcelain)" ]]; then export SOURCE_DIRTY=true; fi
profile=${SCOPESIGMA_GATE_PROFILE:-${XDG_CONFIG_HOME:-$HOME/.config}/scopesigma/gate-profile.json}
export GATE_PROFILE_JSON='{"schema":1}'
if [[ -f "$profile" ]]; then GATE_PROFILE_JSON=$(cat "$profile"); fi

scenario=scope
export GATE_CHANGED_PATHS=src/features/scope/workspace-screen.tsx
evidence="$PWD/reports/private/gate/lane-references/$scenario"
mkdir -p "$evidence"
run_quality() {
  docker compose --profile tools run -T --rm \
    -e GATE_BASE -e GATE_HEAD -e SOURCE_REVISION -e SOURCE_DIRTY \
    -e GATE_CHANGED_PATHS -e GATE_HOST_ROLE -e GATE_PROFILE_JSON \
    "$@" quality pnpm verify:tiered </dev/null
}
for run in 1 2 3; do
  sample="$evidence/$run"
  mkdir -p "$sample"
  run_quality -v "$sample:/gate-evidence" -e GATE_EXPORT_DIRECTORY=/gate-evidence \
    > "$sample/console.log" 2>&1 || break
done
```

Use three passing `gate-run.json` records for each selection. Confirm that their
`budgetTotal.fingerprint` and `budgetTotal.workers` match and that none retried.
Store the reference under `recorded[hostRole][fingerprint]` in
[`lane-budgets.json`](../../config/gate/lane-budgets.json). Take the per-lane and
total medians in whole seconds. For each lane, set its budget to the unrounded
median plus 20 %, rounded up to the next five seconds. Keep the elapsed budget at
120 seconds. Copy `budgetSelection` into the reference's `selection` field.
It reflects the browser modes resolved by Playwright discovery. Record the
scenario, changed path, measured worker profile, case counts, date and revision.
The structure test checks every fingerprint against the current selection
planner and Playwright discovery. Re-measure affected references when their
selection or reference worker profile changes.

## Read retries

`gate-run.json` records command and container attempts with worker counts, the
observed signal and peak cgroup usage. A missing peak means the cgroup did not
expose usage or the process died before it could sample it. A setup kill before
the quality container starts records the wrapper cgroup's sampled peak and any
retry worker ceilings. The wrapper archives earlier container attempts under `attempts/` in the same evidence directory.
A successful downscale adds a `suggestion` to the profile. The next run prints it.
To adopt it, review the workload and set the desired caps yourself.

A resource exit uses process status 75 and commit status `error`. The nightly
report uses `gate-runner-error` if the minimum-worker retry still ends that way.
See [ADR-107](../adr/ADR-107-adaptive-gate-runner.md) for the retry policy.
