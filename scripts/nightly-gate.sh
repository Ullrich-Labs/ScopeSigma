#!/usr/bin/env bash
# Nightly full gate and full axe audit on main (D-148 / ADR-082). Started by the host scheduler, see
# docs/11_OPERATIONS_BACKUP_AND_SECURITY.md "Nightly full gate". Runs the full gate on
# origin/main in its own detached worktree and isolated Compose project, skips a head
# that already passed both checks, never overlaps itself and destroys its environment afterwards.
# Relabel, report and Pareto are diagnostic phases. Persistent gate resource errors get their own issue label.
# --dry-run prints every mutating step instead of running it (NIGHTLY_SIMULATE=pass|fail
# picks the simulated gate result).
set -euo pipefail

fail() {
  printf 'Error: %s\n' "$*" >&2
  exit 1
}

dry_run=false
case "${1:-}" in
  '') ;;
  --dry-run) dry_run=true ;;
  *) printf 'Usage: %s [--dry-run]\n' "$0" >&2; exit 2 ;;
esac

root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)
source "$root/scripts/lib/gate-issue.sh"
state=$(realpath -m -- "${NIGHTLY_STATE_DIR:-${HOME}/tmp/scopesigma-nightly}")
worktree="$state/scopesigma-nightly"
pending="$state/cleanup-pending"
gate_lock=${NIGHTLY_GATE_LOCK:-${HOME}/tmp/scopesigma-gate.lock} # host-wide: one gate per device
# Leave room below GitHub's 65,536-character issue and comment limit, even with a large log line.
readonly issue_body_max_bytes=48000
[[ "$state" != "$root" && "$state" != "$root"/* ]] || fail "NIGHTLY_STATE_DIR must be outside the checkout ($root)."
# A manual GATE_EVIDENCE override must stay inside the nightly worktree; refuse it
# before the gate runs instead of letting the gate write evidence elsewhere first.
if [[ -n "${GATE_EVIDENCE:-}" ]]; then
  # No `..` segments at all: the gate creates the path as given, so a traversal that
  # canonicalizes back inside could still create directories outside first.
  [[ "/$GATE_EVIDENCE/" != *"/../"* ]] || fail "GATE_EVIDENCE must not contain '..' segments."
  evidence_override=$GATE_EVIDENCE
  [[ "$evidence_override" == /* ]] || evidence_override="$worktree/$evidence_override"
  evidence_override=$(realpath -m -- "$evidence_override")
  [[ "$evidence_override" == "$worktree"/* ]] || fail "GATE_EVIDENCE must be inside the nightly worktree ($worktree)."
  export GATE_EVIDENCE=$evidence_override  # the gate receives exactly the checked path
fi

mkdir -p -- "$state/runs"
exec 9>> "$state/nightly.lock"
flock -n 9 || { printf 'Skip: another nightly gate holds %s\n' "$state/nightly.lock"; exit 0; }

unset COMPOSE_PROJECT_NAME COMPOSE_FILE COMPOSE_PROFILES SCOPESIGMA_PORT SCOPESIGMA_UID SCOPESIGMA_GID \
  SCOPESIGMA_OPERATIONS_IMAGE SCOPESIGMA_ISOLATED_OWNER_TOKEN DOCKER_HOST DOCKER_CONTEXT DOCKER_CONFIG
run_dir=$(mktemp -d -- "$state/runs/$(date -u +%Y%m%dT%H%M%SZ)-XXXXXXXX")
run_weekday=$(date -u +%u) || run_weekday=''
head='' failing='' failed=()
last_green='' copied_evidence=''
report_tool="$root/scripts/dev/nightly-report.mjs"

# run_phase [--always] <name> <command...>: output is appended to <run_dir>/<name>.log; a
# non-zero exit is recorded in `failed` and returned, never fatal on its own. A dry run
# prints the command instead, except for read-only --always phases.
run_phase() {
  local always=false status=0
  if [[ "$1" == --always ]]; then always=true; shift; fi
  local name=$1; shift
  if $dry_run && ! $always; then
    if [[ "$1" == in_worktree ]]; then shift; printf 'DRY-RUN: (in %s) %s\n' "$worktree" "$*"; else printf 'DRY-RUN: %s\n' "$*"; fi
    return 0
  fi
  "$@" >> "$run_dir/$name.log" 2>&1 || status=$?
  if (( status != 0 )) && [[ "$name" != relabel && "$name" != report && "$name" != pareto ]]; then failed+=("$name"); fi
  return "$status"
}
in_worktree() { (cd -- "$worktree" && "$@"); }

copy_gate_evidence() {
  local source=$1 archive=${2:-$run_dir/evidence}
  [[ "$source" == /* ]] || source="$worktree/$source"
  source=$(realpath -e -- "$source") || return 1
  if [[ "$source" != "$worktree"/* ]]; then
    printf 'Refusing to copy gate evidence outside the nightly worktree: %s\n' "$source" >&2
    return 1
  fi
  mkdir -- "$archive" || {
    printf 'Cannot create a fresh gate evidence archive: %s\n' "$run_dir/evidence" >&2
    return 1
  }
  cp -R -- "$source/." "$archive/"
}

initialized() { [[ -f "$worktree/.env" && ! -L "$worktree/.env" ]] && grep -Fxq -- '# scopesigma-isolated-dev-env' "$worktree/.env"; }
remove_worktree() { git -C "$root" worktree remove --force "$worktree" || { rm -rf -- "$worktree" && git -C "$root" worktree prune; }; }

# Destroy the isolated environment; only after a clean destroy is the worktree (and its
# .env) removed. A failed destroy keeps both and leaves cleanup pending for the next run.
# A worktree without an initialized environment (failed init, crash during add) has
# nothing to destroy and is removed directly, so it cannot block later nights.
cleanup_environment() {
  [[ -d "$worktree" ]] || $dry_run || { rm -f -- "$pending"; return 0; }
  if ! $dry_run && ! initialized; then
    if [[ -L "$worktree" || "$(realpath -m -- "$worktree")" != "$state/scopesigma-nightly" ]]; then
      printf 'Refusing to remove %s: not the nightly worktree under %s.\n' "$worktree" "$state" >> "$run_dir/cleanup.log"
      failed+=(cleanup); return 1
    fi
    run_phase cleanup remove_worktree || return 1
    rm -f -- "$pending"; return 0
  fi
  $dry_run || : > "$pending"
  if run_phase cleanup in_worktree scripts/isolated-dev-env.sh destroy --keep-build-cache; then
    run_phase cleanup git -C "$root" worktree remove --force "$worktree" || return 1
    $dry_run || rm -f -- "$pending"
    return 0
  fi
  return 1
}

write_report() {
  local verdict=$1
  run_phase report node "$report_tool" report "$run_dir" "$copied_evidence" "$head" "$last_green" "$verdict" "${failed[@]}" ||
    printf 'Warning: nightly report failed; see %s/report.log\n' "$run_dir" >&2
}

write_pareto() {
  run_phase pareto node "$root/scripts/dev/gate-pareto.mjs" "$run_dir" \
    "${NIGHTLY_PARITY_REPORT:-$state/parity-report.json}" "$root/config" \
    "${NIGHTLY_CHANGE_ARCHIVE:-$root/reports/private/gate}" ||
    printf 'Warning: weekly Pareto refresh failed; see %s/pareto.log\n' "$run_dir" >&2
}

report_issue() {
  local label=${1:-gate-red} phase title heading="Nightly full gate red"
  local body="$run_dir/issue-body.md"
  if [[ "$label" == gate-runner-error ]]; then
    heading="Nightly gate runner error"
    body="$run_dir/runner-issue-body.md"
  fi
  title="$heading on main${head:+ ${head:0:12}}: ${failed[0]} phase failed${failing:+ ($failing)}"
  {
    printf 'The nightly full gate failed on `main`%s (%s UTC).\n\n' "${head:+ at $head}" "$(date -u '+%Y-%m-%d %H:%M')"
    if [[ "$label" == gate-red ]]; then
      printf 'While this issue is open, nothing is deployed except its fix or a rollback (D-148).\n'
    else
      printf 'The full gate still reported resource exhaustion at minimum workers.\n'
    fi
    [[ -z "$failing" ]] || printf '\nFailing command: `%s`\n' "$failing"
    if [[ "$label" == gate-red && -f "$run_dir/issue-report.md" ]]; then
      printf '\n'
      cat -- "$run_dir/issue-report.md"
    fi
    for phase in "${failed[@]}"; do
      printf '\nFailed phase: `%s`. Log on the gate host: `%s`. Last 40 lines:\n\n```text\n' "$phase" "$run_dir/$phase.log"
      # Synthetic gate data only; strip colour codes and mask credentials defensively.
      tail -n 40 -- "$run_dir/$phase.log" 2> /dev/null | sed -E 's/\x1b\[[0-9;]*[A-Za-z]//g; s#://[^/@[:space:]]+@#://***@#g; s/([A-Z_]*(PASSWORD|SECRET|TOKEN|KEY)[A-Z_]*)=[^[:space:]]+/\1=***/g'
      printf '```\n'
    done
    [[ ! -d "$worktree" ]] || printf '\nThe environment was kept for inspection: `%s` (cleanup retries before the next run).\n' "$worktree"
  } > "$body"
  if (( $(wc -c < "$body") > issue_body_max_bytes )); then
    python3 -I - "$body" "$issue_body_max_bytes" "$run_dir" <<'PY'
import pathlib
import sys

body = pathlib.Path(sys.argv[1])
suffix = f"\n\nIssue output truncated. See the full report and phase logs in `{sys.argv[3]}` on the gate host.\n"
with body.open("rb") as source:
    excerpt = source.read(max(0, int(sys.argv[2]) - len(suffix.encode("utf-8"))))
excerpt = excerpt.decode("utf-8", errors="ignore")
if excerpt.count("```text\n") > excerpt.count("\n```\n"):
    # Give the Markdown log fence room inside the limit.
    excerpt = excerpt.encode("utf-8")[:-5].decode("utf-8", errors="ignore") + "\n```"
body.write_text(excerpt + suffix, encoding="utf-8")
PY
  fi
  if $dry_run; then
    printf -- '--- issue body ---\n'; cat -- "$body"
    printf 'DRY-RUN: gh issue create or comment (label %s): %s\n' "$label" "$title"
    exit 1
  fi
  local labels
  if [[ "$label" == gate-runner-error ]]; then
    labels=$(cd -- "$root" && gh label list --search "$label" --json name --jq '.[].name') || {
      printf '%s: label lookup failed. Report kept: %s\n' "$heading" "$body" >&2
      exit 1
    }
    if ! grep -Fxq -- "$label" <<< "$labels"; then
      (cd -- "$root" && gh label create "$label" --color D4C5F9 --description "Nightly gate runner resource exhaustion") || {
        printf '%s: label creation failed. Report kept: %s\n' "$heading" "$body" >&2
        exit 1
      }
    fi
  fi
  (cd -- "$root" && upsert_gate_issue "$label" "$title" "$body") || exit 1
  printf '%s: %s. Report: %s\n' "$heading" "${failed[*]}" "$body" >&2
  exit 1
}

