# ADR-086 — Update procedure for running release installations

Status: Accepted 2026-11-13 by the owner (D-164, ticket #68, part of #63;
all five owner questions answered as recommended). Proposed 2026-11-12. Designed at `a6f7c89`; facts rechecked at `53f3d99` (after the #70 rebrand). Implementation follows the
child tickets of #68 (A manifest v2, B `update.sh`, C confirmed restore and resume).
Amended by D-171 / [ADR-092](ADR-092-local-deploy-on-any-docker-host.md) (local deploy on any Docker host).

Amended by D-172 (2026-11-16): v0.4.0 uses ScopeSigma identifiers throughout.
The identifier freeze is replaced; v0.3.0 requires the one-time copy-based cutover,
not `update.sh`. Old exports and backups are incompatible; browser settings reset.
The earlier design facts below remain historical.

## Context

The release bundle (#5, [docs/11 "New server installation"](../11_OPERATIONS_BACKUP_AND_SECURITY.md#new-server-installation))
installs a tagged release on a fresh Linux host. `install.sh` is fresh-install only: it refuses an existing directory,
Compose project, network or volume, and INSTALL.md says upgrades are out of scope. Operators running `v0.1.0`
(released 2026-11-11, D-154) have no supported path to a later release with their data. #63 needs one before
open-source publication.

Facts checked against the base:

- **Image names are unique per release.** `build-release-bundle.sh` tags every image
  `scopedelta-release-<role>:<label>-<revision>` and writes these exact names into the bundle's `compose.yaml`. A new
  release's images never replace an old release's tags. The installed `compose.yaml` therefore points at the rollback
  image set, as long as those images are kept.
- **Names after the rebrand (D-161, D-162).** The bundle file is now `scopesigma-<label>-linux-amd64.tar.gz`, while
  image names, the Compose project, volumes, the database and `SCOPEDELTA_*` variables keep `scopedelta`. The update
  never relies on the bundle file name, only on its unpacked contents.
- **Installation layout.** `<install-dir>/` (mode 700) holds `compose.yaml`, `manifest.json`, `INSTALL.md` and the
  private `.env` (mode 600: three random database passwords, Host allowlist, port, bind address, optional admin hash
  and bug-report token). `install.sh` never sources `.env` and runs Docker with `env -i`. The Compose project name is
  in `.env` (`COMPOSE_PROJECT_NAME`). Volumes `<project>_database` and `<project>_backups` hold the data.
- **Manifest.** `formatVersion: 1` records `label`, `releaseStatus`, `revision`, `migrationCount` and the four
  image names. It does not record migration hashes, a semantic version or a minimum update source.
  `SHA256SUMS` listed exactly five files at design time; #81 (merged 2026-11-13) added `LICENSE` and `LICENSING.md`, so it now lists seven, still hard-coded in `install.sh`.
- **Migrations.** `pnpm db:migrate` (migration image) runs Drizzle's PostgreSQL migrator, which applies all pending
  migrations in one transaction, then provisions the application and purge roles (idempotent, outside that
  transaction). `drizzle.__drizzle_migrations` stores the hash and timestamp of each applied migration. `v0.1.0-rc.1`,
  `v0.1.0` and `main` at the base all have 19 migrations (through `0018`).
- **Probes.** `install.sh` asserts `/api/health` (database available), `/api/about` (`sourceRevision` and
  `migration.appliedCount`), the Projects page, an optional demo project and a wrong-Host `403 HOST_REJECTED`.
  `/api/about` also returns `releaseLabel`. `/api/health` runs only `SELECT 1`, and the runtime does not check the
  schema at startup, so an image older than the schema can start and look healthy.
- **Backup and restore.** `pnpm db:backup` (operations image) writes a verified dump and metadata pair into the backups
  volume, with a free-space reserve. `pnpm db:restore` creates a **new** database named `scopedelta_restore_*`. It
  refuses an existing target and checks every stored fact before it reports success. The release `compose.yaml`
  hard-codes database `scopedelta` in every connection URL.
- **PostgreSQL.** Each bundle ships its own tag of `postgres:18.6-alpine3.23`. A changed image reference recreates
  the postgres container on the same volume. A PostgreSQL **major** change needs a dump/restore or `pg_upgrade`, which
  this procedure does not provide.

### What the Dell deploy (D-080) already does

| Dell practice | Where | Reused here as |
|---|---|---|
| Backup before deploy with the recorded operations image, `--no-deps --pull never`, copy off the volume (USB, D-132) | docs/11 "Backup", RECOVERY_RUNBOOK | Mandatory `pnpm db:backup` with the **current** operations image. The pair is copied out of the volume into the installation directory and its checksum is checked. Copying it to another device stays with the operator. |
| Rollback images: tag the live pair `dell-rollback-<rev>` before building | D-118 / D-153 | No retagging needed: release image names are already unique. The previous `compose.yaml` and `manifest.json` are the rollback pointer, and the previous image set is kept. |
| D-116 pre-deploy PostgreSQL check (Compose config hash and image ID match the running container) | docs/11 D-116 | The same check against the installed `compose.yaml` as a preflight. A mismatch stops the update before anything changes. |
| D-117 post-deploy probes; failed probe → immediate rollback | docs/11 D-117 | The `install.sh` probe set plus `releaseLabel` and a data-continuity probe. A failed probe rolls back automatically within the migration boundary. |
| Migration boundary: no image-only rollback across an incompatible migration; restore needs owner approval | docs/11 D-117, RECOVERY_RUNBOOK | Generalised: **no automatic image rollback once any migration of this update has committed.** A data restore is a separate, operator-confirmed command. |
| Deployment record (`logs/deployments.jsonl`), `postgresStartedAt` before/after | D-080, D-116 | A per-installation update record with the same fields and no secrets. |
| D-118 retention: keep the live set and one rollback set | D-153 | Keep the current and previous image sets. Print the removal command for older sets; never remove them automatically. |

## Decision

### 1. Entry point

A separate script, `update.sh`, in the release bundle. It is run from the unpacked **target** bundle and pointed at the
installation, so the newest logic always performs the update:

```text
./update.sh --install-dir ~/scopedelta [--yes]
./update.sh --install-dir ~/scopedelta restore <update-id>    # operator-confirmed data restore (section 6)
./update.sh --install-dir ~/scopedelta status                 # read-only: installed version, last or incomplete record
./update.sh --install-dir ~/scopedelta resume                 # continue an incomplete update (section 7)
```

`install.sh` stays fresh-install only (its header, refusals and documentation remain true). Shared helpers (Docker
isolation with `env -i`, version comparison, manifest validation, the probe script) move into one checksummed
`release-common.sh` that both scripts source. Owner question Q1 covers the alternative, an `install.sh update`
subcommand.

### 2. Bundle and installation metadata (manifest `formatVersion: 2`)

The builder adds:

- `version`: the semantic version (`0.2.0`), required for `RELEASE` bundles;
- `migrations`: an ordered list of `{tag, hash}` taken from the journal and SQL. The hash uses the same algorithm as
  Drizzle's `__drizzle_migrations.hash`;
- `minimumUpdateFrom`: the oldest source version this bundle updates (initially `0.1.0`);
- `knownSources`: per earlier release, its revision, version and the sha256 of its shipped `compose.yaml`, used to
  identify and integrity-check a `formatVersion: 1` installation;
- `envDefaults`: the `.env` keys this release needs, each with a safe default or a commented placeholder;
- `files`: the bundle's file list, so `SHA256SUMS` validation no longer hard-codes the file names.

`install.sh` and `update.sh` write `<install-dir>/installation.json` (mode 600, no secrets): version, revision, project
name, the sha256 of the installed `compose.yaml`, and install/update timestamps. A `v0.1.0` installation has no such
file. It is identified by its `manifest.json` revision and `compose.yaml` sha256 through `knownSources`, and by live
`/api/about`.

### 3. Preflight (no running container changes on failure)

Taken under an exclusive `flock` on `<install-dir>/.update.lock`. The only side effect is step 4, loading the target
images. Loaded images stay in the Docker store after a refusal and are listed in the report.

1. Linux x86_64, Bash 4+, Docker Engine 24.0+, Compose 2.24+, no `DOCKER_HOST`/`DOCKER_CONTEXT` (same as `install.sh`).
   Windows and macOS refuse; WSL2 is NOT VERIFIED, as for install (#61). *Amended by D-220:* a WSL 2
   distribution whose Docker engine is Docker Desktop's WSL 2 engine is allowed; other WSL engines, WSL 1 and
   Docker Desktop on Linux still refuse.
2. **Bundle integrity:** `sha256sum --check --strict SHA256SUMS`. The file list is checked against a fixed allowlist
   in `update.sh` before anything else; the manifest's `files` list must equal it. No image runs before this check
   passes.
3. **Installation identity:**
   - The directory is owned by the caller with mode 700. `.env` has mode 600 and the required keys, parsed by key and
     never sourced or printed. The project name comes from `.env`.
   - `compose.yaml` must match a trusted sha256: from `installation.json` (installations made by `formatVersion: 2`
     bundles), or for a `formatVersion: 1` installation from the target's `knownSources` entry. That entry records,
     per earlier release, its revision, version and the sha256 of its shipped `compose.yaml` (the rendered file is the
     same for every installation of that release). A recognised revision with any other `compose.yaml` is refused.
     Local edits are not supported; the message names the file.
4. **Load and validate:** `docker load` of the checked `images.tar` (no running container changes). Each image must be
   linux/amd64. The target runtime image's Node then validates the target manifest, as `install.sh` does today.
   `NOT A RELEASE` bundles are refused unless `--allow-test-bundle` is given (automated tests only); the flag and
   status go into the record.
5. **Current and target versions:** installed `manifest.json`, `installation.json` and live `/api/about`
   (`releaseLabel`, `sourceRevision`, `migration.appliedCount`) must agree. The update refuses when:
   - target version ≤ current version (no downgrade, no same-version re-run);
   - current version < the target's `minimumUpdateFrom`; the message names the intermediate release to install first;
   - the applied migration hashes (read from `drizzle.__drizzle_migrations`) are not an exact prefix of the target's
     `migrations` list. This is the authoritative no-downgrade and no-divergence check;
   - the target's PostgreSQL major version differs from the data directory's `PG_VERSION`.
6. **Healthy stack:** exactly one running postgres container and one running healthy app container for the project.
   The D-116 check passes against the installed `compose.yaml`. `/api/health` is ok. No other container of the project
   is running, for example a backup. No incomplete update record exists (section 7).
7. **Disk space:** the installation filesystem needs at least 12 GiB, plus three times the current database size
   (`pg_database_size`) for the backup copy. The Docker filesystem needs at least 12 GiB plus the size of
   `images.tar`, or the check is skipped with the `install.sh` warning when it is not visible. `pnpm db:backup` still
   enforces its own reserve in the backups volume.
8. **Restore readiness:** the previous operations image can run the confirmed restore (section 6) with the connection
   form defined there. This is checked now, not after a failure.
9. **Plan and confirmation:** from → to, migrations to apply (count and tags), whether the postgres image changes,
   the expected downtime, and the backup location. Interactive confirmation, or `--yes`.

### 4. Update steps (journalled)

Every step records `started` and then `completed` in the update record, each written atomically (temporary file plus
rename). Section 7 uses these markers.

1. **Stop the app** (`stop app`) and wait until no client connection of the application or purge role remains in
   `pg_stat_activity`. The downtime starts here. **Write exclusion holds from this step until acceptance (step 8).**
   Then take the **quiescent snapshot**, read with `psql` in the postgres container and stored in the record (no
   secrets):
   - `select id, change_sequence from projects`;
   - the migration hashes;
   - a canonical **privilege snapshot**: the application and purge roles' attributes and memberships (`pg_roles`,
     `pg_auth_members`) and every ACL on the database, schemas, tables, **columns**, sequences and functions, plus
     default ACLs (`pg_database.datacl`, `pg_namespace.nspacl`, `pg_class.relacl`, `pg_attribute.attacl`,
     `pg_proc.proacl`, `pg_default_acl`), sorted, with its sha256. Column ACLs matter: the application role holds
     column-level `UPDATE` grants and purge provisioning removes column grants.
2. **Mandatory verified backup** with the **current** operations image:
   `compose --profile tools run --rm --no-deps --pull never operations pnpm db:backup`. The update copies the dump and
   metadata out of the volume into `<install-dir>/updates/<update-id>/backup/` (mode 700/600) with the INSTALL.md
   `docker cp` method. It then checks the copy's sha256 against the backup's recorded checksum and records
   `backupVerified`. **Any failure stops the update:** the app restarts on the unchanged configuration, the start is
   probed, and the failure is reported. The backup stays in the volume too. The update reminds the operator to copy
   the pair to another device; it never copies off the host itself.
3. **Keep the rollback pointer:** copy **every file step 4 may replace** (`compose.yaml`, `manifest.json`, `INSTALL.md`,
   `installation.json`, `.env`) into `updates/<update-id>/previous/` (mode 600) and record each sha256. A file that
   does not exist, such as `installation.json` on `v0.1.0`, is recorded explicitly as `absent`, and absence is its
   valid previous state. These copies are never modified or moved afterwards. Then write every target file into
   `updates/<update-id>/target/` with its sha256. The step's `completed` marker is written only after both sets are
   complete and checked. The previous images stay in the Docker store.
4. **Install the target configuration.** For each file in turn (`compose.yaml`, `manifest.json`, `INSTALL.md`,
   `installation.json` and, only when keys are appended, `.env`; section 5), copy its `target/` version to a temporary
   file in the installation directory and rename that over the live file. Record each completed rename. `target/` stays
   intact. Every live file is therefore always exactly its `previous/` version (or `absent`) or exactly its `target/`
   version, and both versions remain available to reconcile file by file in either direction.
5. **PostgreSQL:** when the image reference changed (same major, checked in preflight), recreate postgres
   (`up -d --no-deps --no-build --pull never --wait postgres`). Record `postgresStartedAt` before and after.
6. **Migrations and provisioning (forward only):** `compose run --rm --no-deps --pull never -T migrate` with the
   target migration image. Drizzle applies the pending migrations in one transaction, then the tool provisions the
   application and purge roles outside it (revoke, then grant). Afterwards the update reads `__drizzle_migrations`
   (the hashes must equal the target's full list) and runs the target's role verification (the checks recovery's
   `verify_recovery_role` uses). The privilege snapshot is taken again and recorded as the target grant set.
7. **Probe without publishing:** start the target app as a **probe-only container** that publishes no port
   (`compose run -d --no-deps --pull never --name <project>-update-probe app`; `run` does not publish ports without
   `--service-ports`). The probes run inside it, as `install.sh` does with `exec`:
   - health;
   - `/api/about` reports the target `releaseLabel`, `sourceRevision` and `migration.appliedCount`;
   - the Projects page;
   - wrong-Host 403.

   The **data-continuity probe** compares only project data with the quiescent snapshot: `select id, change_sequence
   from projects` must be identical, and `/api/projects` must list exactly those project ids. Migration hashes and
   privileges are database-state checks: step 6 validates them against the target and section 6 compares them with
   the source. No client can reach the probe container, so nobody can write. The
   probe container is then stopped and removed.
8. **Acceptance and publication:** record `ACCEPTED`, then start the published app
   (`up -d --no-deps --no-build --pull never --wait app`) and repeat the health and About probes. Write exclusion ends
   here. A failure **after** acceptance is handled by rolling forward only (section 6), because users may already have
   written.
9. **Record success.** Append to `<install-dir>/update-history.jsonl` and print the summary: the backup path, a
   reminder to copy it off the host, and the command to remove image sets older than the previous one. Nothing is
   removed automatically.

### 5. `.env` and secrets

- Never regenerate, rewrite, reorder or print an existing line. Passwords, Host allowlist, port, bind address, admin
  hash and bug-report token carry over unchanged.
- Append only keys from the target's `envDefaults` that are missing, under a comment naming the release. Keys the
  target no longer uses are left in place and listed in the summary. The appended file is written to `target/` and
  renamed into place like the others.
- The pre-update copy lives in `updates/<update-id>/previous/.env` (mode 600) inside the private installation directory.
  The update record names the appended keys, never values.
- The update rejects variables in the operator's shell that would override `.env`. It runs Docker with `env -i`,
  as `install.sh` does.

### 6. Failure handling and rollback

The **database state** decides the rule. The update reads it from the database, never from the step it reached, and
classifies two dimensions independently against the quiescent snapshot (step 1) and the target manifest:

- **schema:** `source` (hashes equal the snapshot's), `migrated` (the target adds migrations and the hashes equal the
  target's full list) or `unknown` (unreadable, matching neither, or a commit response lost and not read since). For a
  release that adds no migration, `source` and the target list are the same, so the schema is always `source`;
- **grants:** `source` (the canonical privilege snapshot's sha256 is unchanged), `changed` or `unknown`.

The application and purge role provisioners each commit their own transaction after the migration transaction, so a
failure between them can leave the grants `changed` with the schema at `source`, for example in a release without
migrations. A failure while a tool runs leaves both dimensions unknown until they are read again.

Rules, applied in this order:

1. **`ACCEPTED` recorded:** roll forward only, whatever the state (users may have written). Keep the published target
   app as it is and report. A restore would discard accepted writes and is outside this procedure.
2. **Either dimension `unknown`:** never start an old or new application image, and stop the probe container if any.
   Report `STOPPED_UNKNOWN_STATE`. `update.sh status` reads the state again once PostgreSQL is reachable and
   reclassifies it.
3. **Schema `migrated`:** no image rollback (an old image on a newer schema can look healthy and corrupt data). The app
   stays stopped and postgres keeps running. Report `STOPPED_NEEDS_DECISION`: roll forward (fix the cause, then
   `update.sh resume`) or the confirmed restore below.
4. **Schema `source`, grants `changed`:** whatever the last journalled step, rerun the **previous** migration image's
   `migrate` (idempotent; it provisions the old grant set), then require the privilege snapshot to equal the source
   snapshot exactly. If it does, continue with rule 5. If not, stop and report `STOPPED_NEEDS_DECISION` with the app
   stopped.
5. **Schema `source`, grants `source`:** **automatic image rollback.** Reconcile every file to `previous/` (removing
   files recorded `absent`), recreate postgres if its image changed, start the old app, run the old probe set and the
   continuity probe, and report `ROLLED_BACK`. If the old probes also fail, stop and report (the cause is outside the
   update).

| Failure point | Typical state | Rule |
|---|---|---|
| Preflight (section 3) | nothing changed | none: report; the app was never stopped (loaded images stay) |
| Backup (step 2) | source / source | restart the app on the unchanged configuration, probe, report |
| PostgreSQL recreation (step 5) | source / source, or unknown | 5, or 2 |
| Migrate transaction rolled back (step 6) | source / source | 5 |
| Provisioning failed after the migrations committed | migrated / changed | 3 |
| Provisioning failed in a release without migrations | source / changed | 4 |
| Probes failed (step 7) | source or migrated | 5 or 3 |
| After acceptance (step 8) | any | 1 |

Tests for implementation: forced failures in PostgreSQL recreation, in the migrate transaction, in provisioning after
a revoke, a simulated lost commit response, and in the probe step.

**Operator-confirmed restore** (`update.sh restore <update-id>`). It is allowed only for a record in
`STOPPED_NEEDS_DECISION` (or an interrupted run classified schema `migrated`) that has `backupVerified` and was never
`ACCEPTED`. It is refused otherwise.

1. Show the backup, its checksum and the data-loss statement. Write exclusion held from the backup until the
   failure, so the restore discards no accepted write; it does discard the failed migration's changes. Require the
   operator to type the project name; `--yes` does not skip this.
2. Check the copied pair's sha256 again, and copy it back into the backups volume if it is missing there.
3. **Restore first, rename second.** Run `pnpm db:restore` with the **previous** operations image into a new
   `scopedelta_restore_u<yyyymmddthhmmssz>_<attempt>` (lowercase, within the tool's `^scopedelta_restore_[a-z0-9_]+$`
   rule and 63 characters). The release `operations` service has no `DATABASE_ADMIN_URL`, so the command derives it
   inside the container from its own `DATABASE_URL` with the database part replaced by `postgres`:
   `sh -c 'DATABASE_ADMIN_URL="${DATABASE_URL%/*}/postgres" exec pnpm db:restore -- ...'`. The expansion happens in
   the container; no credential enters host argv or the record. The restore verifies the stored facts. A failed
   target is kept and recorded, and a retry uses the next attempt number.
4. Only after a `PASS` receipt: disable connections to `scopedelta`, terminate the remaining sessions, and rename it
   to `scopedelta_failed_u<timestamp>`, which is kept and never dropped. Then rename the restored target to
   `scopedelta`. Each rename is recorded. The release `compose.yaml` keeps its fixed database name, and the role grants
   follow the database.
5. Reconcile the files to `previous/`, start the old app, run the old probe set and the data-continuity probe against
   the quiescent snapshot, require the privilege snapshot to equal the source snapshot, and record `RESTORED`.

   *Amendment note (2026-11-15, records only; #99 merge review on PR #164):* as implemented by #99, step 5 also runs two
   steps before the privilege check. It runs the previous release's `migrate` once against the promoted `scopedelta`. The
   schema is `source`, so no migration applies, and the step re-provisions the previous role and grant set as in §6 failure rule 4 (schema `source`, grants `changed`). It
   then undoes the default-privilege entry that `db:restore` creates to close the function-creation window (it grants
   execute on new functions back to PUBLIC), but only when the quiescent source snapshot had no such entry.
   The privilege-snapshot equality check still gates the result. No decision changed.

Removing the preserved failed database and failed restore targets is a manual, documented step after the operator
has checked the restored instance. The update never deletes data.

### 7. Interrupted update

A record without a final outcome is **incomplete**. While one exists, a new update is refused, and the ordinary
preflight (which expects a running healthy app) is not used:

- `update.sh status` is read-only. It prints the last `started` step without a `completed` marker, each file's state
  (matches `previous/`, matches `target/`, or neither), the database state (section 6) and any restore attempt
  (target databases present, renames recorded). It then names the allowed next command.
- `update.sh resume` has its own admission check, which depends on the step reached:
  - **Before step 3 completed:** the live files have not been touched. Admission needs only the incomplete record and
    the same target bundle (`SHA256SUMS` digest equal to the record). Partial `previous/` or `target/` copies are
    discarded and written again; the snapshot and backup are taken again if their `completed` markers are missing.
  - **From step 4 on:** additionally, every live file matches its recorded `previous/` version (or `absent`) or its
    `target/` version, and both copy sets still match their recorded checksums.
  - **Leftovers are reconciled first:** a leftover `<project>-update-probe` container is stopped and removed. Restore
    attempts are reconciled from the recorded renames and the databases present.

  Then it dispatches on the record, not on a rollback rule:
  - **`ACCEPTED` recorded:** finish steps 8–9 only (publish, final probes, record).
  - **Either database dimension `unknown`:** stop with `STOPPED_UNKNOWN_STATE`.
  - **Otherwise** (an interrupted run without an outcome, or `STOPPED_NEEDS_DECISION` where the operator chose to roll
    forward): **continue** from the first step without a `completed` marker. Re-running `migrate` is idempotent:
    already applied migrations are skipped and both role provisioners run again. This retries provisioning and the
    probes after committed migrations. An interruption is not a failure, so it does not roll back by itself.

  The section 6 rules apply only when a step fails during the resumed run. A file matching neither version, a changed
  copy set or an unknown database state stops it with a report. To abandon an incomplete update instead of continuing,
  `update.sh resume --rollback` applies section 6 rules 2–5 to the state it finds (refused once `ACCEPTED`).
- An interrupted restore resumes from its own recorded renames: if `scopedelta` is missing and the restored target
  passed, finish the rename. Restore attempts never reuse a database name.

### 8. Skipping versions

Allowed from any version ≥ the target's `minimumUpdateFrom`. Migrations are cumulative, and Drizzle applies every
pending one in order in one transaction, so `0.1.0 → 0.4.0` runs the same SQL as three consecutive updates. A release
that needs an intermediate step (a data migration, a PostgreSQL major change, a manifest change the old installation
cannot pass) raises `minimumUpdateFrom` and names that step in its release notes.

### 9. Update record

`<install-dir>/updates/<update-id>/update.json` (mode 600, no secrets; `<update-id>` = `u<yyyymmddthhmmssz>`, lowercase
so it fits database names; the target version is a field) holds:

- source and target version, revision and release status, and the bundle file name and `SHA256SUMS` digest;
- the `--allow-test-bundle` flag when used;
- migration hashes before and after;
- backup file names, size and sha256, and the copy path;
- the previous and new image references;
- `postgresStartedAt` before and after;
- the step journal (`started`/`completed` markers with UTC times), file checksums for `previous/` and `target/`, the
  quiescent snapshot (project sequences, migration hashes, privilege snapshot and digest), `backupVerified`,
  `ACCEPTED`, and restore attempts and renames;
- the probe results and outcome (`SUCCESS`, `ROLLED_BACK`, `STOPPED_NEEDS_DECISION`,
  `STOPPED_UNKNOWN_STATE`, `RESTORED`);
- the appended `.env` key names.

One summary line goes to `update-history.jsonl`.

### 10. Release notes

Every release states its update impact in the release notes and in the manifest:

- the number of new migrations and whether they can be reversed by restore only;
- whether the PostgreSQL image or major version changes;
- `minimumUpdateFrom`;
- new `.env` keys;
- the expected downtime.

### 11. Platforms and limits

Linux x86_64 with native Docker Engine only. Windows and macOS are **NOT VERIFIED**, and the scripts refuse to run
there. WSL2 with Docker Desktop is not verified for updates either. *Amended by D-220 (2026-12-09):* updates
are verified and allowed from a WSL 2 distribution with Docker Desktop's WSL 2 engine.

Not provided:

- PostgreSQL major upgrades;
- multi-host installations;
- zero-downtime updates;
- off-device backup copies;
- automatic removal of old images or backups;
- an in-app "update available" notice (owner question Q4).

The Dell live runtime keeps its own D-080 deploy procedure. This ADR changes nothing there.

## Owner questions (answered 2026-11-13)

The owner accepted every recommendation on 2026-11-13. Q3 resolves to minimum source `v0.1.0`: no rc.1 installation
with data has been reported, so `v0.1.0-rc.1` is not supported unless the owner reports one before ticket A starts.

| # | Question | Recommendation | Trade-off |
|---|---|---|---|
| Q1 | A separate `update.sh` or an `install.sh update` subcommand? | Separate `update.sh` with a shared `release-common.sh` | One more bundle file, and `install.sh` is refactored onto the shared helpers (covered by its existing install test). In return, `install.sh` keeps its fresh-install-only promise. |
| Q2 | After a migration has committed and a later step fails: restore automatically, or stop and report? | Stop and report, then the operator-confirmed `update.sh restore` command | The application stays down until the operator acts. An automatic restore would be faster. Write exclusion until acceptance means it discards no accepted write, but it performs a data restore without confirmation and hides the roll-forward option. |
| Q3 | Minimum supported source version? | `v0.1.0`. Add `v0.1.0-rc.1` (label "V0 pre-release", same 19 migrations) only if an rc.1 installation with data still exists, such as an earlier test installation | rc.1 costs about 0.5–1 h: one `knownSources` entry and one more upgrade-test run. Without it, an rc.1 operator must reinstall, because no data move path exists. |
| Q4 | An in-app "update available" notice in this ticket? | No: it is a roadmap item | It needs an outbound call to a release feed, which is a new external service. Until then, operators watch the releases themselves. |
| Q5 | Remove old image sets automatically on operator hosts? | No: print the removal command | Each release adds about 1 GB compressed (a few GB unpacked) to the Docker store until the operator removes it. Automatic removal on a host the project does not run risks deleting images another installation on the same daemon still uses. |

## Consequences

- Operators get one command with a mandatory verified backup and a known rollback state. Downtime lasts from stopping
  the app to acceptance: about the backup time plus the migration, probe and start time, usually minutes.
- Compose 2.24+ is enough: the probe container uses `compose run` without `--service-ports`, not a port override.
- The manifest moves to `formatVersion: 2`, and the builder and installer change. Each script validates only its own
  bundle's manifest. `update.sh` must also read an **installed** `formatVersion: 1` manifest, which is the `v0.1.0`
  case.
- The migration-boundary rule becomes structural rather than a list of migration numbers. This is stricter than the
  Dell list (no image rollback after **any** committed migration) and simpler to check.
- Release builds must keep producing migration hashes in Drizzle's format. A test pins this.
- The test hooks for forced failures (`SCOPEDELTA_UPDATE_TEST_FAIL_AT=<phase>`) work only with `--allow-test-bundle`
  on a `NOT A RELEASE` bundle, so a release cannot be steered into a failure path.

## Alternatives considered

- **`install.sh update` subcommand.** Fewer files. But it breaks the fresh-install-only contract that `install.sh`,
  INSTALL.md and docs/11 promise, and it mixes destructive-adjacent logic into the installer. See Q1.
- **Automatic data restore on any post-migration failure before acceptance.** It discards no accepted write, because
  write exclusion holds from the backup until acceptance. It is still a data restore, which the owner rules treat as operator-confirmed, and it would hide the
  roll-forward option. See Q2.
- **Image-only rollback after migrations marked "rollback-safe".** Faster recovery. But it needs per-migration
  compatibility claims that nothing tests today, and the Dell history shows several migrations it cannot cross.
  Revisit if a release needs it.
- **Restore by repointing `.env` to `scopedelta_restore_*`.** It needs a configurable database name in the release
  `compose.yaml` and a lasting name change. Renaming keeps the layout fixed.
- **Pull images from a registry.** It adds an external service and changes the offline install model. Rejected.
