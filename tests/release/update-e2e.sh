#!/usr/bin/env bash
# Synthetic acceptance proof for #98 and #99. Caller MUST hold the shared host gate slot.
# Usage: flock -w 7200 "$SCOPESIGMA_GATE_LOCK" tests/release/update-e2e.sh --nomig-fixture <19-migration-bundle>
# --prepared <scratch> reuses previously built/extracted bundles for a focused rerun.
# Absolute paths only. SCOPESIGMA_GATE_LOCK (default $HOME/tmp/scopesigma-gate.lock),
# SCOPESIGMA_E2E_TMP scratch parent (default $HOME/tmp) and --archive <v0.1.0 release
# archive> (default $HOME/tmp/release-archive/v0.1.0/...) are overridable.
set -euo pipefail
set +x
umask 077
root=$(cd -- "$(dirname -- "$0")/../.." && pwd -P)
cd -- "$root"
fail() { printf 'FAIL: %s\n' "$*" >&2; exit 1; }
# Refuse execution without a held flock on this process tree; do not silently
# acquire a second lock (the ordinary invocation already holds one).
: "${HOME:?HOME must be set}"
lock=${SCOPESIGMA_GATE_LOCK:-$HOME/tmp/scopesigma-gate.lock}
tmp_base=${SCOPESIGMA_E2E_TMP:-$HOME/tmp}
archive=$HOME/tmp/release-archive/v0.1.0/scopesigma-v0.1.0-linux-amd64.tar.gz
[[ $lock == /* && $tmp_base == /* ]] || fail 'SCOPESIGMA_GATE_LOCK and SCOPESIGMA_E2E_TMP must be absolute paths.'
[[ -d $tmp_base ]] || fail 'Scratch parent directory does not exist.'
tmp_base=$(cd "$tmp_base" && pwd -P)
[[ -e $lock ]] || fail 'Run under the documented gate flock.'
if flock -n "$lock" true; then fail 'The shared gate lock must be held by the caller.'; fi
scratch='' nomig_fixture='' evidence="$root/reports/private/99/e2e" scenarios='success probe-migrated probe migration committed provision column-grant postgres lost-commit backup recovery-resume-1 recovery-resume-2 recovery-resume-3 recovery-resume-4 recovery-resume-5 recovery-resume-6 recovery-resume-7 recovery-resume-8 recovery-resume-9 recovery-mid-swap recovery-failed-rollback recovery-provision recovery-accepted recovery-rollback-source recovery-rollback-migrated recovery-restore recovery-restore-created recovery-restore-passed recovery-restore-preserved recovery-restore-promoted recovery-restore-retry'
while (( $# ));do
 case "$1" in
  --nomig-fixture) nomig_fixture=$2;shift 2 ;;
  --archive) archive=$2;shift 2 ;;
  --evidence) evidence=$2;shift 2 ;;
  --prepared) scratch=$2;shift 2 ;;
  --scenarios) scenarios=$2;shift 2 ;;
  *) fail 'Unknown test argument.' ;;
 esac
done
docker_cmd() { env -i PATH="$PATH" HOME="$HOME" docker --context default "$@"; }
mkdir -p "$evidence"
evidence=$(cd "$evidence" && pwd -P)
[[ $evidence == "$root/reports/private/99/"* ]] || fail 'Evidence must stay under this task reports/private/99/.'
[[ $archive == /* ]] || fail '--archive must be an absolute path.'
[[ -f $archive ]] || fail 'Release archive not found; pass --archive.'
archive=$(cd "$(dirname "$archive")" && pwd -P)/$(basename "$archive")
(cd "$(dirname "$archive")";sha256sum --check --strict "$(basename "$archive").sha256") > "$evidence/archive-checksum.log"
[[ -n $nomig_fixture && -d $nomig_fixture ]] || fail '--nomig-fixture must identify the retained 19-migration test bundle.'
nomig_fixture=$(cd "$nomig_fixture" && pwd -P)
(cd "$nomig_fixture";sha256sum --check --strict SHA256SUMS) > "$evidence/nomig-original-checksums.log"
if [[ -z $scratch ]];then
 scratch=$(mktemp -d "$tmp_base/sd99-e2e.XXXXXX")
 printf '%s\n' "$scratch" > "$evidence/scratch-path.txt"
 mkdir "$scratch/source" "$scratch/output"
 tar -xzf "$archive" -C "$scratch/source"
 for variant in plain fail commit;do
  args=();[[ $variant == plain ]] || args=(--test-migration "$variant")
  env -i PATH="$PATH" HOME="$HOME" bash scripts/build-release-bundle.sh --allow-untagged sd99-candidate --test-version 0.2.0-test.99 --out "$scratch/output" "${args[@]}" > "$evidence/build-$variant.log" 2>&1
  bundle_archive=$(sed -n 's/^Bundle: //p' "$evidence/build-$variant.log")
  [[ -f $bundle_archive ]] || fail "Missing $variant archive."
  mkdir "$scratch/$variant";tar -xzf "$bundle_archive" -C "$scratch/$variant"
  (cd "$(dirname "$bundle_archive")";sha256sum --check --strict "$(basename "$bundle_archive").sha256") > "$evidence/build-$variant-checksum.log"
 done
else
 [[ -d $scratch ]] || fail 'Unrecognized prepared scratch.'
 scratch=$(cd "$scratch" && pwd -P)
 [[ $scratch == "$tmp_base"/sd99-e2e.* && -d $scratch/source && -d $scratch/plain && -d $scratch/fail && -d $scratch/commit ]] || fail 'Unrecognized prepared scratch.'
fi
# Refresh checked updater text on prepared reruns; image content is unchanged.
for variant in plain fail commit; do
 for file in update.sh update-support.mjs release-common.sh INSTALL.md; do cp "$root/scripts/release/$file" "$scratch/$variant/$file";done
 (cd "$scratch/$variant";node -e 'console.log(require("./manifest.json").files.join("\n"))' | xargs sha256sum > SHA256SUMS)
done
# A separate 19-migration image set proves source-schema rollback. The updater
# under test is exactly the current working tree, not the retained helper files.
python3 tests/release/update-e2e-fixture.py "$nomig_fixture" "$scratch/nomig" "$root" "$evidence" "$(git rev-parse HEAD)"
(cd "$scratch/nomig";sha256sum --check --strict SHA256SUMS) > "$evidence/nomig-refreshed-checksums.log"
python3 - "$scratch" "$evidence" <<'PYPROVENANCE'
import json,pathlib,sys,hashlib
p,e=map(pathlib.Path,sys.argv[1:]);result={}
for name in ['plain','fail','commit','nomig']:
 m=json.loads((p/name/'manifest.json').read_text());result[name]=dict(revision=m['revision'],label=m['label'],migrationCount=m['migrationCount'],migrations=m['migrations'],images=m['images'],sha256sumsSha256=hashlib.sha256((p/name/'SHA256SUMS').read_bytes()).hexdigest())
(e/'candidate-provenance.json').write_text(json.dumps(result,indent=2)+'\n')
PYPROVENANCE
# Validate all scenarios before changing any installation.
for scenario in $scenarios;do node tests/release/update-e2e-candidates.mjs "$scratch" "$scenario" >/dev/null;done
printf 'Scratch: %s\n' "$scratch"
# Record only image references we own; never delete pre-existing/shared tags.
node -e 'const fs=require("fs");console.log(Object.values(JSON.parse(fs.readFileSync(process.argv[1])).images).map(i=>i.name).join("\n"))' "$scratch/source/manifest.json" > "$scratch/source-images"
: > "$scratch/owned-source-images"
while IFS= read -r image;do
 if ! docker_cmd image inspect "$image" >/dev/null 2>&1;then printf '%s\n' "$image" >> "$scratch/owned-source-images";fi
done < "$scratch/source-images"
project='' install=''
compose() { docker_cmd compose --project-directory "$install" --env-file "$install/.env" --project-name "$project" -f "$install/compose.yaml" "$@"; }
cleanup_scenario() {
 [[ -n $project && $project == sd99-* && $install == "$scratch/"* ]] || return 0
 docker_cmd rm -f "${project}-update-probe" "${project}-update-copy" >/dev/null 2>&1 || true
 compose --profile tools down --volumes --remove-orphans >/dev/null
 project=''
}
finish() {
 code=$?;trap - EXIT
 cleanup_scenario || true
 while IFS= read -r image;do docker_cmd image rm "$image" >/dev/null 2>&1 || true;done < "$scratch/owned-source-images"
 for variant in plain fail commit nomig;do
  while IFS= read -r image;do docker_cmd image rm "$image" >/dev/null 2>&1 || true;done < <(node -e 'const m=require(process.argv[1]);console.log(Object.values(m.images).map(i=>i.name).join("\n"))' "$scratch/$variant/manifest.json")
 done
 exit "$code"
}
trap finish EXIT
source "$root/tests/release/update-recovery-e2e.sh"
printf '| Scenario | Candidate | Target migrations | Actual migrations | Image revision | Outcome | Evidence |\n|---|---|---|---|---|---|---|\n' > "$evidence/summary.md"
for scenario in $scenarios;do
 case "$scenario" in recovery-*|success|probe-migrated|probe|migration|committed|provision|column-grant|postgres|lost-commit|backup) ;; *) fail 'Unknown scenario.';;esac
 log="$evidence/$scenario.log";: > "$log"
 project="sd99-$scenario-$$";install="$scratch/install-$scenario-$$"
 # Find a free loopback port and reject all other ports.
 port=$(python3 - <<'PY'
import socket
for port in range(3440,3500):
 s=socket.socket()
 try:s.bind(('127.0.0.1',port))
 except OSError:s.close();continue
 s.close();print(port);break
else:raise SystemExit('No free acceptance-test port')
PY
)
 [[ $port =~ ^34[0-9]{2}$ ]] || fail 'No test port.'
 env -i PATH="$PATH" HOME="$HOME" bash "$scratch/source/install.sh" --yes --hostname 127.0.0.1 --port "$port" --bind-address 127.0.0.1 --install-dir "$install" --project-name "$project" --demo >> "$log" 2>&1
 cp "$install/.env" "$scratch/env-before-$scenario"
 projects_before=$(printf 'select coalesce(jsonb_agg(jsonb_build_object(\x27id\x27,id,\x27change_sequence\x27,change_sequence::text) order by id),\x27[]\x27) from projects;\n' | compose exec -T postgres psql -X -Atq -v ON_ERROR_STOP=1 -U scopesigma_owner -d scopesigma)
 [[ $projects_before != '[]' ]] || fail 'Synthetic data was not created.'
 count_before=$(printf 'select count(*) from drizzle.__drizzle_migrations;\n' | compose exec -T postgres psql -X -Atq -U scopesigma_owner -d scopesigma)
 expectation=$(node tests/release/update-e2e-candidates.mjs "$scratch" "$scenario")
 printf '%s\n' "$expectation" > "$evidence/$scenario-expectation.json"
 fields=$(printf '%s' "$expectation" | node -e 'let b="";process.stdin.on("data",c=>b+=c).on("end",()=>{const p=JSON.parse(b);console.log([p.variant,p.hook,p.outcome,p.targetCount,p.targetLabel].join("\n"))})')
 mapfile -t fields <<< "$fields"
 variant=${fields[0]};hook=${fields[1]};expected=${fields[2]};target_count=${fields[3]};target_label=${fields[4]}
 before_hashes=$(printf "select jsonb_agg(hash order by id) from drizzle.__drizzle_migrations;\n" | compose exec -T postgres psql -X -Atq -v ON_ERROR_STOP=1 -U scopesigma_owner -d scopesigma)
 printf '%s' "$before_hashes" | node -e 'let b="";process.stdin.on("data",c=>b+=c).on("end",()=>{const p=require(process.argv[1]);if(JSON.stringify(JSON.parse(b))!==JSON.stringify(p.sourceHashes))process.exit(1)})' "$evidence/$scenario-expectation.json"
 if [[ $scenario == recovery-* ]]; then
  recovery_run
  cleanup_scenario
  continue
 fi
 # Check HTTP publication continuously during the backup-to-acceptance interval.
 # The updater itself additionally rejects non-empty probe PortBindings.
 env -i PATH="$PATH" HOME="$HOME" SCOPESIGMA_UPDATE_TEST_FAIL_AT="$hook" bash "$scratch/$variant/update.sh" --install-dir "$install" --yes --allow-test-bundle >> "$log" 2>&1 &
 update_pid=$!;monitor_failed=false
 while kill -0 "$update_pid" 2>/dev/null;do
  probe="${project}-update-probe"
  if docker_cmd inspect "$probe" >/dev/null 2>&1;then
   bindings=$(docker_cmd inspect --format '{{json .HostConfig.PortBindings}}' "$probe" 2>/dev/null) || continue
   [[ $bindings == '{}' || $bindings == null ]] || { printf 'FAIL probe published a port\n' >> "$log";monitor_failed=true; }
   printf 'ASSERT unpublished probe PortBindings=%s\n' "$bindings" >> "$log"
  fi
  for pending in "$install"/updates/*/update.json;do
   [[ -f $pending ]] || continue
   excluded=$(node -e 'const r=require(process.argv[1]);console.log(Boolean(r.steps["2"]?.started&&!r.ACCEPTED&&!r.failure))' "$pending")
   if [[ $excluded == true ]];then
    published=$(docker_cmd ps -q --filter "label=com.docker.compose.project=$project" --filter "publish=$port")
    still_excluded=$(node -e 'const r=require(process.argv[1]);console.log(Boolean(r.steps["2"]?.started&&!r.ACCEPTED&&!r.failure))' "$pending")
    [[ -z $published || $still_excluded == false ]] || { printf 'FAIL a public app was reachable before acceptance\n' >> "$log";monitor_failed=true; }
    printf 'ASSERT no published application between backup and acceptance PASS\n' >> "$log"
   fi
  done
  sleep 1
 done
 rc=0;wait "$update_pid" || rc=$?
 [[ $monitor_failed == false ]] || fail 'Write-exclusion monitor failed; updater finished before cleanup.'
 if [[ $expected == SUCCESS ]];then [[ $rc == 0 ]] || { tail -n 35 "$log";fail "$scenario unexpectedly failed"; }
 else [[ $rc != 0 ]] || fail "$scenario unexpectedly succeeded";fi
 records=("$install"/updates/*/update.json);[[ ${#records[@]} == 1 && -f ${records[0]} ]] || fail 'Expected one record.'
 record=${records[0]};cp "$record" "$evidence/$scenario-update.json"
 python3 - "$record" "$expected" "$scratch/env-before-$scenario" "$install/.env" "$scenario" <<'PY' >> "$log"
import json,pathlib,sys
p=pathlib.Path(sys.argv[1]);r=json.loads(p.read_text());assert r['outcome']==sys.argv[2],r['outcome']
before=pathlib.Path(sys.argv[3]).read_bytes();after=pathlib.Path(sys.argv[4]).read_bytes();assert after.startswith(before),'existing env bytes changed'
assert p.stat().st_mode&0o777==0o600
if sys.argv[5] not in ['backup']:assert r['backupVerified']
if sys.argv[5]=='success':
 assert r['ACCEPTED'] and all(str(i) in r['steps'] and 'completed' in r['steps'][str(i)] for i in range(1,10))
 assert len(r['migrationHashes']['target'])>len(r['migrationHashes']['before'])
 assert r['appendedEnvKeys']==[] and after==before,'existing installer defaults must not be appended again'
if sys.argv[5]=='postgres':
 assert r['postgresStartedAt']['before']!=r['postgresStartedAt']['after']
 assert r['failure']['step']=='5' and r['failure']['exitCode']!=0
 assert 'completed' not in r['steps']['5'] and '6' not in r['steps']
if sys.argv[5]=='column-grant':
 assert any(s['schema']=='source' and s['grants']=='changed' for s in r['stateObservations'])
 before={tuple(e[:2]):e[2] for e in r['quiescentSnapshot']['privileges']};after={tuple(e[:2]):e[2] for e in r['failureDatabase']['privileges']}
 changed=[k for k in before.keys()|after.keys() if before.get(k)!=after.get(k)]
 assert changed and all(k[0]=='column' for k in changed),changed
 assert r['databaseState']['grants']=='source'

print('ASSERT outcome, private journal, byte-preserved env and backup verification PASS')
PY
 projects_after=$(printf 'select coalesce(jsonb_agg(jsonb_build_object(\x27id\x27,id,\x27change_sequence\x27,change_sequence::text) order by id),\x27[]\x27) from projects;\n' | compose exec -T postgres psql -X -Atq -v ON_ERROR_STOP=1 -U scopesigma_owner -d scopesigma)
 [[ $projects_before == "$projects_after" ]] || fail 'Project ids/sequences changed.'
 count_after=$(printf 'select count(*) from drizzle.__drizzle_migrations;\n' | compose exec -T postgres psql -X -Atq -U scopesigma_owner -d scopesigma)
 after_hashes=$(printf "select jsonb_agg(hash order by id) from drizzle.__drizzle_migrations;\n" | compose exec -T postgres psql -X -Atq -v ON_ERROR_STOP=1 -U scopesigma_owner -d scopesigma)
 printf '%s' "$after_hashes" | node -e 'let b="";process.stdin.on("data",c=>b+=c).on("end",()=>{const p=require(process.argv[1]);if(JSON.stringify(JSON.parse(b))!==JSON.stringify(p.expectedHashes))process.exit(1)})' "$evidence/$scenario-expectation.json" || fail 'Post-update hashes differ from manifest-derived expectation.'
 if [[ $scenario == success ]];then
  (( target_count > count_before )) || fail 'Head success applied no real migration.'
  grep -q 'Restricted application and purge roles verified.' "$log" || fail 'Target role verification did not run.'
 fi
 if [[ $scenario == postgres ]];then
  python3 - "$log" "$project" <<'PYRECREATE'
import pathlib,re,sys
text=pathlib.Path(sys.argv[1]).read_text()
assert len(re.findall(r'Container\s+'+re.escape(sys.argv[2])+r'-postgres-1\s+Recreated\b',text))>=2,'Expected target and reverse PostgreSQL recreations'
assert re.search('unhealthy',text,re.IGNORECASE),'Expected an actual failed target healthcheck'
PYRECREATE
  printf 'ASSERT failed target readiness and reverse PostgreSQL recreation PASS\n' >> "$log"
 fi
 if [[ $expected == STOPPED_* ]];then
  [[ -z $(docker_cmd ps -aq --no-trunc --filter "label=com.docker.compose.project=$project" --filter label=com.docker.compose.service=app) ]] || fail 'Application running on an unaccepted/unknown state.'
  [[ -z $(printf "select datname from pg_database where datname like 'scopesigma_restore_%';\n" | compose exec -T postgres psql -X -Atq -U scopesigma_owner -d scopesigma) ]] || fail 'Unexpected data restore.'
 else
  app=$(compose ps -q app)
  about=$(docker_cmd exec -i "$app" node --input-type=module - about < "$scratch/$variant/update-support.mjs")
  label=v0.1.0;expected_about_count=$count_before
  if [[ $scenario == success ]];then label=$target_label;expected_about_count=$target_count;fi
  printf '%s' "$about" | node -e 'let b="";process.stdin.on("data",c=>b+=c).on("end",()=>{const r=JSON.parse(b);if(r.releaseLabel!==process.argv[1]||r.migration.appliedCount!==Number(process.argv[2]))process.exit(1)})' "$label" "$expected_about_count"
 fi
 if [[ $scenario == migration ]];then
  [[ $(printf "select to_regclass('public.scopesigma_update_test_only') is null;\n" | compose exec -T postgres psql -X -Atq -U scopesigma_owner -d scopesigma) == t ]] || fail 'Failed migration was not atomic.'
 fi
 if [[ $scenario == success ]];then
  backup=$(node -e 'console.log(require(process.argv[1]).backup.dumpFile)' "$record")
  pair="$(dirname "$record")/backup"
  (cd "$pair";python3 - "$backup" <<'PY'
import json,pathlib,hashlib,sys
p=pathlib.Path(sys.argv[1]);m=json.loads(p.with_suffix(p.suffix+'.json').read_text());assert hashlib.file_digest(p.open('rb'),'sha256').hexdigest()==m['backup']['sha256']
PY
)
  # The restore tool writes its receipt beside the dump. Preserve the original
  # private pair; restore a second checked host copy as the same UID that owns it.
  restore_copy="$scratch/restore-copy-$scenario-$$";mkdir -m 700 "$restore_copy"
  cp "$pair/$backup" "$pair/$backup.json" "$restore_copy/"
  # Restore the verified copy, not the volume's original, into a fresh scratch DB.
  docker_cmd compose --project-directory "$install" --env-file "$(dirname "$record")/previous/.env" --project-name "$project" -f "$(dirname "$record")/previous/compose.yaml" --profile tools run --rm --no-deps --pull never -T --user "$(id -u):$(id -g)" -v "$restore_copy:/verified-copy" operations sh -c 'DATABASE_ADMIN_URL="${DATABASE_URL%/*}/postgres" exec pnpm db:restore -- "/verified-copy/$1" --database scopesigma_restore_sd98_proof' sh "$backup" >> "$log" 2>&1
  cp "$restore_copy/"*.restore-*.json "$evidence/success-restore-receipt.json"
  printf 'ASSERT copied backup checksum and scratch restore PASS\n' >> "$log"
 fi
 printf 'ASSERT project ids/sequences, migration count and application state PASS\n' >> "$log"
 image_revision=$(node -e 'console.log(require(process.argv[1]).revision.slice(0,8))' "$scratch/$variant/manifest.json")
 printf '| %s | %s | %s | %s | %s | %s | %s.log |\n' "$scenario" "$variant" "$target_count" "$count_after" "$image_revision" "$expected" "$scenario" >> "$evidence/summary.md"
 printf 'PASS %s → %s (%s)\n' "$scenario" "$expected" "$log"
 cleanup_scenario
 # Exact references from this scenario; no wildcard removal or daemon pruning.
 while IFS= read -r image;do docker_cmd image rm "$image" >/dev/null 2>&1 || true;done < <(node -e 'console.log(Object.values(require(process.argv[1]).images).map(i=>i.name).join("\n"))' "$scratch/$variant/manifest.json")
 while IFS= read -r image;do docker_cmd image rm "$image" >/dev/null 2>&1 || true;done < "$scratch/owned-source-images"
done
cat "$evidence/summary.md"
