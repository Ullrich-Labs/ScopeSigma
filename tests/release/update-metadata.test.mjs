import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compareVersions, failureRule, appendEnvironment } from '../../scripts/release/update-support.mjs';

test('SemVer release precedence, including numeric and hyphenated prereleases', () => {
  for (const [a,b] of [['0.2.0-rc.1','0.2.0'],['1.0.0-alpha','1.0.0-alpha.1'],['1.0.0-alpha.2','1.0.0-alpha.10'],['1.0.0-9','1.0.0-alpha'],['1.2.3-rc-1','1.2.3'],['0.9.9','0.10.0'],['1.0.0','2.0.0'],['9007199254740992.0.0','9007199254740993.0.0']]) {
    assert.equal(compareVersions(a,b),-1,`${a} < ${b}`);
    assert.equal(compareVersions(b,a),1,`${b} > ${a}`);
  }
  assert.equal(compareVersions('0.2.0','0.2.0'),0);
  for (const invalid of ['01.2.3','1.02.3','1.2.03','1.2.3-01','1.2.3-..','v1.2.3','1.2.3+build']) assert.throws(()=>compareVersions(invalid,'1.0.0'));
});

test('failure rules put acceptance and unknown database state before rollback', () => {
  const rows=[
    ['source','source','ROLLBACK'],['source','changed','REPAIR_PREVIOUS_GRANTS'],['source','unknown','STOPPED_UNKNOWN_STATE'],
    ['migrated','source','STOPPED_NEEDS_DECISION'],['migrated','changed','STOPPED_NEEDS_DECISION'],['migrated','unknown','STOPPED_UNKNOWN_STATE'],
    ['unknown','source','STOPPED_UNKNOWN_STATE'],['unknown','changed','STOPPED_UNKNOWN_STATE'],['unknown','unknown','STOPPED_UNKNOWN_STATE'],
  ];
  for(const [schema,grants,expected] of rows) {
    assert.equal(failureRule(false,schema,grants),expected);
    assert.equal(failureRule(true,schema,grants),'ROLL_FORWARD_ONLY');
  }
});

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
const tool=path.resolve('scripts/release/update-support.mjs');
function identityFixture(t) {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'sd98-metadata-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const install=path.join(dir,'install'), bundle=path.join(dir,'bundle');fs.mkdirSync(install);fs.mkdirSync(bundle);
  const revision='a'.repeat(40),hash='b'.repeat(64),compose='previous compose\n';
  const images=Object.fromEntries(['runtime','migration','operations','postgres'].map(r=>[r,{name:`scopesigma-release-${r}:source`}]));
  const source={formatVersion:1,label:'v0.1.0',releaseStatus:'RELEASE',revision,migrationCount:1,images};
  const target={...source,formatVersion:2,version:'0.2.0',label:'v0.2.0',minimumUpdateFrom:'0.1.0',migrations:[{tag:'0000',hash}],knownSources:[{revision,version:'0.1.0',tag:'v0.1.0',composeSha256:createHash('sha256').update(compose).digest('hex')}],envDefaults:[{key:'NEW_SAFE',kind:'safe-default',value:'UTC'},{key:'NEW_OPTION',kind:'commented-placeholder',value:''}]};
  fs.writeFileSync(path.join(install,'manifest.json'),JSON.stringify(source));fs.writeFileSync(path.join(install,'compose.yaml'),compose);
  fs.writeFileSync(path.join(install,'.env'),'COMPOSE_PROJECT_NAME=sd98-fixture\nSCOPESIGMA_PORT=3409\nSCOPESIGMA_ALLOWED_HOSTS=localhost\nPOSTGRES_PASSWORD=secret\nAPP_DB_PASSWORD=secret\nPURGE_DB_PASSWORD=secret');
  for(const name of ['LICENSE','LICENSING.md','THIRD_PARTY_NOTICES.md']) fs.writeFileSync(path.join(bundle,name),'new '+name);
  const save=()=>fs.writeFileSync(path.join(bundle,'manifest.json'),JSON.stringify(target));save();
  const run=(mode,...args)=>execFileSync(process.execPath,[tool,mode,install,bundle,...args],{encoding:'utf8',stdio:['pipe','pipe','pipe']});
  return {install,bundle,target,source,hash,save,run};
}
test('identity refuses edited compose, unknown v1, missing v2 installation record and invalid version transitions',t=>{
  const f=identityFixture(t);
  assert.equal(JSON.parse(f.run('identity','sd98-fixture')).source.version,'0.1.0');
  for(const [version,diagnostic] of [['0.1.0','same version'],['0.0.9','downgrade']]) {
    f.target.version=version;f.save();assert.throws(()=>f.run('identity','sd98-fixture'),new RegExp(diagnostic));
  }
  f.target.version='0.2.0';f.target.minimumUpdateFrom='0.1.1';f.save();assert.throws(()=>f.run('identity','sd98-fixture'),/intermediate release/);
  f.target.minimumUpdateFrom='0.1.0';f.save();fs.appendFileSync(path.join(f.install,'compose.yaml'),'edited');assert.throws(()=>f.run('identity','sd98-fixture'),/compose.yaml/);
  fs.writeFileSync(path.join(f.install,'compose.yaml'),'previous compose\n');f.target.knownSources=[];f.save();assert.throws(()=>f.run('identity','sd98-fixture'),/Unknown v1 revision/);
  fs.writeFileSync(path.join(f.install,'manifest.json'),JSON.stringify({...f.source,formatVersion:2,version:'0.1.0'}));assert.throws(()=>f.run('identity','sd98-fixture'),/installation.json.*failed install/);
});