# The sweep is maintenance, independent of the gate's status and gate-red reporting.
# EXIT also covers an unchanged head and early/red phases, after their cleanup.
task_cleanup() {
  local mode status command=${NIGHTLY_TASK_CLEANUP:-scripts/dev/task-cleanup.sh}
  local args=()
  for mode in preview apply; do
    args=(--sweep --remote)
    [[ "$mode" != preview ]] || args+=(--dry-run)
    if $dry_run; then
      printf 'DRY-RUN: (in %s) %s %s\n' "$root" "$command" "${args[*]}"
      continue
    fi
    status=0
    (cd -- "$root" && bash "$command" "${args[@]}") >> "$run_dir/task-cleanup.log" 2>&1 || status=$?
    if (( status != 0 )); then printf 'Warning: task cleanup sweep failed (%s, exit %s); see %s/task-cleanup.log\n' "$mode" "$status" "$run_dir" >&2; fi
  done
}
finish() {
  local gate_status=$?
  trap - EXIT
  if [[ "$run_weekday" == 7 ]]; then write_pareto; fi
  task_cleanup
  exit "$gate_status"
}
trap finish EXIT

# 1. A previous run's environment is cleaned up first, even when main has not moved.
if [[ -e "$pending" || -d "$worktree" ]]; then
  cleanup_environment || { write_report FAIL; report_issue; }
  $dry_run || git -C "$root" worktree prune > /dev/null 2>&1 || true
