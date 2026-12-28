# ADR-094 — Native macOS development runtime, staged; Docker stays a backend

**Status:** **Accepted by the owner on 2026-11-23** (D-183, #531, Mac-native 1).
Acceptance covers Stage 1 of the Trim scope following prototype #537.
ADR-014 and D-037 continue to govern the Compose runtime. The deferred native stages require
separate owner go-aheads. See D-184 to D-186 for gate authority and production scope.
The owner's 2026-11-30 request (#842) adopts Lima for the
[dedicated Mac gate host](../operations/MAC_GATE_HOST.md) and retains the Linux container gate.

## Context

ADR-014 (D-037) fixed one Docker Compose architecture for local development and self-hosting so that no host
Node.js, pnpm or PostgreSQL was needed. It named the cost: container builds and filesystem access are slower than
native development on desktop virtualization hosts. Since then the isolated environment (D-084 / ADR-041), the tiered
gate (D-148 / ADR-082) and the Compose-based recovery and serial test groups made every task start Compose projects
and run the gate inside a `quality` container.

Prototype #537 (throwaway branch `prototype/native-fast-gate`, record `prototype-537/RESULTS.md`, Apple M6 Mac,
2026-11-23, fast tier, 11 browser specs, one gate at a time): the native gate took **124 s against 133 s** in the
Lima VM (about 146 s through `gate.sh` with Compose start-up), about 10 % faster and not a step change; the native
unit run also skipped 13 files that need a Linux userland, so the like-for-like gap is smaller still. PostgreSQL 19.0
(server, `psql`, `pg_dump`, `pg_restore`) is available from Homebrew and the DB-backed groups, F-19, `db:check`,
`db:migrate:clean` and `audit --prod` passed natively. About 14 unit files (about 81 tests) in the fast set and 21
files (about 101 tests) in the full set need real change or Linux-only classification, and the gate accepts only the
Compose host names on port 5432.

**Owner decision of 2026-11-23 (scope TRIM):** speed is not the argument. The argument is dropping the VM and Docker
overhead on the Mac (the Lima VM needs 13 GiB). The programme is therefore cut to the parts that pay off on their own
and are reusable by the Linux hosts, and the rest is deferred, not dropped.

Facts checked on `main` `49d95c0a`: `compose.yaml`, `compose.isolated.yaml` and the `Dockerfile` operations image
use PostgreSQL `19.0` images, so a major-19 pin matches what production runs. `config/unit-test-groups.json` lists
eight `serialGroups` (release-update, release-cutover, deploy-scripts, restore-drill, task-cleanup,
integrity-audit, write-protocol, integrity-audit-guards).

<a id="decision-proposed"></a>

## Decision

### Stage 1 (do first; independent of the native backend)

