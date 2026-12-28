# Full gate over two devices

Ticket #260 implements ADR-077 without changing tier computation, base ancestry,
or command coverage. Only a computed full
gate shards. Fast and none selections print the plan then use the normal path.

A failed evidence transfer blocks deployment. The combined record retains each shard's
verification command outcome when the worker exit and command evidence agree. A forced
sharded run is reported as `full FAIL (complete)` only when it includes a confirmed
verification failure.

Nightly and deploy-window `gate-red` reporters must both run from the served checkout.
The reporter lock serializes callers in that checkout. Reporting from separate checkouts
can race and open duplicate issues for the same repository. This is an accepted limit.

## Site configuration

Copy `config/gate/shards.example.env` to the host-local site file:
`${SCOPESIGMA_GATE_SHARDS_FILE:-${XDG_CONFIG_HOME:-$HOME/.config}/scopesigma-gate/shards.env}`.
Keep it outside Git. It is data, never sourced: only the six example keys are
accepted, once each; paths must be absolute, with no shell expansion or quoting.
`REMOTE_SSH_ALIAS` names an existing BatchMode SSH alias. `REMOTE_CHECKOUT` is the
peer's existing repository; `REMOTE_WORKTREE_ROOT` holds disposable detached
worktrees. `REMOTE_LOCK` is the peer's device gate lock (its parent must exist).
`PRIMARY_LABEL` and `REMOTE_LABEL` are host labels recorded in private evidence.
Python 3, Git, flock, Docker/Compose and tar are required on both devices.
Install a supported Node.js version (see `package.json` engines) on both devices.
The gate launcher looks on PATH, then at `$HOME/.local/bin/node`. On the peer,
use the PATH available in a BatchMode SSH command or the user-local location so
starting the worker requires no interactive shell setup.

## Run

Use a clean committed task worktree initialized by `isolated-dev-env.sh`. Clear
inherited Compose settings as in [the isolated guide](ISOLATED_DEVELOPMENT_ENVIRONMENT.md).
Never use the served checkout, live images, data or port 3000.

```bash
mkdir -p ~/tmp
flock -w 7200 ~/tmp/scopesigma-gate.lock scripts/gate.sh --base <recorded-base> --full --shards
flock -w 7200 ~/tmp/scopesigma-gate.lock scripts/gate.sh --base <recorded-base> --shards --plan
# Alternative placement for measurement:
flock -w 7200 ~/tmp/scopesigma-gate.lock scripts/gate.sh --base <recorded-base> --full --shards --shard-plan primary-f19
```

`config/gate/shards.json` is the selectable plan. `balanced` assigns fail-fast
then build→browser to primary, and unit/recovery then F-19 to remote.
`primary-f19` runs fail-fast, unit/recovery and F-19 on primary, with
build→browser on remote. Both plans keep unit and F-19 on one worker, so F-19
can start immediately after that worker's unit lane passes. F-19 uses per-file
forks and database clones from 8 CPUs on its worker. The 9-CPU minimum for
browser overlap applies to unsharded gates. Recovery can overlap unit on hosts
with 9+ CPUs under the gate CPU budget. At exactly 6 CPUs,
the DB clone phase can overlap one dedicated serial cluster group once the pure
phase finishes. `--full` always includes F-19. Other runs apply the existing
performance-trigger rules. A primary fail-fast failure fails the combined gate.
The remote may finish its work before collection.
Measured in #334 with a 10-CPU primary and a 4-CPU remote: `balanced` took 860 s and `primary-f19` 874 s end
to end, against about 6 minutes for an unsharded gate on the primary alone; the 4-CPU remote was the critical path
in both, and F-19 kept at least 61 % per-test headroom. `balanced` stays the default. Sharding pays only when no
single faster host is free; release heads run the unsharded full gate on the fastest gate host.

One gate-running worker per device: the caller holds the primary lock across the
whole command. The runner never takes that lock again. It takes the remote lock
itself over SSH, waiting up to 7200 seconds, for transfer, worktree, verification,
evidence collection and cleanup. Individual builds, tests and measurements must
hold the same device lock. Do not start another heavy job outside that lock.

No push is required: a full Git bundle supplies the committed objects to the peer.
The peer verifies both HEAD and tree SHA and cleanliness before environment init
or any tests. It creates a detached linked worktree, initializes its own isolated
Compose project and runs the worker from that tree. EXIT/INT/TERM traps destroy
that project and remove the worktree on failures as well as success. SSH uses
BatchMode, a bounded connect timeout and keepalives; a failed transport fails the
gate. A remote run has a bounded execution timeout. Abrupt device loss still
requires operator inspection after the device returns.

At startup, the peer acquires its device gate lock and sweeps recovery records
before allocating the new shard's bundle or worktree. Each run publishes a
`/tmp/scopesigma-gate-<token>.pid` cancellation record with the resolved checkout
and worktree root. The cancel command opens the record without following symlinks.
Before reading the PID, it verifies that the opened file is a regular file owned
by the shard user and that group and other users lack write permission.
The shard worktree and bundle live under the root's private
`.scopesigma-gate-<token>` directory. Before teardown the sweep verifies those
paths, the shard-specific filename, the recorded state directory's device and
inode, and the Git worktree registration.
The supervisor and its phases inherit the record's file lock, so a surviving
process can keep its shard state protected after the supervisor exits.

