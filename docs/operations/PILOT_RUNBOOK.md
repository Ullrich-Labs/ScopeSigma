# ScopeΣ local pilot runbook

Before editing, choose **Your name** in the avatar menu (upper right) and save a required display name (optional email
and initials stay in this browser). Entering Edit prompts for this profile if absent.
Every HTTP write requires explicit attribution; there is no server default name.
Changing the name preserves earlier history. See D-097 / ADR-044.

ScopeΣ V0 is an internal pilot with named local attribution, not an authenticated
production service. The live Dell instance runs the built application on loopback port
3000 behind Caddy at `https://<site-host>/` for the trusted LAN only (D-079 /
D-080, [ADR-039](../adr/ADR-039-dell-linux-release-and-production-runtime.md)); the
application Host allowlist (`SCOPESIGMA_ALLOWED_HOSTS`, ADR-035) must list that name. The mode control (**Viewing / Editing**, with a separate **Mode options** chevron) prevents accidental
changes; it does not grant access rights. Original non-censored source validation
and platform-specific evidence retain their separate status in the release matrix.

## Start the development workspace

For development only, run from an initialized
[isolated worktree](ISOLATED_DEVELOPMENT_ENVIRONMENT.md) on the Dell Linux host,
separate from the served checkout and live Compose project:

```text
docker compose up -d --build --wait app
docker compose ps
```

Isolated environments generate a random purge password and need no local-default
allowance. Plain local development with the published example credentials requires
the `compose.local.yaml` override selected in `.env.example`; never add it to an
isolated, pilot or Dell deployment configuration.

Open `http://127.0.0.1:<assigned-port>/`. `/api/health` must return HTTP 200 with database
connectivity confirmed. Use `docker compose logs --tail 100 app` to inspect startup
or request failures; do not post confidential request content or environment values.
The application uses a separate non-owner database role. The migration service uses
the provisioning account and re-establishes the restricted application grants.

## Run the built application locally

