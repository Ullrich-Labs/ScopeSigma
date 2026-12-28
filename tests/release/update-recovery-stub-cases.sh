# Public CLI recovery scenarios using the preflight suite's Docker boundary.
setup_recovery() {
 reset_case resume
 rm -rf "$fixture/install/updates"
 rm -f "$fixture/preserved" "$fixture/promoted" "$fixture/old-roles-repaired" "$fixture/role-changed" "$fixture/short-stream" "$fixture/rehydrated"
 rm -rf "$fixture/volume";mkdir "$fixture/volume"
 python3 - "$fixture" "$root" "${1:-}" <<'PYFIXTURE'
import json,pathlib,sys,subprocess,hashlib
p,root=map(pathlib.Path,sys.argv[1:3]);test_mode=sys.argv[3]=='test';tool=root/'scripts/release/update-support.mjs';install=p/'install';bundle=p/'bundle'
source=json.loads((p/'source-original.json').read_text()) if (p/'source-original.json').exists() else json.loads((install/'manifest.json').read_text())
(install/'manifest.json').write_text(json.dumps(source,indent=2)+'\n');(install/'installation.json').unlink(missing_ok=True)
# Each scenario starts from exactly the same source environment.
(install/'.env').write_text('COMPOSE_PROJECT_NAME=sd98-fixture\nSCOPESIGMA_PORT=3409\nSCOPESIGMA_ALLOWED_HOSTS=localhost\nPOSTGRES_PASSWORD=secret\nAPP_DB_PASSWORD=secret\nPURGE_DB_PASSWORD=secret\n');(install/'.env').chmod(0o600)
def run(mode,*args,input=''):
 return subprocess.check_output(['node',str(tool),mode,str(install),str(bundle),*args],input=json.dumps(input) if not isinstance(input,str) else input,text=True)
# Match the final bundle digest before recording identity.
if test_mode:
 m=json.loads((bundle/'manifest.json').read_text());m['releaseStatus']='NOT A RELEASE';m['tag']=None;(bundle/'manifest.json').write_text(json.dumps(m,indent=2)+'\n')
files=json.loads((bundle/'manifest.json').read_text())['files']
(bundle/'SHA256SUMS').write_text(''.join(hashlib.sha256((bundle/f).read_bytes()).hexdigest()+'  '+f+'\n' for f in files))
plan=json.loads(run('identity','sd98-fixture'));id='u20261113t150000z'
run('init',id,'2026-11-13T00:00:00Z',str(test_mode).lower(),input=plan)
run('store',id,'quiescentSnapshot',input=dict(projects=[],hashes=['b'*64],privileges=[]))
backup=install/'updates'/id/'backup';backup.mkdir(mode=0o700)
dump=backup/'scopesigma-fixture.dump';dump.write_bytes(b'synthetic backup');dump.chmod(0o600)
meta=backup/(dump.name+'.json');meta.write_text(json.dumps(dict(status='COMPLETE',manifestSha256='d'*64,backup=dict(filename=dump.name,bytes=dump.stat().st_size,sha256=hashlib.sha256(dump.read_bytes()).hexdigest()))));meta.chmod(0o600)
run('backup-verify',id);run('prepare',id)
for step in range(1,7):run('step',id,str(step),'completed')
run('swap',id,'target');run('outcome',id,'STOPPED_NEEDS_DECISION')
PYFIXTURE
 record="$fixture/install/updates/u20261113t150000z/update.json"
 update_id=u20261113t150000z
}
recovery_cli() { env PATH="$fixture/bin:$PATH" bash "$fixture/bundle/update.sh" --install-dir "$fixture/install" --yes --allow-test-bundle "$@"; }
case_filter=${2:-all}
if [[ $case_filter == all || $case_filter == restore ]];then
 setup_recovery
 # D-220: a backup stream cut short publishes nothing and leaves no .part; the retry restores.
 : > "$fixture/short-stream"
 if printf 'sd98-fixture\n' | recovery_cli restore "$update_id" > "$fixture/output" 2>&1;then cat "$fixture/output";echo 'FAIL: restore accepted a short backup stream';exit 1;fi
 grep -Fq 'Backup stream incomplete or changed: scopesigma-fixture.dump' "$fixture/output" || { cat "$fixture/output";echo 'FAIL: missing short-stream refusal';exit 1; }
 [[ -z $(ls -A "$fixture/volume") ]] || { ls -la "$fixture/volume";echo 'FAIL: a short stream left files in the backups volume';exit 1; }
 rm -f "$fixture/rehydrated"
 printf 'sd98-fixture\n' | recovery_cli restore "$update_id" > "$fixture/output" 2>&1 || { cat "$fixture/output";exit 1; }
 grep -q 'RESTORED' "$fixture/output" || { cat "$fixture/output";exit 1; }
 for name in scopesigma-fixture.dump scopesigma-fixture.dump.json;do
  cmp -s "$fixture/volume/$name" "$fixture/install/updates/$update_id/backup/$name" && [[ $(stat -c %a "$fixture/volume/$name") == 600 ]] || { echo "FAIL: retry did not publish $name intact with mode 600";exit 1; }
 done
 printf 'PASS: a short backup stream publishes nothing and a retry restores intact files\n'
 printf 'PASS: confirmed restore uses supported Compose flags through a full cutover\n'
 # D-220 regression: a non-root operator's private copy reaches the backups volume
 # through the operator's own shell, never through a root container without capabilities.
 [[ $(cat "$fixture/rehydrated") == $'scopesigma-fixture.dump\nscopesigma-fixture.dump.json' ]] || { cat "$fixture/output";echo 'FAIL: restore did not stream both backup files';exit 1; }
 [[ $(stat -c %u "$fixture/install/updates/$update_id/restore/1/scopesigma-fixture.dump") == "$(id -u)" ]] || { echo 'FAIL: restore copy is not operator-owned';exit 1; }
 printf 'PASS: restore streams the operator-owned copy without root (operator uid %s)\n' "$(id -u)"