The sweep attempts up to 16 cleanups in 25 seconds and logs cleanup, held leases,
and failures to the remote transport log. Held leases do not count toward the
limit. The sweep tries the oldest records first and updates each attempted
record's modification time so later runs can reach records it skipped.
Exceeding the deadline fails the peer run before preparation. A failed teardown
keeps the record for a retry and records a successful Compose destroy before
removing the worktree, including a verified registration left locked by Git.
The sweep can remove an empty, owned control file once its lease is free, or
remove an empty, owned state directory if a matching record has no inode yet.
Other legacy or unmarked artifacts require operator inspection.

[`config/gate/cleanup-budget.py`](../../config/gate/cleanup-budget.py) defines the
cleanup deadlines used by the wrapper and shard supervisor. `GATE_CLEANUP_TIMEOUT`
defaults to 30 seconds and accepts a positive whole number with up to nine
decimal digits and no leading zero. A worker may spend another 5 seconds on Compose TERM, 1 on KILL
and 3 on final container removal. The supervisor gives the worker another 10
seconds to exit under load, for a total of the configured timeout plus 19
seconds. The peer has another 15 seconds for worker group escalation and 25
seconds for isolated project and worktree teardown. Teardown retains the
worktree for recovery if project removal fails or exceeds its deadline.

On INT or TERM, the wrapper records both child PIDs before cancelling the
supervisor and draining the logger. The supervisor records both process handles
before acting on cancellation and closes inherited lock descriptors on launch.
The peer lock wait runs as a background job, so TERM can interrupt it while
another job holds the lock. Bash establishes each background job's process
group before the peer shell acts on a pending signal. The SSH cancellation
command can wait up to 25 seconds for the peer to publish its PID and process
start time after launch. It opens a pidfd before checking the process start time
and sends TERM through that descriptor. This requires Python 3.9 or later and
Linux pidfd support (kernel 5.3 or later) on the peer.

The wrapper derives its supervisor deadline from the longest cancellation path.
During shard execution this covers the sequential SSH cancel, local worker
cleanup and SSH peer cleanup waits. A cancelled supervisor skips evidence
combination. If cancellation arrives during combination, the supervisor stops
the Compose process group and removes the named combiner container. Combination
has a 60-second normal run limit and a separate bounded removal. Remote archive
extraction has a 30-second deadline. Each worker exports its records through
the same per-run bind mount as the unsharded gate.
The plan and combiner containers run without a TTY and read from `/dev/null`.

A short transport check uses an existing committed revision, including the task
base when implementation files are still uncommitted. It transfers a bundle,
checks SHA/tree, initializes and tears down the remote environment without tests
or status publication:

```bash
flock -w 7200 ~/tmp/scopesigma-gate.lock python3 scripts/dev/gate-shards.py \
  --base <existing-revision> --check-remote --evidence reports/private/gate/remote-check
```

Check Node availability separately when preparing a peer. This transport check
can run against historical revisions and does not launch the gate entry point.

## Evidence and result

`reports/private/gate/<head12>-<timestamp>/` contains combined `gate-run.json`,
`verification-run.json`, `gate.log`, and `transport.json`. Each `shards/<name>/`
contains its raw gate/verification/shard records, gate log and lane logs; remote
also has `transport.log`. The combined gate record lists shard names, site host
labels, commit/tree identities, results, timings and evidence paths.

`GATE_LANES` selects a worker's lanes; absent it, `pnpm verify` behaves as before.
Unassigned lanes remain NOT_RUN and `otherShardLanes` names them. They are never
reported as passes. The pure TypeScript combiner requires every command/step to
have exactly one owner and complete passing evidence. Missing, malformed, dirty,
wrong-revision/tree, failing or incomplete evidence fails the combined gate.
An intentional F-19 skip follows the existing performance decision.

Only the primary calls `gate-status.sh post`, using the combined record. If the status
helper rejects a combined PASS, the primary records an evidence-collection failure,
rewrites `gate-exit` to 1 and attempts to post failure. GitHub transport failures leave
the gate exit code unchanged.

## Dependency image cache

`quality-cache.sh` hashes Dockerfile, package.json, pnpm-lock.yaml,
pnpm-workspace.yaml and .dockerignore. The Dockerfile includes pinned base image
digests and all dependency-stage instructions; these stages copy only those
package files. Add inputs to the key when those stages acquire new COPY inputs.
No runtime stage is changed. `scopesigma-gate-quality-deps:<full-sha256>` is built
only when absent. The quality stage uses that tagged dependency image, while its
source is rebuilt for each gate. Plain Compose builds default to the original
quality-dependencies stage. Each host has its own cache; no image crosses devices.

The newest three dependency tags are retained (the active key is protected).
Tagged images survive `docker builder prune -f`, `isolated-dev-env.sh destroy`
and `task-cleanup.sh`; those remove only task images. This is deliberate shared
host cache, containing tooling/dependencies, not project databases or credentials.
To reclaim it, remove only the `scopesigma-gate-quality-deps` tags while no gate
runs, under the device gate lock.
