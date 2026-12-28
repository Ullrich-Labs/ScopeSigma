#!/usr/bin/env bash
# Manual image-only rollback to the dell-rollback-<previous> tags (D-117: a failed probe after a deploy means roll back
# first). Use --recover after an interrupted deploy or an incomplete rollback of an unprotected-local site.
# Never touches the database. Refused after a migration image-only rollback cannot cross (docs/11 migration boundary).
#
# Checks the live image, recorded revision, migrations and environment snapshots before restoring.
# A latched manual rollback may restore the recorded enforcing predecessor of the live runtime.
# Holds the ship lock (--lock-held when the caller has it).
#
# Usage: scripts/ops/deploy/rollback.sh --previous <40-hex> --evidence <dir> [--keep-operations] [--lock-held] [--recover] [--dry-run]
#   --keep-operations  keep operations:dell (the deploy applied a crossable migration; backups need the new schema)
set -eE -o pipefail
umask 077
DEPLOY_LIB_DIR=$(cd "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
# shellcheck source=scripts/ops/deploy/lib.sh
source "$DEPLOY_LIB_DIR/lib.sh"
USAGE='rollback.sh --previous <40-hex> --evidence <dir> [--keep-operations] [--lock-held] [--recover] [--dry-run]'
PREV_FULL='' E='' KEEP_NEW_OPERATIONS=0 DRY_RUN=0 LOCK_HELD=0 RECOVER=0
while (($#)); do
  case $1 in
    --previous) [[ $# -ge 2 ]] || usage; PREV_FULL=$2; shift 2 ;;
    --evidence) [[ $# -ge 2 ]] || usage; E=$2; shift 2 ;;
    --keep-operations) KEEP_NEW_OPERATIONS=1; shift ;;
    --lock-held) LOCK_HELD=1; shift ;;
    --recover) RECOVER=1; shift ;;
    --dry-run) DRY_RUN=1; shift ;;
    *) die "unknown argument: $1" ;;
  esac