test('environment append preserves every existing byte, secrets and commented placeholders',()=>{
  const original='# private\r\nPASSWORD=secret\r\nTIME_ZONE=Europe/Berlin\r\n# OPTIONAL=already suggested';
  const defaults=[{key:'TIME_ZONE',kind:'safe-default',value:'UTC'},{key:'OPTIONAL',kind:'commented-placeholder',value:'other'},{key:'NEW',kind:'safe-default',value:'safe'},{key:'TOKEN',kind:'commented-placeholder',value:''}];
  const result=appendEnvironment(original,defaults,'v0.2.0');
  assert.equal(result.text,original+'\n\n# Added by ScopeSigma v0.2.0\nNEW=safe\n# TOKEN=\n');
  assert.deepEqual(result.keys,['NEW','TOKEN']);
  assert.equal(appendEnvironment(result.text,defaults,'v0.2.0').text,result.text);
  assert.throws(()=>appendEnvironment(original,[{key:'MISSING_SECRET',kind:'generated-secret'}],'v0.2.0'),/cannot generate/);
});
test('private record journals steps and preserves immutable previous and target files',t=>{
  const f=identityFixture(t);fs.writeFileSync(path.join(f.install,'INSTALL.md'),'old documentation');
  for(const name of ['LICENSE','LICENSING.md']) fs.writeFileSync(path.join(f.install,name),'old '+name);
  fs.writeFileSync(path.join(f.bundle,'INSTALL.md'),'new documentation');fs.writeFileSync(path.join(f.bundle,'compose.yaml'),'target compose');
  fs.writeFileSync(path.join(f.bundle,'SHA256SUMS'),'checksums');
  const plan=JSON.parse(f.run('identity','sd98-fixture'));
  const invoke=(mode,args,input='')=>execFileSync(process.execPath,[tool,mode,f.install,f.bundle,...args],{input:typeof input==='string'?input:JSON.stringify(input),encoding:'utf8',stdio:['pipe','pipe','pipe']});
  const id='u20261113t120000z',record=path.join(f.install,'updates',id,'update.json');
  invoke('init',[id,'2026-11-13T00:00:00Z'],plan);
  invoke('step',[id,'1','started']);invoke('store',[id,'quiescentSnapshot'],{projects:[],hashes:[f.hash],privileges:[]});invoke('step',[id,'1','completed']);
  invoke('prepare',[id]);
  let r=JSON.parse(fs.readFileSync(record));assert.equal(r.steps['1'].completed!==undefined,true);
  assert.equal(r.files.previous['installation.json'],'absent');assert.equal(fs.statSync(record).mode&0o777,0o600);
  assert.equal(r.files.previous['THIRD_PARTY_NOTICES.md'],'absent');
  const previous=fs.readFileSync(path.join(f.install,'updates',id,'previous','.env'));
  invoke('swap',[id,'target']);assert.deepEqual(fs.readFileSync(path.join(f.install,'.env')).subarray(0,previous.length),previous);
  for(const name of ['LICENSE','LICENSING.md','THIRD_PARTY_NOTICES.md']) assert.equal(fs.readFileSync(path.join(f.install,name),'utf8'),'new '+name);
  invoke('swap',[id,'previous']);assert.deepEqual(fs.readFileSync(path.join(f.install,'.env')),previous);assert.equal(fs.existsSync(path.join(f.install,'installation.json')),false);
  for(const name of ['LICENSE','LICENSING.md']) assert.equal(fs.readFileSync(path.join(f.install,name),'utf8'),'old '+name);
  assert.equal(fs.existsSync(path.join(f.install,'THIRD_PARTY_NOTICES.md')),false);
  fs.appendFileSync(path.join(f.install,'updates',id,'target','compose.yaml'),'tampered');assert.throws(()=>invoke('swap',[id,'target']),/checksum/);
});