fi

if [[ $case_filter == all || $case_filter == path ]];then
 setup_recovery
 mkdir -m 700 "$fixture/colon:install"
 refuses 'Unsupported installation path' env PATH="$fixture/bin:$PATH" bash "$fixture/bundle/update.sh" --install-dir "$fixture/colon:install" --yes
fi

if [[ $case_filter == all || $case_filter == roles ]];then
 setup_recovery
 : > "$fixture/role-changed"
 printf 'sd98-fixture\n' | recovery_cli restore "$update_id" > "$fixture/output" 2>&1 || { cat "$fixture/output";exit 1; }
 [[ -f $fixture/old-roles-repaired ]] || { echo 'FAIL: previous provisioner did not repair cluster role state';exit 1; }
 printf 'PASS: previous migrate repairs changed role attributes before restored privilege equality\n'
fi
if [[ $case_filter == all || $case_filter == early-restore ]];then
 setup_recovery
 node "$root/scripts/release/update-support.mjs" swap "$fixture/install" "$fixture/bundle" "$update_id" previous
 python3 - "$record" <<'EARLY'
import pathlib,json,sys
p=pathlib.Path(sys.argv[1]);r=json.loads(p.read_text());r['steps']={k:v for k,v in r['steps'].items() if int(k)<3};r['files']=dict(previous={},target={});p.write_text(json.dumps(r))
EARLY
 printf 'sd98-fixture\n' | recovery_cli restore "$update_id" > "$fixture/output" 2>&1 || { cat "$fixture/output";exit 1; }
 grep -q 'RESTORED' "$fixture/output" || { cat "$fixture/output";exit 1; }
 printf 'PASS: restore before completed step 3 preserves untouched live files\n'
fi
if [[ $case_filter == all || $case_filter == rollback-request ]];then
 setup_recovery
 recovery_cli resume --rollback > "$fixture/output" 2>&1 || { cat "$fixture/output";exit 1; }
 python3 - "$record" "$fixture/output" <<'REQUEST'
import pathlib,json,sys
r=json.loads(pathlib.Path(sys.argv[1]).read_text());text=pathlib.Path(sys.argv[2]).read_text()
assert r.get('rollbackRequested'),r
assert not r.get('failure'),r.get('failure')
assert 'UPDATE FAILED' not in text,text
assert r['outcome']=='ROLLED_BACK'
REQUEST
 printf 'PASS: operator rollback records the request without a synthetic failure\n'
fi

