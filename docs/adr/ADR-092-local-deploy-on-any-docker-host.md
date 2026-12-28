# ADR-092 — Local deploy on any Docker host; Linux x86_64 stays the verified production platform

**Status:** Accepted by the owner on 2026-11-15 (D-171, ticket
#223; proposed the same day). Windows local deploy remains
**NOT VERIFIED** (decision 4): the owner accepted the decision and asked for the merge before the Windows test. **Amends**
D-079 / [ADR-039](ADR-039-dell-linux-release-and-production-runtime.md) (the "Windows and macOS are NOT VERIFIED
for current revisions" wording) and the platform sentence of D-164 / [ADR-086](ADR-086-release-installation-update-procedure.md)
("Linux x86_64 only; Windows and macOS not verified"). The Dell production runtime, the release bundle and the
updater are unchanged.

Amended by D-172 (2026-11-16): local deploy defaults and runtime identifiers use
ScopeSigma names in v0.4.0, including the Compose project, database/roles,
environment keys and marker. Existing installations require the one-time cutover.
The platform verification status and earlier history below remain unchanged.

## Context

D-037 / [ADR-014](ADR-014-containerized-cross-platform-runtime.md) designed ScopeΣ to run in Docker Desktop on
Windows and macOS: the application, the migrations and PostgreSQL all run in Linux containers. Windows was the
verified release platform until D-079 / ADR-039 (2026-10-17) moved the release to the Dell Linux host. D-079 marked
Windows "NOT VERIFIED" only because the Dell host was then the only host being tested; it was a verification-scope
statement, not a technical requirement of the application.

A manager review on 2026-11-15 found the hard Linux requirement unclear and asked that ScopeΣ also run on Windows
for local deployment and testing. The wording in README, `scripts/release/INSTALL.md`, docs/11 and D-164 reads as a
general Linux-only requirement. The only technical blocks are the release installer (`scripts/release/install.sh`
refuses a non-Linux `uname`) and the release updater, which stay Linux-only by this decision.

A second, real risk on Windows is line endings: Git for Windows defaults to `core.autocrlf=true`, which checks text
files out with CRLF. That breaks shell scripts copied into Linux containers and would change the bytes of
`drizzle/*.sql`, whose hashes the migration tooling and `update.sh` compare.

## Decision

1. **Platform statement.** ScopeΣ runs anywhere Docker runs. Windows (Docker Desktop, Linux containers) is
   supported for **local use and testing** through `scripts/deploy.ps1`. Linux x86_64 remains the **verified
   production and release-bundle platform**: the Dell host (D-079 / D-080), the release bundle
   `scopesigma-<label>-linux-amd64.tar.gz`, `install.sh` and `update.sh`. macOS is not claimed.
2. **Two mirrored local deploy scripts.** `scripts/deploy.sh` (Bash) and `scripts/deploy.ps1` (PowerShell) are thin,
   equivalent wrappers over `docker compose` for a source checkout: same steps, order and messages; no operating
   system detection; no configuration values except the printed URL. They change to the repository root relative
   to their own location, refuse a root `.scopedelta-served-checkout` marker (including a dangling
   symlink) before any Docker call, then resolve the effective Compose project name through read-only
   `compose config` and refuse `scopesigma-site*` or an undetermined name with exit 1 before any
   state-changing Docker call, even for the down flag (#229); Bash accepts only no argument or exactly
   `--down` (otherwise usage on stderr and exit 2 before Docker), and PowerShell rejects unknown parameters
   and extra positional arguments. They create the `reports/private/backups`
   bind-mount directory as the invoking user, build
   the production `runtime` image, start PostgreSQL, run `migrate`, start the built
   app from `compose.yaml` + `compose.pilot.yaml` + `compose.local.yaml` (loopback `127.0.0.1:3001` unless
   `PILOT_PORT` is set, local-only example passwords), wait for the container health check (error and exit 1
   on timeout or a missing container, with a shortened logs hint) and print the URL. A re-run rebuilds and
   restarts in place and keeps the database volume. A
   `--down` / `-Down` flag stops the stack without removing volumes. These scripts are for local use only: never
   for the Dell host, a pilot or a release installation, and they do not replace the recorded deploy scripts
   (`scripts/ops/deploy/`, #201) or `scripts/isolated-dev-env.sh`.
   The PowerShell wrapper scopes `Continue` around native Docker calls to tolerate PowerShell 5.1 stderr
   progress and checks each exit code; real Windows verification remains pending.
3. **Line endings are fixed in the repository.** `.gitattributes` sets `* text=auto eol=lf`, `*.ps1 text eol=crlf`
   and `binary` for binary assets, keeping the existing entries; the tree is renormalized once. Migration files keep
   their exact bytes, so their recorded hashes are unchanged; the renormalization PR records the proof.
4. **Verification status.** Windows local deploy is **NOT VERIFIED** until the owner's test on a real Windows host
   with Docker Desktop passes (fresh clone, `.\scripts\deploy.ps1`, healthy, URL responds, re-run keeps data). The
   result and date are then recorded in this ADR, D-171 and the docs that state the status.

## Consequences

- README, `scripts/release/INSTALL.md`, docs/11 and the isolated-development guide no longer state a general
  Linux-only requirement; they state the release bundle's and the production host's Linux x86_64 scope accurately.
- Out of scope (ticket #223): a native Windows release installer or updater (`install.ps1` / `update.ps1`; WSL2
  stays as documented in INSTALL.md), native Node on Windows without Docker, agent tooling on Windows
  (`gate.sh`, `isolated-dev-env.sh` stay Linux), macOS support claims, and any change to the Dell deployment, the
  application, the schema or the migrations.
- The full gate still runs only on Linux. A defect specific to Docker Desktop on Windows is found by the owner's
  test or by local users, not by the gate.