done
[[ $PREV_FULL =~ ^[0-9a-f]{40}$ ]] || die '--previous needs a full 40-hex revision'
[[ $E == /* && -d $E ]] || die '--evidence needs an existing absolute directory'
P=${PREV_FULL:0:7}
load_site "$(site_file)"
take_ship_lock 3600 "$LOCK_HELD"
require_owned_path directory "$E"
enter_served_checkout allow-quarantine
rollback_refused() {
  printf 'STOP: %s\n' "$1" >&2
  if [[ ${LATCHED:-0} == 1 && ${SIGN_IN_STATE:-} != shut-down && $DRY_RUN == 0 ]]; then
    shutdown_access || true
    echo "$ROLLBACK_OUTCOME" | tee "$E/result-rollback.txt" >&2
  fi
  exit 1
}

if deploy_check env-quarantined 2>/dev/null; then
  [[ $RECOVER == 0 ]] || die '--recover requires an unprotected-local deployment; follow the sign-in recovery procedure'
  [[ $DRY_RUN == 0 ]] || die 'dry run refused while the deployment environment is quarantined'
  if ! restore_cutover_for_shutdown; then
    deploy_check env-quarantine "$E" || true
    die 'ACCESS SHUTDOWN INCOMPLETE: restore approved cutover evidence and retry with ingress closed'
  fi
else
  disposable_compose_ready || die 'unsafe disposable Compose configuration'
fi
site_mode_guard postgres
guard_rc=0
status_of guard_rc read_sign_in_guard
if [[ $RECOVER == 1 ]]; then
  [[ $guard_rc == 0 && $LATCHED == 0 && $LIVE_MODE == unprotected-local ]] \
    || die '--recover requires a verified unprotected-local deployment; follow the sign-in recovery procedure if latched'
elif [[ $guard_rc != 0 ]]; then
  rollback_refused 'could not reconcile live sign-in mode or latch'
fi
[[ $SIGN_IN_STATE != shut-down ]] || die 'access is shut-down; deploy forward only'
if [[ $SIGN_IN_STATE == cutover-started ]]; then rollback_refused 'interrupted cutover requires access shutdown'; fi
ROLLBACK_TARGET=previousEnforcing
for f in env-before target-revision.txt migrations-before.txt; do
  [[ -f $E/$f && ! -L $E/$f ]] || rollback_refused "missing or invalid $E/$f (not a deploy.sh evidence directory)"
done
IMAGES=(pilot main-migrate)
if [[ $KEEP_NEW_OPERATIONS == 0 ]]; then IMAGES+=(operations); fi
for img in "${IMAGES[@]}"; do
  docker image inspect "$(runtime_repository "$img"):dell-rollback-$P" > /dev/null 2>&1 || rollback_refused "missing $img:dell-rollback-$P"
done

TARGET_REV=$(< "$E/target-revision.txt")
[[ ! -L $E/candidate-images.txt ]] || rollback_refused 'target image evidence is a symlink'
TARGET_PILOT=$(awk '$1 == "pilot" { print $2 }' "$E/candidate-images.txt") || rollback_refused 'target image evidence is unreadable'
[[ $TARGET_REV =~ ^[0-9a-f]{40}$ && -n $TARGET_PILOT ]] || rollback_refused 'target image or revision evidence is invalid'
if [[ $RECOVER == 1 ]]; then
  [[ -f $E/live-images-before.txt && ! -L $E/live-images-before.txt ]] || die 'missing previous image evidence'
  RECOVERY_PREVIOUS=$(deploy_check env-value "$E/env-before" SOURCE_REVISION)
  RECOVERY_LIVE=$(deploy_check env-value .env SOURCE_REVISION)
  [[ $RECOVERY_PREVIOUS == "$PREV_FULL" && $TARGET_REV != "$PREV_FULL" ]] || die 'previous revision differs from recovery evidence'
  [[ $RECOVERY_LIVE == "$TARGET_REV" || $RECOVERY_LIVE == "$PREV_FULL" ]] || die 'live .env revision differs from recovery evidence'
  for img in "${IMAGES[@]}"; do
    recorded=$(awk -v service="$img" '$1 == service { print $2 }' "$E/live-images-before.txt")
    assert_image_id "$(runtime_repository "$img"):dell-rollback-$P" "$recorded"
  done
  if [[ $KEEP_NEW_OPERATIONS == 1 ]]; then
    recorded=$(awk '$1 == "operations" { print $2 }' "$E/candidate-images.txt")
    assert_image_id "$DEPLOY_IMAGE_PREFIX-operations:dell" "$recorded"
  fi
  previous_pilot=$(image_id "$DEPLOY_IMAGE_PREFIX-pilot:dell-rollback-$P")
  if [[ -n $PILOT_CID ]]; then
    if ! check_pilot_identity "$TARGET_REV" "$TARGET_PILOT" "$LIVE_MODE" &&
        ! check_pilot_identity "$PREV_FULL" "$previous_pilot" "$LIVE_MODE"; then
      die 'the running pilot matches neither revision in this recovery evidence'
    fi
  fi
  ABOUT_RC=0
  ABOUT_STATUS=$(app_get /api/about -o "$E/rollback-about-before.json" -w '%{http_code}') || ABOUT_RC=$?
  case "$ABOUT_RC:$ABOUT_STATUS" in
    0:200)
      if ! deploy_check about-revision "$E/rollback-about-before.json" "$TARGET_REV" 2>/dev/null &&
          ! deploy_check about-revision "$E/rollback-about-before.json" "$PREV_FULL" 2>/dev/null; then
        die 'About revision matches neither revision in this recovery evidence'
      fi ;;
    7:000|28:000) log 'About unreachable; continuing with recorded images, migrations and .env checks' ;;
    *:[1-5][0-9][0-9]) die "About responded with HTTP $ABOUT_STATUS (curl exit $ABOUT_RC)" ;;
    *) die "About request failed without a recognized transport failure (curl exit $ABOUT_RC)" ;;
  esac
else
  check_pilot_identity "$TARGET_REV" "$TARGET_PILOT" "$LIVE_MODE" || rollback_refused "the live runtime is not this evidence directory's target"
  if [[ $LIVE_MODE == unprotected-local ]]; then
    app_get /api/about > "$E/rollback-about-before.json" || rollback_refused 'About unreadable'
    deploy_check about-revision "$E/rollback-about-before.json" "${TARGET_REV:0:7}" || rollback_refused 'About revision differs from the recorded target'
  fi
fi
if [[ $RECOVER == 0 && ( -e $E/env-after || -L $E/env-after ) ]]; then
  [[ -f $E/env-after && ! -L $E/env-after ]] && cmp -s .env "$E/env-after" || rollback_refused '.env differs from env-after; reconcile settings'
else
  deploy_check env-changed-keys "$E/env-before" .env > "$E/rollback-env-keys.txt" || rollback_refused '.env key set changed since the deploy'
  read -ra CHANGED_KEYS < "$E/rollback-env-keys.txt" || true
  for key in "${CHANGED_KEYS[@]}"; do [[ $key == SOURCE_* ]] || rollback_refused ".env $key changed since the deploy: reconcile by hand"; done
fi
if [[ $LATCHED == 1 ]]; then
  if [[ $DRY_RUN == 1 ]]; then
    can_roll_back_enforcing || die 'no enforcing rollback target; a live rollback would shut down access'
  fi
else
  verify_rollback_migrations || rollback_refused 'live migrations differ from recorded migrations: image-only rollback is not valid (docs/11 migration boundary)'
fi
if [[ $DRY_RUN == 1 ]]; then
  echo "DRY RUN PASS: would restore .env from $E/env-before, retag dell-rollback-$P (operations kept: $KEEP_NEW_OPERATIONS), precheck, up pilot, probes"
  exit 0
fi
SWITCHED=1 MIGRATED=0
if rollback_images_and_env; then
  echo "${ROLLBACK_OUTCOME:-ROLLBACK PASS to $P (manual)}" | tee "$E/result-rollback.txt"
else
  echo "${ROLLBACK_OUTCOME:-ROLLBACK INCOMPLETE to $P (see $E/rollback.log); stop and report}" | tee "$E/result-rollback.txt" >&2
  exit 1
fi