if [[ $case_filter == all || $case_filter == status ]];then
 setup_recovery
 printf 'status-safety\n' > "$fixture/scenario";: > "$fixture/app-stopped"
 before=$(find "$fixture/install" -type f -exec sha256sum {} \; | sort)
 recovery_cli status > "$fixture/status-1.json" 2> "$fixture/status-1.err" & first=$!
 recovery_cli status > "$fixture/status-2.json" 2> "$fixture/status-2.err" & second=$!
 wait "$first" || { cat "$fixture/status-1.err";exit 1; }
 wait "$second" || { cat "$fixture/status-2.err";exit 1; }
 after=$(find "$fixture/install" -type f -exec sha256sum {} \; | sort)
 [[ $before == "$after" ]] || { echo 'FAIL: concurrent status changed installation';exit 1; }
 grep -q '\"schema\": \"source\"' "$fixture/status-1.json" || { cat "$fixture/status-1.json";exit 1; }
 printf 'status-offline\n' > "$fixture/scenario"
 recovery_cli status > "$fixture/status-offline.json" 2> "$fixture/status-offline.err" || { cat "$fixture/status-offline.err";exit 1; }
 grep -q '\"schema\": \"unknown\"' "$fixture/status-offline.json" || { cat "$fixture/status-offline.json";exit 1; }
 printf 'PASS: concurrent status uses anonymous read-only helpers with app stopped and never starts offline postgres\n'
fi

if [[ $case_filter == all || $case_filter == mid-swap ]];then
 setup_recovery test
 node "$root/scripts/release/update-support.mjs" swap "$fixture/install" "$fixture/bundle" "$update_id" previous
 python3 - "$record" <<'MID'
import json,pathlib,sys
p=pathlib.Path(sys.argv[1]);r=json.loads(p.read_text());r['outcome']=None;r['steps']={k:v for k,v in r['steps'].items() if int(k)<4};r['fileRenames']=[];p.write_text(json.dumps(r))
MID
 rc=0
 env PATH="$fixture/bin:$PATH" SCOPESIGMA_UPDATE_TEST_KILL_AT=step-4-first-file bash "$fixture/bundle/update.sh" --install-dir "$fixture/install" --yes --allow-test-bundle resume > "$fixture/output" 2>&1 || rc=$?
 [[ $rc == 137 ]] || { cat "$fixture/output";echo 'FAIL: expected a mid-swap SIGKILL';exit 1; }
 python3 - "$record" <<'MIDPROOF'
import pathlib,json,hashlib,sys
p=pathlib.Path(sys.argv[1]);r=json.loads(p.read_text());install=p.parents[2]
assert len(r['fileRenames'])==1 and r['fileRenames'][0]['file']=='compose.yaml'
assert hashlib.sha256((install/'compose.yaml').read_bytes()).hexdigest()==r['files']['target']['compose.yaml']
assert hashlib.sha256((install/'manifest.json').read_bytes()).hexdigest()==r['files']['previous']['manifest.json']
MIDPROOF
 recovery_cli resume > "$fixture/output" 2>&1 || { cat "$fixture/output";exit 1; }
 grep -q SUCCESS "$fixture/output" || { cat "$fixture/output";exit 1; }
 printf 'PASS: resume reconciles a real mixed file set after mid-step-4 SIGKILL\n'
fi

if [[ $case_filter == all || $case_filter == failed-rollback ]];then
 setup_recovery
 node "$root/scripts/release/update-support.mjs" step "$fixture/install" "$fixture/bundle" "$update_id" 7 completed
 node "$root/scripts/release/update-support.mjs" swap "$fixture/install" "$fixture/bundle" "$update_id" previous
 recovery_cli resume > "$fixture/output" 2>&1 || { cat "$fixture/output";exit 1; }
 python3 - "$record" "$fixture/install/manifest.json" <<'FORWARD'
import pathlib,json,sys
r=json.loads(pathlib.Path(sys.argv[1]).read_text());m=json.loads(pathlib.Path(sys.argv[2]).read_text())
assert r['outcome']=='SUCCESS' and m['revision']==r['target']['revision']
assert r['resumeReconciliations'] and all(r['steps'][str(n)].get('completed') for n in range(4,8))
FORWARD
 printf 'PASS: resume after failed rollback restores target files and retries target provisioning/probes\n'
fi
