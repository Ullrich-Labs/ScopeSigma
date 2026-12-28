#!/usr/bin/env bash
# Deploy run wrapper (D-080, #201): ship lock, gate checks, candidate identity, deploy.sh, completion checks, then on
# PASS the D-118 retention (dry run, then removal of exactly that listing). Retention keeps dell-rollback-<previous>.
# Usage: scripts/ops/deploy/run.sh --keep-pg <postgres:...-rollback-YYYYMMDD> [--no-prune-cache] -- <deploy.sh arguments>
set -euo pipefail
umask 077
DEPLOY_LIB_DIR=$(cd "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
# shellcheck source=scripts/ops/deploy/lib.sh
source "$DEPLOY_LIB_DIR/lib.sh"
USAGE='run.sh --keep-pg <postgres:...-rollback-YYYYMMDD> [--no-prune-cache] -- <deploy.sh arguments>'
KEEP_PG='' PRUNE=()
while (($#)); do
  case $1 in
    --keep-pg) [[ $# -ge 2 ]] || usage; KEEP_PG=$2; shift 2 ;;
    --no-prune-cache) PRUNE=(--no-prune-cache); shift ;;
    --) shift; break ;;
    *) die "unknown argument: $1" ;;
  esac
done
DEPLOY_ARGS=("$@") E='' REV='' PREV_FULL='' DRY=0 KEEP_OPS=()
while (($#)); do
  case $1 in
    --evidence) [[ $# -ge 2 ]] || usage; E=$2; shift 2 ;;
    --previous) [[ $# -ge 2 ]] || usage; PREV_FULL=$2; shift 2 ;;
    --migration) [[ $# -ge 2 ]] || usage; [[ $2 != crossable ]] || KEEP_OPS=(--keep-operations); shift 2 ;;
    --rev) [[ $# -ge 2 ]] || usage; REV=$2; shift 2 ;;
    --expect-migrations|--release-label|--f14-count-limit|--env-target) [[ $# -ge 2 ]] || usage; shift 2 ;;
    --dry-run) DRY=1; shift ;;
    *) shift ;;
  esac
done
[[ -n $KEEP_PG ]] || die '--keep-pg is required (the KEEP_PG tag of the latest deploy that changed postgres)'
[[ $E == /* && -d $E && $PREV_FULL =~ ^[0-9a-f]{40}$ ]] || die 'deploy arguments need --evidence <dir> and --previous <40-hex>'
[[ $REV =~ ^[0-9a-f]{40}$ ]] || die '--rev needs a full 40-hex revision'
load_site "$(site_file)"
if [[ $KEEP_PG == none && $SITE_KIND != disposable ]]; then die '--keep-pg none requires a disposable site'; fi
take_ship_lock 3600
require_owned_path directory "$E"
if [[ $SITE_KIND == disposable ]]; then
  enter_served_checkout
  disposable_compose_ready || die 'unsafe disposable Compose configuration'
  site_mode_guard postgres
fi
check_new_deploy_evidence
echo $$ > "$E/lock-holder.pid"; date -u +%FT%TZ > "$E/lock-started.txt"
gate_rc=0
timeout --kill-after=5s "${DEPLOY_GATE_CHECK_TIMEOUT}s" gh issue list --label gate-red --state open --json number -q '.[].number' 9>&- > "$E/gate-red.txt" || gate_rc=$?
case $gate_rc in
  0) ;;
  124|137) die "gh issue list timed out (limit $DEPLOY_GATE_CHECK_TIMEOUT s)" ;;
  *) die "gh issue list failed (exit $gate_rc)" ;;
esac
rc=0; bash "$DEPLOY_LIB_DIR/deploy.sh" --lock-held "${DEPLOY_ARGS[@]}" > "$E/deploy.out" 2>&1 || rc=$?
date -u +%FT%TZ > "$E/finished-utc.txt"
echo "deploy rc=$rc" > "$E/deploy-rc.txt"
if [[ $rc != 0 && ! -f $E/deploy-started.txt ]]; then
  cat "$E/deploy.out" >&2
  exit "$rc"
fi
if [[ $DRY == 1 ]]; then cat "$E/deploy.out"; exit "$rc"; fi
if [[ $SITE_KIND == disposable ]] && deploy_check env-quarantined 2>/dev/null; then
  cat "$E/deploy.out"
  exit "$rc"
fi
enter_served_checkout
disposable_compose_ready || die 'unsafe disposable Compose configuration after deploy'
bash "$DEPLOY_LIB_DIR/precheck.sh" > "$E/precheck-completion.txt" || true
probe_rc=0; bash "$DEPLOY_LIB_DIR/probes.sh" > "$E/probes-completion.txt" 2>&1 || probe_rc=$?
if [[ $rc == 0 && $probe_rc != 0 ]]; then
  # D-117: a failed post-deploy probe means roll back first; no retention, so the rollback tags stay.
  echo 'completion probes failed after a passed deploy: rolling back' >&2
  rc=1
  rollback_rc=0
  bash "$DEPLOY_LIB_DIR/rollback.sh" --previous "$PREV_FULL" --evidence "$E" --lock-held "${KEEP_OPS[@]}" > "$E/rollback-completion.out" 2>&1 \
    || rollback_rc=$?
  if [[ -f $E/result-rollback.txt ]]; then
    rollback_result=$(< "$E/result-rollback.txt")
    if [[ $rollback_result == 'ACCESS SHUT DOWN'* || $rollback_result == 'ACCESS SHUTDOWN INCOMPLETE'* ]]; then
      printf 'DEPLOY FAILED (completion probes); %s\n' "$rollback_result" > "$E/result.txt"
    else
      printf '%s\n' "$rollback_result"
    fi
  elif [[ $rollback_rc != 0 ]]; then
    echo 'rollback.sh failed or refused after the completion probe failure (see rollback-completion.out): stop and report' >&2
  fi
elif [[ $rc == 0 ]]; then
  KEEP=(--keep-rev "${PREV_FULL:0:7}" --keep-pg "$KEEP_PG" --lock-held "${PRUNE[@]}")
  date -u +%FT%TZ > "$E/retention-dry-at.txt"
  bash "$DEPLOY_LIB_DIR/retention.sh" "${KEEP[@]}" --dry-run > "$E/retention-dry.log" 2>&1 || rc=$?
  if [[ $rc == 0 ]]; then
    date -u +%FT%TZ > "$E/retention-run-at.txt"
    bash "$DEPLOY_LIB_DIR/retention.sh" "${KEEP[@]}" --remove > "$E/retention-run.log" 2>&1 || rc=$?
    [[ $rc == 0 ]] || echo 'retention failed after a passed deploy: the runtime stays; record it' >&2
  fi
fi
date -u +%FT%TZ > "$E/lock-finished.txt"
cat "$E/result.txt" 2>/dev/null || true
echo "RUN COMPLETE rc=$rc"
exit "$rc"