fi

# 2. Which head?
run_phase --always fetch git -C "$root" fetch --quiet origin main || { write_report FAIL; report_issue; }
head=$(git -C "$root" rev-parse --verify 'origin/main^{commit}' 2>> "$run_dir/fetch.log") || { failed+=(fetch); write_report FAIL; report_issue; }
last_green=$(cat -- "$state/last-full-audit-pass" 2> /dev/null || true)
if [[ "$last_green" == "$head" ]]; then
  if [[ "$run_weekday" == 7 ]]; then write_report SKIPPED; fi
  printf 'Skip: origin/main %s already passed the full gate.\n' "$head"
  exit 0
fi

# 3. Environment, gate, audit, cleanup. Cleanup always runs once the worktree may exist.
gate_ok=false runner_error=false
if run_phase worktree git -C "$root" worktree add --detach "$worktree" "$head"; then
  if run_phase init in_worktree scripts/isolated-dev-env.sh init; then
    # Hold the same host lock across both browser runs, including evidence copying.
    if ! $dry_run; then
      # Opening the lock file can fail too (missing folder, permissions): report it as the
      # lock phase and clean up, instead of letting set -e exit with the environment left up.
      if ! { exec 8>> "$gate_lock"; } 2>> "$run_dir/lock.log"; then
        failed+=(lock); cleanup_environment || true; write_report FAIL; report_issue
      fi
      run_phase lock flock -w 7200 8 || { cleanup_environment || true; write_report FAIL; report_issue; }
    else
      run_phase lock flock -w 7200 "$gate_lock"
    fi
    if $dry_run; then
      run_phase gate in_worktree env GATE_NIGHTLY_BUDGET_DRIFT=1 scripts/gate.sh --base "$head" --full
      if [[ "${NIGHTLY_SIMULATE:-pass}" == pass ]]; then gate_ok=true; else failed+=(gate); failing=${NIGHTLY_SIMULATE_COMMAND:-pnpm test:e2e}; fi
    else
      gate_exit=0
      run_phase gate in_worktree env GATE_NIGHTLY_BUDGET_DRIFT=1 scripts/gate.sh --base "$head" --full || gate_exit=$?
      if [[ "$gate_exit" == 75 ]]; then
        evidence=$(sed -n 's/^Evidence: //p' "$run_dir/gate.log" | tail -n 1)
        if [[ -n "$evidence" ]]; then copy_gate_evidence "$evidence" "$run_dir/evidence-initial" >> "$run_dir/gate.log" 2>&1 || true; fi
        unset 'failed[${#failed[@]}-1]'
        printf 'Retrying resource exhaustion with minimum worker counts.\n' >> "$run_dir/gate.log"
        gate_exit=0
        run_phase gate in_worktree env GATE_NIGHTLY_BUDGET_DRIFT=1 GATE_LOWEST_WORKERS=1 GATE_EVIDENCE="reports/private/gate/nightly-resource-retry" \
          scripts/gate.sh --base "$head" --full || gate_exit=$?
      fi
      if [[ "$gate_exit" == 75 ]]; then runner_error=true; fi
      if [[ "$gate_exit" == 0 ]]; then gate_ok=true; fi
    fi
    if ! $dry_run; then
      evidence=$(sed -n 's/^Evidence: //p' "$run_dir/gate.log" 2> /dev/null | tail -n 1)
      # Read records only from a fresh, successfully copied archive. Keep wrapper
      # output and copy diagnostics in the separate phase log.
      copied_evidence=''
      if [[ -n "$evidence" ]] && copy_gate_evidence "$evidence" >> "$run_dir/gate.log" 2>&1; then
        copied_evidence="$run_dir/evidence"
      fi
      if ! $gate_ok; then
        if [[ -n "$copied_evidence" ]]; then
          failing=$(python3 -I - "$copied_evidence" "$worktree/src/verification/gate-evidence.json" <<'PY' 2> /dev/null || true
import json
import sys
import pathlib

def read_record(path):
    try:
        with open(path, encoding="utf-8") as file:
            record = json.load(file)
    except (OSError, ValueError):
        return {}
    return record if isinstance(record, dict) else {}

def first_failure(rows):
    if isinstance(rows, list):
        return next((row for row in rows if isinstance(row, dict) and row.get("status") == "FAIL"), {})
    return {}

evidence = pathlib.Path(sys.argv[1])
row = first_failure(read_record(evidence / "verification-run.json").get("commands"))
command = row.get("command")
if isinstance(command, str) and command.strip():
    step = first_failure(row.get("steps"))
    label = ""
    if step.get("name"):
        contract = read_record(sys.argv[2])
        lane = step.get("lane", "unknown")
        try:
            if lane == contract["testSteps"]["f19"]["lane"]:
                lane = "performance"
        except (KeyError, TypeError):
            pass
        label = f" / {step['name']} ({lane} lane)"
    print(command + label)
else:
    record = read_record(evidence / "gate-run.json")
    error = record.get("error")
    if record.get("result") == "FAIL" and isinstance(error, str):
        print(error.strip())
PY
)
        fi
        failing=${failing:-Gate failed without a recorded cause}
      fi
    fi
    # Run even after a red full gate: unrelated failures must not hide audit results.
    if ! run_phase audit in_worktree scripts/nightly-axe-audit.sh "$run_dir/axe"; then
      failing="${failing:+$failing; }A2_AUDIT=nightly axe-"
    fi
    run_phase relabel node "$report_tool" relabel "$run_dir" "$worktree" "$copied_evidence" "$head" "$last_green" ||
      printf 'Warning: nightly relabel failed; see %s/relabel.log\n' "$run_dir" >&2
    if ! $dry_run; then flock -u 8; exec 8>&-; fi
  fi
  cleanup_environment || true
fi

if $runner_error; then
  verdict=RUNNER_ERROR
  if (( ${#failed[@]} > 1 )); then verdict=FAIL; fi
  write_report "$verdict"
  (failed=(gate); failing='gate runner error: resource'; report_issue gate-runner-error) || true
  # Other phases can independently discover a real failure.
  remaining=()
  for phase in "${failed[@]}"; do
    [[ "$phase" == gate ]] || remaining+=("$phase")
  done
  failed=("${remaining[@]}")
  failing=${failing#*; }
  [[ "$failing" == A2_AUDIT=* ]] || failing=''
  if (( ${#failed[@]} > 0 )); then report_issue; fi
  exit 1
fi
if (( ${#failed[@]} > 0 )); then write_report FAIL; report_issue; fi
write_report PASS
if $dry_run; then printf 'DRY-RUN: record last full pass %s\n' "$head"; else printf '%s\n' "$head" > "$state/last-full-audit-pass"; fi
printf 'Nightly full gate passed on %s.\n' "$head"