test('post-failure classification rereads both dimensions and keeps changed-column evidence',t=>{
  const f=identityFixture(t);f.target.migrations.push({tag:'0001',hash:'c'.repeat(64)});f.target.migrationCount=2;f.save();
  fs.writeFileSync(path.join(f.bundle,'SHA256SUMS'),'checksums');
  const invoke=(mode,args,input='')=>execFileSync(process.execPath,[tool,mode,f.install,f.bundle,...args],{input:typeof input==='string'?input:JSON.stringify(input),encoding:'utf8',stdio:['pipe','pipe','pipe']}).trim();
  const id='u20261113t130000z',plan=JSON.parse(f.run('identity','sd98-fixture'));
  invoke('init',[id,'2026-11-13T00:00:00Z'],plan);
  const source={projects:[{id:'00000000-0000-7000-8000-000000000001',change_sequence:'4'}],hashes:[f.hash],privileges:[['column','public.projects.hidden',['scopesigma_app=w/scopesigma_owner']]]};
  invoke('store',[id,'quiescentSnapshot'],source);
  assert.equal(invoke('classify',[id],source),'ROLLBACK');
  assert.equal(invoke('classify',[id],{...source,privileges:[['column','public.projects.hidden',null]]}),'REPAIR_PREVIOUS_GRANTS');
  assert.equal(invoke('classify',[id],{...source,hashes:[f.hash,'c'.repeat(64)]}),'STOPPED_NEEDS_DECISION');
  assert.equal(invoke('classify',[id],{...source,hashes:['d'.repeat(64)]}),'STOPPED_UNKNOWN_STATE');
  assert.equal(invoke('classify',[id],'connection response lost'),'STOPPED_UNKNOWN_STATE');
  assert.throws(()=>invoke('continuity',[id],{...source,projects:[{...source.projects[0],change_sequence:'5'}]}),/continuity/);
  invoke('store',[id,'ACCEPTED'],true);
  assert.equal(invoke('classify',[id],'connection response lost'),'ROLL_FORWARD_ONLY');
  const r=JSON.parse(fs.readFileSync(path.join(f.install,'updates',id,'update.json')));
  assert.equal(r.stateObservations.length,6);
  assert.equal(r.stateObservations[1].grants,'changed');
  assert.equal(r.quiescentSnapshot.projects[0].change_sequence,'4');
});

test('cleanup advice names only older versioned images and never executes a removal',t=>{
  const f=identityFixture(t);fs.writeFileSync(path.join(f.bundle,'SHA256SUMS'),'checksums');
  const invoke=(mode,args,input='')=>execFileSync(process.execPath,[tool,mode,f.install,f.bundle,...args],{input:typeof input==='string'?input:JSON.stringify(input),encoding:'utf8',stdio:['pipe','pipe','pipe']});
  const id='u20261113t140000z';invoke('init',[id,'2026-11-13T00:00:00Z'],JSON.parse(f.run('identity','sd98-fixture')));
  const old=`scopesigma-release-runtime:v0.0.9-${'e'.repeat(40)}`;
  const advice=invoke('image-cleanup',[id],[old,`scopesigma-release-runtime:v0.1.0-${'a'.repeat(40)}`,`scopesigma-release-runtime:v1.0.0-${'b'.repeat(40)}`,'some-other-image:latest','scopesigma-release-operations:test-local'].join('\n'));
  assert.match(advice,/docker image rm --/);assert.match(advice,new RegExp(old));
  assert.doesNotMatch(advice,/v0\.1\.0|v1\.0\.0|some-other-image|test-local/);
});

