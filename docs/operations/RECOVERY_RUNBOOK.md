# ScopeΣ recovery runbook

The initial internal release platform is the Dell Linux host with Docker Engine and
Compose (D-079 / [ADR-039](../adr/ADR-039-dell-linux-release-and-production-runtime.md),
amending D-063). This is the only verified operating path.
Run from the repository directory. Node, pnpm and PostgreSQL clients run inside
Linux containers. The commands do not require host database tools.

Run `pnpm db:*` in `migrate`/`database-check` (migrations) or
`operations`/`recovery-operations`, never in `pilot`: the
standalone runtime has no package managers or curl. It retains PostgreSQL 19
clients and tar/gzip for browser backups. Host recovery/restore-drill HTTP probes
use host curl. The pilot healthcheck uses Node `fetch`. The operations image
includes Node/pnpm, PostgreSQL server/client tools and the source tree with
dependencies for backup, restore, diagnostics and the load-test driver.

The database dump and its matching `.dump.json` metadata file form one recovery
artifact. Keep both files together. A Baseline / Delta Report is a report, not a
backup and not a re-importable database. Treat backups and metadata as confidential.
Their default location is ignored by Git: `reports/private/backups/`.
Restore only backups from the server's own backup directory or verified against
the SHA-256 recorded in the deployment record or purge log. A dump runs as the admin
role in the new database.

For the one-time Linux continuation checkpoint, the owner explicitly approved
including the archive and checksum in this private repository under
[ADR-034](../adr/ADR-034-git-delivered-linux-handoff.md). Follow the
[Linux guide](../archive/LINUX_CONTINUATION.md); routine captures remain in ignored storage.

## Recover a release installation update