An initialized volume keeps its owner password. Changing `POSTGRES_PASSWORD`
does not rotate it; any Compose `run`/`up` without `--no-deps` can recreate postgres
after a configuration change. Generate a missing private random owner password
only for a fresh install. For existing installs, append only missing
`APP_DB_PASSWORD` and `PURGE_DB_PASSWORD` assignments, then run migrate to rotate
both roles before recreating pilot. Use the separate secret-free blocks in
[Database provisioning](../11_OPERATIONS_BACKUP_AND_SECURITY.md#database-provisioning).
Replace any existing published defaults privately. Migrate creates the application
and purge roles with these passwords and updates existing role passwords on its
next run; recovery preserves existing credentials. When repointing a pilot, move
`PILOT_DATABASE_URL` (runtime `DATABASE_URL`) and `PURGE_DATABASE_URL` together to
the same host, port and database with identical connection options. Production
super admin fails closed for the published local purge password or an empty one.

`compose.pilot.yaml` adds the built application, by default on loopback port 3001. On the
live Dell host it is the served application: the host-local override and `.env` set
`PILOT_PORT=3000`, the container user and the allowed hosts, and keep the
development `app` service out of the default profile. Keep `127.0.0.1` in
`SCOPESIGMA_ALLOWED_HOSTS`: the container healthcheck requests it. It does not expose PostgreSQL. Apply migrations
before using a newly built version, after taking a verified backup when required.

The standalone `runtime` image starts Node directly and contains no package
managers or curl. Its healthcheck uses Node `fetch`; PostgreSQL 19 clients and
tar/gzip remain for browser backups. Run migration/package commands in `migrate`
or `operations`, not via `docker compose exec pilot pnpm ...`. Host curl probes
are unaffected.

For every approved deployment, use a clean recorded revision in the release checkout
(never a task worktree, ADR-039). Record the image identity and set all source metadata
in the same shell before the build/start commands below. For Bash on the Dell host:

```bash
if [ -n "$(git status --porcelain)" ]; then echo 'Deployment requires a clean revision.' >&2; else
export SOURCE_REVISION="$(git rev-parse HEAD)"
export SOURCE_COMMITTED_AT="$(git show -s --format=%cI "$SOURCE_REVISION")"
export SOURCE_DIRTY=false
fi
```

Shell exports apply only to this shell. Also record the same three values in the
host-local `.env` (as with `SOURCE_REVISION` today); otherwise a later `docker compose
up` from another shell recreates the service and the About dialog shows UNRECORDED.

`SOURCE_COMMITTED_AT=$(git show -s --format=%cI <revision>)` must describe the same
revision as `SOURCE_REVISION`; use the recorded revision when rebuilding an older
release. **About ScopeΣ** in the **Help (?)** menu opens the read-only **About ScopeΣ** dialog with these
values, server process start time, runtime versions, applied migration count and the
latest journal `created_at` timestamp (not the time it was applied). The runtime
image does not include the migration journal file, so no migration tag is inferred.
Missing metadata is UNRECORDED/UNKNOWN; an invalid commit timestamp is INVALID, and
an unavailable database leaves build details readable with migration UNAVAILABLE.

```text
docker compose build migrate
docker compose run --rm --no-deps --pull never migrate
docker compose --profile pilot up --build --no-deps -d --wait pilot
docker compose --profile pilot ps
```

These commands are the release-checkout procedure. They use its configured
`COMPOSE_FILE`, which includes `compose.pilot.yaml` and the host override
(see [RECOVERY_RUNBOOK](RECOVERY_RUNBOOK.md)); live uses the recorded port 3000 behind
Caddy. Do not replace that list with `-f compose.yaml -f compose.pilot.yaml`; doing so
drops the host override's image, user and port settings. An isolated worktree's
`COMPOSE_FILE` (`compose.yaml:compose.isolated.yaml`) has no `pilot` service; for a
built instance there, use `scripts/ops/restore-drill.sh prepare` or pass
`-f compose.yaml -f compose.isolated.yaml -f compose.pilot.yaml` with an unused
`PILOT_PORT` (default 3001). Open the configured address.
The standalone runtime runs as the configured container user and uses
the same supported application/database architecture. A production build does not
add authentication or change the pilot's security status.

`PILOT_PORT` changes the loopback port. `PILOT_DATABASE_URL` may select a separately
restored database for a recovery smoke test; it must identify a non-owner application
role. Omit it for the normal configured pilot database. Environment configuration
is private; never paste database URLs into reports or commit a local `.env` file.

Stop only the built application with:

```text
docker compose --profile pilot stop pilot
```

This leaves development and database storage intact. This runbook contains no
database/container/volume cleanup operation.

## Inspect a recovered database without replacing a running application

Use this path for a recovery drill, rather than the normal built-application startup
above. The restore has already loaded and verified the captured schema and grants;
**do not run the default `migrate` service for this drill** because it targets the
working database.

Starting state: separate recovery PostgreSQL instance is running, a fresh restored
database has a PASS receipt, and the previously verified built `pilot` image is
available locally. Inspect its image identity against the candidate evidence first;
if unavailable or different, stop and prepare/verify that image separately.
Allow about 10–15 minutes for this browser inspection after the restore.

1. Check existing containers and occupied host ports. Select an unused loopback
   port and a unique container name. Leave the working app and any existing `pilot`
   container running. Privately configure `PILOT_DATABASE_URL` in this operator
   session to the restored database on `recovery-postgres`, with the verified
   restricted application role. Confirm the host, database and role match the
   receipt; never print the password or change the working `DATABASE_URL`.
   An isolated worktree's `.env` lists only `compose.yaml:compose.isolated.yaml`; there, first run
   `export COMPOSE_FILE=compose.yaml:compose.isolated.yaml:compose.pilot.yaml` in this
   session (without it the block stops with `KeyError: 'pilot'` and **FAILED: verify
   inspection destination**) and, during preparation only, build the inspected image
   with `docker compose --profile pilot build pilot`. Never build on live.
2. Replace the receipt/container/port placeholders below. The receipt path is a
   **host** path to the exact PASS receipt. The URL may initially be a shell-local
   variable: export it and verify with `printenv` before asking Compose to resolve
   it. Never print the URL. This one phase refuses absent/empty values and verifies
   Compose's resolved host, port, database and restricted role against the receipt
   **before starting** an inspection container. Run the complete Bash block:

```bash
start_recovery_inspection() {
  local receipt=$1 container=$2 port=$3 config image
  if [[ -z "$PILOT_DATABASE_URL" ]]; then
    printf 'FAILED: set the verified recovery connection privately\n' >&2
    return 1
  fi
  export PILOT_DATABASE_URL
  printenv PILOT_DATABASE_URL > /dev/null || { printf 'FAILED: export pilot connection\n' >&2; return 1; }
  umask 077
  config=$(mktemp) || { printf 'FAILED: private inspection config\n' >&2; return 1; }
  docker compose --profile pilot config --format json > "$config" \
    || { printf 'FAILED: resolve inspection configuration (%s)\n' "$config" >&2; return 1; }
  python3 - "$config" "$receipt" <<'PY' || { printf 'FAILED: verify inspection destination (%s)\n' "$config" >&2; return 1; }
import json,os,sys,urllib.parse
c=json.load(open(sys.argv[1])); r=json.load(open(sys.argv[2]))
u=urllib.parse.urlsplit(c["services"]["pilot"]["environment"]["DATABASE_URL"])
assert r["status"]=="PASS" and r["applicationRole"]["verified"] is True
assert u.geturl()==os.environ["PILOT_DATABASE_URL"], "Compose ignored exported override"
assert u.hostname==r["target"]["host"]=="recovery-postgres", "Not the separate recovery instance"
assert (u.port or 5432)==r["target"]["port"]
assert u.path=="/"+r["target"]["databaseName"], "Wrong restored database"
assert u.username==r["applicationRole"]["name"], "Wrong restricted role"
print("Verified recovery inspection:",u.hostname,r["target"]["databaseName"],u.username)
PY
  image=$(python3 - "$config" <<'PYIMAGE'
import json,sys
c=json.load(open(sys.argv[1]))
image=c["services"]["pilot"].get("image") or c["name"]+"-pilot"
assert image and not any(ch.isspace() for ch in image)
# Compose run has no --no-build flag. Remove build from the fully resolved
# private config so a missing image can only fail, never trigger a build.
c["services"]["pilot"]["image"]=image
c["services"]["pilot"].pop("build",None)
# Inspection has no destructive admin capability or runtime admin material.
c["services"]["pilot"]["environment"]["SCOPESIGMA_ADMIN_PASSWORD_HASH"]=""
c["services"]["pilot"]["environment"]["PURGE_DATABASE_URL"]=""
with open(sys.argv[1],"w") as f: json.dump(c,f)
print(image)
PYIMAGE
  ) || { printf 'FAILED: resolve inspection image (%s)\n' "$config" >&2; return 1; }
  docker image inspect --format '{{.Id}}' "$image" \
    || { printf 'FAILED: inspect recorded pilot image (%s)\n' "$config" >&2; return 1; }
  docker compose --file "$config" --profile pilot run --no-deps --pull never --detach \
    --name "$container" --publish "127.0.0.1:$port:3000" pilot \
    || { printf 'FAILED: start recovery inspection (%s)\n' "$config" >&2; return 1; }
  rm "$config" || { printf 'FAILED: remove temporary private config (%s)\n' "$config" >&2; return 1; }
}
start_recovery_inspection '<host-receipt-path>' 'scopesigma-recovery-check-<unique>' '<unused-port>'
```

3. Keep the `COMPOSE_FILE` from step 1 (live: the configured one), including its
   isolated or live overrides and `compose.pilot.yaml`. The block resolves all those settings before
   using its private temporary configuration. Compose `run` has no `--no-build`
   flag on the verified host: removing the resolved pilot `build` directive enforces
   that policy, and `--pull never` prevents image downloads. It inspects the resolved
   image before starting one additional container and leaves
   existing services/dependencies running. Do not add `--build`, `--service-ports`,
   `--rm` or a cleanup command. Stop on any **FAILED** message/non-zero status.
   Every failure after the private temporary configuration was created names that
   file in parentheses; it contains the connection URL, so delete exactly that file
   with `rm` after diagnosis. Compose may warn `Found orphan containers
   (…recovery-postgres…)` because the private configuration resolves only the
   `pilot` profile; this is expected. Do not add `--remove-orphans`.

4. Open `http://127.0.0.1:<unused-port>/api/health`; expect HTTP 200. Open the same
   address without `/api/health`, select the restored project in the **project switcher** in
   the top header, and keep the mode control at the upper right on **Viewing**. On the **Baselines** tab,
   select a checked baseline pair and metric from the matching backup evidence, inspect exact
   reconciliation and use **Export ▾ → Download comparison report (.md)**. Compare against the
   expected backup evidence. The receipt itself records counts/fingerprints; use
   its matching backup metadata/private task notes for the actual pair names.
5. Record the actual image, restored target, unique container/port, elapsed time
   and browser result privately. A failure remains failed evidence. Stop only this
   uniquely named inspection container when finished using `docker stop <exact-name>`;
   retain it and its logs. In an isolated worktree, remove that exact container with
   `docker rm <exact-name>` when the task's environment is torn down:
   `scripts/isolated-dev-env.sh destroy` refuses it, because Compose labels it with the
   temporary configuration's directory. Restore the operator session's prior `PILOT_DATABASE_URL`
   (and, in an isolated worktree, `COMPOSE_FILE`) setting. Do not redirect the working application or reuse a prior recovery target.

## Verify a candidate

Use the tools profile's quality service in a task worktree prepared with
[the isolated development workflow](ISOLATED_DEVELOPMENT_ENVIRONMENT.md). It creates
verification databases on that project's `postgres` and gate-only disposable
`recovery-test-postgres`; the persistent drill/inspection service `recovery-postgres`
is not a gate dependency or target. The documented gate refuses
base/live Compose configurations without the isolated recovery marker and URLs.
The guard assumes a trusted operator; deliberately injecting them with `-e` is
outside its protection. Set
`VERIFICATION_MILESTONE=m7`, `SOURCE_REVISION`, `SOURCE_COMMITTED_AT` and `SOURCE_DIRTY` to the actual
source state when running `pnpm verify` there. The nine-command manifest includes
`pnpm test:recovery` and records outcomes and timestamps. Preserve logs and
screenshots in private evidence.

The M6 guide has a repeatable test in `tests/e2e/m6-user-guide.spec.ts`: it exercises
all fourteen steps in separate synthetic projects at desktop/laptop widths. The
user delegated that execution under ADR-028. Passing automation is not a claim
that a person performed subjective usability testing.

Record the source revision/working-tree state and built image identity with the
verification results. A dirty tree must never be represented as a released commit.
Do not silently replace accepted calculator releases or historical estimates.

## Backup and recovery

Use [the recovery runbook](RECOVERY_RUNBOOK.md). A database dump, its matching
metadata and a successful clean restore comparison provide recovery evidence.
Baseline/Delta markdown and CSV files from the Estimates tab are reports, not backups.
Keep the database dump and source-bearing evidence outside version control and
limit access using the host's normal file permissions and storage protections.

A recovery drill always restores into a fresh target. Compare exact stored history,
baseline membership and model/lookup versions before pointing a
pilot runtime at it. Do not overwrite the source database or copy current pointers
manually. Keep a failed restore for diagnosis and choose a new target for a retry.

Each browser backup download leaves a `.dump`, matching `.dump.json` and `.tar.gz`
on the server in `reports/private/backups/`; downloading does not remove them.
Retention preserves all files; there is no automatic cleanup. Since 2026-11-01 (F-14)
the CPU-heavy part of a capture runs off the request thread: in testing, other requests
stayed below about 0.16 s during a 10-second capture (the test bound is 0.5 s). This is
an observation, not a guarantee for every database size or host load. A capture still
takes several seconds and runs on a single read-only snapshot, so save edits first; edits
saved during capture are not in that backup. If a save fails, preserve the proposal and
follow the displayed retry/conflict instructions.

Check capacity before a checkpoint and during routine operation (no deletion):

```bash
du -sh reports/private/backups
df -h reports/private/backups
```

For live cutover and recovery rollback, follow [Recover live](RECOVERY_RUNBOOK.md#recover-live-dell-runtime).

## Routine operating checks

The proposed bounded-use activities and measurement process are in
[INTERNAL_PILOT_PLAN.md](INTERNAL_PILOT_PLAN.md). The plan is not a launch approval.
Policy A is approved in [M7_BACKUP_POLICY.md](M7_BACKUP_POLICY.md); the user is the
responsible owner. Independent storage is explicitly deferred under ADR-032, with
local/downloaded artifacts as the interim arrangement. The requested browser
backup workflow passed fresh ADR-033 verification
and is active at the existing port-3000 application. Its subsequent delivery is
recorded in the Git handoff; activation
and delivery are not pilot-launch or final release approval. For another computer,
use the [Linux continuation guide](../archive/LINUX_CONTINUATION.md) and private data archive.

**Session start** (launch checklist L-13 for the first session):

1. Health: open `https://<site-host>/api/health` in the participants'
   browser on a trusted-LAN device (this also checks Caddy and its certificate), or on
   the Dell run `curl -sS -w ' HTTP %{http_code}\n' http://127.0.0.1:3000/api/health`
   (application and database only). **Expected:** HTTP 200 and
   `"database":{"configured":true,"status":"available"}`.
2. Project and mode: open the workspace, check the **project switcher** beside the wordmark shows the
   session's project and the mode control at the upper right shows **Viewing** (the avatar
   menu says **Name required to edit** until this browser has a saved **Your name**).
3. Checkpoint: the latest local checkpoint is checksum-verified and its snapshot
   (metadata `createdAt`, the backup-start time) is less than four hours old. Otherwise complete the
   [Attended Download backup checkpoint](M7_BACKUP_POLICY.md#attended-download-backup-checkpoint)
   before new work. The weekly/material-change restore drill must be current.

During active work, start a new checkpoint early enough that the verified snapshot is
never more than four hours old. **Session end:** save or discard open edits, switch to
**View**, then complete and verify a checkpoint (Policy A: after every session) and
record it in the checkpoint log. Stopping the application is not part of a session end. Independent-copy retrieval/restore was deferred for
interim use (ADR-032); D-081 requires a verified off-device copy and a passing restore
drill from it before pilot approval ([launch checklist L-5](pilot/launch-checklist.md#l-5--d-081-off-device-copy-and-restore-drill)).
Same-device storage does not establish recovery after loss of that device.
For a failed save, preserve the proposal and read the
message. A stale edit requires explicit reload or reviewed reapplication; it is
never a reason to overwrite the database directly.

For invalid baselines, correct the named working-state problems and run preflight
again. There is no V0 exception or waiver. Existing baselines remain immutable.
If a new build fails, stop that application and retain its logs. Use the previous
verified image only when its schema compatibility is established; otherwise run it
against a separate verified restore. Never reverse migrations with destructive SQL.

Policy A sets the attended cadence, retention and loss/recovery targets. The user
has appointed themselves responsible owner and deferred the off-device destination
and its retrieval/restore proof under ADR-032 for interim use; D-081 makes that proof
a condition of pilot approval. Alternate cover remains unassigned.
A local successful
drill does not establish an off-device backup policy. Pilot investment/value decisions
and final release acceptance remain with the accountable project owner.

## Platform and secrets limits

The Dell Linux host with Docker Engine and Compose is the only verified operating
path (D-079 / ADR-039). Other platforms require separate actual-host evidence.
Pilot launch and final release approval remain separate. Use environment/secret
management for real credentials. Example
passwords are local development defaults, never production credentials. Do not expose
the application to customers or a public interface without the separately required
authentication/authorization work.

## Enable super admin (owner)

Super admin stays disabled until the installer/operator sets a private install-time
password hash and recreates the runtime container. See
[the admin password and purge procedure](../11_OPERATIONS_BACKUP_AND_SECURITY.md#super-admin-password-install-time-adr-053)
for enablement, rotation, disablement and handover. This is a shared secret, not
authentication. Hide practice/demo projects before considering purge; pre-purge
backups remain retained. Recovery inspection containers explicitly blank both
`SCOPESIGMA_ADMIN_PASSWORD_HASH` and `PURGE_DATABASE_URL`.

Before running examples, replace angle-bracket placeholders with the installation values
kept in the private site record (available to the operator).

Site-specific values for the production installation are kept in the private site record (SITE_PRIVATE.md in the private repository)