test('v2 identity requires exact installation-record agreement and target env keys cannot be exported',t=>{
  const f=identityFixture(t),source={...f.source,formatVersion:2,version:'0.1.0',migrations:f.target.migrations};
  fs.writeFileSync(path.join(f.install,'manifest.json'),JSON.stringify(source));
  const hash=name=>createHash('sha256').update(fs.readFileSync(path.join(f.install,name))).digest('hex');
  const record={formatVersion:1,version:'0.1.0',label:'v0.1.0',releaseStatus:'RELEASE',revision:source.revision,projectName:'sd98-fixture',composeSha256:hash('compose.yaml'),manifestSha256:hash('manifest.json'),installedAt:'2026-11-01T00:00:00Z'};
  const save=()=>fs.writeFileSync(path.join(f.install,'installation.json'),JSON.stringify(record),{mode:0o600});save();
  assert.equal(JSON.parse(f.run('identity','sd98-fixture')).source.version,'0.1.0');
  record.manifestSha256='0'.repeat(64);save();assert.throws(()=>f.run('identity','sd98-fixture'),/disagree/);
  assert.throws(()=>execFileSync(process.execPath,[tool,'overrides',f.install,f.bundle],{input:'NEW_SAFE\n',encoding:'utf8',stdio:['pipe','pipe','pipe']}),/exported .env key/);
});

test('commented safe defaults remain missing and are appended as active keys',()=>{
  const before='# TIME_ZONE=Europe/Berlin\r\nPASSWORD=unchanged';
  const r=appendEnvironment(before,[{key:'TIME_ZONE',kind:'safe-default',value:'UTC'}],'v0.2.0');
  assert.equal(r.text,before+'\n\n# Added by ScopeSigma v0.2.0\nTIME_ZONE=UTC\n');
  assert.deepEqual(r.keys,['TIME_ZONE']);
});

test('stale PID-1 temp files cannot poison journals, classification or file reconciliation',t=>{
  const f=identityFixture(t);for(const dir of [f.install,f.bundle])fs.writeFileSync(path.join(dir,'INSTALL.md'),'docs');
  fs.writeFileSync(path.join(f.bundle,'compose.yaml'),'target compose');fs.writeFileSync(path.join(f.bundle,'SHA256SUMS'),'sums');
  const invoke=(mode,args,input='',failWrite=false)=>execFileSync(process.execPath,['--input-type=module','-e',`import fs from 'node:fs'; Object.defineProperty(process,'pid',{value:1}); ${failWrite?"fs.writeFileSync=()=>{throw Error('injected filesystem write failure')};":''} await import(${JSON.stringify(tool)});`,tool,mode,f.install,f.bundle,...args],{input:typeof input==='string'?input:JSON.stringify(input),encoding:'utf8',stdio:['pipe','pipe','pipe']});
  const id='u20261113t150000z';invoke('init',[id,'2026-11-13T00:00:00Z'],JSON.parse(f.run('identity','sd98-fixture')));
  const dir=path.join(f.install,'updates',id);fs.writeFileSync(path.join(dir,'update.json.tmp-1'),'stale');
  invoke('step',[id,'1','started']);
  invoke('store',[id,'quiescentSnapshot'],{projects:[],hashes:[f.hash],privileges:[]});
  assert.equal(invoke('classify',[id],{projects:[],hashes:[f.hash],privileges:[]}).trim(),'ROLLBACK');
  invoke('prepare',[id]);fs.writeFileSync(path.join(f.install,'compose.yaml.tmp-1'),'stale');
  invoke('swap',[id,'target']);invoke('swap',[id,'previous']);
  assert.throws(()=>invoke('step',[id,'2','started'],'',true),/injected filesystem/);
  assert.deepEqual(fs.readdirSync(dir).filter(n=>n.startsWith('update.json.tmp-')),['update.json.tmp-1']);
  invoke('step',[id,'2','started']);
});

test('admission streams a snapshot larger than 200 KB without argv data',t=>{
  const f=identityFixture(t),plan=JSON.parse(f.run('identity','sd98-fixture'));
  const database={projects:Array.from({length:4000},(_,i)=>({id:`00000000-0000-7000-8000-${String(i).padStart(12,'0')}`,change_sequence:'1234567890123456'})),hashes:[f.hash],privileges:[]};
  const about={releaseLabel:'v0.1.0',sourceRevision:f.source.revision,migration:{status:'available',appliedCount:1}};
  const input=JSON.stringify({plan,database,about});assert.ok(Buffer.byteLength(input)>200000);
  const result=JSON.parse(execFileSync(process.execPath,[tool,'admit',f.install,f.bundle],{input,encoding:'utf8',maxBuffer:2*1024*1024,stdio:['pipe','pipe','pipe']}));
  assert.equal(result.preflightSnapshot.projects.length,4000);assert.equal(result.migrationsToApply.length,0);
});

