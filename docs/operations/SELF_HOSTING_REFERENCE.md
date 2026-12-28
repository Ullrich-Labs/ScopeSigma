# ScopeΣ self-hosting reference

Start with the [installation guides](../install/README.md). Use this page for
advanced settings and recovery.

## Sign-in mode

The supplied Compose services explicitly select `unprotected-local` when the
installation environment omits `SCOPESIGMA_SIGN_IN`. Keep this mode on a trusted
network. The standalone server requires the mode in its environment.
Microsoft Entra sign-in uses a configured HTTPS public origin and the
single-tenant settings in the [operations guide](../11_OPERATIONS_BACKUP_AND_SECURITY.md#sign-in-configuration-599).
Project access and sharing must be in place before enabling it for work users.


## Docker setup

On Linux, follow [Install Docker Engine](https://docs.docker.com/engine/install/)
for your Linux distribution and [Install the Docker Compose plugin](https://docs.docker.com/compose/install/linux/).
If Docker requires administrator access, ask the server administrator to set up
your access. The ScopeΣ installer does not install packages or use sudo.

On Windows, follow the [Windows guide](../install/WINDOWS.md). For Linux local
use or testing from a source folder, `./scripts/deploy.sh` starts the same local
setup and `./scripts/deploy.sh --down` stops it while keeping the database.
The source setup uses published local-only example passwords, so keep it on
your own computer and use the [Linux release bundle](../../scripts/release/INSTALL.md)
for a server. Running the source script again keeps the database volume, and
exporting a different `COMPOSE_PROJECT_NAME` before running it selects a
separate set of containers and data.
See the [local deploy design](../adr/ADR-092-local-deploy-on-any-docker-host.md).

The v0.4.0 GitHub source zip was checked for Linux LF line endings in
`deploy.sh` and a sampled SQL migration, and Windows CRLF in `deploy.ps1`.
The repository's Git attributes select the same endings for clones, including
with Git for Windows' automatic conversion enabled.

## WSL2 with Docker Desktop (localhost)

For a localhost bundle install, use an Intel or AMD 64-bit Linux distro
under WSL2 and turn on Docker Desktop's WSL integration for that distro.
For a signed release, start with [publisher and archive verification](../../scripts/release/INSTALL.md#verify-and-unpack-a-linux-release).
Run `./install.sh --hostname localhost --bind-address 127.0.0.1` inside
WSL2 from the verified bundle directory. Choose a new installation folder and an unused port, and add
`--project-name` with a unique name if you already have a copy. Open the
printed `http://localhost:<port>` address from Windows.

If the installer cannot see Docker's data directory from WSL2, check free
space on Docker Desktop's virtual disk separately. The free space reported
for the WSL distro can differ from the space Docker can use.

Native Linux x86_64 with Docker Engine is the verified release platform.
`update.sh` also runs in a WSL2 distro with Docker Desktop's WSL2 engine
(D-220). It refuses a Docker Engine installed inside WSL, WSL1 and Docker
Desktop on Linux. The separate [Windows PowerShell
path](../install/WINDOWS.md) is **NOT VERIFIED** until the owner's Windows test passes.

## Unattended installation

For a signed release, [verify and unpack the archive](../../scripts/release/INSTALL.md#verify-and-unpack-a-linux-release)
before running these commands from the verified bundle directory.
Use a new installation directory and an unused port. Show the supported
flags and the environment variables that do the same job:

```bash
./install.sh --help
```

| Flag | Environment equivalent | Value |
|---|---|---|
| `--hostname HOST` | `SCOPESIGMA_INSTALL_HOSTNAME` | Exact name or IPv4 address clients enter, required even with `--yes` |
| `--port PORT` | `SCOPESIGMA_INSTALL_PORT` | Default `8080`, excluding reserved port 3000 |
| `--install-dir DIR` | `SCOPESIGMA_INSTALL_DIR` | New directory, default `$HOME/scopesigma` |
| `--project-name NAME` | `SCOPESIGMA_INSTALL_PROJECT_NAME` | Default `scopesigma`. Use a different name for a second instance. |
| `--bind-address ADDRESS` | `SCOPESIGMA_INSTALL_BIND_ADDRESS` | Installer default `0.0.0.0` for a trusted private network. Use `127.0.0.1` for local-only access. |
| `--demo` or `--no-demo` | `SCOPESIGMA_INSTALL_DEMO` | `yes` (default) or `no` |
| `--yes` | `SCOPESIGMA_INSTALL_YES` | `yes` to skip the questions, `no` (default) to ask |

For example, to install a local-only copy without sample projects:

```bash
./install.sh --yes --hostname localhost --port 8080 \
  --bind-address 127.0.0.1 --install-dir "$HOME/scopesigma" --no-demo
```

## Cutover from v0.3.0

The product rename requires a one-time cutover from v0.3.0 to the **v0.4.x**
series. Use a stable v0.4.x bundle that contains the updated cutover helper.
The existing v0.4.0 and v0.4.1 release archives contain the older helper.
The updated helper checks the bundle's file list and checksums. Verify and
extract the bundle outside the installation, then run its helper using
[the cutover commands](../releases/v0.4.0.md#mandatory-one-time-cutover) and
[verification and rollback steps](../releases/v0.4.0.md#verification-rollback-and-later-removal).
The existing installation folder stays in place, typically `$HOME/scopedelta`.
Use that same folder with `update.sh --install-dir` after cutover.
For v0.5.0, follow the [separate-install procedure](../releases/v0.5.0.md#operator-procedure).

If the old database name has a suffix because it was restored, the updated
helper also requires the target Compose configuration to use the renamed
database with that suffix. The release Compose file reads the database name
from `POSTGRES_DB` in `.env` (default `scopesigma`), so set `POSTGRES_DB` in
`.env` to the running database name before the cutover; the helper renames the
prefix only. `update.sh` backs up and migrates only `scopesigma`, so it refuses,
before changing anything, an installation whose `.env` sets `POSTGRES_DB` to another
name: an installation cut over to a suffixed name cannot use `update.sh` yet; ask for
help before updating it. The historical v0.4.0 and v0.4.1 Compose files pin the default
database name; use a later stable v0.4.x bundle in that case, or ask for cutover
help and keep the archive and its checksums intact.

The preflight also checks every database URL of the target configuration
(`DATABASE_URL`, `PURGE_DATABASE_URL` and similar keys from `.env` or a private
override): one that still names the old database, or points at the `postgres`
service with a database other than the renamed one or `postgres`, is refused.
These checks refuse before the old stack stops and before the cutover lock,
state or backup files are created; `--dry-run` runs the same checks.

The cutover also requires Python 3, curl, flock, sha256sum and enough space for
a full copy of every old volume plus a verified dump. It discovers volumes
labelled for the old project. Use repeated `--volume NAME` for an explicit
inventory, `--skip-volume KEY` to exclude a cache, or `--backup-dir DIR` to
choose a different local backup folder. Keep the database volume in the copy.

The three database role passwords must contain printable ASCII only. If the
preflight rejects a password, ask a database administrator to rotate the
matching role password and update the old installation's `.env` together.
Confirm the old installation still works before trying cutover again. Keep
one `KEY=value` per line with Linux LF line endings. The cutover treats the
value literally, strips one matching pair of surrounding quotes, and rejects
line separators and control characters other than tabs.

## Self-hoster restore check (off-device copy)

To verify a copied-back `.tar.gz` backup archive on the server without leaving
temporary `scopesigma_restore_*` databases or extracted dump copies behind, run
the single restore-check command in the `operations` container from the
installation folder:

```bash
docker compose --profile tools run --rm --no-deps --pull never operations \
  pnpm db:restore -- --check /backups/<copied-back-archive>.tar.gz
```

The command:

1. extracts the `.dump` and matching `.dump.json` from the archive into a
   private temporary directory;
2. restores and verifies them into a fresh temporary `scopesigma_restore_*`
   database (refusing any target that is not `scopesigma_restore_*` and never
   touching the live database);
3. writes the `PASS` receipt into `/backups` (or `--receipt-dir <dir>`); and
4. drops the temporary `scopesigma_restore_*` database and deletes the
   extracted dump copy before exiting, including when verification fails.

Your copied-back `.tar.gz` archive and the written `PASS` receipt stay in place.
The receipt is proof of the check, not a pointer to a retained database you can
open. Pass `--database scopesigma_restore_<unique_name>` only if you want a
specific restore-prefixed database name. If the command is interrupted mid-run
(`Ctrl-C`/`SIGTERM`), manually drop any leftover `scopesigma_restore_check_*`
database and remove its `.scopesigma-restore-check-*` directory in `/backups`.

## Update and recovery

Use the [Linux update steps](../../scripts/release/INSTALL.md#update-an-existing-release-installation)
for normal updates. The updater needs a running, healthy install, native Linux
Docker Engine, or Docker Desktop's WSL 2 engine from a WSL 2 distribution (D-220),
`flock` and GNU command-line utilities. Keep the installation
directory owned by your account with permissions `700` and its `.env` at `600`.
Keep both current and previous release images. The updater lists older
image sets for possible removal and leaves them in the Docker store.

Keep at least 12 GiB plus three times the database size free on the
installation disk. On the Docker data disk, keep at least 12 GiB plus the
size of the new bundle's `images.tar` free.
The [update procedure](../11_OPERATIONS_BACKUP_AND_SECURITY.md#release-installation-updates-adr-086)
explains when the updater can roll back. The
[recovery runbook](RECOVERY_RUNBOOK.md#recover-a-release-installation-update)
explains each outcome and gives the `status`, `resume`, `resume --rollback`
and operator-confirmed `restore` commands. Use the same target bundle for
recovery. Keep the private `updates/<update-id>/` directory and its verified
backup. After any `STOPPED_*` outcome, leave the application stopped and obtain
a recovery decision.

## Installation record

A successful Linux install writes a private `installation.json` beside `.env`.
It records the bundle's version, label, status and source revision, the Compose
project name, the checksums of the installed Compose file and manifest, and
install/update timestamps. Keep the record and manifest together. A failed
install leaves no success record. See [release bundle contents](../11_OPERATIONS_BACKUP_AND_SECURITY.md#new-server-installation).

## Super admin setup

Keep the super-admin controls disabled unless you need them. In a private
terminal in the installation folder, run:

```bash
docker compose --profile tools run --rm --no-deps --pull never operations pnpm admin:password hash
```

Enter a 15–256 character password twice. The tool prints a
`SCOPESIGMA_ADMIN_PASSWORD_HASH=...` assignment. Replace that line in `.env`,
keep the hash private and apply it using the [app recreate command](../../scripts/release/INSTALL.md#configuration).
Then open **About → Super admin**. To disable the controls again, clear the
value and recreate the app. Use super admin only over HTTPS or from the server
itself. [Super-admin password and lockout](../11_OPERATIONS_BACKUP_AND_SECURITY.md#super-admin-password-install-time-adr-053)

## Network and resource limits

- [Security model](../11_OPERATIONS_BACKUP_AND_SECURITY.md#security-model-and-self-hosting)
- [Encrypted access and reverse-proxy example](../11_OPERATIONS_BACKUP_AND_SECURITY.md#plain-http-unless-you-add-tls)
- [Client, request, backup and runtime limits](../11_OPERATIONS_BACKUP_AND_SECURITY.md#self-hoster-resource-hardening-118)

## Local deploy guards

The source deploy scripts refuse either served-checkout marker, including a
dangling symlink. They do this before using Docker, including when the request
is to stop. Next they resolve the effective project with read-only
`docker compose config` and refuse a reserved project or a name they cannot
determine. The project may come from the environment or the local `.env`.
See [served checkout guard marker](../11_OPERATIONS_BACKUP_AND_SECURITY.md#served-checkout-guard-marker).

Bash accepts no arguments or exactly `--down`. PowerShell accepts `-Down`
and rejects unrecognised arguments. Both scripts create
`reports/private/backups` as the current user before Docker mounts it. The
scripts exit with an error if the app container is missing or fails the
180-second health wait. Use the healthy message to confirm startup. On
PowerShell 5.1, Docker can report progress on its error stream, so the wrapper
checks each Docker command's exit code separately.