This section is for a standalone release installation made by `install.sh`, using
its unpacked **target bundle** and native Linux Docker Engine, or a WSL 2 distribution
with Docker Desktop's WSL 2 engine (D-220). The repository/pilot
procedures below use different Compose services. Keep the target bundle, the
previous image set and the private installation directory together on this host.
For a signed release, [verify the publisher and archive](../../scripts/release/INSTALL.md#verify-and-unpack-a-linux-release)
before using a fresh download. Do not edit the journal or run `install.sh`
again to bypass an unfinished update.

Run these commands from that same target bundle, replacing the installation path
and update ID with the values from your installation:

```sh
./update.sh --install-dir "$HOME/scopesigma" status
./update.sh --install-dir "$HOME/scopesigma" resume
```

`status` is read-only: it shows the unfinished step, each live file's previous/target
match, the freshly observed schema and privileges, preserved restore targets and
recorded renames, and allowed next commands. It does not start/stop services, load
images, take a backup or rewrite the journal. If PostgreSQL or a tool's state is
unknown, investigate that failure first; never manually start the app. A running
migration/restore tool must finish before recovery can classify the database.

`resume` first removes a leftover unpublished probe. Before step 3 completes it
requires the same bundle checksum; partial rollback/target copies are rebuilt and
unfinished snapshot/backup steps repeat. Once step 3 completes it also requires
both saved copy sets to match their checksums, and every live file to match its
previous version (or recorded absence) or target version. A local edit or a damaged
copy set is refused: preserve evidence and obtain an operator recovery decision.
An interrupted update continues forward from its first incomplete step. Committed
migrations are not repeated; the idempotent provisioners and probes retry when
step 6 or 7 is unfinished. If a failed rollback restored previous files or PostgreSQL,
resume first reconciles the target files/image and retries target provisioning and
probes. A failed resumed step follows the ordinary failure rules.

To abandon an update **before acceptance**, request the rollback rules explicitly:

```sh
./update.sh --install-dir "$HOME/scopesigma" resume --rollback
```

Source schema and source privileges permit the previous app to restart after its
probes pass. Changed source privileges require successful previous-role provisioning
and exact source privileges first. A committed migration refuses image rollback and
leaves the app stopped with `STOPPED_NEEDS_DECISION`. An unknown database state
leaves it stopped with `STOPPED_UNKNOWN_STATE`. After `ACCEPTED`, rollback and restore
are refused because clients may have written; `resume` finishes publication and the
final probes only. Repair an incompatible target forward before resuming it.

### Confirm a pre-acceptance restore

Restore is allowed only for `STOPPED_NEEDS_DECISION`, or an interrupted update whose
schema is the complete migrated target, with a verified backup and no `ACCEPTED`.
It discards the failed migration's changes. It cannot discard accepted writes under
this procedure. The command prints the backup/checksum and requires you to type the
installation's exact Compose project name; `--yes` cannot skip this confirmation.

```sh
./update.sh --install-dir "$HOME/scopesigma" restore u20261113t120000z
```

The updater checks the private backup pair against the recorded checksums again,
rehydrates a missing backups-volume copy without overwriting different bytes, and
uses the recorded **previous operations image** to restore into a new
`scopesigma_restore_u<timestamp>_<attempt>` database. The administrator URL is derived
inside that container; do not paste database credentials into host commands.
Only the restore tool's matching stored-fact `PASS` receipt permits cutover. It then
disables connections, terminates sessions and renames the failed `scopesigma` database
to `scopesigma_failed_u<timestamp>` (a later attempt adds its attempt number), keeping
it with connections disabled. It promotes the verified target to `scopesigma`,
reconciles previous files (or keeps them untouched before completed step 3), reruns
the previous role provisioner, and requires the source schema/privilege snapshot and
project continuity to match before starting/probing the previous app. `RESTORED`
means those checks and the old app probes passed; no database was dropped.

If the previous role provisioner refuses after the cutover because the failed target
gave the application role a membership the previous release does not grant, the app
stays stopped and every database is kept; `resume` repeats the same refusal. Revoke
only that membership (as the database owner, `REVOKE <granted role> FROM scopesigma_app;`
inside the postgres container), then run `status` and `resume`. Do not change any other
role or grant by hand.

If restore is interrupted, run `status`, then `resume`. Durable database OIDs and
names resolve a rename whose response or journal write was lost, including a
missing `scopesigma` between the two renames. Do not rename databases yourself.
A failed attempt without a matching PASS receipt stays preserved; inspect it and
run `restore <id>` with a new typed confirmation to allocate the next target name.
No attempt reuses an earlier target. Keep the dump, metadata, receipts and journal
under `<install-dir>/updates/<id>/` private (directories 700, files 600), and copy the
verified backup pair to protected storage on another device yourself.

### Manually remove preserved databases after verification

The updater never removes failed databases or failed restore targets. After checking
that the restored app/data are correct, retaining the verified backup and evidence,
and confirming that no incident investigation needs a preserved database, the
operator may remove **one explicitly selected preserved name at a time**. This is a
manual destructive action; verify the installation/project and name first. Never
select `scopesigma`, `postgres`, a template, or another installation's database.
Use this installation's directory and project from `.env`; do not use a live pilot
project or the repository's development Compose file.

```sh
cd "$HOME/scopesigma"
# List the preserved names and their connection state first.
docker compose --env-file .env -f compose.yaml exec -T postgres \
  psql -X -U scopesigma_owner -d postgres -c \
  "select datname, datallowconn from pg_database where datname ~ '^scopesigma_(failed|restore)_u' order by datname;"

# Replace this example with exactly one verified preserved name.
docker compose --env-file .env -f compose.yaml exec -T postgres \
  psql -X -v ON_ERROR_STOP=1 -U scopesigma_owner -d postgres \
  -v remove_db=scopesigma_failed_u20261113t120000z <<'SQL'
select format('drop database %I', :'remove_db')
where :'remove_db' ~ '^scopesigma_(failed_u[0-9]{8}t[0-9]{6}z(_[0-9]+)?|restore_u[0-9]{8}t[0-9]{6}z_[0-9]+)$'
\gexec
SQL
```

A database with active sessions may refuse removal; inspect those sessions and the
incident evidence before proceeding. Keep the update record even after manual
removal, including which preserved name you removed and when. The image-retention
advice likewise remains manual: keep current/previous image sets and check other
installations before removing an older reference.

## Before a backup

1. Confirm the intended source in `.env` (`POSTGRES_DB`) and use the reviewed
   application checkout. Keep credentials in `.env` or the local secret store;
   `.env` is ignored by Git. Never paste credentials into commands or reports.
2. Record `SOURCE_REVISION` and `SOURCE_DIRTY` in the command environment or `.env`.
   The script honestly records `UNRECORDED`/`UNKNOWN` when they are absent. The dump
   also records the actual database migration IDs and hashes and application version.
3. Pause migrations and other schema changes while backing up. Normal application
   edits may continue: the dump and verification data share one exported PostgreSQL
   read-only snapshot. Sequence activity during capture causes refusal because
   PostgreSQL sequence counters are not transactional snapshots.
4. Every capture requires available backup storage of at least the greater of 2 GiB
   or three times the newest retained `.dump` size, including CLI `pnpm db:backup`
   before deployment, browser downloads, pre-purge backups and any fresh capture
   prepared for a D-081 drill copy. Below the reserve, capture stops with
   “Insufficient free space to prepare a fresh backup. Free backup storage and try again.”
   The CLI exits unsuccessfully; browser downloads return HTTP 507; purge returns HTTP 507
   `PURGE_BACKUP_STORAGE_FULL` and deletes nothing (any failed pre-purge backup prevents deletion). Backups are never overwritten or automatically deleted. An interrupted dump may remain
   without a completed metadata file and must not be used for recovery.

### PostgreSQL tool environment

`pg_dump` and `pg_restore` inherit no variables whose names start with `PG`
(case-insensitive). When a tool connects, the helper supplies a 10-second
connection timeout and takes the host, port, database, user and password from the
selected URL. It forwards the URL query parameters `sslmode`,
`sslrootcert`, `sslcert`, `sslkey`, `sslnegotiation` and `options`. With no
`sslmode` in the URL, the tools use libpq's default (`prefer`).

The in-process backup and restore clients use explicit URL-derived settings
and recovery defaults. They use UTF-8, connect without TLS unless the URL
enables it, and take startup options only from the URL's `options` parameter.
The recovery URL also accepts `application_name`, `statement_timeout`,
`lock_timeout`, `idle_in_transaction_session_timeout` and `query_timeout`
for the in-process clients. Recovery refuses all other query parameters and
any repeated parameter. When present, `sslmode` must be exactly one of
`disable`, `allow`, `prefer`, `require`, `verify-ca` or `verify-full`.
Recovery refuses `sslrootcert=system` in every mode, including when `sslmode`
is omitted. Use a CA file path instead. The tool and client builders refuse
zero-byte CA, certificate and key files, as well as whitespace-only CA files.
These errors identify the parameter without disclosing the file path.
With `sslmode=verify-ca` or `sslmode=verify-full`, the URL must include a
non-empty `sslrootcert` pointing to the CA file. Recovery refuses a missing
or empty value before starting a PostgreSQL tool or opening a connection and
reports “Recovery URL requires sslrootcert with sslmode=verify-ca or verify-full.”
The in-process client explicitly enables certificate verification in both
verify modes, even with `NODE_TLS_REJECT_UNAUTHORIZED=0`.
Use `sslmode=verify-full` to require certificate and hostname verification
in both libpq and node-postgres. Use `sslnegotiation=direct` only with
`sslmode=require` or a `verify-*` mode, since libpq refuses direct negotiation
with the default `sslmode=prefer`. Recovery gate preflight still refuses inherited
`PGHOST`, `PGHOSTADDR`, `PGPORT`, `PGSERVICE` and `PGDATABASE` to protect
the synthetic proof's endpoints.

**Upgrading from an earlier release.** Move required TLS and session settings
into each applicable recovery URL. Replace `PGSSLMODE` or `PGREQUIRESSL=1`
with an explicit `sslmode`. Replace `PGSSLROOTCERT`, `PGSSLCERT` and `PGSSLKEY`
with `sslrootcert`, `sslcert` and `sslkey` pointing to percent-encoded PEM file
paths readable where recovery runs. Use `sslnegotiation` for `PGSSLNEGOTIATION`
and `options` for `PGOPTIONS`, with percent-encoded values. For example,
`?sslmode=verify-full&sslrootcert=%2Fcerts%2Fpostgres-ca.pem` selects a CA file in
both clients. A setup that relied on `PGPASSWORD` or `PGPASSFILE` must put the
password in the URL's authority for servers that require password authentication.
Libpq may still consult its default files, including `~/.pgpass` and, in
other TLS modes without `sslrootcert`, `~/.postgresql/root.crt`.

#### Container proof overrides

Container commands invoked through `docker exec` use the container environment.
The load-test and resilience proofs separately check the nine container proof
overrides `PGHOST`, `PGHOSTADDR`, `PGPORT`, `PGSERVICE`, `PGSERVICEFILE`,
`PGSYSCONFDIR`, `PGPASSFILE`, `PGDATABASE` or `PGOPTIONS`.

## Download a backup from ScopeΣ

**Starting state:** the intended application is healthy at
`https://<site-host>/`, Docker is running, no migration is active and private
storage is available. Save intended edits and close the item editor first; the
backup includes saved data only. Allow approximately 2–5 minutes at the current
pilot scale and record the actual duration.

1. Click **Download backup** in the **top application header**, right of the
   **PROJECT** selector (left of **Guided tour**). **Expected:** a dialog states that all projects, saved
   history and baselines are included, regardless of the selected project.
2. Click **Create and download backup** at the dialog's **bottom right**. Keep the
   window open while **Creating a fresh backup…** is displayed.
   **Expected:** one fresh capture runs; repeat submission and dialog closing are
   disabled while the capture is pending.
3. At **Download started.**, open the browser's downloads list and confirm the new
   `ScopeSigma-[<label>-]YYYY-MM-DD-HHMM-<suffix>.tar.gz` archive completed
   (for example, `ScopeSigma-Dell-2026-10-30-1430-abcdef12.tar.gz`). Preserve its unique filename in private storage;
   do not overwrite an earlier file. Click **Close** in the dialog.
   **Expected:** the saved archive exists on the browser's device and workspace
   context remains unchanged. The notice does not prove the browser saved the file.
4. Use the preparation steps below to inspect and verify the exact downloaded
   archive. **Expected:** the dump and its matching metadata stay together.

The optional server environment `SCOPESIGMA_BACKUP_LABEL` supplies the instance label:
1–32 ASCII letters, digits or hyphens. Leave it unset to omit it; an explicitly empty
or invalid label fails the request before capture. `SCOPESIGMA_TIME_ZONE` selects the
IANA time zone for the filename (default `UTC`; for example `Europe/Berlin`). Invalid
zones fail with a clear configuration error. These settings are checked only when a
download is requested, so after changing either one, download a test backup at once
rather than discovering the error during an emergency. The name has no colons. The suffix is
the backup UUIDv7's last eight hex characters; archives are created exclusively,
so a collision fails instead of overwriting. Capture time inside metadata stays ISO
UTC, and the unchanged dump name and metadata `backup.filename` retain the full UUID.
The downloaded name is a convenient label, not the identity used for restore.

On failure, report step number, time, expected/actual result, visible error and
last verified checkpoint to the responsible owner. Retain partial artifacts and
private diagnostics. **Try again** requests a new capture; it never returns an old
archive as a successful replacement. If another capture is active, wait for it
to finish first. Pause consequential edits if Policy A's loss window is exceeded.

The browser device may be the application host. This download does not prove an
off-device copy; independent storage is deferred by the owner under ADR-032.
Final release approval and pilot-launch approval remain separate.

## Create a backup with the operations tool

```text
docker compose run --rm --no-deps --pull never operations pnpm db:backup
```

On live, omit `--build`: it re-tags the `:dell` operations image. Use the
recorded local image with `--pull never`; build task images during isolated
preparation only, before an incident.

The successful result gives `dumpPath`, `metadataPath`, SHA-256 and verification
counts. Container `/backups/` maps to host `reports/private/backups/`. Copy **both**
files together and verify their checksums. The owner approved interim local or
downloaded backups under ADR-032; independent storage remains deferred. When that
requirement resumes, copy both files to its approved location and verify the copies.
A same-computer copy cannot protect against losing that computer.

The metadata contains UTC capture time, source database name/locale/encoding,
application/source version, migration history, PostgreSQL server/client versions,
dump size and SHA-256. It fingerprints every application table, sequence counter,
schema definition, including every stored baseline revision, membership and seal.
Capture also records code-dependent baseline/comparison/report diagnostics for all
five metrics; a single baseline is compared with itself. All table
rows are checked even when a project has no baseline. Metadata contains no
connection strings, passwords or copied source rows.

The operations image uses PostgreSQL 19 clients from the official PostgreSQL
image. Backup requires a PostgreSQL 19 source and 19.x `pg_dump` and
`pg_restore`. Restore also requires a backup from PostgreSQL 19 and a PostgreSQL
19 target. Restore into a separate database. For a recovery drill, use the
dedicated PostgreSQL 19 cluster with its own `scopesigma_recovery_postgres19_data`
volume. Before switching a PostgreSQL 18 source to the PostgreSQL 19 release,
take the backup using the previous release's operations image. Preserve the
PostgreSQL 18 volume and backup artifacts with that installation and its tools.
An empty `19/docker` directory left in the PostgreSQL 18 volume by a refused
startup requires no cleanup.

### Stored-data verification across code revisions

Restore verifies the dump checksum/size/name, the complete metadata manifest checksum,
locale/encoding, every table’s count and exact stored-row hash, schema definitions,
sequence state and migration history. These stored facts are the integrity authority.
This includes report inputs, immutable baseline memberships/seals and stored calculation
outputs; none is recomputed or silently migrated during verification.

`captureRecoveryManifest` historically also called `BaselineQueries.snapshot`,
`compareBaselines` and `renderBaselineReport`. Those generated diagnostics are **not
stored reports**: there is no stored report table in this schema. Changing report
wording (for example D-097’s recorded-name label) changes all rendered hashes even
when the dump’s data is identical. Snapshot/comparison structures can also change
with code. Restore now skips all such derived calls and compares the complete stored
facts instead. Legacy format-1 backups remain supported; their diagnostic fields and
manifest checksum still undergo artifact validation, but their derived hashes are
not compared with today’s output. Real row, schema, sequence or migration differences
still fail closed. No table or column is excluded.

New receipts say `verification.basis: STORED_DATA_V1` and record
`storedFactsSha256`. `manifestSha256` binds the original complete manifest;
`reportCount` counts capture-time diagnostic reports, **not re-render checks**.
Baseline count comes from the restored table. Exact regeneration of historical report
text is a separate compatibility check requiring the producing code/image, not a
condition for proving stored-data recovery. Checksums establish integrity relative to
the trusted artifact; they are not signatures against an attacker replacing both files.

## Prepare a downloaded archive for verification or restore

For the attended D-081 copy and isolated drill, use the scripted
[launch-checklist procedure](pilot/launch-checklist.md#l-5--d-081-off-device-copy-and-restore-drill)
(`scripts/ops/restore-drill.sh --help`). It reuses `pnpm db:restore`; the manual
extraction steps below remain useful for diagnosis.

Use only a trusted archive created by the intended ScopeΣ instance. Keep the
original `.tar.gz` unchanged. Browser-downloaded bytes are the recovery input;
checking a different server-side copy does not prove the download survived intact.
Allow approximately 5–10 minutes for the first attended extraction and checks;
measure actual time. A full restore drill follows separately.

1. Record the downloaded archive's actual filename, location and SHA-256 in the
   private checkpoint log. On Dell Linux use `sha256sum '<actual archive path>'`
   with the real path. **Expected:** a
   readable completed archive and a recorded hash, without changing the file.
2. Inspect the archive listing before extraction, using the archive viewer or
   `tar -tvzf '<actual archive path>'`. **Expected:** exactly one server-named
   `.dump` and its matching `.dump.json`, both regular files with simple filenames.
   Reject unexpected entries, directories, links, absolute paths or `..` path
   segments. Do not extract an untrusted or unexpected archive.
3. Create a **new, empty private folder**, with a unique name, under
   `reports/private/backups/` on the recovery host, for example
   `mkdir -m 700 'reports/private/backups/<unique-name>'` (a plain `mkdir` may leave it
   readable by other users). Check that it is empty
   (`ls -A -- 'reports/private/backups/<unique-name>'` prints nothing) and
   extract only the two verified files there. Use
   `tar -xzkf '<actual archive path>' -C '<new empty folder>'`; `-k` prevents replacing
   existing files. Use only after the
   preceding listing check, and never extract over an existing backup. If moving
   the archive to a recovery host first, copy without replacement and compare its
   SHA-256 on both devices. **Expected:** the original archive and older backups
   remain intact; the new folder contains only the matching pair.
4. Read the `.dump.json` metadata. Confirm its `backup.filename` is the extracted
   dump's filename, `backup.bytes` equals its file size, and `backup.sha256` equals
   the dump's SHA-256. On the Dell host, from the repository root (the new folder holds only this pair):

   ```text
   cd 'reports/private/backups/<unique-name>'
   jq -r '"\(.backup.filename) \(.backup.bytes) \(.backup.sha256) \(.createdAt)"' *.dump.json
   stat -c '%n %s' *.dump
   sha256sum *.dump *.dump.json
   cd -
   ```

   Record the metadata file's SHA-256 (second `sha256sum` line) and `createdAt`
   (last `jq` field: the UTC backup-start time, set just before the snapshot; use it,
   conservatively, as the capture time for Policy A's backup age). **Expected:** the
   filename, size and dump SHA-256 match exactly. A filename alone is not a verification result. The restore command
   below also validates the metadata schema and manifest fingerprint before use.
5. Use the extracted dump path, not the `.tar.gz`, in the following restore
   procedure. A host folder `reports/private/backups/<new-folder>/` is available
   as `/backups/<new-folder>/` in the recovery container. Choose a new target
   database name and retain the archive, both extracted files and subsequent
   receipt. **Expected:** recovery uses the exact downloaded pair.

On any listing, transfer or checksum mismatch, stop before restore, retain all
artifacts and report the failing step with expected/actual results privately.
Do not repair metadata to match altered bytes or substitute a different dump.

## Restore into a separate PostgreSQL instance

Restore only a trusted ScopeΣ dump. PostgreSQL restores schema functions as
well as data; a checksum establishes integrity, not the trustworthiness of its
creator. Keep the matching application checkout and migration files with release
evidence. Backups from an unsupported schema/application version fail verification.

1. Start the dedicated recovery instance. It has its own persistent volume and no
   host port. It neither replaces nor shares storage with the working database.

   ```text
   docker compose --profile recovery up -d --no-deps --pull never --wait recovery-postgres
   ```

2. Substitute the actual dump filename printed by the operations backup or
   extracted from the downloaded archive, including its new subdirectory, and a
   **new** lowercase target name beginning `scopesigma_restore_`. Never reuse a
   prior target name.

   ```text
   docker compose run --rm --no-deps --pull never recovery-operations pnpm db:restore -- /backups/<backup>.dump --database scopesigma_restore_<unique_name>
   ```

3. Wait for `status: PASS` and a `receiptPath`. The script checks the dump/metadata
   before connecting, refuses an existing target, creates a fresh database from
   `template0`, and restores with a single transaction and no source owners/ACLs.
   It verifies locale, schema, all stored rows (including baseline history), sequence
   counters and migrations. See the stored-data verification rule above.
   Before pg_restore it revokes PUBLIC CONNECT/TEMP on the target and the restoring
   owner’s default function EXECUTE. It then provisions the restricted application
   and dedicated purge roles, verifying app has no purge EXECUTE and purge has no
   table/sequence privileges or other user-function EXECUTE. It checks required reads/
   writes and absence of ownership, role inheritance, administrative privileges,
   DELETE, TRUNCATE, trigger changes, history updates and seal insertion grants.
4. Preserve the receipt with the dump. It binds the successful verification to the
   exact destination host, port and database and the backup checksum. No success
   receipt is written after any failed check. Failure leaves any new database and
   artifacts available for investigation. Choose another unique target for a retry;
   set a fresh `RECOVERY_TARGET=scopesigma_restore_$(date -u +%Y%m%dt%H%M%Sz)`
   and re-run `save_recovery_vars` to write `declare -p` into the incident `vars`
   file if using the live procedure below. Never reuse a failed target. This
   runbook contains no database drop, overwrite or volume deletion command.
5. Point a separate pilot application instance at the verified recovery database
   using the restricted role, leaving the working application connected to its
   existing database. Follow **Inspect a recovered database without replacing a
   running application** in [PILOT_RUNBOOK.md](PILOT_RUNBOOK.md), which omits the
   live migration command and starts a separate inspection container.
   Review the project list, both baseline states, exact delta reconciliation and
   downloaded report before deciding to use recovered data for further work.

`operations` targets the working PostgreSQL instance; `recovery-operations` targets
the separate recovery instance. A deliberate same-instance restore is also safe
with a fresh target name: an existing application login must authenticate with its
existing password and already have safe attributes. Recovery never changes an
existing role's cluster-wide password or attributes; grants apply only inside the
new database. A missing application role is created with restricted attributes.

## Recover live (Dell runtime)

Policy A’s objective is a usable recovered application within **eight working hours**.
Start the incident clock when service is lost; record detection, approval, artifact
selection, restore, cutover and successful probes. Escalate early if a compatible
image, credentials, storage or owner availability threatens that objective. This
procedure covers database loss with the host/storage still available. It does not
prove recovery from host loss: the owner deferred the off-device destination on
2026-10-31, and **D-081 remains an open pilot gate**.

### Decide and prepare before stopping service

- If the database is sound and a compatible application fix can restore service,
  roll forward rather than discard saved work. Preserve logs and take a checkpoint.
  Never roll an old image back across migrations 0012, 0013, 0014 or 0016 (D-089 / ADR-045,
  D-103 / ADR-049, D-107 / ADR-053, D-113 / ADR-059).
- Restore for proven database loss/corruption or an approved return to a known
  checkpoint. Agree the checkpoint and potential lost work with the owner. **Obtain
  explicit owner approval before any live rename, connection termination, restore
  or database cutover: this is a destructive live database action.** Standing deploy
  approval D-093 does not cover it. Record the approval and scope privately.
- Select the trusted dump plus matching metadata using the archive/checksum steps
  above. Read `.application.sourceRevision` and `.manifest.migrations` with `jq`.
  Keep the producing runtime/operations image identities from deployment evidence
  (for the known pre-0012 checkpoint, see the
  D-089 deployment record).
  A pre-0012 backup can use the reviewed current operations image with
  `STORED_DATA_V1` verification, followed by forward migration to the chosen runtime’s
  level while all readers stay stopped. The synthetic recovery suite covers this
  order with a real pre-0012 schema/dump. Alternatively use matching older
  operations/runtime images. An older operations image may require its original
  renderer for strict report verification; retain that matching image. Do not edit metadata or skip failed integrity checks.
  Verify the restored snapshot **before** any forward migration; never rewrite
  baseline modes, associations or migration history to make old code work.
- Live commands run only from the clean recorded release checkout, with its private
  `.env` and host override already configured (`COMPOSE_FILE`, including
  `compose.pilot.yaml` and `<site-compose-override>`). Do not replace
  that configuration with `-f compose.yaml`: it would discard live image/user/port
  settings. Use reviewed, recorded images; **no build, pull or Git operations during
  recovery**. Prepare compatible migration/operations images beforehand. Do not
  run the development `app` service on live or recreate `postgres` outside the
  approved same-volume refresh window below. Never recreate its volume.

Use an interactive Bash shell without `errexit` or `nounset`; do not add
`set -euo pipefail`. Each block defines a phase and calls it once. Every dependent
operation checks its status explicitly. Failure prints **FAILED: <step>**, returns
non-zero and leaves the shell/incident variables available. Stop between phases
on failure; do not paste multiple phase calls together. Acceptance attempts all
independent checks and returns non-zero if any fail.

Set these non-secret variables. In an isolated rehearsal substitute only its
project, service, port and allowed Host; never load live overrides in a task
worktree. `RECOVERY_OLD_DB` must match the source and running pilot URL.

```bash
set +e +u
set +o pipefail
RECOVERY_PROJECT=scopesigma-site-main
RECOVERY_SERVICE=pilot
RECOVERY_PORT=3000
RECOVERY_HOST='<site-host>'
RECOVERY_OLD_DB=scopesigma
# yes requires recorded approval for a missing original and no original rollback.
RECOVERY_MISSING_DB_APPROVED=no
# yes only for a reviewed forward migration needed by the selected runtime.
RECOVERY_FORWARD_MIGRATION=no
RECOVERY_DUMP='/backups/<actual-backup>.dump'

recovery_step() {
  local step=$1
  shift
  "$@" || { printf 'FAILED: %s\n' "$step" >&2; return 1; }
}
save_recovery_vars() {
  local declarations
  declarations=$(declare -p RECOVERY_PROJECT RECOVERY_SERVICE RECOVERY_PORT RECOVERY_HOST \
    RECOVERY_OLD_DB RECOVERY_MISSING_DB_APPROVED RECOVERY_FORWARD_MIGRATION \
    RECOVERY_DUMP RECOVERY_ID RECOVERY_BROKEN RECOVERY_TARGET RECOVERY_EVIDENCE) \
    || { printf 'FAILED: capture incident variables\n' >&2; return 1; }
  # Global declarations also survive sourcing inside the reconnect phase function.
  printf '%s\n' "${declarations//declare /declare -g }" > "$RECOVERY_EVIDENCE/vars" \
    || { printf 'FAILED: save incident variables\n' >&2; return 1; }
}

prepare_recovery() {
  RECOVERY_ID=$(date -u +%Y%m%dt%H%M%Sz) || { printf 'FAILED: incident ID\n' >&2; return 1; }
  RECOVERY_BROKEN=scopesigma_broken_$RECOVERY_ID
  RECOVERY_TARGET=scopesigma_restore_$RECOVERY_ID
  umask 077
  RECOVERY_EVIDENCE=$(mktemp -d reports/private/recovery-XXXXXX) || { printf 'FAILED: evidence directory\n' >&2; return 1; }
  recovery_step 'save incident variables' save_recovery_vars || return 1
  printf 'Incident variables: %s/vars\n' "$RECOVERY_EVIDENCE"
  recovery_step 'preserve private environment' cp -p .env "$RECOVERY_EVIDENCE/env.before" || return 1
  # No pipeline: Compose failure must not be hidden by the parser.
  # Config includes credentials; keep private and never print it.
  recovery_step 'read Compose configuration' docker compose --profile pilot --profile tools config --format json \
    > "$RECOVERY_EVIDENCE/config.before.json" || return 1
  recovery_step 'verify source and configured images' python3 - "$RECOVERY_EVIDENCE/config.before.json" \
    "$RECOVERY_PROJECT" "$RECOVERY_SERVICE" "$RECOVERY_OLD_DB" <<'PYCONFIG' || return 1
import json,sys,urllib.parse
path,expected,service,old=sys.argv[1:]; c=json.load(open(path))
assert c["name"]==expected, "Wrong Compose project"
s=c["services"]; u=urllib.parse.urlsplit(s[service]["environment"]["DATABASE_URL"])
assert u.hostname=="postgres" and u.path=="/"+old, "Wrong running database target"
assert s["postgres"]["environment"]["POSTGRES_DB"]==old, "Resolve database override first"
print("Project:",c["name"],"service:",service,"database:",old)
with open(path+".images","w") as f:
    for key in (service,"operations","migrate","postgres"):
        image=s[key].get("image") or c["name"]+"-"+key; assert image and not any(ch.isspace() for ch in image)
        f.write(image+"\n")
PYCONFIG
  local image
  # compose images omits removed one-off services; inspect each configured image.
  while IFS= read -r image; do
    recovery_step "inspect recorded image $image" docker image inspect --format '{{.Id}}' "$image" || return 1
  done < "$RECOVERY_EVIDENCE/config.before.json.images" \
    || { printf 'FAILED: read configured image list\n' >&2; return 1; }
  recovery_step 'inspect service state' docker compose ps || return 1
  # Optional diagnostic; the dump is the acceptance oracle.
  if ! docker compose exec -T postgres sh -c \
    'exec psql -X -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$1" -c "copy (select id,change_sequence from projects order by id) to stdout with csv header"' \
    sh "$RECOVERY_OLD_DB" > "$RECOVERY_EVIDENCE/counters.broken.csv"; then
    printf 'Original counter export unavailable; use approved recovery branch.\n' >&2
    recovery_step 'retain failed original export' mv "$RECOVERY_EVIDENCE/counters.broken.csv" \
      "$RECOVERY_EVIDENCE/counters.broken.failed.csv" || return 1
  fi
  recovery_step 'read selected dump projects' docker compose run --rm --no-deps --pull never operations \
    pg_restore --data-only --table projects --file - "$RECOVERY_DUMP" \
    > "$RECOVERY_EVIDENCE/projects.dump.sql" || return 1
  recovery_step 'extract checkpoint counters' python3 - "$RECOVERY_EVIDENCE/projects.dump.sql" \
    <<'PYCOUNTERS' > "$RECOVERY_EVIDENCE/counters.expected.csv" || return 1
import csv,re,sys
text=open(sys.argv[1]).read()
blocks=re.findall(r'^COPY public\.projects \(([^\n]+)\) FROM stdin;\n(.*?)^\\\.\n',text,re.M|re.S)
assert len(blocks)==1, "Expected exactly one projects COPY block; stop and investigate"
columns,body=blocks[0]; columns=[c.strip().strip('"') for c in columns.split(',')]
i,j=columns.index('id'),columns.index('change_sequence'); rows=[]
for line in body.splitlines():
    fields=line.split('\t'); identity,sequence=fields[i],fields[j]
    assert re.fullmatch(r'[0-9a-f-]{36}',identity) and re.fullmatch(r'[0-9]+',sequence)
    rows.append((identity,sequence))
writer=csv.writer(sys.stdout,lineterminator='\n')
writer.writerow(['id','change_sequence']); writer.writerows(sorted(rows))
PYCOUNTERS
}
prepare_recovery
```

After disconnection, return to the same release directory, inspect the saved vars,
and reload the function definitions above **without calling `prepare_recovery`**.
Then call this phase with the recorded path:

```bash
resume_recovery() {
  recovery_step 'reload incident variables' source "$1" || return 1
}
resume_recovery 'reports/private/recovery-<recorded-directory>/vars'
```

Do not generate new incident names on reconnect. Checkpoint counters come from
the selected dump regardless of subsequent writes or unreadable source data.
Differences from `counters.broken.csv` estimate lost work; a failed export is never
an empty counter list. `/backups` is the container path mapped to private backups.
Record image IDs against deployment evidence, migration IDs/hashes, checkpoint age,
names and times privately. Never log `.env`, URLs or secrets. `config` enables
`pilot` and `tools` explicitly so profile-gated services are checked.

### Preserve, restore and check migration level

After recording owner approval, stop every reader/writer, including separately
recorded inspection containers. Caddy may return 502 while pilot is stopped.

```bash
preserve_recovery_database() {
  local exists
  exists=$(docker compose exec -T postgres sh -c \
    'exec psql -X -At -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d postgres "$@"' \
    sh -v old="$RECOVERY_OLD_DB" <<'SQL'
SELECT EXISTS (SELECT 1 FROM pg_database WHERE datname=:'old');
SQL
  ) || { printf 'FAILED: query original database existence\n' >&2; return 1; }
  case "$exists" in
    t)
      # Quoted psql variables protect identifiers. Disable reconnects first.
      recovery_step 'preserve original database' docker compose exec -T postgres sh -c \
        'exec psql -X -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d postgres "$@"' \
        sh -v old="$RECOVERY_OLD_DB" -v broken="$RECOVERY_BROKEN" <<'SQL' || return 1
ALTER DATABASE :"old" WITH ALLOW_CONNECTIONS false;
SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname=:'old';
ALTER DATABASE :"old" RENAME TO :"broken";
SQL
      recovery_step 'record preservation' printf 'Original preserved as %s with connections disabled.\n' "$RECOVERY_BROKEN" \
        > "$RECOVERY_EVIDENCE/preservation.txt" || return 1
      ;;
    f)
      if [[ "$RECOVERY_MISSING_DB_APPROVED" != yes ]]; then
        printf 'FAILED: database missing; explicit owner approval for no original rollback is required.\n' >&2
        return 1
      fi
      recovery_step 'record missing original' printf 'Owner-approved database missing: %s; preservation skipped; recovery rollback to the original is unavailable.\n' \
        "$RECOVERY_OLD_DB" > "$RECOVERY_EVIDENCE/preservation.txt" || return 1
      ;;
    *) printf 'FAILED: unexpected database existence result.\n' >&2; return 1 ;;
  esac
}
restore_recovery_target() {
  # operations targets postgres; recovery-operations targets the separate instance.
  recovery_step 'restore fresh target' docker compose run --rm --no-deps --pull never operations pnpm db:restore -- \
    "$RECOVERY_DUMP" --database "$RECOVERY_TARGET" || return 1
  recovery_step 'read restored migrations' docker compose exec -T postgres sh -c \
    'exec psql -X -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$1" -c "select id,hash,created_at from drizzle.__drizzle_migrations order by id"' \
    sh "$RECOVERY_TARGET" > "$RECOVERY_EVIDENCE/migrations.restored.txt" || return 1
  recovery_step 'read restored counters' docker compose exec -T postgres sh -c \
    'exec psql -X -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$1" -c "copy (select id,change_sequence from projects order by id) to stdout with csv header"' \
    sh "$RECOVERY_TARGET" > "$RECOVERY_EVIDENCE/counters.restored.csv" || return 1
  recovery_step 'compare restored checkpoint counters' cmp "$RECOVERY_EVIDENCE/counters.expected.csv" \
    "$RECOVERY_EVIDENCE/counters.restored.csv" || return 1
}
preserve_and_restore_recovery() {
  test -s "$RECOVERY_EVIDENCE/counters.expected.csv" || { echo "FAILED: require dump-derived checkpoint counters" >&2; return 1; }
  recovery_step 'stop application readers' docker compose stop "$RECOVERY_SERVICE" || return 1
  recovery_step 'check and preserve original' preserve_recovery_database || return 1
  recovery_step 'read preservation record' cat "$RECOVERY_EVIDENCE/preservation.txt" || return 1
  recovery_step 'restore and verify checkpoint' restore_recovery_target || return 1
}
preserve_and_restore_recovery
```

Expect `status: PASS`, a unique receipt and `applicationRole.verified: true`. The
tool creates the target; never pre-create it. It refuses existing names, verifies
stored data and provisions the restricted role. Match that role to pilot; never
use the provisioning account. Retain every failed target. For a retry after
successful preservation, set a **new**
`RECOVERY_TARGET=scopesigma_restore_$(date -u +%Y%m%dt%H%M%Sz)` and call
`save_recovery_vars` to re-run `declare -p` into incident `vars`, then call
`restore_recovery_target`. Do not rename an already preserved original again.
Retain per-attempt exports/receipts before retrying. The missing-original branch
records rollback unavailability; never run rename-back for it.

Compare restored migration IDs/hashes with the dump's `.manifest.migrations` and
the selected release's journal/SQL. Current M7 requires all 39 entries through
`0038_company_logo_revisions`. Keep pilot stopped on incompatibility.
Use matching older recorded images, or set
`RECOVERY_FORWARD_MIGRATION=yes`, call `save_recovery_vars` and run reviewed
forward migrations in the next phase. Never downgrade images across 0012, 0013, 0014 or 0016.
Once a milestone is saved or a phase is removed, roll back only to a runtime
that supports migration 0035. An older runtime can silently clear a saved
milestone if it revises that phase, even before the first phase retirement.
After configured methods are used, a pre-0019 application cannot execute their pinned definitions;
use the matching recorded runtime and database. An older-source recovery requires its matching
backup and the approved restore procedure, not an image-only downgrade.

### Repoint and start pilot

Change private `.env` atomically, including `POSTGRES_DB` and any explicit
`PILOT_DATABASE_URL` and `PURGE_DATABASE_URL` together. Both must target the same
host, port (default 5432) and database. Cutover refuses query/fragment options;
privately remove destination overrides from both URLs before running it. Runtime
validation also rejects any differing connection options. This helper keeps
credentials/role/host and never prints
them. It refuses interpolated/unusual syntax; edit privately and repeat the safe
resolved-destination checks. Shell exports must not override `.env`.

```bash
verify_recovery_role() {
  recovery_step 'verify restricted recovery role' docker compose run --rm --no-deps --pull never operations pnpm exec tsx -e \
    'import assert from "node:assert/strict"; import * as recovery from "./scripts/ops/database-recovery"; import * as roles from "./scripts/ops/application-role"; (async()=>{ const name=process.argv[1]!; const target=recovery.databaseConnection(process.env.APPLICATION_DATABASE_URL!,name); const a=new URL(target); assert.equal(a.pathname,"/"+name); await recovery.verifyApplicationRecoveryRole(target); if (recovery.verifyPurgeRecoveryRole) { const purge=roles.purgeRoleConnection(target), p=new URL(purge); assert.equal(p.pathname,"/"+name); assert.equal(a.hostname,p.hostname); assert.equal(a.port||"5432",p.port||"5432"); assert.notEqual(a.username,p.username); await recovery.verifyPurgeRecoveryRole(purge); } console.log("Restricted roles PASS"); })()' \
    "$RECOVERY_TARGET" || return 1
}
repoint_and_start_recovery() {
  unset POSTGRES_DB PILOT_DATABASE_URL PURGE_DATABASE_URL
  recovery_step 'repoint private environment' python3 - "$RECOVERY_TARGET" <<'PY' || return 1
import os,re,sys,tempfile,urllib.parse
from pathlib import Path
name=sys.argv[1]
assert re.fullmatch(r"scopesigma_restore_[a-z0-9_]{1,44}",name)
p=Path(".env"); lines=p.read_text().splitlines(); out=[]; found=False
for line in lines:
    key,sep,value=line.partition("=")
    if key.strip()=="POSTGRES_DB" and sep:
        line="POSTGRES_DB="+name; found=True
    elif key.strip() in ("PILOT_DATABASE_URL","PURGE_DATABASE_URL") and sep:
        raw=value.strip()
        if raw[:1] in ("'",'"') and raw[-1:]==raw[:1]: raw=raw[1:-1]
        if raw:
            assert "$" not in raw and not any(c.isspace() for c in raw), "Edit URL privately"
            u=urllib.parse.urlsplit(raw)
            assert u.scheme in ("postgres","postgresql") and u.hostname=="postgres" and u.username
            assert not u.query and not u.fragment, "Edit URL privately: cutover requires no connection options"
            line=key.strip()+"="+urllib.parse.urlunsplit(u._replace(path="/"+name))
    out.append(line)
if not found: out.append("POSTGRES_DB="+name)
fd,tmp=tempfile.mkstemp(prefix=".env.recovery-",dir=".")
with os.fdopen(fd,"w") as f: f.write("\n".join(out)+"\n")
os.replace(tmp,p)
PY
  recovery_step 'resolve cutover configuration' docker compose --profile pilot --profile tools config --format json \
    > "$RECOVERY_EVIDENCE/config.cutover.json" || return 1
  recovery_step 'verify resolved cutover destinations' python3 - "$RECOVERY_EVIDENCE/config.cutover.json" \
    "$RECOVERY_TARGET" "$RECOVERY_SERVICE" "$RECOVERY_PROJECT" <<'PY' || return 1
import json,sys,urllib.parse
path,target,service,project=sys.argv[1:]; c=json.load(open(path)); assert c["name"]==project
s=c["services"]; app=urllib.parse.urlsplit(s[service]["environment"]["DATABASE_URL"])
restore=urllib.parse.urlsplit(s["operations"]["environment"]["APPLICATION_DATABASE_URL"])
# Operations deliberately connects through /postgres; databaseConnection builds
# the target-specific application/purge URLs checked by verify_recovery_role.
assert app.hostname==restore.hostname=="postgres" and app.path=="/"+target and app.username==restore.username
assert (app.port or 5432)==(restore.port or 5432)
assert not app.query and not app.fragment and not restore.query and not restore.fragment
for key in ("DATABASE_URL","APPLICATION_DATABASE_URL"):
    u=urllib.parse.urlsplit(s["migrate"]["environment"][key])
    assert u.hostname=="postgres" and u.path=="/"+target and (u.port or 5432)==(app.port or 5432) and not u.query and not u.fragment
purge=s[service]["environment"].get("PURGE_DATABASE_URL")
if purge:
    p=urllib.parse.urlsplit(purge)
    assert p.hostname==app.hostname and (p.port or 5432)==(app.port or 5432) and p.path==app.path=="/"+target and p.username!=app.username
    assert not p.query and not p.fragment
print("Verified target:",target,"restricted role:",app.username)
PY
  case "$RECOVERY_FORWARD_MIGRATION" in
    yes) recovery_step 'forward migration' docker compose run --rm --no-deps --pull never migrate || return 1 ;;
    no) ;;
    *) printf 'FAILED: choose forward migration yes or no\n' >&2; return 1 ;;
  esac
  local admin_settings_present
  admin_settings_present=$(docker compose exec -T postgres sh -c \
    'exec psql -X -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$1" -At' sh "$RECOVERY_TARGET" <<'SQL'
SELECT to_regclass('public.admin_settings') IS NOT NULL;
SQL
  ) || { printf 'FAILED: check restored admin token table\n' >&2; return 1; }
  case "$admin_settings_present" in
    t) recovery_step 'clear restored admin token' docker compose --profile tools run --rm --no-deps --pull never operations pnpm admin:token clear || return 1 ;;
    f) printf '%s\n' 'SKIPPED: admin token clear; public.admin_settings is absent (pre-0013 or 0014 recovery). No database admin secret at 0014.' \
      | tee "$RECOVERY_EVIDENCE/admin-token-skipped.txt" || return 1 ;;
    *) printf 'FAILED: unexpected admin token table check result\n' >&2; return 1 ;;
  esac
  recovery_step 'check role before start' verify_recovery_role || return 1
  recovery_step 'start recovered application' docker compose up -d --no-deps --no-build --pull never --wait "$RECOVERY_SERVICE" || return 1
}
repoint_and_start_recovery
```

The helper retains the **0013 branch**: when `public.admin_settings` exists,
use the recorded 0013 operations/runtime images with their `admin:token clear`
command if no forward migration is planned. A missing CLI or failed clear stops
cutover. Current 0014 operations images intentionally have no `admin:token` CLI;
verify the 0013 restore first, then migrate forward to 0014 with the reviewed image.
At **0014**, the table and old function are gone, so the helper skips clearing and
records `admin-token-skipped.txt`; no admin secret is restored. Pre-0013 images also
skip with a recorded note. A failed/unexpected catalog check stops cutover. Use
current runtime code only after verified restore, forward migration and provisioning.
Admin configuration remains install-time; explicitly choose disabled or a new private
hash and recreate the runtime as described in the operations guide before exposure.

After a forward migration, check its resulting journal/SQL before acceptance.
Changing `.env` leaves postgres's startup environment/healthcheck stale and can
log FATAL every two seconds for the renamed database. Until approved refresh,
**every Compose run/up must use `--no-deps --pull never`**, including backups and
deployment helpers. Record this pending refresh and restriction in the handoff;
a usual deployment could otherwise recreate postgres unexpectedly.

In an explicitly approved interruption window, refresh once with the same existing
volume. Pass the expected target (`RECOVERY_OLD_DB` after rollback):

```bash
refresh_recovery_postgres() {
  local database=$1 container volume
  container=$(docker compose ps -q postgres) || { printf 'FAILED: locate postgres\n' >&2; return 1; }
  volume=$(docker inspect --format '{{range .Mounts}}{{if eq .Destination "/var/lib/postgresql"}}{{.Name}}{{end}}{{end}}' "$container") \
    || { printf 'FAILED: read postgres volume identity\n' >&2; return 1; }
  recovery_step 'require existing named volume' test -n "$volume" || return 1
  recovery_step 'record volume before refresh' printf '%s\n' "$volume" > "$RECOVERY_EVIDENCE/$database.volume.before" || return 1
  recovery_step 'stop readers for refresh' docker compose stop "$RECOVERY_SERVICE" || return 1
  recovery_step 'refresh postgres' docker compose up -d --no-deps --no-build --pull never --force-recreate --wait postgres || return 1
  container=$(docker compose ps -q postgres) || { printf 'FAILED: locate refreshed postgres\n' >&2; return 1; }
  recovery_step 'read refreshed volume identity' docker inspect --format '{{range .Mounts}}{{if eq .Destination "/var/lib/postgresql"}}{{.Name}}{{end}}{{end}}' \
    "$container" > "$RECOVERY_EVIDENCE/$database.volume.after" || return 1
  recovery_step 'compare volume identity' cmp "$RECOVERY_EVIDENCE/$database.volume.before" \
    "$RECOVERY_EVIDENCE/$database.volume.after" || return 1
  recovery_step 'check refreshed healthcheck target' docker compose exec -T postgres sh -c \
    'test "$POSTGRES_DB" = "$1"' sh "$database" || return 1
  recovery_step 'start application after refresh' docker compose up -d --no-deps --no-build --pull never --wait "$RECOVERY_SERVICE" || return 1
}
refresh_recovery_postgres "$RECOVERY_TARGET"
```

Never remove the volume, run `down -v` or re-initialize the cluster. Confirm startup
says initialization was skipped and FATALs cease. Repeat acceptance below with a
new prefix such as `after-refresh`, then record refresh completion before lifting
`--no-deps`; otherwise keep the restriction mandatory.

### Probe and accept recovery

Keep users out until acceptance passes. This function attempts all independent
checks, reports each failure and retains aggregate status. A failed project fetch
or parse skips only dependent project reads; SQL counters/logs still run. Use a
separate evidence prefix per acceptance, refresh or rollback attempt.

```bash
recovery_http_probe() {
  local step=$1 expected=$2 output=$3 status
  shift 3
  status=$(curl --silent --show-error --output "$output" --write-out '%{http_code}' "$@") \
    || { printf 'FAILED: %s request\n' "$step" >&2; return 1; }
  if [[ "$status" != "$expected" ]]; then
    printf 'FAILED: %s (expected HTTP %s, got %s)\n' "$step" "$expected" "$status" >&2
    return 1
  fi
}
accept_recovery() {
  local database=$1 expected=$2 prefix=$3 failed=0 project_id endpoint
  recovery_step 'require acceptance evidence prefix' test -n "$prefix" || return 1
  recovery_http_probe 'allowed Host health' 200 "$RECOVERY_EVIDENCE/$prefix.health.json" \
    -H "Host: $RECOVERY_HOST" "http://127.0.0.1:$RECOVERY_PORT/api/health" || failed=1
  recovery_http_probe 'foreign Host must return 403' 403 /dev/null \
    -H 'Host: foreign.invalid' "http://127.0.0.1:$RECOVERY_PORT/api/health" || failed=1
  recovery_http_probe 'About response' 200 "$RECOVERY_EVIDENCE/$prefix.about.json" \
    -H "Host: $RECOVERY_HOST" "http://127.0.0.1:$RECOVERY_PORT/api/about" || failed=1
  if recovery_http_probe 'projects response' 200 "$RECOVERY_EVIDENCE/$prefix.projects.json" \
    -H "Host: $RECOVERY_HOST" "http://127.0.0.1:$RECOVERY_PORT/api/projects"; then
    if recovery_step 'parse project identities' python3 - "$RECOVERY_EVIDENCE/$prefix.projects.json" \
      <<'PY' > "$RECOVERY_EVIDENCE/$prefix.project-ids.txt"; then
import json,sys
projects=json.load(open(sys.argv[1])); assert isinstance(projects,list)
for project in projects:
    identity=project["id"]; assert isinstance(identity,str) and identity and not any(c.isspace() for c in identity)
    print(identity)
PY
      while IFS= read -r project_id; do
        for endpoint in scope plan baselines; do
          recovery_http_probe "project $project_id endpoint $endpoint" 200 /dev/null \
            -H "Host: $RECOVERY_HOST" "http://127.0.0.1:$RECOVERY_PORT/api/projects/$project_id/$endpoint" || failed=1
        done
      done < "$RECOVERY_EVIDENCE/$prefix.project-ids.txt" \
        || { printf 'FAILED: read project identity list\n' >&2; failed=1; }
    else failed=1
    fi
  else failed=1
  fi
  if recovery_step 'read acceptance counters' docker compose exec -T postgres sh -c \
    'exec psql -X -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$1" -c "copy (select id,change_sequence from projects order by id) to stdout with csv header"' \
    sh "$database" > "$RECOVERY_EVIDENCE/$prefix.counters.after.csv"; then
    recovery_step 'compare acceptance counters' cmp "$expected" "$RECOVERY_EVIDENCE/$prefix.counters.after.csv" || failed=1
  else failed=1
  fi
  recovery_step 'read application logs' docker compose logs --tail 100 "$RECOVERY_SERVICE" \
    > "$RECOVERY_EVIDENCE/$prefix.logs.txt" || failed=1
  if [[ "$failed" != 0 ]]; then
    printf 'FAILED: recovery acceptance (%s); keep users out\n' "$prefix" >&2
    return 1
  fi
  printf 'Recovery acceptance PASS (%s)\n' "$prefix"
}
accept_recovery "$RECOVERY_TARGET" "$RECOVERY_EVIDENCE/counters.expected.csv" recovery
```

Expect health **200** with database connected, foreign Host **403**, About **200**
with the chosen image's recorded revision/migrations, projects and all three reads
**200**, unchanged counters and no errors in saved logs. Check a baseline pair and
exact delta reconciliation in View mode with the pilot runbook. Record results,
receipt and elapsed time; a dirty rehearsal is not a clean recorded release.
Report text may reflect the selected renderer.

On live, probe Caddy with loopback resolution (the host LAN IP may be denied).
Set `RECOVERY_CA` to a readable local CA file if available; this account may not
read Caddy's private storage. This is a separate live-only phase:

```bash
probe_recovery_caddy() {
  local tls=()
  if [[ -n "$RECOVERY_CA" && -r "$RECOVERY_CA" ]]; then
    tls=(--cacert "$RECOVERY_CA")
  else
    tls=(-k)
    printf 'Host connectivity uses -k; trusted LAN client TLS/browser check remains required.\n' >&2
  fi
  recovery_step 'Caddy loopback health' curl --fail --silent --show-error "${tls[@]}" \
    --resolve '<site-host>:443:127.0.0.1' 'https://<site-host>/api/health' || return 1
}
probe_recovery_caddy
```

If `-k` was necessary, it proves host connectivity only. Before acceptance, check
`https://<site-host>/api/health` and the workspace from a **trusted LAN
client** whose trust store includes the local CA, without `-k` or certificate
warnings. Record both results. An isolated direct-port drill verifies neither
live Caddy nor TLS; never run this live phase in a task worktree.

### Roll back the recovery itself

Keep users out on failure; retain all targets/logs/artifacts. Prefer a compatible
fix or fresh target. The missing-original branch has no original rollback; keep
pilot stopped and continue approved recovery. Never run rename-back for it.
If the preserved original is known usable and the owner approves returning to it,
restore the exact prior environment and compatible recorded image. If users wrote
to the recovered target, first agree how to preserve that work.

```bash
rollback_recovery() {
  recovery_step 'require preserved original' test -f "$RECOVERY_EVIDENCE/preservation.txt" || return 1
  recovery_step 'check original rollback available' \
    grep -q '^Original preserved as ' "$RECOVERY_EVIDENCE/preservation.txt" || return 1
  recovery_step 'stop recovered application' docker compose stop "$RECOVERY_SERVICE" || return 1
  recovery_step 'restore original name and connections' docker compose exec -T postgres sh -c \
    'exec psql -X -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d postgres "$@"' \
    sh -v old="$RECOVERY_OLD_DB" -v broken="$RECOVERY_BROKEN" <<'SQL' || return 1
ALTER DATABASE :"broken" RENAME TO :"old";
ALTER DATABASE :"old" WITH ALLOW_CONNECTIONS true;
SQL
  recovery_step 'restore original environment' cp -p "$RECOVERY_EVIDENCE/env.before" .env || return 1
  unset POSTGRES_DB PILOT_DATABASE_URL PURGE_DATABASE_URL
  # Reinstate the exact recorded image beforehand if changed; never guess an old tag.
  recovery_step 'start original application' docker compose up -d --no-deps --no-build --pull never --wait "$RECOVERY_SERVICE" || return 1
}
rollback_recovery
```

If postgres was refreshed after cutover, call `refresh_recovery_postgres
"$RECOVERY_OLD_DB"` in the approved window, or keep `--no-deps` mandatory and record
the pending refresh. Then call `accept_recovery "$RECOVERY_OLD_DB"
"$RECOVERY_EVIDENCE/counters.broken.csv" rollback`. This repeats every probe and
writes `rollback.projects.json`, `rollback.counters.after.csv` and other
`rollback.*` files, preserving recovery evidence. Compare to original counters
only if that export succeeded; otherwise record the missing oracle and obtain
approved validation before acceptance. Never start a corrupt/unavailable original.

Before exposing any recovered runtime, follow the schema-specific admin step in
**Recover an accidentally purged project** below, even when recovery was unrelated
to a purge.

## Repeat the synthetic recovery proof

Run only in a task worktree initialized with `scripts/isolated-dev-env.sh init`
and checked with `scripts/isolated-dev-env.sh check`. The full `pnpm verify` gate
now includes `pnpm test:recovery`; its normal artifacts stay inside the quality
container. To run just that step and retain artifacts:

```text
docker compose --profile tools run --rm --build \
  --user "$(id -u):$(id -g)" -e HOME=/tmp -e BACKUP_DIRECTORY=/backups \
  --volume "$PWD/reports/private/backups:/backups" quality pnpm test:recovery
```

The task-local quality image includes Bash/Python for the complete runbook-block
tests. Compose starts the healthy `postgres` source and `recovery-test-postgres`
target automatically; only the isolated override supplies the project marker and
`RECOVERY_*` URLs. The documented command refuses missing or non-isolated configuration
before connecting. The guard assumes a trusted operator: deliberately injecting
the marker and URLs with `-e` is outside its protection. Connection URLs
stay inside the container; only this project's two instances are used. The
bind mount retains proof artifacts as the operator's UID/GID after container removal.
The test creates uniquely named databases, imports the maintained synthetic fixture,
creates two baselines, writes concurrently after exporting the backup snapshot,
then proves that the later write is excluded from recovery. It requires distinct
PostgreSQL system identifiers, compares every stored-data fingerprint, verifies
restricted-role reads/writes and denied history edits, and confirms a second
restore to the same target is refused without changing its contents. Proof artifacts
remain in a uniquely named directory under `reports/private/backups/`. The suite
also restores a synthetic pre-0012 dump with current operations code, verifies
stored facts before migration, then runs the forward migration and checks
`LEGACY_PINNED`, all original baseline fields and every other table fingerprint
(the migration journal/sequence advance is expected).

At START of each recovery run, after all endpoint guards pass, setup validates both
database catalogs before dropping anything. `recovery-test-postgres` must contain
only `template0`, `template1`, `postgres`, and suite-owned names matching
`^scopesigma_restore_((fail|warn|password|allowed|grants)_)?[0-9a-f]{32}$`.
Any other non-template database refuses the entire reset on both sides; otherwise
setup force-drops only those matching target names. On the persistent source
`postgres`, it drops only exact suite database names matching
`^scopesigma_(recovery_proof|pre12|pre13|pre14|password_proof)_[0-9a-f]{32}$`.
Other source databases (including the app and ordinary gate databases) are preserved.
Databases from the just-finished run remain inspectable until the next run; preserve
needed inspection results before then. Bind-mounted proof artifacts are not deleted.
Run checks in the same project serially under the host gate lock.

Stopping/recreating the gate-only target also loses its databases and roles. Compose
recreates it on changes to application/purge role usernames or passwords, including
`init --force`, so retained roles cannot conflict with new credentials. The gate
never starts or targets the separate persistent
`recovery-postgres` used for D-081 drills, manual restores and recovery inspection.
That service and its volume retain their existing lifecycle in both isolated and
live configurations.

## Recovery responsibilities and limitations

The 2026-10-31 isolated rehearsal
records the exact stand-in project, synthetic checkpoint, database rename/restore,
cutover probes, browser checks, rollback, durations and corrected steps. It does
not authorize a live restore or prove off-device retrieval.

Approved Policy A, the self-appointed responsible owner, pending coverage/recovery
fields and the deferred off-device checklist are in
[M7_BACKUP_POLICY.md](M7_BACKUP_POLICY.md). The owner approved interim local or
downloaded backups under ADR-032; the original independent-storage requirement is
still unmet. No unattended schedule or automatic deletion is installed.

Record completed checkpoints and resolve outstanding access, owner coverage and
recovery-host arrangements before relying on the pilot database. Repeat the
restore drill after material schema/runtime changes and weekly under Policy A.
Neither a successful download nor a restore automatically approves final V0
release or pilot launch.

V0 is served only to the trusted LAN through Caddy (D-079), with `LOCAL_UNVERIFIED`
identities; the application port itself stays on loopback. A successful restore does
not provide authentication or project authorization. Public/external access requires
the separately planned identity work. Original non-censored workbook validation remains separate evidence.

PostgreSQL behavior: [pg_dump and exported snapshots](https://www.postgresql.org/docs/19/app-pgdump.html),
[pg_restore and ownership/ACL handling](https://www.postgresql.org/docs/19/app-pgrestore.html).

## Recover an accidentally purged project

Find its immutable Super admin purge-log entry and preserve the named pre-purge
`.dump` and matching `.dump.json`. Check the recorded filename, bytes and SHA-256.
Restore that full backup into a separate new database with the existing `pnpm
db:restore` operations procedure and inspect it using the pilot runbook's separate
recovered runtime. Never restore over the current database. V0 has no single-project
merge. Returning live to this snapshot discards later changes to every other project
and requires the owner's explicit whole-database recovery approval.

A pre-0013 backup verifies against its own migration-level table set before a
separate forward migration; provisioning skips objects absent at that level. Migrate
forward and provision before using current runtime code.

**Before exposing a recovered runtime, choose the matching schema branch.**
For a 0013 schema with recorded 0013 images and no forward migration, clear the
restored token using that image's `pnpm admin:token clear` command against only the
recovered database. A missing CLI or failed clear stops acceptance. A pre-0013
schema has no admin table; record the skip. With 0014 code, verify the restored
0013 snapshot first, migrate forward separately, then provision the roles: only
`admin_settings` and the old 11-argument function are removed; the 10-argument
function remains restricted to the purge login. Record the skipped token clear at
0014. Set a new private install-time hash or leave admin disabled and recreate the
runtime using [the operations procedure](../11_OPERATIONS_BACKUP_AND_SECURITY.md#super-admin-password-install-time-adr-053).
Never use an old image directly against a 0014 database; rollback requires an
approved restore of its pre-deploy backup. These branches do not authorize a live
cutover or change the recovery approval gates.

## Recalculate stored estimates after a restore

After stored-data restore verification, run `pnpm db:recalc-parity` with the
maintained code against the separate restored database. This additional check
opens a `REPEATABLE READ, READ ONLY` transaction and checks every estimate revision
in every project, including superseded and retired revisions. It never repairs
stored evidence. Use the task-local quality image (build it after code changes),
the isolated worktree's generated `.env`, and an existing restored target:

```bash
docker compose --profile recovery run --rm --no-deps \
  --user "$(id -u):$(id -g)" -e HOME=/tmp \
  --volume "$PWD/reports/private/backups:/backups" quality node --input-type=module -e '
import {spawnSync} from "node:child_process";
const target=new URL(process.env.TEST_DATABASE_URL);
target.hostname="recovery-postgres";
target.pathname="/scopesigma_restore_parity"; // replace with the restored target
const result=spawnSync("pnpm",["db:recalc-parity","--","--json","/backups/recalculation-parity.json"],
  {stdio:"inherit",env:{...process.env,DATABASE_URL:target.href}});
process.exit(result.status??2);
'
```

The CLI also runs in the operations image; set `DATABASE_URL` to the intended
database and optionally pass `--json <path>` (an existing file at that path is
removed right after argument validation, before configuration is loaded, so a
failed run never leaves an older report behind). Exit codes:
**0** all revisions match and all referenced model metadata was checked, **1** at
least one mismatch (`totals.mismatches > 0`), **2** execution/report error (no
report), **3** all revisions match but `metadataUncheckedModelVersionIds` lists
model versions without a maintained metadata artifact. Retain the JSON report,
code revision and exact command. Reports contain counts, UUIDs, model keys and
versions, revision numbers, sequences and field paths only; stored and
recalculated values (hours, input text, trace contents, labels) and exception
messages are never printed. JSON differences identify the whole differing JSON
field; a model key or version that is not a plain identifier is reported as
`UNRECOGNISED`.

The checker compares fixed-scale numeric text exactly, normalized inputs as a
fixed point, component keys and all component evidence, traces, warnings and
override summaries. Rounding decisions live in `calculation_trace_json` (v2
Legacy also records serialization residuals there and in component `trace_json`).
Lookup references must match the executed key/version pairs and their entries
must equal maintained lookup tables. V2 model metadata shares the write-path
artifact check, including the precise ADR-061 alternate schema. Retired model
and lookup publications remain valid; DRAFT references fail. V1 calculations
are replayed, but no maintained v1 publication-metadata artifact exists in this
repository: `metadata: NO_MAINTAINED_DEFINITION` and the top-level
`metadataUncheckedModelVersionIds` (exit 3) record that coverage limit. Unsupported versions and calculator exceptions fail per revision.
The loader holds the calculation evidence in memory; use an appropriately sized
container for large histories.

Manual create/revise, transfer import, refresh and (historical rows only, retired by D-167) workbook import store calculator
outputs directly; estimate, subtree and refresh retirement copy prior evidence.
All receive the same strict replay comparison, without exemptions for copied
retirement evidence. Investigate mismatches before accepting calculator
reproducibility. Never change a published formula or rewrite restored rows to
make this check pass. This check supplements stored-fact restore verification;
it does not approve a live cutover or validate the original workbook.

## Resilience drill

`scripts/dev/resilience-drill.sh` runs only in a linked task worktree initialized with
`scripts/isolated-dev-env.sh init`: it reads the Compose project (`scopesigma-dev-*`)
and loopback port from that marked `.env`, refuses port 3000 and any other project,
and checks each container's project label immediately before every kill. Before
HTTP requests it proves the running app's project label and exact loopback port
publication. Each fixture requires a fresh project/nonce database-comment marker,
set only after checking the PostgreSQL container and its project-owned volumes;
the fixture checks it through its own connection before any write. The launcher
clears the marker with the PostgreSQL superuser even when the fixture fails.
Run it alone: PostgreSQL kills also interrupt that project's test databases, so
never overlap it with quality tests or other database checks. Start the isolated
app and build its operations image first:

```bash
docker compose up -d --build app
docker compose --profile recovery build recovery-operations
scripts/dev/resilience-drill.sh --backup '<worktree-backup-basename>.dump'
```

The matching `.dump.json` must already be in this worktree's ignored
`reports/private/backups/`. Redirect stdout to an owner-chosen private evidence
file outside Git. Output contains sanitized HTTP refusals, counts and pass/fail;
project content is never printed. Python 3 and Docker Compose are required on the
host. No full verification gate is invoked.

The drill creates synthetic projects, blocks a late transaction INSERT using an
EXCLUSIVE table lock (reads still proceed), observes the actual backend lock wait,
and kills only this project's PostgreSQL or app container. It verifies complete
rollback, HTTP 503 with `retryable: true` for database loss, recovery, request-id
replay exactly once, and refresh's stale-preview 409. Baselines have no request-id
receipt in V0: their repeat returns 409 identifying the existing snapshot. It also
uses the app container's private `/dev/shm` tmpfs as a backup directory to verify
507 admission refusal, no created files, and continued workspace reads. The
per-scenario checks cover revision receipts, same-entity current pointers,
sequence maxima, baseline seals, and `pnpm db:recalc-parity`. ADR-059 vocabulary
entries with no revision legitimately retain null current pointers.

The supplied backup is restored with `pnpm db:restore` to a uniquely named database
on this project's dedicated `recovery-postgres`; integrity and recalculation checks
then run there, followed by a fresh backup/archive capture with its byte count.
This copy is used read-only, while disruption scenarios use
synthetic application data. Databases, synthetic projects, and retained backups
remain available for inspection until `scripts/isolated-dev-env.sh destroy`. No live database or existing backup is replaced or pruned.

The deterministic `N9` cases in `write-protocol.integration.test.ts` cover editing,
baseline creation, transfer import, refresh and legacy commit through their real
HTTP response helpers. They reuse the write-protocol state/commit assertions and
check same-pool recovery. A successful commit with its result discarded models a
lost response; replay cannot create a second receipt. Killing a socket in the
interval between PostgreSQL accepting COMMIT and delivering its acknowledgement
is not scheduled by elapsed time: no deterministic protocol hook exists there.
The physical app-kill drill covers transfer and refresh before commit.

`backup-download.integration.test.ts` fills a private bounded tmpfs directory
**after** capture admission, then exercises actual pg_dump and tar ENOSPC. These
mid-write cases stay in the focused tests, avoiding a timing-dependent filesystem
race in the host drill. Test ballast is always removed. A failed archive is
retained as `.tar.gz.partial`; only a synced successful archive is linked to its
final name without replacement. Failed dumps keep their unique `.dump` name for
investigation: `readVerifiedBackup` requires matching COMPLETE metadata, size and
checksums, and refuses an unpaired dump. The newest-`.dump` free-space scan only
sets a conservative reserve; it does not select a backup for restore/download.
Restore and D-081 copy procedures verify the complete pair/archive explicitly;
`.partial` is never a completed download or an off-device checkpoint. There is no
application backup-listing fallback to older or partial files.

## Concurrent load test on a restored copy

`pnpm load:test` (`scripts/dev/load-test.ts`) drives N named-profile users against the
**production build** on a restored copy. The host launcher `scripts/dev/load-test.sh` is the only
supported way to run it: in an isolated task worktree with its generated `.env`, never in the
served checkout. Before anything touches a database, the launcher proves from the host that the
target belongs to this task: a linked worktree with the marked `.env`
(`COMPOSE_PROJECT_NAME=scopesigma-dev-*`, port not 3000); no inherited `COMPOSE_*`, `DOCKER_HOST`
or `DOCKER_CONTEXT`; Docker Compose called with explicit `-p` and
`-f compose.yaml -f compose.isolated.yaml -f compose.pilot.yaml`; `--database` matching
`scopesigma_(restore|load)_[a-z0-9_]+`; the project's running `postgres` and `pilot` containers
carry its Compose label; postgres data are project-owned named volumes; the Compose configuration
uses only non-external `<project>_*` networks and sets no `network_mode`, `extra_hosts`, `links`,
`external_links`, `dns`, `dns_search` or `dns_opt` on `operations`, `pilot` or `postgres`;
`operations` uses only networks the proven `pilot` container is attached to; the postgres container
sets none of the nine [container proof overrides](#container-proof-overrides);
and both pilot's `DATABASE_URL` and `LOAD_TEST_DATABASE_URL` use host `postgres` and that database.
At runtime, `pilot` and `postgres`
use no host or `container:` network mode, extra hosts, DNS servers, search domains or options, are
attached only to project networks, and on every such network and every declared project network
that exists, every container carries the project label and no other container answers to `postgres`
or `pilot` (name, alias or DNS name). The base URL is always `http://pilot:3000` (a user
`--base-url` is refused). Only then it writes the marker, `COMMENT ON DATABASE <db>` with a random
nonce, via `docker exec` on the proven postgres container ID (not a re-resolved service) with psql
forced to the container's local socket (`-h /var/run/postgresql -p 5432`, the nine overrides
unset). It repeats all configuration, runtime and network proofs with the same container IDs right
before `docker compose run --name <project>-load-test-<12 hex>` starts the driver with the nonce in
its environment. Immediately after connecting, before any HTTP request or write, the driver takes a
session advisory lock for the whole run (another run on the database → exit 2), then requires that
exact marker and consumes it (`COMMENT ON DATABASE … IS NULL`, so the role must own the database or
be superuser); the nonce therefore works for exactly one driver run, and a direct `pnpm load:test`
(for example from the live operations image) finds no marker and exits 2. The marker write and its
consumption are the intended writes on the proven task database; "no write was sent" refers to
refusals before the marker, later refusals send no workload write. Immediately before the canary the
driver resolves `pilot`, sends one read-only request and requires a connection from those addresses to
the marked database in `pg_stat_activity` ("HTTP target is not connected to the marked database",
exit 2). After the run the launcher repeats the proofs (failure → warning, exit 2). If the Compose
client ends abnormally (killed, negative status), leaves a group member behind, or the run container
outlives it, the run fails
(exit 2) and the container is stopped as below. On Ctrl-C, SIGTERM, SIGHUP or an error during the run
it sends SIGTERM to the Compose client's own process group (the Docker CLI runs the Compose plugin as
a child process), waits for the client and until no group member remains (SIGKILL after about 30 s), stops the
named run container with `docker stop -t 10`
and checks that it is gone or stopped (otherwise "NOT confirmed stopped" with the `docker stop`
command, exit 2), then clears the marker as a safety net; it also clears it on normal exit and after a
failed stop confirmation. Clearing does not stop a driver that already consumed the marker; such a
driver writes only to the proven task database. SIGKILL of the launcher cannot be handled: the run
container (named in the `load-test START … container=<name>` line; list with
`docker ps --filter name=<project>-load-test-`) and the marker may then remain, only in the task
project; stop the container with `docker stop <name>` and clear the marker with
`docker compose -p <project> exec -T postgres sh -c 'psql -U "$POSTGRES_USER" -d postgres -c "COMMENT ON DATABASE <db> IS NULL"'`
(a failed clear also exits 2 with "marker NOT cleared"). Limitation: the proofs are not atomic with
the run. Someone with Docker access could replace `pilot`, attach an aliased container to a project
network or change DNS within milliseconds between the binding check and the canary, or during the
run; Compose labels are self-asserted, so the proofs guard against misconfiguration and accidents,
not a malicious local Docker user. Name resolution of `pilot` also depends on the host's resolver
search list being copied into the run container.
The driver keeps its own guards: `http:` base URL on a dotless service or loopback 3400–3499, `scopesigma-dev-*` project, a `postgres:`/`postgresql:`
URL without host/db query overrides whose `scopesigma_restore_*`/`scopesigma_load_*` name
`current_database()` confirms. The role needs superuser or `pg_read_all_stats` for the 250 ms lock
sampler. A read-only check then compares the HTTP project list and each target's editing sequence with
the database, and a canary `changeSet.create` must show up in its receipts as a final consistency
check. No workload write, not even the canary, happens unless every proof has passed; every refusal exits 2.
The mix covers project list, scope tree, calculation detail, editing snapshot, plan, baseline
list/compare, customer report (HTML/XLSX), export, refresh preview, `changeSet.create`,
`scope.revise` titles `LT-<n>` (hot-item bursts provoke 409) and baselines after a valid preflight.
`--seed` fixes only the action-mix seed; runs are not bit-reproducible.

Copy the dump and its `.dump.json` into the worktree's `reports/private/backups/` and restore:

```bash
docker compose run --rm --no-deps operations pnpm db:restore -- \
  /backups/<backup>.dump --database scopesigma_restore_load
```

Start `pilot` with `COMPOSE_FILE=compose.yaml:compose.isolated.yaml:compose.pilot.yaml`,
`PILOT_DATABASE_URL` set to the app role on that database, and `pilot` added to
`SCOPESIGMA_ALLOWED_HOSTS`. The driver uses `pilot:3000` on the project network, but
`compose.pilot.yaml` always publishes `PILOT_PORT` (default 3001): set it to a free port in
3400–3499 that differs from the app port. Set that `COMPOSE_FILE` only inline for the `up` command:
the launcher refuses any inherited `COMPOSE_*`, `DOCKER_HOST` or `DOCKER_CONTEXT`. Export secrets privately (never inline): `LOAD_TEST_DATABASE_URL` and `DATABASE_URL`
(both the admin URL of the restored database). Rebuild the operations image; `$OUT` must be a host
directory writable by the task UID. Then:

```bash
flock -w 7200 <operator-home>/tmp/scopesigma-gate.lock scripts/dev/load-test.sh \
  --database scopesigma_restore_load --out "$OUT" -- \
  --users 5 --duration-s 180 --seed 1 --project <hot-uuid> --out /out/u5.json
docker compose run --rm --no-deps operations pnpm db:integrity-audit -- --database scopesigma_restore_load
docker compose run --rm --no-deps -e DATABASE_URL operations pnpm db:recalc-parity
```

Reconciliation reads one snapshot. It requires one receipt per 2xx write in the targeted
project and none for refused writes. Receipt sequences must be exactly `before+1…after`, each with
an audit event and its stored revision or change set. Baselines are checked against the pre-run
inventory: each id appears once, at the observed and stored sequence. Exit codes: 0 ok,
1 reconciliation mismatch, 2 usage, setup, isolation refusal or crash, 3 workload failure (unresolved
write/baseline, unrecovered 503/network, other 5xx, 3xx, 4xx except 409 on writes and baselines, no edit per project,
no hot 409 after a ≥2-user burst, no writes). Output: ids, counts, statuses, timings.

Before running examples, replace angle-bracket placeholders with the installation values
kept in the private site record (available to the operator).

Site-specific values for the production installation are kept in the private site record (SITE_PRIVATE.md in the private repository)