test('a pre-snapshot failure can classify against the preflight baseline without inventing a quiescent snapshot',t=>{
  const f=identityFixture(t);fs.writeFileSync(path.join(f.bundle,'SHA256SUMS'),'sums');
  const preflightSnapshot={projects:[],hashes:[f.hash],privileges:[]};
  const plan={...JSON.parse(f.run('identity','sd98-fixture')),preflightSnapshot};
  const invoke=(mode,args,input='')=>execFileSync(process.execPath,[tool,mode,f.install,f.bundle,...args],{input:typeof input==='string'?input:JSON.stringify(input),encoding:'utf8',stdio:['pipe','pipe','pipe']}).trim();
  const id='u20261113t160000z';invoke('init',[id,'2026-11-13T00:00:00Z'],plan);
  assert.equal(invoke('classify',[id],preflightSnapshot),'ROLLBACK');
  assert.equal(invoke('continuity',[id],preflightSnapshot),'[]');
  const r=JSON.parse(fs.readFileSync(path.join(f.install,'updates',id,'update.json')));
  assert.equal(r.quiescentSnapshot,null);assert.deepEqual(r.preflightSnapshot.hashes,[f.hash]);
});


test('current configuration is idempotent and needs no Staffing placeholder (D-209)',()=>{
  const defaults=JSON.parse(fs.readFileSync('scripts/release/env-defaults.json','utf8'));
  const staffingPlaceholder="# STAFFING_EVIDENCE_DIR=\n";
  const configuration=`COMPOSE_PROJECT_NAME=sd98-env
SCOPESIGMA_PORT=3409
SCOPESIGMA_BIND_ADDRESS=127.0.0.1
SCOPESIGMA_ALLOWED_HOSTS=localhost
POSTGRES_PASSWORD=synthetic-owner
APP_DB_PASSWORD=synthetic-app
PURGE_DB_PASSWORD=synthetic-purge
SCOPESIGMA_TIME_ZONE=UTC
# Super admin starts disabled. See INSTALL.md for private password-hash setup.
SCOPESIGMA_ADMIN_PASSWORD_HASH=
# Optional new-issue URL. Unset means the ScopeΣ GitHub new-issue page.
# SCOPESIGMA_BUG_REPORT_URL=
`;
  for(const product of ['ScopeΣ','ScopeSigma']) {
    const legacy=`# ${product} private installation configuration. Do not share or commit.\n${configuration}`;
    assert.deepEqual(appendEnvironment(legacy,defaults,'v0.6.0').keys,[]);
    const installed=legacy+staffingPlaceholder;
    const first=appendEnvironment(installed,defaults,'v0.6.0');
    assert.equal(first.text,installed);assert.deepEqual(first.keys,[]);
    assert.deepEqual(appendEnvironment(first.text,defaults,'v0.3.0'),first);
    const future=[...defaults,{key:'NEW_SAFE',kind:'safe-default',value:'safe'},{key:'NEW_OPTION',kind:'commented-placeholder',value:''}];
    const upgraded=appendEnvironment(installed,future,'v0.3.0');
    assert.deepEqual(upgraded.keys,['NEW_SAFE','NEW_OPTION']);
    assert.ok(upgraded.text.startsWith(installed));
    assert.equal(appendEnvironment(upgraded.text,future,'v0.4.0').text,upgraded.text);
    assert.deepEqual(appendEnvironment(upgraded.text,future,'v0.4.0').keys,[]);
  }
});

