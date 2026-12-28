#!/usr/bin/env bash
# The sole GitHub commit-status writer. Evidence stays local; no fabricated URLs.
set -Eeuo pipefail
# Reserve exit 2 for refuse_evidence, even if a command fails after GitHub posts.
trap 'exit 1' ERR
trap '' PIPE
readonly evidence_contract="$(dirname -- "${BASH_SOURCE[0]}")/../src/verification/gate-evidence.json"
readonly performance_config="$(dirname -- "${BASH_SOURCE[0]}")/../config/gate/performance-lane.json"
readonly gate_map="$(dirname -- "${BASH_SOURCE[0]}")/../config/gate/gate-map.json"
readonly CONTEXT='scopesigma/gate'
fail() { printf 'Error: %s\n' "$*" >&2; exit 1; }
usage() {
  cat >&2 <<'HELP'
Usage: gate-status.sh post <evidence dir> [--finalize-pass] | from-record <evidence dir> | carry-over --from <sha> --to <sha> --record <evidence dir>
       gate-status.sh records-diff --from <sha> --to <sha>
       gate-status.sh record-tier <evidence dir>  # requires SOURCE_REVISION
gate.sh records the exit in gate-exit. Pending and shard evidence are refused.
post requires the recorded exit to match GATE_EXIT_CODE.
--finalize-pass (gate.sh only) requires pending gate-exit and this run's GATE_FINALIZE_TOKEN, and records exit 0 after validation and before posting.
post returns 2 for an evidence refusal and 1 for other errors.
Change passes require gate-exit. Other tiers still accept legacy evidence without it.
HELP
  exit 1
}
# D-163: keep the records set in one place. No rename detection: both paths count.
is_record() {
  case "$1" in
    logs/*|docs/DEVELOPMENT_HANDOFF.md|docs/02_DECISION_REGISTER.md|docs/adr/*|docs/agents/*|AGENTS.md) return 0 ;;
    *) return 1 ;;
  esac
}
records_diff() (
  local source=$1 target=$2 changed diff_file commit
  for commit in "$source" "$target"; do
    [[ "$commit" =~ ^[0-9a-f]{40}$ ]] && git cat-file -e "$commit^{commit}" 2>/dev/null ||
      fail "Records diff requires a full commit SHA: $commit"
  done
  diff_file=$(mktemp)
  trap 'rm -f -- "$diff_file"' EXIT
  git diff --no-renames --name-only -z "$source" "$target" > "$diff_file"
  while IFS= read -r -d '' changed; do
    is_record "$changed" || fail "Non-records path refuses carry-over: $changed"
  done < "$diff_file"
  while IFS= read -r -d '' changed; do
    printf '%q\n' "$changed"
  done < "$diff_file"
)
mode=${1:-}; [[ $# -gt 0 ]] || usage; shift
from='' to='' evidence=''
case "$mode" in
  finalize-pass) usage ;;  # internal: only reachable as `post <dir> --finalize-pass`
  post)
    [[ $# == 1 || ( $# == 2 && "$2" == --finalize-pass ) ]] || usage
    evidence=$1
    if [[ $# == 2 ]]; then mode=finalize-pass; fi ;;
  from-record|record-tier) [[ $# == 1 ]] || usage; evidence=$1 ;;
esac
case "$mode" in
  post|finalize-pass|from-record|record-tier)
    # An empty expansion must not select evidence from the current directory.
    [[ -n "$evidence" ]] || usage ;;
  carry-over|records-diff)
    evidence=''
    while (( $# )); do
      [[ $# -ge 2 ]] || usage
      case "$1" in
        --from) from=$2 ;;
        --to) to=$2 ;;
        --record) [[ "$mode" == carry-over ]] || usage; evidence=$2 ;;
        *) usage ;;
      esac
      shift 2
    done
    [[ -n "$from" && -n "$to" ]] || usage
    [[ "$mode" == records-diff || -n "$evidence" ]] || usage ;;
  *) usage ;;
esac
if [[ "$mode" == records-diff ]]; then
  records_diff "$from" "$to"
  exit
fi
sha=${SOURCE_REVISION:-UNKNOWN}; state=failure; description='gate FAIL'
evidence_path='' gate_base='' gate_head=''
write_outcome() {
  python3 -I - "$evidence_path" "$1" "$state" "$description" "$2" "$sha" "$gate_base" "$gate_head" <<'PY'
import json, os, sys
p, outcome, state, description, reason, sha, base, head = sys.argv[1:]
with open(os.path.join(p, 'gate-status.json'), 'w', encoding='utf-8') as f:
    json.dump(dict(outcome=outcome, state=state, description=description, reason=reason,
                   sha=sha, base=base or None, head=head or None), f, indent=2)
    f.write('\n')
PY
}
not_posted() {
  printf 'WARNING: scopesigma/gate status NOT posted for %s\nReason: %s\n' "$sha" "$1" >&2 || true
  [[ -n "$evidence_path" ]] || exit "${2:-1}"
  printf 'Deferred command: scripts/gate-status.sh from-record %q\n' "$evidence" >&2 || true
  if [[ "$mode" == carry-over ]]; then
    printf 'Carry-over retry (preserves the target): scripts/gate-status.sh carry-over --from %q --to %q --record %q\n' "$from" "$to" "$evidence" >&2 || true
  fi
  write_outcome not-posted "$1" || true
  exit "${2:-1}"
}
refuse_evidence() {
  if [[ "$mode" == post || "$mode" == finalize-pass ]]; then not_posted "$1" 2; fi
  not_posted "$1"
}
if [[ "$mode" == record-tier ]]; then
  evidence_path=$evidence
else
  # Check containment before reading or updating the record. Use the resolved
  # directory for I/O and the relative path for the published description.
  if ! worktree=$(git rev-parse --show-toplevel) ||
     ! { IFS= read -r -d '' evidence_path && IFS= read -r -d '' evidence_label; } < <(
       python3 -I - "$worktree" "$evidence" <<'PY'
import pathlib
import os, sys

root, evidence = map(pathlib.Path, sys.argv[1:])
try:
    directory = evidence.resolve(strict=True)
    label = directory.relative_to(root.resolve(strict=True))
except (OSError, RuntimeError, ValueError):
    sys.exit(1)
sys.stdout.buffer.write(os.fsencode(directory) + b'\0' + os.fsencode(label) + b'\0')
PY
     ); then
    refuse_evidence 'evidence path must be inside the worktree'
  fi
fi
# Fail closed on missing/ambiguous metadata; never infer cleanliness from today's tree.
if ! metadata=$(python3 -I - "$evidence_path" "$mode" "$evidence_contract" "$performance_config" "$gate_map" <<'PY'
import datetime, hashlib, json, math, os, re, sys
p, mode, contract_path, performance_config_path, gate_map_path = sys.argv[1:]
posting = mode in ('post', 'finalize-pass')

def record_identity(record):
    sha, tier, base = record['head'], record['tier'], record.get('base')
    assert re.fullmatch('[0-9a-f]{40}', sha), 'head must be a full SHA'
    if posting or mode == 'record-tier':
        assert os.environ.get('SOURCE_REVISION') == sha, 'record differs from gated SHA'
    assert tier in ('full', 'change', 'fast', 'none'), 'invalid tier'
    assert record.get('schema') != 'scopesigma-gate-run/2' or tier == 'change', 'change schema requires change tier'
    if tier == 'change' or base is not None:
        assert isinstance(base, str) and re.fullmatch('[0-9a-f]{40}', base), 'base must be a full SHA'
    return sha, tier, base or ''

def change_pass_summary(record, base):
    assert record.get('schema') == 'scopesigma-gate-run/2', 'invalid change schema'
    plan = record['plan']
    assert plan['base'] == base and plan['head'] == record['head'], 'change plan identity mismatch'
    lanes = record['lanes']
    assert len(lanes) == 4 and {row['lane'] for row in lanes} == {'static', 'unit', 'build', 'browser'}, 'incomplete change lanes'
    assert all(row['status'] == 'PASS' and type(row['exitCode']) is int and row['exitCode'] == 0 for row in lanes), 'unsuccessful change lane'
    started = datetime.datetime.fromisoformat(record['startedAt'].replace('Z', '+00:00'))
    finished = datetime.datetime.fromisoformat(record['generatedAt'].replace('Z', '+00:00'))
    assert started.tzinfo is not None and finished.tzinfo is not None and finished >= started, 'invalid change timing'
    seconds = math.floor((finished - started).total_seconds() + .5)
    counts = {}
    warning = ''
    for row in lanes:
        lane = row['lane']
        if lane in ('unit', 'browser'):
            tests = row['tests']
            assert type(tests) is int and 0 < tests <= 9007199254740991, 'invalid change test count'
            counts[lane] = tests
        if not warning and lane in ('static', 'unit', 'build', 'browser') and row.get('growthWarning'):
            duration, recorded = row.get('seconds'), row.get('recordedSeconds')
            if type(duration) in (int, float) and type(recorded) in (int, float) and 0 < recorded < duration:
                growth = (duration - recorded) / recorded * 100
                if math.isfinite(growth):
                    warning = f'WARN {lane} +{growth:.0f} %'
    summary = f"change PASS · {seconds} s · {counts['unit']:,} unit · {counts['browser']:,} browser · base {base[:12]}"
    return summary, warning

def validate_full_manifest(manifest, gate, contract, sha, configured_files, suite_names):
    timestamp_pattern = re.compile(contract['utcTimestampPattern'])
    lane_roles = list(contract['lanes'].values())
    assert len(lane_roles) == len(set(lane_roles)), 'duplicate lane role'

    def utc_timestamp(value):
        assert isinstance(value, str) and timestamp_pattern.fullmatch(value), 'invalid verification timestamp'
        return datetime.datetime.fromisoformat(value[:-1] + '+00:00')

    assert manifest['sourceRevision'] == sha, 'full record sourceRevision mismatch'
    assert manifest['sourceDirty'] == 'false', 'dirty or unknown full source'
    utc_timestamp(manifest['startedAt'])
    utc_timestamp(manifest['generatedAt'])

    status = contract['status']
    rows = manifest['commands']
    assert isinstance(rows, list) and all(isinstance(row, dict) for row in rows), 'invalid command rows'
    by_command = {row['command']: row for row in rows}
    browser = contract['browser']
    expected = set(contract['commandLanes'])
    assert len(rows) == len(expected) and by_command.keys() == expected, 'incomplete or duplicate command set'

    def passed(row, expected_status=status['PASS']):
        return (row['status'] == expected_status
                and type(row['exitCode']) in (int, float) and row['exitCode'] == 0
                and utc_timestamp(row['finishedAt']) >= utc_timestamp(row['startedAt']))

    test_command = contract['testCommand']
    for name, row in by_command.items():
        assert row.get('lane') == contract['commandLanes'][name], f'invalid command lane: {name}'
        if name != test_command:
            assert 'steps' not in row and passed(row), f'incomplete command evidence: {name}'
    assert utc_timestamp(by_command[browser['build']]['finishedAt']) <= utc_timestamp(by_command[browser['test']]['startedAt']), 'browser tests started before build completed'
    unit = by_command[test_command]
    concurrency = contract['concurrencyEvidence']
    decision_fields = [field for field in concurrency if field in manifest]

    assert decision_fields, 'missing concurrency decision'
    assert len(decision_fields) == 1, 'ambiguous concurrency decision'
    field = decision_fields[0]
    stored = manifest[field]
    assert isinstance(stored, dict) and stored, 'invalid concurrency decision'
    if concurrency[field] == 'per-shard':
        assert all(stored) and '__proto__' not in stored, 'invalid concurrency decision'
        decisions = stored.values()
    else:
        decisions = [stored]

    descriptor = contract['concurrencyDecision']

    def field_value(item, path):
        for key in path.split('.'):
            if not isinstance(item, dict):
                return None
            item = item.get(key)
        return item

    def valid_concurrency_decision(item):
        counts = (field_value(item, path) for path in descriptor['positiveIntegers'])
        # Same bound as zod's positive safe integer.
        return (all(type(value) in (int, float) and 0 < value <= 9007199254740991 and int(value) == value for value in counts)
                and all(type(field_value(item, path)) is bool for path in descriptor['booleans'])
                and all(field_value(item, path) in values for path, values in descriptor['enums'].items())
                and all(isinstance(field_value(item, path), str) for path in descriptor['strings']))

    assert all(valid_concurrency_decision(item) for item in decisions), 'invalid concurrency decision'
    if concurrency[field] == 'per-shard':
        shards = gate.get('shards')
        assert isinstance(shards, list) and all(isinstance(shard, dict) and isinstance(shard.get('name'), str) for shard in shards), 'shard concurrency and gate workers disagree'
        workers = {shard['name'] for shard in shards}
        assert len(workers) == len(shards) and workers == stored.keys(), 'shard concurrency and gate workers disagree'
    else:
        assert 'shards' not in gate, 'shard concurrency and gate workers disagree'

    decision = manifest.get('performanceLane')
    assert isinstance(decision, dict) and type(decision.get('runs')) is bool, 'missing performance decision'
    assert isinstance(decision.get('reason'), str) and decision['reason'], 'missing performance decision reason'
    gate_decision = gate.get('performanceLane')
    assert isinstance(gate_decision, dict) and type(gate_decision.get('runs')) is bool, 'invalid gate performance decision'
    assert isinstance(gate_decision.get('reason'), str) and gate_decision['reason'], 'invalid gate performance decision reason'
    assert gate_decision == decision, 'performance decisions disagree'
    steps = unit.get('steps')
    step_roles = ('unit', 'f19')
    assert isinstance(steps, list) and len(steps) == len(step_roles), 'incomplete unit steps'
    for step, role in zip(steps, step_roles):
        expected_step = contract['testSteps'][role]
        assert isinstance(step, dict) and step['name'] == expected_step['name'] and step['lane'] == expected_step['lane'], 'invalid unit step layout'
        assert 'reason' not in step or isinstance(step['reason'], str), 'invalid unit step reason'
    ordinary, f19 = steps
    assert passed(ordinary), 'incomplete unit evidence'
    if decision['runs']:
        assert passed(unit) and passed(f19), 'required performance evidence incomplete'
        recovery = by_command[contract['recoveryCommand']]
        assert utc_timestamp(f19['startedAt']) >= max(utc_timestamp(ordinary['finishedAt']), utc_timestamp(recovery['finishedAt'])), 'F-19 started before the unit lane completed'
        if concurrency[field] == 'single' and not (
            stored['laneMode'] == 'concurrent' and stored['f19']['mode'] == 'concurrent' and stored['availableCpus'] >= 9
        ):
            assert utc_timestamp(f19['startedAt']) >= utc_timestamp(by_command[browser['test']]['finishedAt']), 'F-19 started before the browser lane completed'
        performance = f19.get('performance')
        files = performance.get('files') if isinstance(performance, dict) else None
        assert isinstance(files, list) and files and all(isinstance(row, dict) and isinstance(row.get('file'), str) for row in files), 'invalid F-19 file evidence'
        expected_files = set(configured_files)
        assert len(files) == len(expected_files) and {row['file'] for row in files} == expected_files, 'invalid F-19 file evidence'
    else:
        assert gate.get('forced') is not True, 'forced gate skipped required performance evidence'
        assert passed(unit, status['PASS_WITH_SKIPS']), 'planned skip must not read as full coverage'
        assert (f19['status'] == status['NOT_RUN'] and all(f19[key] is None for key in ('exitCode', 'startedAt', 'finishedAt'))
                and f19.get('reason') == decision['reason']), 'invalid planned performance skip'
    # The separate F-19 step is the only exclusion from an ordinary unit step
    # that still runs the complete Linux gate. Legacy records without argv are
    # valid full-tier evidence but cannot attest to complete coverage.
    complete_argv = ['pnpm', 'test']
    for file in sorted(configured_files):
        complete_argv.extend(('--exclude', file))
    suites = gate.get('unitSuites')
    all_optional_suites_ran = (isinstance(suites, list) and len(suites) == len(suite_names)
                               and all(isinstance(row, dict) and isinstance(row.get('name'), str)
                                       and row.get('runs') is True for row in suites)
                               and {row['name'] for row in suites} == suite_names)
    unfiltered = (gate.get('plan') is None and gate.get('unitPlan') is None
                  and gate.get('slowUnitFilesExcluded', []) == [])
    gate_commands = gate.get('commands')
    wrapper_passed = (isinstance(gate_commands, list) and len(gate_commands) == 1
                      and gate_commands[0].get('command') == 'pnpm verify' and passed(gate_commands[0]))
    browser_row = by_command[browser['test']]
    has_browser_projects = 'browserProjects' in browser_row
    if has_browser_projects:
        browser_decision = stored
        if concurrency[field] == 'per-shard':
            owners = [shard['name'] for shard in shards if browser_row['lane'] in shard.get('lanes', [])]
            assert len(owners) == 1, 'missing or ambiguous browser shard owner'
            browser_decision = stored[owners[0]]
        expected_projects = list(browser['projects'])
        playwright = browser_decision['playwright']
        if playwright['global'] >= 7 and playwright['chromium'] == playwright['global']:
            expected_projects.append(browser['longWorkflowsProject'])
        projects = browser_row['browserProjects']
        assert isinstance(projects, list) and all(isinstance(name, str) for name in projects) and sorted(projects) == sorted(expected_projects), 'incomplete browser project list'
    complete = (decision['runs'] and ordinary.get('argv') == complete_argv and all_optional_suites_ran
                and unfiltered and wrapper_passed and has_browser_projects)
    return decision, complete

try:
    if mode != 'record-tier':
        assert not os.path.lexists(os.path.join(p, 'shard.json')), 'shard evidence contains shard.json'
    # Read the record first so a concurrent gate cannot create it after an absent exit
    # file has already been classified as legacy.
    with open(os.path.join(p, 'gate-run.json'), encoding='utf-8') as f: r = json.load(f)
    if mode == 'record-tier':
        print(record_identity(r)[1])
        sys.exit(0)
    exit_path = os.path.join(p, 'gate-exit')
    try:
        with open(exit_path, encoding='utf-8') as f: exit_code = f.read().strip()
    except FileNotFoundError:
        assert not posting and not os.path.lexists(exit_path), 'missing gate-exit'
        exit_code = None  # Legacy evidence predates the exit record.
    if mode == 'finalize-pass':
        assert exit_code == 'pending', 'gate-exit must be pending'
        # Only the wrapper run that claimed this evidence knows the token.
        token = os.environ.get('GATE_FINALIZE_TOKEN', '')
        assert re.fullmatch(r'[0-9a-f]{32}', token), 'finalize token missing'
        with open(os.path.join(p, 'gate-finalize.sha256'), encoding='utf-8') as f:
            digest = f.read().strip()
        assert hashlib.sha256((token + '\n').encode()).hexdigest() == digest, 'finalize token does not match this run'
        exit_code = '0'  # Candidate exit for validation; gate-exit is still pending on disk.
    elif exit_code is not None:
        assert re.fullmatch(r'0|[1-9][0-9]{0,2}', exit_code) and int(exit_code) <= 255, 'invalid gate exit code'
    if posting:
        assert exit_code == os.environ.get('GATE_EXIT_CODE'), 'gate-exit does not match GATE_EXIT_CODE'
    sha, tier, base = record_identity(r)
    result = r['result']
    assert r['sourceRevision'] == sha, 'sourceRevision does not match head'
    assert r['sourceDirty'] == 'false', 'dirty or unknown gate source'
    assert result in (('FAIL', 'NOT_REQUIRED') if tier == 'none' else ('FAIL', 'RUNNER_ERROR', 'PASS')), 'invalid result for tier'
    if result == 'RUNNER_ERROR':
        assert exit_code == '75' and isinstance(r.get('error'), str) and r['error'].startswith('RUNNER_ERROR: resource'), 'invalid runner error evidence'
    if posting:
        assert os.environ.get('SOURCE_DIRTY') == 'false', 'dirty or unknown gate source'
    if exit_code is not None:
        assert (exit_code == '0') == (result in ('PASS', 'NOT_REQUIRED')), 'gate exit and record disagree'
    # A full FAIL may stop before writing its manifest; require it only for PASS, in every mode.
    decision, complete = None, False
    if tier == 'full' and result == 'PASS':
        with open(os.path.join(p, 'verification-run.json'), encoding='utf-8') as f: v = json.load(f)
        with open(contract_path, encoding='utf-8') as f: contract = json.load(f)
        with open(performance_config_path, encoding='utf-8') as f: performance_files = json.load(f)['files']
        with open(gate_map_path, encoding='utf-8') as f: suite_names = {row['name'] for row in json.load(f).get('unitSuites', [])}
        decision, complete = validate_full_manifest(v, r, contract, sha, performance_files, suite_names)
    if tier == 'full' and result == 'FAIL' and r.get('forced') is True and exit_code is not None and not r.get('interrupted'):
        def failed_verification(command):
            return (isinstance(command, dict) and command.get('command') == 'pnpm verify'
                    and command.get('status') == 'FAIL' and type(command.get('exitCode')) is int
                    and 0 < command['exitCode'] <= 255)

        if 'shards' in r:
            # The supervisor exit describes orchestration. Only a worker's
            # verified command exit can confirm a sharded verification failure.
            shards = r['shards']
            complete = isinstance(shards, list) and any(
                isinstance(shard, dict) and failed_verification(shard.get('verification'))
                and shard['verification'].get('forced') is True
                for shard in shards
            )
        else:
            commands = r.get('commands')
            complete = (isinstance(commands, list) and len(commands) == 1 and failed_verification(commands[0])
                        and commands[0]['exitCode'] == int(exit_code))
    skipped = decision is not None and decision['runs'] is False
    if tier == 'change' and result == 'PASS':
        assert exit_code == '0', 'missing gate-exit for change PASS'
    error = r.get('error')
    refusal = 'status writer refused evidence'
    summary, warning = change_pass_summary(r, base) if tier == 'change' and result == 'PASS' else ('', '')
    downscaled = r.get('downscaled', '') if result == 'PASS' else ''
    assert isinstance(downscaled, str) and (not downscaled or re.fullmatch(
        r'(?:browser|serial|database) [1-9][0-9]*→[1-9][0-9]*(?:, (?:browser|serial|database) [1-9][0-9]*→[1-9][0-9]*)*',
        downscaled)), 'invalid downscale description'
    print(sha, tier, base, {'FAIL': 'failure', 'RUNNER_ERROR': 'error'}.get(result, 'success'), 'skipped' if skipped else 'complete' if complete else 'included',
          refusal if result == 'FAIL' and isinstance(error, str) and f'({refusal})' in error else '',
          summary, warning, downscaled, sep='|')
except (OSError, ValueError, KeyError, TypeError, AttributeError, AssertionError, OverflowError) as e:
    print('Invalid gate evidence: '+str(e), file=sys.stderr)
    sys.exit(1)
PY
); then
  [[ "$mode" != record-tier ]] || exit 1
  refuse_evidence 'gate evidence validation failed (see above)'
fi
if [[ "$mode" == record-tier ]]; then
  printf '%s\n' "$metadata"
  exit 0
fi
IFS='|' read -r sha tier gate_base state performance refusal_note change_summary growth_warning downscaled <<< "$metadata"
gate_head=$sha
downscale_note=''
[[ -z "$downscaled" ]] || downscale_note=" · downscaled $downscaled"
performance_note=''
[[ "$performance" != complete ]] || performance_note=' (complete)'
[[ "$performance" != skipped ]] || performance_note=' (performance lane skipped)'
[[ "$sha" =~ ^[0-9a-f]{40}$ ]] && git cat-file -e "$sha^{commit}" 2>/dev/null || refuse_evidence 'gated SHA does not resolve to a commit'
if [[ "$tier" == change ]]; then
  git cat-file -e "$gate_base^{commit}" 2>/dev/null || refuse_evidence 'gate base does not resolve to a commit'
fi
if [[ "$mode" == finalize-pass ]]; then
  printf '0\n' > "$evidence_path/gate-exit"
fi
if [[ "$mode" == carry-over ]]; then
  [[ "$state" == success && "$from" == "$sha" ]] || fail 'Carry-over needs a passed record naming --from exactly'
  records_diff "$from" "$to" >/dev/null
  if [[ -n "$change_summary" ]]; then
    description="carry-over ${from:0:12} · $change_summary$downscale_note"
  else
    description="carry-over ${from:0:12} · $tier PASS$performance_note$downscale_note · $evidence_label"
  fi
  sha=$to
elif [[ "$state" == error ]]; then
  description='gate runner error: resource'
elif [[ -n "$change_summary" ]]; then
  description="$change_summary$downscale_note"
elif [[ "$tier" == none && "$state" == success ]]; then
  description="none: records/docs only · $evidence_label"
else
  result=PASS; [[ "$state" == success ]] || result=FAIL
  description="$tier $result$performance_note${refusal_note:+ ($refusal_note)}$downscale_note · $evidence_label"
fi
# GitHub descriptions permit at most 140 characters (not bytes).
description=$(python3 -I - "$description" "$growth_warning" "$downscale_note" <<'PY'
import sys
description, warning, downscale = sys.argv[1:]
if len(description) > 140 and downscale and description.endswith(downscale):
    description = description[:-len(downscale)]
with_warning = f'{description} · {warning}'
print(with_warning if warning and len(with_warning) <= 140 else description[:140])
PY
)
command -v gh >/dev/null 2>&1 || not_posted 'gh is missing'
gh_timeout=${GATE_STATUS_GH_TIMEOUT:-30}
[[ "$gh_timeout" =~ ^[0-9]{1,2}(\.[0-9]{1,3})?$ && "$gh_timeout" == *[1-9]* ]] ||
  not_posted 'GATE_STATUS_GH_TIMEOUT must be 0.001 to 99.999 seconds with one or two integer digits and up to three decimal places'
gh_api() {
  local failure_reason=$1 timeout_reason=$2 status=0
  shift 2
  python3 -I - "$gh_timeout" "$@" >/dev/null 2>&1 <<'PYTHON' || status=$?
import os, signal, subprocess, sys
seconds, *args = sys.argv[1:]
try:
    child = subprocess.Popen(["gh", "api", *args], start_new_session=os.name != "nt")
except FileNotFoundError:
    sys.exit(127)
except OSError:
    sys.exit(126)
try:
    code = child.wait(timeout=float(seconds))
    sys.exit(code if code >= 0 else 128 - code)
except subprocess.TimeoutExpired:
    if os.name != "nt":
        try:
            os.killpg(child.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
    else:
        child.kill()
    sys.exit(124)
PYTHON
  case "$status" in
    0) return 0 ;;
    124|137) not_posted "$timeout_reason" ;;
    125) not_posted 'timeout failed (exit 125)' ;;
    126) not_posted 'timeout could not invoke gh (exit 126)' ;;
    127) not_posted 'Python or gh was not found (exit 127)' ;;
    *) not_posted "$failure_reason" ;;
  esac
}
gh_api 'SHA unknown to GitHub, or gh unauthenticated/offline' 'GitHub SHA lookup timed out' "repos/{owner}/{repo}/commits/$sha"
gh_api 'GitHub status POST failed' 'GitHub status POST timed out' --method POST "repos/{owner}/{repo}/statuses/$sha" \
  -f "state=$state" -f "context=$CONTEXT" -f "description=$description"
write_outcome posted ''
printf '%s status posted for %s: %s\n' "$CONTEXT" "$sha" "$description"
