#!/usr/bin/env bash
# Recorded Dell deploy (D-080, #201): switch the served runtime from the live revision to a built candidate.
#
# Usage (acquires the ship lock or verifies the descriptor from run.sh). Runs only from the served checkout's
# scripts/ops/deploy (refused otherwise, #219), so the recorded script revision is the one that ran:
#   scripts/ops/deploy/deploy.sh --rev <40-hex> --previous <40-hex> --evidence <dir>
#     [--migration none|crossable] [--expect-migrations <count>] [--release-label <label>]
#     [--f14-count-limit <n>] [--env-target <file>] [--config-only] [--lock-held] [--dry-run]
#
# Inputs prepared and audited by the deploy executor before the run (docs/11 "Recorded deploy scripts"):
#   <dir>/range-paths.txt      frozen `git diff --name-only <previous> <rev>` the executor inspected
#   <dir>/candidate-images.txt written by build.sh (candidate image IDs)
#   <dir>/hooks/pre-backup.d/*, <dir>/hooks/post-switch.d/*  optional release-specific executable checks, called
#                              as `<hook> <dir> <rev>`; a non-zero exit stops (before the switch) or rolls back.
# Site values (paths, host, USB medium, F-14 approvals) come from the private site file, never from Git:
#   ${SCOPESIGMA_DEPLOY_SITE_FILE:-~/.config/scopesigma/deploy-site.env} (template: site.example.env).
#
# --migration none (default): drizzle/ unchanged in the range; the migrations table must stay byte-identical.
# --migration crossable: the range adds migrations that image-only rollback can cross (owner/record decision);
#   --expect-migrations gives the applied count afterwards. A rollback then keeps the new operations image.
#   A migration image-only rollback cannot cross is not supported here: stop and follow the record procedure.
# --dry-run: runs every read-only preflight check (marker, Git, range, images, precheck, About, live image IDs),
#   changes nothing (no tag, no .env, no Compose run) and prints the planned live steps.
#
# Phase A (no ERR trap; nothing live changes except new rollback tags) then Phase B under the rollback trap.
set -eE -o pipefail
umask 077
DEPLOY_LIB_DIR=$(cd "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
# shellcheck source=scripts/ops/deploy/lib.sh
source "$DEPLOY_LIB_DIR/lib.sh"
USAGE='deploy.sh --rev <40-hex> --previous <40-hex> --evidence <dir> [--migration none|crossable] [--expect-migrations <count>] [--release-label <label>] [--f14-count-limit <n>] [--env-target <file>] [--config-only] [--lock-held] [--dry-run]'

REV='' PREV_FULL='' E='' MIGRATION=none EXPECT_MIGRATIONS='' RELEASE_LABEL='' F14_LIMIT='' DRY_RUN=0 CONFIG_ONLY=0 LOCK_HELD=0 ENV_TARGET=''
while (($#)); do
  case $1 in
    --rev) [[ $# -ge 2 ]] || usage; REV=$2; shift 2 ;;
    --previous) [[ $# -ge 2 ]] || usage; PREV_FULL=$2; shift 2 ;;
    --evidence) [[ $# -ge 2 ]] || usage; E=$2; shift 2 ;;
    --migration) [[ $# -ge 2 ]] || usage; MIGRATION=$2; shift 2 ;;
    --expect-migrations) [[ $# -ge 2 ]] || usage; EXPECT_MIGRATIONS=$2; shift 2 ;;
    --release-label) [[ $# -ge 2 ]] || usage; RELEASE_LABEL=$2; shift 2 ;;
    --f14-count-limit) [[ $# -ge 2 ]] || usage; F14_LIMIT=$2; shift 2 ;;
    --env-target) [[ $# -ge 2 && -n $2 ]] || usage; ENV_TARGET=$2; shift 2 ;;
    --config-only) CONFIG_ONLY=1; shift ;;
    --lock-held) LOCK_HELD=1; shift ;;
    --dry-run) DRY_RUN=1; shift ;;
    *) die "unknown argument: $1" ;;
  esac
done
[[ $REV =~ ^[0-9a-f]{40}$ ]] || die '--rev needs a full 40-hex revision'
[[ $PREV_FULL =~ ^[0-9a-f]{40}$ ]] || die '--previous needs a full 40-hex revision'
if [[ $CONFIG_ONLY == 1 ]]; then
  [[ $REV == "$PREV_FULL" && -n $ENV_TARGET && $MIGRATION == none ]] \
    || die '--config-only requires equal revisions, --env-target and --migration none'
else
  [[ $REV != "$PREV_FULL" ]] || die '--rev equals --previous (use --config-only for a sign-in change)'
fi
if [[ -n $ENV_TARGET && $ENV_TARGET != /* ]]; then ENV_TARGET=$PWD/$ENV_TARGET; fi
[[ $E == /* && -d $E ]] || die '--evidence needs an existing absolute directory'
[[ $MIGRATION == none || $MIGRATION == crossable ]] || die '--migration must be none or crossable'
if [[ $MIGRATION == crossable ]]; then [[ $EXPECT_MIGRATIONS =~ ^[0-9]+$ ]] || die '--migration crossable needs --expect-migrations <count>'; fi
if [[ $MIGRATION == none && -n $EXPECT_MIGRATIONS ]]; then die '--expect-migrations needs --migration crossable'; fi
S=${REV:0:7} P=${PREV_FULL:0:7}
load_site "$(site_file)"
take_ship_lock 3600 "$LOCK_HELD"
require_owned_path directory "$E"
F14_LIMIT=${F14_LIMIT:-$SITE_F14_COUNT_LIMIT}
enter_served_checkout
# #219: the record names the served checkout's script revision, so only those files may run (no other worktree or copy;
# an edited file in the served checkout fails the clean-checkout check below).
RUNNING_LIB_DIR=$(cd "$DEPLOY_LIB_DIR" && pwd -P)
SERVED_LIB_DIR=$(cd "$SITE_SERVED_CHECKOUT/scripts/ops/deploy" 2> /dev/null && pwd -P) \
  || SERVED_LIB_DIR="$SITE_SERVED_CHECKOUT/scripts/ops/deploy (missing)"
if [[ $RUNNING_LIB_DIR != "$SERVED_LIB_DIR" ]]; then
  die "DEPLOY REFUSED: running scripts in $RUNNING_LIB_DIR, not the served checkout's $SERVED_LIB_DIR"
fi
IMG=$DEPLOY_IMAGE_PREFIX

# Use the served repository's local configuration without inheriting operator Git configuration.
served_git() {
  env -i PATH="$PATH" HOME="$HOME" GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null \
    git -C "$SITE_SERVED_CHECKOUT" "$@"
}

# ---- Phase A: read-only preflight ----
log "deploy $REV (previous $PREV_FULL) evidence $E dry-run=$DRY_RUN"
check_new_deploy_evidence
served_git merge-base --is-ancestor "$REV" HEAD || die "target $S is not an ancestor of the served HEAD"
served_git diff --quiet "$REV" HEAD -- "${SERVED_RUNTIME_PATHS[@]}" || die 'served checkout differs from the target in runtime paths'
# Keep the documented site-local info/exclude and isolate this check from operator defaults.
(
  status_home=$(mktemp -d) || exit 1
  trap 'rmdir -- "$status_home"' EXIT
  env -i PATH="$PATH" HOME="$status_home" XDG_CONFIG_HOME="$status_home" \
    GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null GIT_ATTR_NOSYSTEM=1 \
    git -C "$SITE_SERVED_CHECKOUT" -c core.excludesFile=/dev/null -c status.showUntrackedFiles=all \
    status --porcelain=v1 --untracked-files=all --ignore-submodules=none
) > "$E/served-status.txt" || die 'could not verify served checkout cleanliness'
[[ ! -s $E/served-status.txt ]] || die 'served checkout is not clean'
if [[ $SITE_KIND != disposable ]]; then
  full_pass_rc=0
  status_repo=$(
    exec 9>&- 2> "$E/full-pass.txt"
    # Pin the status lookup to the served repository and scrub only its Git environment.
    for name in "${!GIT_@}"; do unset "$name"; done
    export GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null
    cd -- "$SITE_SERVED_CHECKOUT" || exit 1
    GH_HOST=github.com GH_REPO= timeout --kill-after=5s "${DEPLOY_GATE_CHECK_TIMEOUT}s" \
      "$SITE_SERVED_CHECKOUT/scripts/dev/wave/wave" full-pass "$REV"
  ) || full_pass_rc=$?
  if [[ $full_pass_rc == 3 && $DRY_RUN == 0 && $status_repo =~ ^[a-zA-Z0-9_.-]+/[a-zA-Z0-9_.-]+$ ]]; then
    issue_body="$E/gate-red-body.md"
    printf 'The served deploy was refused because the complete gate failed on `%s`.\n\nWhile this issue is open, deploy only its fix or a rollback (D-148).\n' "$REV" > "$issue_body"
    (
      source "$DEPLOY_LIB_DIR/../../lib/gate-issue.sh"
      GH_HOST=github.com GH_REPO="$status_repo" upsert_gate_issue gate-red \
        "Deploy window full gate red on ${REV:0:12}" "$issue_body" "$DEPLOY_GATE_CHECK_TIMEOUT"
    ) 9>&- > "$E/gate-red-report.txt" 2>&1 ||
      log 'could not report gate-red (see gate-red-report.txt)'
  fi
  if (( full_pass_rc != 0 )); then
    die "could not verify a complete full PASS for $REV (see full-pass.txt). Check the lookup and, if needed, run scripts/gate.sh --base $REV --full in an isolated worktree at $REV."
  fi
fi
if [[ $LOCK_HELD == 1 ]]; then
  # Check after the revision status so a confirmed failure can update the open issue.
  [[ ! -s $E/gate-red.txt ]] || die 'a gate-red issue is open: deploy only its fix or a rollback'
  date -u +%FT%TZ > "$E/deploy-started.txt"
fi

# Validate dotenv syntax before Compose can report a private line in a parse error.
deploy_check sign-in-env .env > "$E/sign-in-live.txt"
disposable_compose_ready || die 'unsafe disposable Compose configuration'
PGC=$(deploy_compose ps -q postgres)
[[ -n $PGC ]] || die 'postgres container not found (docker compose ps -q postgres is empty)'
site_mode_guard postgres "$PGC"
read_sign_in_guard || die 'could not reconcile live sign-in mode or latch'
if [[ $LATCHED == 1 && $SIGN_IN_STATE == unprotected ]]; then
  die 'sign-in latch is active but the private state file is missing; restore it before deploying'
fi
served_git rev-parse HEAD > "$E/served-head.txt"
echo "$REV" > "$E/target-revision.txt"   # rollback.sh checks the live runtime against it
served_git log -1 --format=%H -- scripts/ops/deploy > "$E/script-revision.txt"   # the deployment record names this revision
TARGET_MODE=$LIVE_MODE ENV_INPUT=$E/env-before ENV_RULE=source
deploy_check snapshot .env "$E/env-before"
if [[ -n $ENV_TARGET ]]; then
  deploy_check snapshot "$ENV_TARGET" "$E/env-target" true
  ENV_INPUT=$E/env-target
  TARGET_MODE=$(read_env_mode "$ENV_INPUT")
  case $LIVE_MODE:$TARGET_MODE in
    unprotected-local:entra) ENV_RULE=cutover ;;
    entra:entra) ENV_RULE=rotation ;;
    entra:unprotected-local) die 'entra to unprotected-local is refused: the sign-in guard is latched' ;;
    *) die '--env-target requires an approved sign-in change' ;;
  esac
  REQUIRE_SIGN_IN_CHANGE=true
  # Same-revision recovery may reuse the installed Entra settings. The stopped
  # runtime must still match its shutdown record in the preflight below.
  if [[ $ENV_RULE == rotation && $CONFIG_ONLY == 1 && $SIGN_IN_STATE == shut-down && -z $PILOT_CID ]] \
      && cmp -s -- "$E/env-before" "$ENV_INPUT"; then
    deploy_check state-matches-env "$SITE_SIGN_IN_STATE_FILE" stoppedRuntime "$ENV_INPUT"
    ENV_RULE=source
    REQUIRE_SIGN_IN_CHANGE=false
  fi
  deploy_check env-diff "$E/env-before" "$ENV_INPUT" "$ENV_RULE" "$REQUIRE_SIGN_IN_CHANGE" > "$E/env-target-keys.txt"
fi
TRANSITION="$LIVE_MODE->$TARGET_MODE"
if [[ $LATCHED == 1 && $TARGET_MODE != entra ]]; then die 'the sign-in guard requires an entra target'; fi
if [[ $SIGN_IN_STATE == cutover-started ]]; then die 'cutover did not finish; reconcile access through rollback.sh before deploying'; fi
log "sign-in mode $TRANSITION"
deploy_check sign-in-env "$ENV_INPUT" > "$E/sign-in-target.txt"

if [[ $CONFIG_ONLY == 0 ]]; then
  [[ -f $E/range-paths.txt ]] || die "missing $E/range-paths.txt (the inspected range path list)"
  served_git diff --name-only "$PREV_FULL" "$REV" > "$E/range-paths-run.txt"
  cmp "$E/range-paths.txt" "$E/range-paths-run.txt" || die 'range paths differ from the inspected list'
  status_of DRIZZLE_RC served_git diff --quiet "$PREV_FULL" "$REV" -- drizzle
  if [[ $MIGRATION == none && $DRIZZLE_RC != 0 ]]; then die 'drizzle/ changed in the range but --migration none'; fi
  if [[ $MIGRATION == crossable && $DRIZZLE_RC == 0 ]]; then die '--migration crossable but drizzle/ is unchanged'; fi
  [[ -f $E/candidate-images.txt ]] || die "missing $E/candidate-images.txt (build.sh output)"
  for img in pilot operations main-migrate; do
    repo=$(runtime_repository "$img")
    docker image inspect --format "$img {{.Id}} {{.Size}}" "$repo:candidate-$S" > "$E/candidate-check.txt"
    grep -qxF -f "$E/candidate-check.txt" "$E/candidate-images.txt" || die "$img:candidate-$S differs from candidate-images.txt"
  done
fi

bash "$DEPLOY_LIB_DIR/precheck.sh" > "$E/precheck-before.txt" || die 'D-116 precheck failed (see precheck-before.txt)'
read_db <<< "$MIGRATIONS_SQL" > "$E/migrations-before.txt"
deploy_check migrations "$E/migrations-before.txt" > "$E/migrations-applied-before.txt"
MIG_BEFORE=$(< "$E/migrations-applied-before.txt")
if [[ $MIGRATION == none ]]; then EXPECT_MIGRATIONS=$MIG_BEFORE; fi
(( EXPECT_MIGRATIONS >= MIG_BEFORE )) || die "--expect-migrations $EXPECT_MIGRATIONS is below the applied $MIG_BEFORE"
read_db <<< "$MIGRATION_LEDGER_SQL" > "$E/migrations-ledger-before.txt"
if [[ $MIGRATION == crossable ]]; then
  deploy_check migration-plan "$E/migrations-ledger-before.txt" "$MIG_BEFORE" "$EXPECT_MIGRATIONS" "$E/migrations-expected-ledger.txt"
fi
read_db <<< "$PROJECTS_SQL" > "$E/projects-before.txt"
read_db <<< "$COUNTERS_SQL" > "$E/counters-before.txt"
PILOT_RB=$(image_id "$IMG-pilot:dell"); OPS_RB=$(image_id "$IMG-operations:dell"); MIGRATE_RB=$(image_id "$DEPLOY_MIGRATE_REPO:latest")
[[ $(deploy_check env-value .env SOURCE_REVISION) == "$PREV_FULL" ]] || die '.env SOURCE_REVISION differs from --previous'
if [[ -n $PILOT_CID ]]; then
  [[ $SIGN_IN_STATE != shut-down ]] || die 'shut-down state requires a stopped pilot; reconcile before deploying'
  check_pilot_identity "$PREV_FULL" "$PILOT_RB" "$LIVE_MODE" || die 'running pilot image, revision or mode differs from the recorded previous runtime'
  if [[ $SIGN_IN_STATE == enforcing ]]; then
    enforcing_runtime_matches || die 'live runtime differs from the last verified enforcing rollback target'
  fi
  pilot_env SCOPESIGMA_TRUSTED_PROXIES > "$E/trusted-proxies-before.txt"
else
  [[ $SIGN_IN_STATE == shut-down && $TARGET_MODE == entra ]] || die 'no running pilot container; only shut-down state permits an enforcing forward deploy'
  [[ $PREV_FULL == "$STOPPED_REV" && $PILOT_RB == "$STOPPED_PILOT" && $OPS_RB == "$STOPPED_OPS" && $MIGRATE_RB == "$STOPPED_MIGRATE" ]] \
    || die 'stopped runtime differs from the shutdown record'
  deploy_check env-value .env SCOPESIGMA_TRUSTED_PROXIES > "$E/trusted-proxies-before.txt"
fi
TP_BEFORE=$(< "$E/trusted-proxies-before.txt")
if [[ -n $SITE_TRUSTED_PROXIES_RE && ! $TP_BEFORE =~ $SITE_TRUSTED_PROXIES_RE ]]; then die 'SCOPESIGMA_TRUSTED_PROXIES does not match the site pattern'; fi
printf 'pilot %s\noperations %s\nmain-migrate %s\n' "$PILOT_RB" "$OPS_RB" "$MIGRATE_RB" > "$E/live-images-before.txt"
if [[ -n $SITE_POSTGRES_IMAGE_ID ]]; then
  [[ $(docker inspect -f '{{.Image}}' "$PGC") == "$SITE_POSTGRES_IMAGE_ID" ]] || die 'postgres image differs from SITE_POSTGRES_IMAGE_ID'
fi

served_git show "$PREV_FULL:src/shared/about-format.ts" > "$E/release-source-before.txt"
served_git show "$REV:src/shared/about-format.ts" > "$E/release-source-target.txt"
LABEL_BEFORE=$(deploy_check release-label "$E/release-source-before.txt")
LABEL_TARGET=$(deploy_check release-label "$E/release-source-target.txt")
RELEASE_LABEL=${RELEASE_LABEL:-$LABEL_BEFORE}
[[ $LABEL_TARGET == "$RELEASE_LABEL" ]] || die 'target release label differs from the expected release label'
printf '%s\n' "$LABEL_TARGET" > "$E/release-label.txt"
if [[ $LIVE_MODE == unprotected-local && -n $PILOT_CID ]]; then
  app_get /api/about > "$E/about-before.json"
  deploy_check about-before "$E" "$PREV_FULL" "$MIG_BEFORE" "$LABEL_BEFORE"
  app_get /api/projects > "$E/projects-before.json"
fi

RB_IDS=("$PILOT_RB" "$OPS_RB" "$MIGRATE_RB")
SERVICES=(pilot operations main-migrate)
RB_MISSING=()
for i in "${!SERVICES[@]}"; do
  img=${SERVICES[i]}
  repo=$(runtime_repository "$img")
  if docker image inspect "$repo:dell-rollback-$P" > /dev/null 2>&1; then
    assert_image_id "$repo:dell-rollback-$P" "${RB_IDS[i]}"
  else
    RB_MISSING+=("$i")
  fi
done
if [[ $CONFIG_ONLY == 1 ]]; then
  {
    docker image inspect --format 'pilot {{.Id}} {{.Size}}' "$IMG-pilot:dell"
    docker image inspect --format 'operations {{.Id}} {{.Size}}' "$IMG-operations:dell"
    docker image inspect --format 'main-migrate {{.Id}} {{.Size}}' "$DEPLOY_MIGRATE_REPO:latest"
  } > "$E/candidate-images.txt"
fi
TARGET_PILOT=$(awk '$1 == "pilot" { print $2 }' "$E/candidate-images.txt")
TARGET_OPS=$(awk '$1 == "operations" { print $2 }' "$E/candidate-images.txt")
TARGET_MIGRATE=$(awk '$1 == "main-migrate" { print $2 }' "$E/candidate-images.txt")
COMMITTED_AT=$(served_git show -s --format=%cI "$REV")
printf '%s\n' "$COMMITTED_AT" > "$E/committed-at.txt"

if [[ $DRY_RUN == 1 ]]; then
  log "DRY RUN PASS: preflight checks passed; served runtime unchanged (config-only=$CONFIG_ONLY, sign-in $TRANSITION)"
  log "Plan: tag previous images, verify backup and USB copy, install approved .env settings, recreate pilot and run probes"
  if [[ $CONFIG_ONLY == 0 ]]; then log "Also run F-14, retag candidate-$S and migrate (expect $EXPECT_MIGRATIONS, currently $MIG_BEFORE)"; fi
  exit 0
fi

for i in "${RB_MISSING[@]}"; do
  docker image tag "${RB_IDS[i]}" "$(runtime_repository "${SERVICES[i]}"):dell-rollback-$P"
done
for i in "${!SERVICES[@]}"; do
  assert_image_id "$(runtime_repository "${SERVICES[i]}"):dell-rollback-$P" "${RB_IDS[i]}"
done
LC_ALL=C ls -1 reports/private/backups > "$E/backup-dir-before.txt"

# ---- Phase B: live changes under the rollback trap ----
SWITCHED=0 MIGRATED=0 KEEP_NEW_OPERATIONS=0 CUTOVER_STARTED=0
install_rollback_trap
if [[ $CONFIG_ONLY == 0 ]]; then
  deploy_check f14 "$E" "$IMG-pilot:dell" "$IMG-pilot:candidate-$S" "$PREV_FULL" "$REV" "$F14_LIMIT" "$SITE_F14_APPROVED_FILE" > "$E/f14-check.out"
  log "F-14 image comparison recorded in $E/f14-check.json"
fi
run_hooks() {
  local hook
  [[ -e $E/hooks || -L $E/hooks ]] || return 0
  require_owned_path directory "$E/hooks"
  [[ -e $E/hooks/$1 || -L $E/hooks/$1 ]] || return 0
  require_owned_path directory "$E/hooks/$1"
  for hook in "$E/hooks/$1"/*; do
    [[ -e $hook || -L $hook ]] || continue
    require_owned_path file "$hook"
    [[ -x $hook ]] || continue
    log "hook $1/${hook##*/}"
    "$hook" "$E" "$REV" 9>&- > "$E/hook-$1-${hook##*/}.out" 2>&1
  done
}
run_hooks pre-backup.d
assert_image_id "$IMG-operations:dell" "$OPS_RB"
bash "$DEPLOY_LIB_DIR/precheck.sh" > "$E/precheck-backup.txt"
deploy_compose --profile tools run --rm --no-deps --pull never operations node node_modules/tsx/dist/cli.mjs scripts/ops/db-backup.ts > "$E/backup.log" 2>&1
python3 -I "$DEPLOY_LIB_DIR/checks.py" backup-verify "$E"
DUMP=$(head -1 "$E/backup-dump.txt")
# The copy helper reserves its destination using the archive basename.
ARCHIVE=$(mktemp --suffix=.tar.gz "$E/ScopeSigma-predeploy-$S-XXXXXXXXXXXX")
tar --format=ustar -czf "$ARCHIVE" -C reports/private/backups -- "$DUMP" "$DUMP.json"
sha256sum "$ARCHIVE" > "$E/archive.sha256"
if ! usb_ready; then echo "USB COPY FAILED: $SITE_USB_MOUNT not mounted as $SITE_USB_LABEL $SITE_USB_FSTYPE" > "$E/usb-copy.log"; false; fi
COPY_ARGS=()
if [[ $SITE_KIND == disposable ]]; then COPY_ARGS=(--allow-same-device); fi
scripts/ops/restore-drill.sh copy "$ARCHIVE" "$SITE_USB_MOUNT/$SITE_USB_DIR" "${COPY_ARGS[@]}" > "$E/usb-copy.log" 2>&1
cmp -s .env "$E/env-before" || die '.env changed during deploy preparation'
deploy_check env-update "$ENV_INPUT" "$REV" "$COMMITTED_AT" "$E/env-after"
if [[ $ENV_RULE == rotation ]]; then
  # Rotation permits only sign-in keys in the proposed file. SOURCE_* are then set by deploy.
  deploy_check env-diff "$ENV_INPUT" "$E/env-after" source > "$E/env-source-keys.txt"
  deploy_check env-diff "$E/env-before" "$E/env-after" rotation-deployed > "$E/env-values-keys.txt"
else
  deploy_check env-diff "$E/env-before" "$E/env-after" "$ENV_RULE" > "$E/env-values-keys.txt"
fi
if [[ $TARGET_MODE == entra && $SIGN_IN_STATE == unprotected ]]; then
  LATCHED=1 CUTOVER_STARTED=1
  deploy_check state-write "$SITE_SIGN_IN_STATE_FILE" "$E" cutover-started "$REV" "$TARGET_PILOT" "$TARGET_OPS" "$TARGET_MIGRATE"
  SIGN_IN_STATE=cutover-started
fi
deploy_check snapshot "$E/env-after" .env true
disposable_compose_ready || die 'unsafe disposable Compose configuration after switching settings'
if [[ $CONFIG_ONLY == 0 ]]; then
  for svc in pilot operations; do docker image tag "$IMG-$svc:candidate-$S" "$IMG-$svc:dell"; done
  docker image tag "$DEPLOY_MIGRATE_REPO:candidate-$S" "$DEPLOY_MIGRATE_REPO:latest"
  bash "$DEPLOY_LIB_DIR/precheck.sh" > "$E/precheck-switch.txt"
  MIGRATED=1
  deploy_compose run --rm --no-deps --pull never migrate > "$E/migrate.log" 2>&1
  if [[ $MIGRATION == crossable ]]; then KEEP_NEW_OPERATIONS=1; fi
fi
read_db <<< "$MIGRATIONS_SQL" > "$E/migrations-after.pending"
deploy_check migrations "$E/migrations-after.pending" "$EXPECT_MIGRATIONS" > "$E/migrations-applied-after.txt"
if [[ $MIGRATION == crossable ]]; then
  verify_expected_migration_ledger || die 'applied migrations differ from the expected ledger'
else
  cmp -s "$E/migrations-before.txt" "$E/migrations-after.pending"
fi
deploy_check snapshot "$E/migrations-after.pending" "$E/migrations-after.txt"
bash "$DEPLOY_LIB_DIR/precheck.sh" > "$E/precheck-migrate.txt"
SWITCHED=1
deploy_compose up -d --no-deps --no-build --pull never --wait --wait-timeout "$DEPLOY_WAIT_TIMEOUT" pilot
date -u +%FT%TZ > "$E/recreate-at.txt"
check_pilot_identity "$REV" "$TARGET_PILOT" "$TARGET_MODE" || die 'new pilot image, revision or mode differs from the target'
[[ $(pilot_env SOURCE_DIRTY) == false ]] || die 'new pilot source is not clean'
check_readiness "$E/health.txt"
deploy_compose --profile pilot exec -T pilot printenv SCOPESIGMA_TRUSTED_PROXIES > "$E/trusted-proxies-after.txt"
cmp "$E/trusted-proxies-before.txt" "$E/trusted-proxies-after.txt"
LC_ALL=C ls -1 reports/private/backups > "$E/backup-dir-started.txt"
LC_ALL=C comm -23 "$E/backup-dir-before.txt" "$E/backup-dir-started.txt" > "$E/backup-dir-removed-at-start.txt"
[[ ! -s $E/backup-dir-removed-at-start.txt ]]
bash "$DEPLOY_LIB_DIR/probes.sh" > "$E/probes.txt" 2>&1
read_db <<< "$PROJECTS_SQL" > "$E/projects-after.txt"
cmp -s "$E/projects-before.txt" "$E/projects-after.txt"
if [[ $TARGET_MODE == entra ]]; then
  deploy_check entra-smoke "$E/smoke.json" "$E/projects-after.txt"
else
  app_get /api/about > "$E/about-after.json"
  deploy_check about-after "$E" "$REV" "$RELEASE_LABEL" "$EXPECT_MIGRATIONS"
  deploy_check smoke "$E"
  deploy_check calculators "$E"
  app_get /api/projects > "$E/projects-after.json"
  deploy_check projects-unchanged "$E"
fi
read_db <<< "$COUNTERS_SQL" > "$E/counters-after.txt"
cmp "$E/counters-before.txt" "$E/counters-after.txt"
run_hooks post-switch.d
read_db <<< "$COUNTERS_SQL" > "$E/counters-final.txt"
cmp "$E/counters-before.txt" "$E/counters-final.txt"
bash "$DEPLOY_LIB_DIR/precheck.sh" > "$E/precheck-after.txt"
[[ $(head -1 "$E/precheck-before.txt") == "$(head -1 "$E/precheck-after.txt")" ]]
deploy_compose --profile pilot exec -T pilot printenv SCOPESIGMA_TRUSTED_PROXIES > "$E/trusted-proxies-final.txt"
cmp "$E/trusted-proxies-before.txt" "$E/trusted-proxies-final.txt"
PILOT_CID=$(deploy_compose ps -q pilot)
status_of TP_LOG_RC deploy_check trusted-proxy-log "$PILOT_CID"
[[ $TP_LOG_RC == 1 ]] || die "pilot logs: Invalid SCOPESIGMA_TRUSTED_PROXIES found or logs unreadable (status $TP_LOG_RC)"
cmp -s .env "$E/env-after" || die '.env changed after the runtime switch'
for img in "$IMG-pilot:dell" "$IMG-operations:dell" "$DEPLOY_MIGRATE_REPO:latest"; do
  docker image inspect --format '{{.Id}} {{.Size}}' "$img"
done > "$E/images.txt"
if [[ $TARGET_MODE == entra ]]; then
  assert_image_id "$IMG-pilot:dell" "$TARGET_PILOT"
  assert_image_id "$IMG-operations:dell" "$TARGET_OPS"
  assert_image_id "$DEPLOY_MIGRATE_REPO:latest" "$TARGET_MIGRATE"
  deploy_check state-write "$SITE_SIGN_IN_STATE_FILE" "$E" enforcing "$REV" "$TARGET_PILOT" "$TARGET_OPS" "$TARGET_MIGRATE"
fi
deploy_check sign-in-record "$E" "$TRANSITION" "$SITE_SIGN_IN_STATE_FILE" "$TARGET_MODE"
if [[ $TARGET_MODE == entra ]]; then log 'Signed-out enforcement verified; signed-in probes remain manual.'; fi
echo "DEPLOY PASS $REV" > "$E/result.txt"
remove_rollback_trap
cat "$E/result.txt"