1. **Linux-only test classification (#542).** Every
   matched Linux-only test file is classified portable, rewrite or platform-layer, and the inherently Linux ones are
   tagged and run only by the Linux layer. This helps any non-Linux host and is correct whether or not a native loop
   is ever built.
2. **Node/TypeScript gate wrapper (#540).** A Node/TypeScript
   wrapper becomes the entry point for the tiered gate with a backend seam. Stage 1 ships the `docker` backend (the
   current Compose `quality` container path) and may leave the `native` backend unimplemented. Tier computation stays
   in `config/gate/gate-map.json` and its rules (ADR-082 decision 2); the wrapper only chooses where the commands run
   and records the backend and host architecture in `gate-run.json`. `scripts/gate.sh` and `config/gate/` are **not
   changed by this decision**; the wrapper ticket changes them.
3. **Validator host:port part of #541.** The verification
   database URL validator accepts a loopback host with an explicit port in addition to the Compose host names, and
   rejects unsafe targets as before (replacing the prototype's environment-variable shim). The cluster supervisor
   half of #541 is deferred.
4. **Docker runtime on the Mac is OrbStack instead of Lima** (owner approved 2026-11-23). It remains the Docker
   backend of the gate on the Mac; the Lima VM sizing guidance in `ISOLATED_DEVELOPMENT_ENVIRONMENT.md` is replaced by
   [OrbStack setup guidance](../operations/ISOLATED_DEVELOPMENT_ENVIRONMENT.md).
   The [Mac bootstrap](../operations/MAC_BOOTSTRAP.md) checks the Docker development toolchain.
5. **Parallel development, Linux gate authoritative.** Development continues in parallel on Mac and on Linux
   servers. The Linux gate (ADR-082, Docker `quality` container) stays the authoritative gate, unchanged, until the
   deferred native work below is delivered and separately accepted.

### Deferred (each requires a new owner go-ahead)

6. **Native fast gate (#539).** Application, migrations,
   unit tests and Playwright for the fast tier run directly on the Mac with Node.js and pnpm from the pinned versions
   and native Homebrew-installed PostgreSQL, through the wrapper's `native` backend. Application and domain code stay
   free of Docker and macOS specifics.
7. **Pins fail closed.** For the native backend the PostgreSQL **major version 19 is pinned** and the gate fails, not
   warns, when the native server's major differs. Node.js and pnpm are pinned through committed version files
   (`packageManager` already pins pnpm; a committed Node version file and a committed PostgreSQL major file are
   added by the implementing ticket) that are also the single source for the Docker backend's build arguments.
   Minor and patch versions of PostgreSQL may float within major 19 on the native side. The deferred native backend would extend the existing Homebrew and Brewfile bootstrap
   to verify the native pins. It would preserve the user’s shell profile and limit service
   startup to the project’s own cluster directories.
8. **Six native clusters, allocated per task environment** (design default if approved), behind a supervisor (the rest of
   #541): one *shared* cluster, three *serial-group* clusters, a recovery *source* and a recovery *test* cluster.
   Every cluster has its own data directory under the task's ignored area, its own port and loopback address
   (`127.0.0.x`), listens on that loopback address only, and is stopped and deleted with the environment. Which of
   the eight serial groups share which cluster is decided by that ticket from measured runtime and isolation needs.
9. **Native full gate (#543)** is the subject of D-184 /
   ADR-095, itself deferred and conditional.

### Common

10. **Docker stays supported, and is the rollback.** Compose files, the `Dockerfile`, `scripts/isolated-dev-env.sh`,
    `scripts/deploy.sh`/`deploy.ps1` and the Docker backend remain maintained (D-171 is unchanged). Rollback of any
    stage is selecting the `docker` backend and, if native work was accepted and is abandoned, a decision entry that
    returns ADR-014's wording to "in force"; no data or schema is affected because native clusters hold synthetic
    task data only.
11. **Not in scope.** Production and release runtime, the Dell host, Windows, native Linux development loops, and
    any macOS production claim (see D-186).

## Consequences

- Stage 1 carries value without any native runtime: fewer Linux-only tests blocking other hosts, one wrapper that can
  later host a second backend, and a smaller Mac footprint with OrbStack instead of a 13 GiB Lima VM.
- No speed gain is claimed. The measured native fast tier is about 10 % faster than the VM, so the deferred stages
  rest on removing Docker/VM overhead on the Mac, not on throughput.
- If the deferred stages are later accepted: a host-installed toolchain to keep pinned and a bootstrap to maintain;
  native macOS and Linux differ (case sensitivity, `ulimit`, locale, `libc`, timezone data), so a defect specific to
  the Linux image is found by the Linux gate; six clusters per environment need a collision-free port and loopback
  allocator proven under several concurrent tasks; and ADR-014's "no host-installed Node.js, pnpm or PostgreSQL"
  consequence would no longer hold for the Mac development host (it still holds for production and for Docker).
- Until then nothing in ADR-014, ADR-082 or the Linux gate changes, and both hosts keep working in parallel.
