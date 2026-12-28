# ADR-107 — Adaptive gate runner

**Status** Proposed for adoption with #879

**Context** The complete Docker gate exhausted memory at five browser workers on
a gate host with eight CPUs. The other checks share the Docker VM with browsers,
PostgreSQL services, and the build. CPU count alone cannot predict capacity.
An infrastructure failure should not send reviewers looking for a failing test.

## Decision

1. Both running gate tiers size browser workers, grouped serial unit jobs and
   database forks inside the quality container. CPU affinity and quota, the
   effective cgroup limit, a memory reserve, and budgets for each worker kind
   govern the counts and overlap. The Linux VM memory limit is used if the
   container has no tighter limit. A host profile can adjust the assumptions and
   caps. A one-worker measurement run supplies machine-specific budgets. Pure
   Vitest forks use the serial group count up to three. F-19 concurrent forks
   share the database worker budget.
2. Before retrying, check for test failures and positive evidence of resource
   exhaustion. OOM kills, SIGKILL/137, browser target crashes, PostgreSQL
   memory or connection exhaustion and an expired deadline with sustained load
   or swap pressure qualify. Test failures take precedence, including a Vitest
   suite setup or import error with no assertion results. A machine-wide OOM
   counter increase is supporting evidence when the affected process was
   reported killed. Test-budget inventory returns exit 137 when Vitest receives
   SIGKILL or exits 137. The standalone nightly axe audit and gate parity
   diagnostics are outside command-level OOM correlation.
3. Reuse completed commands when the affected worker kind is known and the
   same container can safely rerun the failed command. If a process died without
   leaving trustworthy evidence, or a shared signal cannot be attributed, rerun
   verification in a fresh quality container. Decrease the affected count by
   one. An unattributed resource failure decreases all adjustable counts. The
   floor is one. Allow at most three downscales across command and container
   retries. A quality setup exit 137 enters this loop. Setup runs again before
   verification at the minimum worker counts when no quality plan survived.
   Record each attempt, its worker counts, evidence, and measured peak. A setup
   failure records the retry ceilings if set, no started workers, and the sampled
   peak in the wrapper cgroup where available.
4. A successful downscale remains a pass and records the reduction. The host
   receives a suggestion for those working counts for its next gate. The
   suggestion needs an operator to apply it to the profile. Exhausted retries
   produce `RUNNER_ERROR: resource` and GitHub status `error`. Merge and deploy
   require a qualifying success status on the relevant revision. The nightly run
   makes one further full attempt at minimum concurrency, then reports any
   remaining resource error under `gate-runner-error`. An independently failing
   audit still uses `gate-red`.
5. Record worker counts and scheduling alongside timing references and include
   them in the comparison fingerprints. Different counts, scheduling, or
   mixed-worker attempts prevent a direct comparison. The elapsed target remains.

This amends [ADR-106](ADR-106-per-change-gate-and-nightly-net.md) on scheduling,
timing comparisons and result classes. It amends the concurrency policy of
[D-142 / ADR-077](ADR-077-streamlined-v0-acceptance-and-multi-server-verification.md#amendment-d-142--per-device-worker-limit)
and D-187 to distinguish worker concurrency within one gate from simultaneous
isolated environments. The per-device limit remains one gate or isolated
test environment. No application or schema change.

## Verification

Tests use injected executions and resource samples. Container calibration,
complete-run timing and comparison with the historical application baseline are
measured on a gate device. The checked-in worker memory budgets are starting
estimates; the [host profile guide](../operations/GATE_HOST_PROFILE.md) describes
how to measure the device and preserve its operator settings.
