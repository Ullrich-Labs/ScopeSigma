# Served Dell cutover to v0.4.0

This is the one-time #255 operation, after the final gate, review, merge and owner
release acceptance. It is separate from a normal deploy. Stop edits, scheduled
deploys, builds and retention for the whole transition. Keep the old volumes and
images until owner acceptance; do not run local `scripts/deploy.sh` on the served host.
All paths below are private site values. Run in one Bash session on the served host.

**No normal start until the cutover completes.** From moving the served checkout to
v0.4.0 until step 5 reports `CUTOVER OK`, do not run `docker compose up`, a normal
deploy or any other start in the served checkout: the v0.4.0 Compose files would create
an empty `scopesigma_*` database volume under the old project.

**Interactive shell rules.** Do not run `set -e` or `set -euo pipefail` in the
interactive shell: a failing command would close it and lose `CHECKOUT`, `E`, `STATE`
and the loaded site values. Paste one block at a time and continue only when it ends
with status 0 and no error output (`echo $?` prints `0`). Blocks that must stop at the
first failure run in a `( set -e; … )` subshell, which only ends that subshell. The
deploy library's `load_site` and `enter_served_checkout` exit the calling shell on a
refusal, so step 2 checks them in a child shell before loading them into this one.
Each step records its non-secret values in `$SESSION`; see
[Session recovery](#session-recovery) to restore them in a new shell.

1. **Before moving the served checkout to v0.4.0, create
   `.scopesigma-served-checkout`.** Keep the old marker too. Set the existing served
   path from the private record; it is not renamed by this operation.

   ```bash
   set -o pipefail   # safe interactively; never set -e here
   CHECKOUT='<existing absolute served checkout path from the private site record>'
   SESSION="$HOME/scopesigma-evidence/cutover-session.txt"
   mkdir -m 700 -p "${SESSION%/*}"
   printf 'CHECKOUT=%s\n' "$CHECKOUT" > "$SESSION"
   touch "$CHECKOUT/.scopesigma-served-checkout"
   # v0.3.0 ignore rules do not list the new marker: exclude it locally so the
   # served checkout stays clean until it advances to v0.4.0.
   EXCLUDE=$(git -C "$CHECKOUT" rev-parse --path-format=absolute --git-path info/exclude)
   mkdir -p "${EXCLUDE%/*}"
   grep -qxF '/.scopesigma-served-checkout' "$EXCLUDE" 2>/dev/null ||
     printf '%s\n' '/.scopesigma-served-checkout' >> "$EXCLUDE"
   test -z "$(git -C "$CHECKOUT" status --porcelain)" && echo CLEAN
   ```

   The v0.4.0 guards accept both regular markers; local/destructive tooling also
   refuses dangling marker symlinks. The deploy library requires a regular,
   non-symlink marker. The exclude line is harmless after the checkout advances
   (v0.4.0 ignore rules list the marker too).
   Advance the clean served checkout by the recorded fast-forward procedure to the
   merged, gated v0.4.0 revision. Do not build or deploy from a task worktree.

2. **Copy the private site configuration and referenced files.** Switch every job
   to the new site file and lock before resuming any jobs. The USB mount, the USB
   backup directory (`SITE_USB_DIR`), hostname, served checkout and runtime URL stay
   site values and are copied unchanged: the existing directory on the medium keeps
   receiving deploy backups, so nothing needs creating. Rename `SITE_USB_DIR` later
   only as a separate site change that creates the new directory on the medium first
   (record it in the private site record, SITE_PRIVATE).
   The following copies the old file to `~/.config/scopesigma/deploy-site.env`, maps
   the ship lock, override path and F-14 approved-list path, and copies the override
   and F-14 list. Existing destinations refuse overwrite.

   ```bash
   OLD_SITE="$HOME/.config/scopedelta/deploy-site.env"
   export SCOPESIGMA_DEPLOY_SITE_FILE="$HOME/.config/scopesigma/deploy-site.env"
   python3 - "$OLD_SITE" "$SCOPESIGMA_DEPLOY_SITE_FILE" <<'PY'
   import pathlib,sys,shutil
   old,new=map(pathlib.Path,sys.argv[1:]); lines=old.read_text().splitlines(); values={}; out=[]
   mapped={'SITE_SHIP_LOCK','SITE_COMPOSE_OVERRIDE','SITE_F14_APPROVED_FILE'}
   for line in lines:
       if not line.strip() or line.lstrip().startswith('#'): out.append(line); continue
       k,v=line.split('=',1); v=v.strip("'"); values[k]=v
       if k in mapped: v=v.replace('scopedelta','scopesigma').replace('ScopeDelta','ScopeSigma')
       out.append(k+'='+v)
   for k in ('SITE_COMPOSE_OVERRIDE','SITE_F14_APPROVED_FILE'):
       src=pathlib.Path(values[k]); dst=pathlib.Path(values[k].replace('scopedelta','scopesigma').replace('ScopeDelta','ScopeSigma'))
       if src!=dst:
           dst.parent.mkdir(parents=True,exist_ok=True)
           with dst.open('xb') as f: f.write(src.read_bytes())
           dst.chmod(0o600)
   new.parent.mkdir(parents=True,exist_ok=True)
   with new.open('x') as f: f.write('\n'.join(out)+'\n')
   new.chmod(0o600)
   PY
   printf 'SCOPESIGMA_DEPLOY_SITE_FILE=%s\n' "$SCOPESIGMA_DEPLOY_SITE_FILE" >> "$SESSION"
   cd "$CHECKOUT"
   # Check in a child shell first: these functions exit their shell on refusal.
   bash -c 'source scripts/ops/deploy/lib.sh && load_site "$1" && enter_served_checkout &&
     test -f "$SITE_F14_APPROVED_FILE" && echo SITE-OK' _ "$SCOPESIGMA_DEPLOY_SITE_FILE"
   # Only after SITE-OK:
   source scripts/ops/deploy/lib.sh
   load_site "$SCOPESIGMA_DEPLOY_SITE_FILE"
   enter_served_checkout
   mkdir -p "$(dirname "$SITE_SHIP_LOCK")"
   ```

   A custom destination is supported: set `SCOPESIGMA_DEPLOY_SITE_FILE` to that
   absolute file before the copy. Review the copied F-14 list against the release's
   runtime-file comparison; preserve its owner approvals, never generate allowances
   from a failing comparison. If a mapped path is unchanged, reuse the existing file.

3. **Build the exact merged release.** Record the full SHA in `REV`; it must be the
   gated v0.4.0 revision already on clean served `main` and `origin/main`.

   ```bash
   REV=$(git rev-parse HEAD)
   S=${REV:0:7}
   E="$HOME/scopesigma-evidence/cutover-$S"
   mkdir -m 700 -p "$E"
   printf 'REV=%s\n' "$REV" >> "$SESSION"
   bash scripts/ops/deploy/build.sh --rev "$REV" --evidence "$E"
   ```

4. **Retag candidates, prepare the private override and record the source
   revision.** These exact tags are required by `scripts/ops/deploy/deploy.sh`
   (live-image checks and rollback tags). Keep the PostgreSQL image/digest unchanged.
   The override must retain the same mount destination and map every copied source
   volume key to its renamed key. The same locked block sets `SOURCE_REVISION`,
   `SOURCE_COMMITTED_AT` and `SOURCE_DIRTY=false` in the served `.env` exactly as a
   normal deploy does (`checks.py env-update` with `git show -s --format=%cI`), so
   the containers the cutover creates report `REV` in About and step 7's
   `about-before` check accepts it. The running v0.3.0 containers keep their own
   environment until the cutover stops them.

   ```bash
   (
     set -e
     flock -w 3600 9
     # Private copies (secrets; mode-700 evidence dir) for reverting this step.
     cp -p "$CHECKOUT/.env" "$E/env.before-override"; cp -p "$SITE_COMPOSE_OVERRIDE" "$E/override.before"
     docker image tag "scopesigma-site-pilot:candidate-$S" scopesigma-site-pilot:dell
     docker image tag "scopesigma-site-operations:candidate-$S" scopesigma-site-operations:dell
     docker image tag "scopesigma-site-main-migrate:candidate-$S" scopesigma-site-main-migrate:latest
     python3 - "$SITE_COMPOSE_OVERRIDE" "$CHECKOUT/.env" <<'PY'
   import pathlib,sys
   p,env=map(pathlib.Path,sys.argv[1:]); s=p.read_text()
   for role in ('pilot','operations','main-migrate'):
       s=s.replace('scopesigma-site-'+role+':','scopesigma-site-'+role+':')
   p.write_text(s)
   lines=env.read_text().splitlines(); out=[]; seen=False
   for line in lines:
       if line.startswith('COMPOSE_FILE='):
           line='COMPOSE_FILE=compose.yaml:compose.pilot.yaml:'+str(p); seen=True
       out.append(line)
   if not seen: out.append('COMPOSE_FILE=compose.yaml:compose.pilot.yaml:'+str(p))
   env.write_text('\n'.join(out)+'\n'); env.chmod(0o600)
   PY
     python3 -I scripts/ops/deploy/checks.py env-update "$REV" "$(git show -s --format=%cI "$REV")"
     grep -qxF "SOURCE_REVISION=$REV" .env
     echo STEP4-OK
   ) 9>"$SITE_SHIP_LOCK"
   ```

   If the cutover later rolls back, or the old stack is restored after it, restore
   `$E/env.before-override` and `$E/override.before` under the ship lock; that also
   restores the v0.3.0 `SOURCE_*` values. Restore these copies only when abandoning
   the cutover. To retry after an automatic rollback, re-run step 4 first (it takes
   fresh copies and is idempotent), then step 5; otherwise the retry starts the old
   images under the new project and rolls back again.

   Verify the copied override uses `scopesigma-site-pilot:dell`,
   `scopesigma-site-operations:dell` and
   `scopesigma-site-main-migrate:latest`, rather than old refs or candidate
   tags. It must not override `COMPOSE_PROJECT_NAME` or retain an old explicit
   container/volume/network name. Retain host-specific bind paths. Review privately;
   resolved Compose configuration can contain secrets.

5. **Cut over, dry-run first.** The script takes `SITE_SHIP_LOCK`, stops the old
   writers, then saves and verifies a dump of the quiescent database, copies volumes,
   renames only the copied cluster (passwords are sent as SCRAM verifiers, never as
   plain text), rewrites `.env`, starts the database and migrations, compares the
   retained data before any app container or app port exists, and only then starts
   and probes the app. `--state-dir` must be outside Git. Role passwords in `.env`
   must be printable ASCII, and `.env` lines must not contain CR or other control or
   line-separator characters (see INSTALL.md); otherwise preflight refuses before
   anything is stopped.
   Restore-era database names such as `scopedelta_restore_linux_<date>_<suffix>` are
   supported: the copy is renamed by prefix only (`scopesigma_restore_linux_<date>_<suffix>`),
   and `POSTGRES_DB` (from the environment file or the private Compose override) must name
   the running database; any other name refuses. Every `*DATABASE_URL` in the resolved target
   configuration must name the renamed database (or `postgres` on the `postgres` service) and
   must not contain the old database name. These checks run before the cutover lock, any state
   file, backup or stop, in dry run and real run alike. The install layout reads `POSTGRES_DB` only from
   `.env` and needs a bundle whose Compose file reads it; the v0.4.0 and v0.4.1 bundles support
   only the default database name.

   ```bash
   CUTOVER_STATE="$E/state"
   mkdir -m 700 "$CUTOVER_STATE"
   printf 'CUTOVER_STATE=%s\n' "$CUTOVER_STATE" >> "$SESSION"
   cutover_args=(--layout served --checkout "$CHECKOUT" --env-file "$CHECKOUT/.env"
     --old-project scopesigma-site-main --new-project scopesigma-site-main
     -f "$CHECKOUT/compose.yaml" -f "$CHECKOUT/compose.pilot.yaml" -f "$SITE_COMPOSE_OVERRIDE"
     --site-file "$SCOPESIGMA_DEPLOY_SITE_FILE" --state-dir "$CUTOVER_STATE")
   bash scripts/ops/cutover-scopesigma.sh "${cutover_args[@]}" --dry-run
   bash scripts/ops/cutover-scopesigma.sh "${cutover_args[@]}" > "$E/cutover.log" 2>&1
   STATE=$(cat "$CUTOVER_STATE/.cutover-v0.4.0.done")
   printf 'STATE=%s\n' "$STATE" >> "$SESSION"
   cmp "$STATE/data-before.json" "$STATE/data-after.json" && echo DATA-SAME
   ```

   `--site-file` is required for the served layout: the script refuses before any
   Docker access unless the file exists and names an absolute `SITE_SHIP_LOCK`.

6. **Probe and record.** Ordinary Compose must match the new container's config
   hash without a cutover overlay. Check the revision, label, project data and
   migration count, take a fresh v0.4.0 backup through the recorded backup procedure,
   then have the owner inspect the application and re-enter their local profile.

   ```bash
   bash scripts/ops/deploy/precheck.sh | tee "$E/precheck-after.txt"
   bash scripts/ops/deploy/probes.sh | tee "$E/probes-after.txt"
   curl -fsS -H "Host: $SITE_HOST" "$SITE_APP_URL/api/about" > "$E/about-after.json"
   curl -fsS -H "Host: $SITE_HOST" "$SITE_APP_URL/api/health" > "$E/health-after.json"
   # About must show the cutover revision; step 7's about-before relies on it.
   python3 -I scripts/ops/deploy/checks.py about-revision "$E/about-after.json" "$S" && echo ABOUT-OK
   ```

   If `about-revision` fails, stop: the served `.env` lacks step 4's `SOURCE_*`
   update. Do not attempt step 7 until About shows `S`.

7. **First subsequent normal deploy.** Do not redeploy v0.4.0 to itself: normal
   deploy refuses `--rev == --previous`. For the next gated, reviewed, merged change,
   set `PREVIOUS` to the cutover revision and `NEXT` to clean served HEAD. Build it
   and use the normal wrapper. This example is for a change with no migrations;
   a migration change follows the recorded crossable-migration procedure instead.
   Set `KEEP_PG` to the retained PostgreSQL rollback tag in the last host-upgrade
   record; cutover does not create or change that tag. This deploy tags the step 4
   `scopesigma-site-*` images as `dell-rollback-<cutover revision>`, and its
   retention keeps that set. Retention matches only `scopesigma-site-*`
   repositories, so it never removes old-prefix `scopesigma-site-*` images or
   rollback tags; step 8 covers them.

   ```bash
   PREVIOUS="$REV"
   NEXT=$(git rev-parse HEAD)
   KEEP_PG='<postgres rollback tag from the private deployment record>'
   NEXT_E="$HOME/scopesigma-evidence/deploy-${NEXT:0:7}"
   mkdir -m 700 -p "$NEXT_E"
   bash scripts/ops/deploy/build.sh --rev "$NEXT" --evidence "$NEXT_E"
   git diff --name-only "$PREVIOUS" "$NEXT" > "$NEXT_E/range-paths.txt"
   # Inspect the exact path list before proceeding. F-14 records the image comparison during deploy.
   deploy_args=(--rev "$NEXT" --previous "$PREVIOUS" --evidence "$NEXT_E" --migration none)
   bash scripts/ops/deploy/run.sh --keep-pg "$KEEP_PG" -- "${deploy_args[@]}" --dry-run
   bash scripts/ops/deploy/run.sh --keep-pg "$KEEP_PG" -- "${deploy_args[@]}"
   ```


8. **Later manual cleanup, only after owner acceptance.** Use the release guide's
   `remove-old-volumes` command with the same served options and exact confirmation.
   Keep both markers until that completes. Old-prefix `scopesigma-site-*`
   images and rollback tags (including the v0.3.0 `dell-rollback-*` set) are outside
   new retention matching and need separate inspection and manual removal; do not run
   a broad prune to find them. List and remove them only after `remove-old-volumes`
   has completed: until then they are the old stack's rollback, and its stopped
   containers still reference them, so `docker image rm` would refuse.

   ```bash
   docker image ls --format '{{.Repository}}:{{.Tag}} {{.ID}}' |
     awk '$1 ~ /^scopesigma-site-/ {print}' > "$E/old-image-tags.txt"
   # After owner accepts this exact listing, remove each approved ref explicitly:
   # docker image rm '<exact approved repository:tag from old-image-tags.txt>'
   ```

## Session recovery

If the shell closed, restore the recorded values without sourcing the file, then
reload the site (child-shell check first, as in step 2):

```bash
SESSION="$HOME/scopesigma-evidence/cutover-session.txt"
while IFS='=' read -r key value; do
  case "$key" in CHECKOUT|SCOPESIGMA_DEPLOY_SITE_FILE|REV|CUTOVER_STATE|STATE) printf -v "$key" '%s' "$value" ;; esac
done < "$SESSION"
export SCOPESIGMA_DEPLOY_SITE_FILE
S=${REV:0:7}; E="$HOME/scopesigma-evidence/cutover-$S"
cd "$CHECKOUT"
bash -c 'source scripts/ops/deploy/lib.sh && load_site "$1" && enter_served_checkout && echo SITE-OK' _ "$SCOPESIGMA_DEPLOY_SITE_FILE"
```

Paste the next block only if the previous one printed `SITE-OK`; `load_site` exits
the current shell when it refuses.

```bash
source scripts/ops/deploy/lib.sh; load_site "$SCOPESIGMA_DEPLOY_SITE_FILE"; enter_served_checkout
```

Values not yet recorded (for example `STATE` before step 5 completes) stay empty.

To resume a block that stopped partway, re-run only its remaining commands. Commands
that create something (for example `mkdir -m 700 "$CUTOVER_STATE"` in step 5, or a
file that step 2 opens for writing) fail when their target already exists; check
that the existing target is the one this run created, then skip that command.

## SIGKILL or host-loss recovery

INT/TERM/HUP trigger automatic rollback. SIGKILL or host loss cannot run traps.
Stop deploy jobs and edits, obtain the site ship lock, and identify the failed run
under `<state-dir>/.cutover-v0.4.0/<UTC timestamp>-<pid>`. The journal records
`old-project`, `new-project`, `old-running`, `old-postgres`, `old-volumes` and
`mapping`. Never select a different task's project. If the new application accepted
writes, restoring the old stack loses them and requires explicit owner approval.

For served layout, in the same prepared site session, set `STATE` to the failed
run's absolute path (the done marker may not exist). For install layout,
`CUTOVER_STATE` is the existing installation directory and `ENV_FILE` is its `.env`;
set `CHECKOUT` to that existing installation directory and
set `SITE_HOST` /
`SITE_APP_URL` to its configured Host/URL, and use the script's own lock in place
of the site ship lock: `SITE_SHIP_LOCK="$CUTOVER_STATE/.cutover-v0.4.0.lock"`.
The block runs under `set -e` in a subshell, so it stops at the first failing
command without closing the interactive shell.

```bash
ENV_FILE="$CHECKOUT/.env"
STATE='<absolute failed run directory under CUTOVER_STATE/.cutover-v0.4.0>'
(
  set -e
  flock -w 3600 9
  OLD=$(cat "$STATE/old-project")
  NEW=$(cat "$STATE/new-project")
  RUN=${STATE##*/}
  # NEW was proven empty before the run. Remove its containers plus direct helpers.
  for selector in "com.docker.compose.project=$NEW" "io.scopesigma.cutover.run=$RUN"; do
    while IFS= read -r id; do [ -z "$id" ] || docker rm -f "$id"; done < <(docker ps -aq --filter "label=$selector")
  done
  for kind in network volume; do
    while IFS= read -r id; do [ -z "$id" ] || docker "$kind" rm "$id"; done < <(docker "$kind" ls -q --filter "label=com.docker.compose.project=$NEW")
  done
  # The env switches atomically. A kill during the backup copy leaves the original
  # env intact; restore the backup only when the new project was actually installed.
  if grep -Fxq "COMPOSE_PROJECT_NAME=$NEW" "$ENV_FILE"; then cp -p "$ENV_FILE.pre-v0.4.0" "$ENV_FILE"; fi
  # This pre-cutover compose copy is created only after the entire previous/
  # snapshot completes. A partial previous/ directory must not delete original files.
  if [ -f "$CHECKOUT/compose.yaml.pre-v0.4.0" ]; then
    for file in compose.yaml manifest.json INSTALL.md LICENSE LICENSING.md THIRD_PARTY_NOTICES.md installation.json; do
      if [ -f "$STATE/previous/$file" ]; then cp -p "$STATE/previous/$file" "$CHECKOUT/$file"; else rm -f "$CHECKOUT/$file"; fi
    done
  fi
  PG=$(cat "$STATE/old-postgres")
  docker start "$PG"
  until docker exec "$PG" sh -c 'pg_isready -U "$POSTGRES_USER" -d "$POSTGRES_DB"'; do sleep 1; done
  while IFS= read -r id; do [ "$id" = "$PG" ] || docker start "$id"; done < "$STATE/old-running"
  curl -fsS -H "Host: $SITE_HOST" "$SITE_APP_URL/api/health"
) 9>"$SITE_SHIP_LOCK"
```

Expect old `service: "scopedelta"`, database `available`, and the original project
sequences/baselines. If any command fails, stop and preserve everything. Before
retry, confirm no new-project containers, networks or volumes remain. Archive the
failed run's evidence outside `.cutover-v0.4.0/`, then clear only that run and the
completion/pre-cutover blockers; keep the verified dump and old volumes:

```bash
RECOVERY_EVIDENCE="$CUTOVER_STATE/recovery-evidence"
mkdir -m 700 -p "$RECOVERY_EVIDENCE"
cp -a "$STATE" "$RECOVERY_EVIDENCE/recovered-${STATE##*/}"
rm -f "$ENV_FILE.pre-v0.4.0" "$CHECKOUT/compose.yaml.pre-v0.4.0" "$CUTOVER_STATE/.cutover-v0.4.0.done"
rm -rf -- "$STATE"
```

For install recovery, set `CHECKOUT` to the existing installation directory and
supply its configured Host/URL in `SITE_HOST` / `SITE_APP_URL`. Retry from the
verified extracted v0.4.0 bundle. For served recovery, retry step 5 from clean
v0.4.0 served Git with the site file and override prepared above. Never reconstruct
the old stack using Compose against the new checkout.