function recoveryFixture(t) {
  const f=identityFixture(t);
  fs.writeFileSync(path.join(f.install,'INSTALL.md'),'old documentation');
  fs.writeFileSync(path.join(f.bundle,'INSTALL.md'),'new documentation');
  fs.writeFileSync(path.join(f.bundle,'compose.yaml'),'target compose');
  fs.writeFileSync(path.join(f.bundle,'SHA256SUMS'),'checksums');
  f.id='u20261113t150000z';
  f.invoke=(mode,args=[],input='')=>execFileSync(process.execPath,[tool,mode,f.install,f.bundle,...args],{input:typeof input==='string'?input:JSON.stringify(input),encoding:'utf8',stdio:['pipe','pipe','pipe']}).trim();
  const plan=JSON.parse(f.run('identity','sd98-fixture'));
  f.invoke('init',[f.id,'2026-11-13T00:00:00Z','false'],plan);
  f.record=path.join(f.install,'updates',f.id,'update.json');
  f.snapshot={projects:[],hashes:[f.hash],privileges:[]};
  f.invoke('store',[f.id,'quiescentSnapshot'],f.snapshot);
  return f;
}
test('status reports unfinished step and fresh database classification without changing private records',t=>{
  const f=recoveryFixture(t);f.invoke('step',[f.id,'2','started']);
  const before=fs.readFileSync(f.record);
  const status=JSON.parse(f.invoke('status',[],{database:f.snapshot,databases:['scopesigma'],writers:false}));
  assert.equal(status.updateId,f.id);assert.equal(status.pendingStep,'2');
  assert.equal(status.databaseState.schema,'source');assert.equal(status.nextCommand,'resume');
  assert.deepEqual(fs.readFileSync(f.record),before);
});
test('resume admits only same bundle, and from completed copies requires both sets and each live file',t=>{
  const f=recoveryFixture(t);
  assert.equal(JSON.parse(f.invoke('resume-admit',[f.id])).prepared,false);
  fs.writeFileSync(path.join(f.bundle,'SHA256SUMS'),'different bundle');
  assert.throws(()=>f.invoke('resume-admit',[f.id]),/same target bundle/);
  fs.writeFileSync(path.join(f.bundle,'SHA256SUMS'),'checksums');
  f.invoke('prepare',[f.id]);f.invoke('step',[f.id,'3','completed']);
  fs.copyFileSync(path.join(f.install,'updates',f.id,'target','compose.yaml'),path.join(f.install,'compose.yaml'));
  assert.equal(JSON.parse(f.invoke('resume-admit',[f.id])).prepared,true,'a mixed previous/target set with recorded absence is recoverable');
  f.invoke('swap',[f.id,'target']);
  assert.equal(JSON.parse(f.invoke('resume-admit',[f.id])).prepared,true);
  fs.appendFileSync(path.join(f.install,'compose.yaml'),'edited');
  assert.throws(()=>f.invoke('resume-admit',[f.id]),/neither/);
  fs.writeFileSync(path.join(f.install,'compose.yaml'),'target compose');
  fs.appendFileSync(path.join(f.install,'updates',f.id,'previous','.env'),'edited');
  assert.throws(()=>f.invoke('resume-admit',[f.id]),/checksum/);
});
test('confirmed restore refuses acceptance and unverified or inadmissible records; attempts never reuse names',t=>{
  const f=recoveryFixture(t);
  assert.throws(()=>f.invoke('restore-admit',[f.id],{database:f.snapshot}),/STOPPED_NEEDS_DECISION|migrated/);
  f.invoke('outcome',[f.id,'STOPPED_NEEDS_DECISION']);
  assert.throws(()=>f.invoke('restore-admit',[f.id],{database:f.snapshot}),/verified backup/);
  const dir=path.join(f.install,'updates',f.id,'backup');fs.mkdirSync(dir);
  const bytes=Buffer.from('synthetic backup'),sha=createHash('sha256').update(bytes).digest('hex');
  fs.writeFileSync(path.join(dir,'scopesigma-test.dump'),bytes);
  fs.writeFileSync(path.join(dir,'scopesigma-test.dump.json'),JSON.stringify({status:'COMPLETE',backup:{filename:'scopesigma-test.dump',bytes:bytes.length,sha256:sha}}));
  f.invoke('backup-verify',[f.id]);
  assert.equal(JSON.parse(f.invoke('restore-admit',[f.id],{database:f.snapshot})).projectName,'sd98-fixture');
  const a=JSON.parse(f.invoke('restore-attempt',[f.id],[]));
  const b=JSON.parse(f.invoke('restore-attempt',[f.id],[a.targetDatabase]));
  assert.equal(a.targetDatabase,'scopesigma_restore_u20261113t150000z_1');
  assert.equal(b.targetDatabase,'scopesigma_restore_u20261113t150000z_2');
  f.invoke('store',[f.id,'ACCEPTED'],true);
  assert.throws(()=>f.invoke('restore-admit',[f.id],{database:f.snapshot}),/ACCEPTED/);
});
test('restore recovery rejects unsafe recorded database names before issuing a cutover action',t=>{
  const f=recoveryFixture(t),r=JSON.parse(fs.readFileSync(f.record));
  r.restoreAttempts=[{attempt:1,targetDatabase:'scopesigma_restore_unsafe";drop database scopesigma;--',failedDatabase:'scopesigma_failed_'+f.id,status:'STARTED',renames:[]}];
  fs.writeFileSync(f.record,JSON.stringify(r));
  assert.throws(()=>f.invoke('restore-last',[f.id]),/Invalid restore database identity/);
});
test('restore cutover reconciles lost rename journal writes using durable database OIDs',t=>{
  const f=recoveryFixture(t),r=JSON.parse(fs.readFileSync(f.record));
  const a={attempt:1,targetDatabase:'scopesigma_restore_'+f.id+'_1',failedDatabase:'scopesigma_failed_'+f.id,status:'PASS',receipt:{file:'receipt.json'},renames:[],sourceOid:'100',targetOid:'200'};
  r.restoreAttempts=[a];fs.writeFileSync(f.record,JSON.stringify(r));
  const catalog=(source,target)=>[{name:source,oid:'100'},{name:target,oid:'200'}];
  assert.equal(f.invoke('restore-action',[f.id],catalog('scopesigma',a.targetDatabase)),'preserve');
  assert.equal(f.invoke('restore-action',[f.id],catalog(a.failedDatabase,a.targetDatabase)),'promote');
  assert.equal(f.invoke('restore-action',[f.id],catalog(a.failedDatabase,'scopesigma')),'finish');
  assert.throws(()=>f.invoke('restore-action',[f.id],[{name:'scopesigma',oid:'300'},{name:a.targetDatabase,oid:'200'}]),/identity is missing/);
  assert.throws(()=>f.invoke('restore-action',[f.id],catalog('unrecognized',a.targetDatabase)),/Ambiguous/);
});
test('restore reconciles its temporary function default only when absent from the source snapshot',t=>{
  const f=recoveryFixture(t);
  assert.equal(f.invoke('restore-defaults-sql',[f.id]),'alter default privileges for role scopesigma_owner grant execute on functions to public;');
  f.invoke('store',[f.id,'quiescentSnapshot'],{...f.snapshot,privileges:[['default','scopesigma_owner..f',['scopesigma_owner=X/scopesigma_owner']]]});
  assert.equal(f.invoke('restore-defaults-sql',[f.id]),'');
});
test('only a PASS receipt bound to backup, target, stored facts and application role permits restore cutover',t=>{
  const f=recoveryFixture(t),dir=path.join(f.install,'updates',f.id,'backup');fs.mkdirSync(dir);
  const bytes=Buffer.from('synthetic backup'),sha=createHash('sha256').update(bytes).digest('hex');
  fs.writeFileSync(path.join(dir,'scopesigma-test.dump'),bytes);
  fs.writeFileSync(path.join(dir,'scopesigma-test.dump.json'),JSON.stringify({status:'COMPLETE',manifestSha256:'d'.repeat(64),backup:{filename:'scopesigma-test.dump',bytes:bytes.length,sha256:sha}}));
  f.invoke('backup-verify',[f.id]);const a=JSON.parse(f.invoke('restore-attempt',[f.id],[]));f.invoke('restore-copy',[f.id]);
  assert.throws(()=>f.invoke('restore-action',[f.id],[]),/Verified restore identities/);
  assert.throws(()=>f.invoke('restore-receipt',[f.id]),/No single PASS/);
  const receipt={formatVersion:1,status:'PASS',backup:{filename:'scopesigma-test.dump',sha256:sha},source:{databaseName:'scopesigma'},target:{host:'postgres',port:5432,databaseName:a.targetDatabase},verification:{basis:'STORED_DATA_V1',manifestSha256:'d'.repeat(64),storedFactsSha256:'e'.repeat(64)},applicationRole:{name:'scopesigma_app',verified:true}};
  const file=path.join(f.install,'updates',f.id,'restore','1','scopesigma-test.dump.restore-'+a.targetDatabase+'-receipt.json');
  for(const invalid of [{...receipt,status:'FAIL'},{...receipt,backup:{...receipt.backup,sha256:'0'.repeat(64)}},{...receipt,target:{...receipt.target,databaseName:'scopesigma_restore_wrong'}},{...receipt,applicationRole:{name:'wrong_role',verified:true}}]) {
    fs.writeFileSync(file,JSON.stringify(invalid));assert.throws(()=>f.invoke('restore-receipt',[f.id]),/receipt does not match/);
  }
  fs.writeFileSync(file,JSON.stringify(receipt));f.invoke('restore-receipt',[f.id]);
  const catalog=[{name:'scopesigma',oid:'100'},{name:a.targetDatabase,oid:'200'}];f.invoke('restore-identities',[f.id],catalog);
  assert.equal(f.invoke('restore-action',[f.id],catalog),'preserve');
});
test('resume restages target files and postgres and retries provisioning after a failed rollback',t=>{
 const f=recoveryFixture(t);f.invoke('prepare',[f.id]);
 for(let step=1;step<=7;step++)f.invoke('step',[f.id,String(step),'completed']);
 f.invoke('swap',[f.id,'previous']);
 const before=JSON.parse(f.invoke('status',[],{database:f.snapshot,databases:['scopesigma'],writers:false}));
 assert.equal(before.resumeReconcilesTarget,true);
 f.invoke('resume-reconcile',[f.id],{postgresImageId:'sha256:old'});
 let r=JSON.parse(fs.readFileSync(f.record));
 for(let step=4;step<=7;step++)assert.equal(Boolean(r.steps[step]?.completed),false);
 assert.ok(r.steps['3'].completed);
 f.invoke('swap',[f.id,'target']);
 for(let step=4;step<=7;step++)f.invoke('step',[f.id,String(step),'completed']);
 // Identical previous/target bytes (for example an unchanged .env) do not force replay.
 f.invoke('resume-reconcile',[f.id],{postgresImageId:r.images.target.postgres.id??null});
 r=JSON.parse(fs.readFileSync(f.record));assert.ok(r.steps['7'].completed);
});
test('status shares restore admission and distinguishes retryable attempts from resumable cutovers',t=>{
 const f=recoveryFixture(t);
 const show=()=>JSON.parse(f.invoke('status',[],{database:f.snapshot,databases:['scopesigma'],writers:false}));
 assert.ok(Object.values(show().files).every(value=>value==='untouched'));
 let r=JSON.parse(fs.readFileSync(f.record));r.outcome='STOPPED_NEEDS_DECISION';r.backupVerified=true;r.backup={};fs.writeFileSync(f.record,JSON.stringify(r));
 assert.ok(show().allowedCommands.includes(`restore ${f.id}`));
 r.restoreAttempts=[{attempt:1,targetDatabase:`scopesigma_restore_${f.id}_1`,failedDatabase:`scopesigma_failed_${f.id}`,status:'STARTED',renames:[]}];fs.writeFileSync(f.record,JSON.stringify(r));
 assert.equal(show().nextCommand,`restore ${f.id}`);
 assert.ok(!show().allowedCommands.includes('resume'));
 r.ACCEPTED=true;fs.writeFileSync(f.record,JSON.stringify(r));assert.deepEqual(show().allowedCommands,['resume']);
});
test('restore attempts skip preserved database names returned as PostgreSQL catalogue rows',t=>{
 const f=recoveryFixture(t),r=JSON.parse(fs.readFileSync(f.record));r.backupVerified=true;r.backup={};fs.writeFileSync(f.record,JSON.stringify(r));
 const a=JSON.parse(f.invoke('restore-attempt',[f.id],[{name:`scopesigma_restore_${f.id}_1`,oid:'200'},{name:`scopesigma_failed_${f.id}`,oid:'100'}]));
 assert.equal(a.targetDatabase,`scopesigma_restore_${f.id}_2`);
});
test('resume reconciles PostgreSQL image drift even when every live file is target',t=>{
 const f=recoveryFixture(t);f.invoke('prepare',[f.id]);f.invoke('step',[f.id,'3','completed']);f.invoke('swap',[f.id,'target']);
 for(let step=4;step<=7;step++)f.invoke('step',[f.id,String(step),'completed']);
 let r=JSON.parse(fs.readFileSync(f.record));r.images.target.postgres.id='sha256:'+'e'.repeat(64);fs.writeFileSync(f.record,JSON.stringify(r));
 const observation={database:f.snapshot,databases:['scopesigma'],writers:false,postgresImageId:'sha256:'+'f'.repeat(64)};
 assert.equal(JSON.parse(f.invoke('status',[],observation)).resumeReconcilesTarget,true);
 f.invoke('resume-reconcile',[f.id],observation);
 r=JSON.parse(fs.readFileSync(f.record));assert.equal(Boolean(r.steps['5']?.completed),false);assert.equal(Boolean(r.steps['7']?.completed),false);
});
test('status exposes the same bundle admission refusal as resume instead of advising an impossible command',t=>{
 const f=recoveryFixture(t);fs.writeFileSync(path.join(f.bundle,'SHA256SUMS'),'other bundle');
 const state=JSON.parse(f.invoke('status',[],{database:f.snapshot,databases:['scopesigma'],writers:false}));
 assert.match(state.admissionError,/same target bundle/);
 assert.ok(!state.allowedCommands.includes('resume'));
 assert.throws(()=>f.invoke('resume-admit',[f.id]),/same target bundle/);
});
