# Gate parity (#861)

The harness uses the change selector from #853 for the exact Git paths touched by
each fixture. The report includes the tier the gate would normally choose for
those paths and the expected case's membership in the computed change plan.
Playwright collection supplies the browser case titles and tags. The run measures
whether the case actually executes and fails. The summary reports measured
catch rates for each selection kind, with planned-only patches counted
separately. A patch with a declared `selectionKind` must compute the change
tier, select the named case through that mechanism and fail that case in the
selected run.

From a clean linked task worktree with the repository's dependencies installed:

```sh
PARITY_HISTORY=/path/to/failure-history.json pnpm exec tsx scripts/dev/gate-parity.mjs --plan-only
```

For the measured run, use the integrated revision containing the unit-plan runner
(#855) and the browser selection (#856). Take the host's heavy-run lock, then use
the test-only Compose project initialized by `scripts/isolated-dev-env.sh init`.

```sh
PARITY_HISTORY=/path/to/failure-history.json pnpm exec tsx scripts/dev/gate-parity.mjs --run
```

For each selected run, the harness invokes the change-tier runner with the
patch's changed paths. It uses the same unit, browser and build lanes, skips the
static lane, and reads the test reports from the isolated container. These
reports are for parity evidence only.

The reference run must pass the named case on clean code. It then runs that case
and the selected tests against the patch. An unexpected selected failure counts
only when the same selection passes the same case on clean code. Test setup
errors, timeouts and missing test results are reported as errors. A missed result
means the named reference case and the selected tests both passed.

Files go to `reports/private/parity` by default. Set `PARITY_OUT` to an evidence
directory to keep them elsewhere. The JSON report is checkpointed after each
patch. Rerun with the same output path and inputs to resume. A different revision
or modified fixtures require a fresh output directory. `PARITY_ONLY=01,02`
limits measurements while keeping every patch in the report. A partial run
checks only the requested measurements for its exit code. The full run exits 1
when adoption blockers remain, including missing measurements or unexplained
night-only coverage. An approved night-only reason goes in the patch's `nightOnlyReason`
field in the manifest. Historical replay uses recorded paths or a Git diff and
records the source. The [history mappings](history-mappings.json) identify renamed
or moved cases by their current file and title. Gate tooling, deploy, release and
operations tests may be retired with a reason and a removal commit already on
main. An open PR may use `"removedBy": "this-change"` for a case with a literal
declaration present at the merge base with `origin/main` and absent at `HEAD`.
Once the PR merges, replace that field with `"commit"` and the landed removal revision.
Product cases require a named current test for the same behavior.

`node --test scripts/dev/gate-parity.test.mjs` checks the harness without Docker,
browser or database work.
