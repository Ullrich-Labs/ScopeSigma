// Executed with the checked target runtime's Node; no host JavaScript prerequisite.
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';

const requireThat = (ok, message) => { if (!ok) throw Error(message); };
const semver = /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(-(0|[1-9][0-9]*|[0-9]*[A-Za-z-][0-9A-Za-z-]*)(\.(0|[1-9][0-9]*|[0-9]*[A-Za-z-][0-9A-Za-z-]*))*)?$/;
export function compareVersions(a, b) {
  requireThat(semver.test(a) && semver.test(b), 'Invalid SemVer version (build metadata is not supported).');
  const split = v => { const i=v.indexOf('-'); return [v.slice(0,i<0?v.length:i).split('.').map(BigInt),i<0?null:v.slice(i+1).split('.')]; };
  const [ac,ap]=split(a),[bc,bp]=split(b);
  const cmp=(x,y)=>x<y?-1:x>y?1:0;
  for(let i=0;i<3;i++) if(ac[i]!==bc[i]) return cmp(ac[i],bc[i]);
  if(ap===null || bp===null) return ap===bp?0:ap===null?1:-1;
  for(let i=0;i<Math.max(ap.length,bp.length);i++) {
    if(i===ap.length) return -1;
    if(i===bp.length) return 1;
    if(ap[i]===bp[i]) continue;
    const an=/^[0-9]+$/.test(ap[i]),bn=/^[0-9]+$/.test(bp[i]);
    return an&&bn?cmp(BigInt(ap[i]),BigInt(bp[i])):an!==bn?(an?-1:1):cmp(ap[i],bp[i]);
  }
  return 0;
}
export function failureRule(accepted, schema, grants) {
  if(accepted) return 'ROLL_FORWARD_ONLY';
  if(schema==='unknown'||grants==='unknown') return 'STOPPED_UNKNOWN_STATE';
  if(schema==='migrated') return 'STOPPED_NEEDS_DECISION';
  return grants==='changed'?'REPAIR_PREVIOUS_GRANTS':'ROLLBACK';
}

const digest = b => createHash('sha256').update(b).digest('hex');
function regular(p) { requireThat(fs.lstatSync(p).isFile()&&!fs.lstatSync(p).isSymbolicLink(),`Expected regular file: ${path.basename(p)}`);return p; }
function fileDigest(p) {
  const h=createHash('sha256'),fd=fs.openSync(regular(p),'r'),buffer=Buffer.alloc(1024*1024);
  try {let n;while((n=fs.readSync(fd,buffer,0,buffer.length,null))>0)h.update(buffer.subarray(0,n));}finally{fs.closeSync(fd);}
  return h.digest('hex');
}
function readJSON(p) { try { return JSON.parse(fs.readFileSync(regular(p),'utf8')); } catch { throw Error(`Cannot read valid JSON: ${path.basename(p)}`); } }
function readEnv(p) {
  const text=fs.readFileSync(regular(p),'utf8'),env=new Map();
  for(const line of text.split(/\r?\n/)) {
    if(/^\s*(#|$)/.test(line)) continue;
    const m=/^([A-Z][A-Z0-9_]*)=(.*)$/.exec(line);
    requireThat(m&&!env.has(m[1]),'Invalid or duplicate .env key; use installer-format KEY=value lines.');
    // The installer uses literal, unquoted values. Do not evaluate dotenv expansion.
    env.set(m[1],m[2]);
  }
  return {text,env};
}
function identity(install,bundle,project) {
  const s=readJSON(path.join(install,'manifest.json')),t=readJSON(path.join(bundle,'manifest.json'));
  const {text,env}=readEnv(path.join(install,'.env'));
  requireThat(![...env.keys()].some(k=>/^SCOPED?DELTA_/.test(k)),'This installation still uses legacy (v0.3.0 or earlier) .env keys: run the one-time v0.4.0 cutover (cutover-scopesigma.sh) instead of update.sh. See docs/operations/SELF_HOSTING_REFERENCE.md#cutover-from-v030');
  for(const key of ['COMPOSE_PROJECT_NAME','SCOPESIGMA_PORT','SCOPESIGMA_ALLOWED_HOSTS','POSTGRES_PASSWORD','APP_DB_PASSWORD','PURGE_DB_PASSWORD']) requireThat(env.get(key),`Missing required .env key: ${key}`);
  requireThat(env.get('COMPOSE_PROJECT_NAME')===project,'Installation project name disagrees with .env.');
  requireThat(/^[a-z0-9][a-z0-9_-]{0,62}$/.test(project),'Invalid Compose project name.');
  requireThat(/^[0-9]{1,5}$/.test(env.get('SCOPESIGMA_PORT'))&&Number(env.get('SCOPESIGMA_PORT'))>0&&Number(env.get('SCOPESIGMA_PORT'))<=65535&&Number(env.get('SCOPESIGMA_PORT'))!==3000,'Invalid or reserved installation port.');
  const composeSha256=digest(fs.readFileSync(regular(path.join(install,'compose.yaml'))));
  let version,record=null;
  if(s.formatVersion===1) {
    const known=t.knownSources.find(e=>e.revision===s.revision);
    requireThat(known,'Unknown v1 revision; this release cannot identify the installation.');
    requireThat(known.composeSha256===composeSha256,'Installed compose.yaml was edited; local edits are not supported.');
    requireThat(s.label===known.tag&&s.releaseStatus==='RELEASE','Installed manifest disagrees with the known source.');version=known.version;
  } else {
    requireThat(s.formatVersion===2,'Unsupported installed manifest format.');
    requireThat(fs.existsSync(path.join(install,'installation.json')),'Missing installation.json for v2 installation (possible failed install); refusing update.');
    record=readJSON(path.join(install,'installation.json'));
    requireThat(record.composeSha256===composeSha256,'Installed compose.yaml was edited; local edits are not supported.');
    requireThat(record.manifestSha256===digest(fs.readFileSync(path.join(install,'manifest.json')))&&record.revision===s.revision&&record.version===s.version&&record.projectName===project&&record.label===s.label&&record.releaseStatus===s.releaseStatus,'Installed manifest and installation.json disagree.');version=s.version;
  }
  requireThat(typeof t.version==='string'&&typeof version==='string','A semantic version is required for updates.');
  const precedence=compareVersions(t.version,version);
  requireThat(precedence!==0,'Target is the same version; refusing update.');
  requireThat(precedence>0,'Target is a downgrade; refusing update.');
  requireThat(compareVersions(version,t.minimumUpdateFrom)>=0,`Install intermediate release v${t.minimumUpdateFrom} first (minimumUpdateFrom).`);
  requireThat(/^[a-f0-9]{40}$/.test(s.revision)&&Number.isInteger(s.migrationCount)&&s.migrationCount>0,'Invalid installed manifest identity.');
  for(const role of ['runtime','migration','operations','postgres']) requireThat(typeof s.images?.[role]?.name==='string'&&new RegExp('^scopesigma-release-'+role+':[A-Za-z0-9._-]+$').test(s.images[role].name),'Invalid installed image reference.');
  const envResult=appendEnvironment(text,t.envDefaults,t.label);
  return {source:{...s,version},target:t,projectName:project,host:env.get('SCOPESIGMA_ALLOWED_HOSTS'),port:env.get('SCOPESIGMA_PORT'),appendedKeys:envResult.keys,unusedKeys:[...env.keys()].filter(k=>!t.envDefaults.some(e=>e.key===k)),postgresChanged:s.images.postgres.name!==t.images.postgres.name,installedAt:record?.installedAt??null};
}
export function appendEnvironment(text,defaults,label) {
  const present=new Set(text.split(/\r?\n/).map(line=>/^\s*([A-Z][A-Z0-9_]*)=/.exec(line)?.[1]).filter(Boolean));
  const commented=new Set(text.split(/\r?\n/).map(line=>/^\s*#\s*([A-Z][A-Z0-9_]*)=/.exec(line)?.[1]).filter(Boolean));
  const missing=defaults.filter(e=>!present.has(e.key)&&!(e.kind==='commented-placeholder'&&commented.has(e.key))),lines=[];
  for(const e of missing) {
    requireThat(['safe-default','commented-placeholder'].includes(e.kind),`Missing required install-time or secret key: ${e.key}; update cannot generate it.`);
    requireThat(/^[A-Z][A-Z0-9_]*$/.test(e.key)&&typeof e.value==='string'&&!/[\r\n$`\\"']/.test(e.value),'Unsafe envDefault; refusing to append.');
    lines.push(`${e.kind==='commented-placeholder'?'# ':''}${e.key}=${e.value}`);
  }
  return {text:lines.length?text+(text.endsWith('\n')?'':'\n')+`\n# Added by ScopeSigma ${label}\n`+lines.join('\n')+'\n':text,keys:missing.map(e=>e.key)};
}


// Stable names and sorted ACL entries avoid catalog OID/array-order noise. Include
// owners and all ACLs, not just table grants: PUBLIC and memberships affect access.
const snapshotSQL = `begin transaction isolation level repeatable read read only;
set local statement_timeout = '15s';
with acl_rows(kind, object, value) as (
 select 'database',datname,jsonb_build_object('owner',pg_get_userbyid(datdba),'acl',(select jsonb_agg(x::text order by x::text) from unnest(datacl) x)) from pg_database where datname=current_database()
 union all select 'schema',nspname,jsonb_build_object('owner',pg_get_userbyid(nspowner),'acl',(select jsonb_agg(x::text order by x::text) from unnest(nspacl) x)) from pg_namespace where nspname !~ '^pg_' and nspname<>'information_schema'
 union all select 'relation',n.nspname||'.'||c.relname,jsonb_build_object('owner',pg_get_userbyid(c.relowner),'acl',(select jsonb_agg(x::text order by x::text) from unnest(c.relacl) x)) from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname !~ '^pg_' and n.nspname<>'information_schema'
 union all select 'column',n.nspname||'.'||c.relname||'.'||a.attname,to_jsonb((select jsonb_agg(x::text order by x::text) from unnest(a.attacl) x)) from pg_attribute a join pg_class c on c.oid=a.attrelid join pg_namespace n on n.oid=c.relnamespace where a.attnum>0 and not a.attisdropped and n.nspname !~ '^pg_' and n.nspname<>'information_schema'
 union all select 'function',p.oid::regprocedure::text,jsonb_build_object('owner',pg_get_userbyid(p.proowner),'acl',(select jsonb_agg(x::text order by x::text) from unnest(p.proacl) x)) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname !~ '^pg_' and n.nspname<>'information_schema'
 union all select 'default',pg_get_userbyid(d.defaclrole)||'.'||coalesce(n.nspname,'')||'.'||d.defaclobjtype::text,to_jsonb((select jsonb_agg(x::text order by x::text) from unnest(d.defaclacl) x)) from pg_default_acl d left join pg_namespace n on n.oid=d.defaclnamespace
 union all select 'role',rolname,jsonb_build_object('super',rolsuper,'inherit',rolinherit,'createrole',rolcreaterole,'createdb',rolcreatedb,'login',rolcanlogin,'replication',rolreplication,'bypassrls',rolbypassrls,'connections',rolconnlimit,'validUntil',rolvaliduntil) from pg_roles where rolname in ('scopesigma_app','scopesigma_purge')
 union all select 'membership',pg_get_userbyid(member)||'.'||pg_get_userbyid(roleid),jsonb_build_object('grantor',pg_get_userbyid(grantor),'admin',admin_option,'inherit',inherit_option,'set',set_option) from pg_auth_members where member in (select oid from pg_roles where rolname in ('scopesigma_app','scopesigma_purge')) or roleid in (select oid from pg_roles where rolname in ('scopesigma_app','scopesigma_purge'))
)
select jsonb_build_object(
 'projects',(select coalesce(jsonb_agg(jsonb_build_object('id',id,'change_sequence',change_sequence::text) order by id),'[]') from projects),
 'hashes',(select coalesce(jsonb_agg(hash order by id),'[]') from drizzle.__drizzle_migrations),
 'privileges',(select coalesce(jsonb_agg(jsonb_build_array(kind,object,value) order by kind,object),'[]') from acl_rows));
commit;`;
async function probe(mode,args) {
  const host=process.env.SCOPESIGMA_ALLOWED_HOSTS;
  requireThat(host,'Probe Host is not configured.');
  const http=await import('node:http');
  const request=(url,h=host)=>new Promise((resolve,reject)=>{
    const req=http.get({hostname:'127.0.0.1',port:3000,path:url,headers:{host:h},timeout:10000},res=>{
      let body='';res.setEncoding('utf8');res.on('data',c=>{body+=c;if(body.length>16*1024*1024)req.destroy(Error('Probe response too large.'));});res.on('error',reject);
      res.on('end',()=>resolve({status:res.statusCode,body}));
    });req.on('timeout',()=>req.destroy(Error('Probe timeout.')));req.on('error',reject);
  });
  let r=await request('/api/health');requireThat(r.status===200&&JSON.parse(r.body).database?.status==='available'&&JSON.parse(r.body).status==='ok','Health probe failed.');
  r=await request('/api/about');requireThat(r.status===200,'About probe failed.');const about=JSON.parse(r.body);
  if(mode==='about') {console.log(JSON.stringify(about));return;}
  const [revision,count,label]=args;
  const projects=JSON.parse(fs.readFileSync(0,'utf8')||'null');
  requireThat(about.sourceRevision===revision&&about.releaseLabel===label&&about.migration?.status==='available'&&about.migration.appliedCount===Number(count),'About identity/count probe failed.');
  r=await request('/');requireThat(r.status===200,'Projects page probe failed.');
  if(projects!==null) {
    r=await request('/api/projects');const list=JSON.parse(r.body);
    requireThat(r.status===200&&Array.isArray(list)&&JSON.stringify(list.map(p=>p.id).sort())===JSON.stringify(projects.map(p=>p.id).sort()),'Project API continuity probe failed.');
  }
  r=await request('/api/health',host==='wrong-host.invalid'?'other-host.invalid':'wrong-host.invalid');
  requireThat(r.status===403&&r.body.includes('HOST_REJECTED'),'Wrong Host probe failed.');
  console.log('PROBE OK health, About, Projects, wrong Host and data continuity');
}

const replaceable=['compose.yaml','manifest.json','INSTALL.md','LICENSE','LICENSING.md','THIRD_PARTY_NOTICES.md','installation.json','.env'];
const now=()=>new Date().toISOString();
function privateDirectory(dir) {
  if(!fs.existsSync(dir)) fs.mkdirSync(dir,{mode:0o700});
  const st=fs.lstatSync(dir);requireThat(st.isDirectory()&&!st.isSymbolicLink()&&(st.mode&0o777)===0o700,'Update directories must be real directories, mode 700.');
}
function atomic(file,bytes) {
  if(fs.existsSync(file)) regular(file);
  const tmp=`${file}.tmp-${randomUUID()}`;
  let fd,created=false;
  try {
    fd=fs.openSync(tmp,'wx',0o600);created=true;
    fs.writeFileSync(fd,bytes);fs.fsyncSync(fd);fs.closeSync(fd);fd=undefined;
    fs.renameSync(tmp,file);
    const dir=fs.openSync(path.dirname(file),'r');try{fs.fsyncSync(dir);}finally{fs.closeSync(dir);}
  } catch(error) {
    if(fd!==undefined) {try{fs.closeSync(fd);}catch{/* Preserve the original failure. */}}
    if(created) {try{fs.unlinkSync(tmp);}catch{/* A successful rename already removed it. */}}
    throw error;
  }
}
function canonicalSnapshot(db) {
  requireThat(Array.isArray(db.projects)&&Array.isArray(db.hashes)&&Array.isArray(db.privileges)&&db.hashes.every(h=>/^[a-f0-9]{64}$/.test(h)),'Unreadable database snapshot.');
  return {...db,privilegeSha256:digest(JSON.stringify(db.privileges))};
}
function updateRecords(install) {
  const dir=path.join(install,'updates');
  if(!fs.existsSync(dir))return [];
  requireThat(fs.lstatSync(dir).isDirectory()&&!fs.lstatSync(dir).isSymbolicLink(),'Invalid updates directory.');
  return fs.readdirSync(dir).sort().map(id=>{
    requireThat(/^u[0-9]{8}t[0-9]{6}z$/.test(id),'Unrecognized update directory.');
    const r=readJSON(path.join(dir,id,'update.json'));
    requireThat(r.updateId===id,'Update record identity mismatch.');return r;
  });
}
function selectedRecord(install,id) {
  const records=updateRecords(install),pending=records.filter(r=>!['SUCCESS','ROLLED_BACK','RESTORED'].includes(r.outcome));
  requireThat(pending.length<=1,'Multiple unfinished updates; manual investigation required.');
  const r=id?records.find(r=>r.updateId===id):pending[0]??records.at(-1);
  requireThat(r,'No update record found.');return r;
}
function observedState(r,input) {
  let schema='unknown',grants='unknown';
  try {
    requireThat(!input.writers,'A writer may still be active.');
    const db=canonicalSnapshot(input.database),baseline=r.quiescentSnapshot??r.preflightSnapshot;
    requireThat(baseline,'No source snapshot.');
    schema=JSON.stringify(db.hashes)===JSON.stringify(baseline.hashes)?'source':r.migrationHashes.target.length>baseline.hashes.length&&JSON.stringify(db.hashes)===JSON.stringify(r.migrationHashes.target)?'migrated':'unknown';
    grants=db.privilegeSha256===baseline.privilegeSha256?'source':'changed';
  } catch {/* A failed read is never proof. */}
  return {schema,grants,rule:failureRule(r.ACCEPTED,schema,grants)};
}
function fileStates(install,r) {
  if(!r.steps['3']?.completed)return Object.fromEntries(replaceable.map(name=>[name,'untouched']));
  return Object.fromEntries(replaceable.map(name=>{
    const p=path.join(install,name),live=fs.existsSync(p)?fileDigest(p):'absent';
    return [name,live===r.files.previous[name]?'previous':live===r.files.target[name]?'target':'neither'];
  }));
}
function validateCopies(install,r) {
  const dir=path.join(install,'updates',r.updateId);
  for(const set of ['previous','target'])for(const name of replaceable) {
    const expected=r.files[set][name],p=path.join(dir,set,name);
    requireThat(expected==='absent'?!fs.existsSync(p):typeof expected==='string'&&fileDigest(p)===expected,'Saved file checksum mismatch; refusing reconciliation.');
  }
  requireThat(Object.values(fileStates(install,r)).every(s=>s!=='neither'),'Live file matches neither previous nor target; refusing reconciliation.');
}
function recoveryAdmission(install,bundle,r) {
  requireThat(!['SUCCESS','ROLLED_BACK','RESTORED'].includes(r.outcome),'Update is already complete.');
  requireThat(digest(fs.readFileSync(regular(path.join(bundle,'SHA256SUMS'))))===r.bundle.sha256sumsSha256,'Recovery requires the same target bundle.');
  const prepared=Boolean(r.steps['3']?.completed);
  if(prepared)validateCopies(install,r);
  else requireThat(!r.steps['4'],'File swap started without complete copies; investigate manually.');
  requireThat(readEnv(path.join(install,'.env')).env.get('COMPOSE_PROJECT_NAME')===r.projectName,'Recovery project identity mismatch.');
  return prepared;
}
function resumeNeedsReconciliation(install,r,input={}) {
  if(!r.steps['3']?.completed||r.ACCEPTED)return false;
  const states=fileStates(install,r),previous=replaceable.some(name=>r.files.previous[name]!==r.files.target[name]&&states[name]==='previous');
  return previous||Boolean(r.images.target.postgres.id&&input.postgresImageId&&input.postgresImageId!==r.images.target.postgres.id);
}
function restoreRefusal(r,state) {
  if(r.ACCEPTED)return 'ACCEPTED: restore refused; roll forward only.';
  if(state.schema==='unknown'||state.grants==='unknown')return 'STOPPED_UNKNOWN_STATE: restore requires a known database state.';
  if(!(r.outcome==='STOPPED_NEEDS_DECISION'||(!r.outcome&&state.schema==='migrated')))return 'Restore requires STOPPED_NEEDS_DECISION or an interrupted migrated update.';
  if(!r.backupVerified||!r.backup)return 'A verified backup is required.';
  return null;
}
function verifiedRestoreReceipt(install,r,a) {
  requireThat(a&&!r.ACCEPTED,'No unaccepted restore attempt.');
  const dir=path.join(install,'updates',r.updateId),folder=path.join(dir,'restore',String(a.attempt));
  const names=fs.readdirSync(folder).filter(n=>n.startsWith(r.backup.dumpFile+'.restore-'+a.targetDatabase+'-')&&n.endsWith('.json'));
  requireThat(names.length===1,'No single PASS restore receipt; retain the target and confirm a new attempt.');
  const receipt=readJSON(path.join(folder,names[0])),metadata=readJSON(path.join(dir,'backup',r.backup.metadataFile));
  requireThat(receipt.status==='PASS'&&receipt.target?.databaseName===a.targetDatabase&&receipt.source?.databaseName==='scopesigma'&&receipt.backup?.filename===r.backup.dumpFile&&receipt.backup.sha256===r.backup.sha256&&receipt.verification?.basis==='STORED_DATA_V1'&&receipt.verification.manifestSha256===metadata.manifestSha256&&/^[a-f0-9]{64}$/.test(receipt.verification.storedFactsSha256)&&receipt.applicationRole?.verified===true&&receipt.applicationRole.name==='scopesigma_app'&&receipt.target.host==='postgres'&&receipt.target.port===5432,'Restore PASS receipt does not match the verified backup/target.');
  return {file:`restore/${a.attempt}/${names[0]}`,sha256:fileDigest(path.join(folder,names[0])),verification:receipt.verification};
}
function status(install,input,bundle) {
  const records=updateRecords(install);
  if(!records.length)return {installed:readJSON(path.join(install,'manifest.json')),updateId:null,nextCommand:'update'};
  const r=selectedRecord(install),state=observedState(r,input),a=r.restoreAttempts.at(-1);
  const restoring=r.outcome!=='RESTORED'&&a&&a.status!=='FAILED';
  let receiptAvailable=false;
  if(restoring)try{verifiedRestoreReceipt(install,r,a);receiptAvailable=true;}catch{/* A failed read never authorizes a cutover. */}
  const finished=['SUCCESS','ROLLED_BACK','RESTORED'].includes(r.outcome),restoreAllowed=!restoreRefusal(r,state),files=fileStates(install,r);
  let allowedCommands;
  if(finished)allowedCommands=['update'];
  else if(r.ACCEPTED)allowedCommands=['resume'];
  else if(restoring)allowedCommands=a.sourceOid||receiptAvailable?['resume']:restoreAllowed?[`restore ${r.updateId}`]:['investigate database/writers, then status'];
  else if(state.schema==='unknown'||state.grants==='unknown')allowedCommands=['investigate database/writers, then status'];
  else {allowedCommands=['resume'];if(state.schema==='source')allowedCommands.push('resume --rollback');if(restoreAllowed)allowedCommands.push(`restore ${r.updateId}`);}
  let admissionError=null;
  if(!finished)try{recoveryAdmission(install,bundle,r);}catch(error){admissionError=error.message;allowedCommands=['resolve recovery admission, then status'];}
  return {installed:readJSON(path.join(install,'manifest.json')),updateId:r.updateId,outcome:r.outcome,ACCEPTED:r.ACCEPTED,
    pendingStep:Object.entries(r.steps).find(([,v])=>v.started&&!v.completed)?.[0]??null,
    files,admissionError,resumeReconcilesTarget:resumeNeedsReconciliation(install,r,input),databaseState:state,
    restoreAttempts:r.restoreAttempts.map(a=>({...a,targetPresent:(input.databases??[]).includes(a.targetDatabase),failedPresent:(input.databases??[]).includes(a.failedDatabase)})),databases:input.databases??[],
    allowedCommands,nextCommand:allowedCommands[0]};
}
function recordOperation(mode,install,bundle,args) {
  const [id,...rest]=args;requireThat(/^u[0-9]{8}t[0-9]{6}z$/.test(id),'Invalid update ID.');
  const updates=path.join(install,'updates');privateDirectory(updates);
  const dir=path.join(updates,id),file=path.join(dir,'update.json');
  if(mode==='init') {
    requireThat(!fs.existsSync(dir),'Update ID already exists; retry in a later second.');privateDirectory(dir);
    const p=JSON.parse(fs.readFileSync(0,'utf8'));
    const identityFields=m=>({version:m.version,label:m.label,revision:m.revision,releaseStatus:m.releaseStatus});
    atomic(file,JSON.stringify({formatVersion:1,updateId:id,startedAt:now(),source:identityFields(p.source),target:identityFields(p.target),projectName:p.projectName,bundle:{fileName:p.target.bundleFileName??null,extractedDirectory:path.basename(bundle),sha256sumsSha256:digest(fs.readFileSync(path.join(bundle,'SHA256SUMS')))},allowTestBundle:rest[1]==='true',migrationHashes:{before:p.preflightSnapshot?.hashes??null,after:null,target:p.target.migrations.map(m=>m.hash)},images:{previous:p.source.images,target:p.target.images},postgresStartedAt:{before:rest[0],after:null},steps:{},files:{previous:{},target:{}},fileRenames:[],preflightSnapshot:p.preflightSnapshot?canonicalSnapshot(p.preflightSnapshot):null,quiescentSnapshot:null,backupVerified:false,ACCEPTED:false,restoreAttempts:[],stateObservations:[],probes:[],appendedEnvKeys:p.appendedKeys,unusedEnvKeys:p.unusedKeys,outcome:null,installedAt:p.installedAt},null,2)+'\n');return;
  }
  privateDirectory(dir);let r=readJSON(file);
  for(const a of r.restoreAttempts) {
    requireThat(Number.isSafeInteger(a.attempt)&&a.attempt>0&&a.targetDatabase===`scopesigma_restore_${id}_${a.attempt}`&&a.failedDatabase===`scopesigma_failed_${id}${a.attempt===1?'':'_'+a.attempt}`&&a.targetDatabase.length<=63&&a.failedDatabase.length<=63,'Invalid restore database identity.');
    if(a.sourceOid||a.targetOid)requireThat(/^[0-9]+$/.test(a.sourceOid)&&/^[0-9]+$/.test(a.targetOid)&&a.sourceOid!==a.targetOid,'Invalid restore database OIDs.');
  }
  const save=()=>atomic(file,JSON.stringify(r,null,2)+'\n');
  if(mode==='restore-admit') {
    const state=observedState(r,JSON.parse(fs.readFileSync(0,'utf8'))),refusal=restoreRefusal(r,state);
    requireThat(!refusal,refusal);
    console.log(JSON.stringify({projectName:r.projectName,backup:r.backup}));return;
  }
  if(mode==='backup-reset') {
    const backup=path.join(dir,'backup');privateDirectory(backup);
    for(const name of fs.readdirSync(backup))fs.unlinkSync(regular(path.join(backup,name)));
    r.backupVerified=false;r.backup=null;save();return;
  }
  if(mode==='restore-pending') {console.log(r.outcome!=='RESTORED'&&r.restoreAttempts.some(a=>a.status!=='FAILED'));return;}
  if(mode==='restore-restored') {console.log(r.restoreAttempts.at(-1)?.status==='RESTORED');return;}
  if(mode==='restore-cutover') {console.log(Boolean(r.restoreAttempts.at(-1)?.sourceOid));return;}
  if(mode==='restore-last') {console.log(JSON.stringify(r.restoreAttempts.at(-1)??null));return;}
  if(mode==='restore-attempt') {
    requireThat(!r.ACCEPTED&&r.backupVerified,'Restore attempt requires an unaccepted verified backup.');
    const catalog=JSON.parse(fs.readFileSync(0,'utf8'));requireThat(Array.isArray(catalog),'Unreadable database catalogue.');
    const names=catalog.map(d=>typeof d==='string'?d:d.name);let number=r.restoreAttempts.length+1,target,failed;
    do {target=`scopesigma_restore_${id}_${number}`;failed=`scopesigma_failed_${id}${number===1?'':'_'+number}`;number++;}while(names.includes(target)||names.includes(failed)||r.restoreAttempts.some(a=>a.targetDatabase===target));
    const a={attempt:number-1,targetDatabase:target,failedDatabase:failed,status:'STARTED',startedAt:now(),renames:[]};
    r.restoreAttempts.push(a);save();console.log(JSON.stringify(a));return;
  }
  if(mode==='restore-copy') {
    requireThat(r.backupVerified&&r.backup,'A verified backup is required.');
    const a=r.restoreAttempts.at(-1);requireThat(a?.status==='STARTED','No started restore attempt.');
    const destination=path.join(dir,'restore');privateDirectory(destination);privateDirectory(path.join(destination,String(a.attempt)));
    for(const name of [r.backup.dumpFile,r.backup.metadataFile])atomic(path.join(destination,String(a.attempt),name),fs.readFileSync(regular(path.join(dir,'backup',name))));
    console.log(r.backup.dumpFile);return;
  }
  if(mode==='restore-receipt') {
    const a=r.restoreAttempts.at(-1),receipt=verifiedRestoreReceipt(install,r,a);a.receipt=receipt;a.status='PASS';save();return;
  }
  if(mode==='restore-identities') {
    const a=r.restoreAttempts.at(-1),catalog=JSON.parse(fs.readFileSync(0,'utf8'));
    requireThat(a?.status==='PASS','PASS receipt required before cutover.');
    const source=catalog.find(d=>d.name==='scopesigma'),target=catalog.find(d=>d.name===a.targetDatabase);
    requireThat(source&&target&&!catalog.some(d=>d.name===a.failedDatabase),'Restore cutover identities are ambiguous.');
    requireThat(!a.sourceOid&&!a.targetOid,'Restore identities are already recorded.');
    a.sourceOid=source.oid;a.targetOid=target.oid;save();return;
  }
  if(mode==='restore-action') {
    const a=r.restoreAttempts.at(-1),catalog=JSON.parse(fs.readFileSync(0,'utf8'));
    requireThat(a?.receipt&&a.sourceOid&&a.targetOid&&!r.ACCEPTED,'Verified restore identities required.');
    const source=catalog.find(d=>d.oid===a.sourceOid),target=catalog.find(d=>d.oid===a.targetOid);
    requireThat(source&&target,'Recorded restore database identity is missing.');
    if(source.name==='scopesigma'&&target.name===a.targetDatabase&&!catalog.some(d=>d.name===a.failedDatabase))console.log('preserve');
    else if(source.name===a.failedDatabase&&target.name===a.targetDatabase&&!catalog.some(d=>d.name==='scopesigma'))console.log('promote');
    else if(source.name===a.failedDatabase&&target.name==='scopesigma')console.log('finish');
    else throw Error('Ambiguous restore renames; keep the installation offline.');return;
  }
  if(mode==='restore-mark') {
    const a=r.restoreAttempts.at(-1);requireThat(a&&!r.ACCEPTED,'No unaccepted restore attempt.');
    requireThat(['preserved','promoted','FAILED','RESTORED'].includes(rest[0]),'Invalid restore marker.');
    if(['preserved','promoted'].includes(rest[0])) {requireThat(a.receipt,'PASS receipt required before renaming.');if(!a.renames.some(v=>v.rename===rest[0]))a.renames.push({rename:rest[0],completed:now()});}
    else a.status=rest[0];save();return;
  }
  if(mode==='restore-defaults-sql') {
    requireThat(r.quiescentSnapshot,'No quiescent source snapshot.');
    // db:restore closes the function-creation window with a global default ACL.
    // Undo only this restore-created difference when the source had no such ACL.
    if(!r.quiescentSnapshot.privileges.some(e=>e[0]==='default'&&e[1]==='scopesigma_owner..f'))console.log('alter default privileges for role scopesigma_owner grant execute on functions to public;');
    return;
  }
  if(mode==='restore-check') {
    const db=canonicalSnapshot(JSON.parse(fs.readFileSync(0,'utf8'))),baseline=r.quiescentSnapshot;
    requireThat(baseline&&JSON.stringify(db.hashes)===JSON.stringify(baseline.hashes)&&db.privilegeSha256===baseline.privilegeSha256,'Restored schema/privilege snapshot does not equal the source.');
    requireThat(JSON.stringify(db.projects)===JSON.stringify(baseline.projects),'Restored project continuity mismatch.');
    r.restoredSnapshot=db;save();console.log(JSON.stringify(db.projects));return;
  }
  if(mode==='resume-reconcile') {
    const input=JSON.parse(fs.readFileSync(0,'utf8'));
    if(resumeNeedsReconciliation(install,r,input)) {
      r.resumeReconciliations??=[];r.resumeReconciliations.push({at:now(),reason:'Previous files or non-target PostgreSQL image',invalidatedSteps:['4','5','6','7']});
      for(const step of ['4','5','6','7'])delete r.steps[step];save();
    }
    return;
  }
  if(mode==='resume-admit') {
    const prepared=recoveryAdmission(install,bundle,r);
    console.log(JSON.stringify({prepared,record:r}));return;
  }
  if(mode==='previous-images') {console.log(Object.values(r.images.previous).map(i=>`${i.name} ${i.id??''}`).join('\n'));return;}
  if(mode==='recovery-fields') {
    console.log([r.source.revision,r.migrationHashes.before?.length??r.preflightSnapshot.hashes.length,r.source.label,r.images.previous.operations.name,r.images.previous.postgres.name!==r.images.target.postgres.name,r.target.revision,r.migrationHashes.target.length,r.target.label,r.postgresStartedAt.before,r.steps['3']?.completed?'true':'false',r.ACCEPTED?'true':'false'].join('\n'));return;
  }
  if(mode==='completed') {console.log(Boolean(r.steps[rest[0]]?.completed));return;}
  if(mode==='accepted') {console.log(r.ACCEPTED===true);return;}
  if(mode==='rollback-requested') {requireThat(!r.ACCEPTED,'ACCEPTED: rollback refused.');r.rollbackRequested={at:now(),requestedBy:'operator'};save();return;}
  if(mode==='failure') {
    r.failure={step:rest[0],exitCode:Number(rest[1]),at:now()};
    if(['7','8'].includes(rest[0]))r.probes.push({container:r.ACCEPTED?'published':'unpublished',status:'FAIL',at:now()});
    save();return;
  }
  if(mode==='step') {
    requireThat(/^[1-9]$/.test(rest[0])&&['started','completed'].includes(rest[1]),'Invalid step marker.');
    r.steps[rest[0]]??={};r.steps[rest[0]][rest[1]]=now();save();
  } else if(mode==='store') {
    const key=rest[0],value=JSON.parse(fs.readFileSync(0,'utf8'));
    requireThat(['quiescentSnapshot','databaseAfter','backup','databaseState','failure','probes','postgresStartedAt','ACCEPTED'].includes(key),'Invalid record field.');
    r[key]=['quiescentSnapshot','databaseAfter'].includes(key)?canonicalSnapshot(value):value;
    if(key==='quiescentSnapshot') r.migrationHashes.before=value.hashes;
    if(key==='databaseAfter') {r.migrationHashes.after=value.hashes;r.targetPrivilegeSnapshot={privileges:r[key].privileges,sha256:r[key].privilegeSha256};}
    save();
  } else if(mode==='prepare') {
    for(const set of ['previous','target']) {const p=path.join(dir,set);privateDirectory(p);if(!r.steps['3']?.completed){fs.rmSync(p,{recursive:true});privateDirectory(p);}}
    for(const name of replaceable) {
      const p=path.join(install,name),dest=path.join(dir,'previous',name);
      if(fs.existsSync(p)) {const bytes=fs.readFileSync(regular(p));atomic(dest,bytes);r.files.previous[name]=digest(bytes);}
      else r.files.previous[name]='absent';
    }
    const m=readJSON(path.join(bundle,'manifest.json'));
    const env=appendEnvironment(fs.readFileSync(path.join(install,'.env'),'utf8'),m.envDefaults,m.label);
    const inst={formatVersion:1,...r.target,projectName:r.projectName,composeSha256:digest(fs.readFileSync(path.join(bundle,'compose.yaml'))),manifestSha256:digest(fs.readFileSync(path.join(bundle,'manifest.json'))),installedAt:r.installedAt,updatedAt:now(),writtenBy:'update.sh'};
    for(const name of replaceable) {
      const bytes=name==='.env'?Buffer.concat([fs.readFileSync(path.join(install,'.env')),Buffer.from(env.text.slice(fs.readFileSync(path.join(install,'.env'),'utf8').length))]):name==='installation.json'?Buffer.from(JSON.stringify(inst,null,2)+'\n'):fs.readFileSync(regular(path.join(bundle,name)));
      atomic(path.join(dir,'target',name),bytes);r.files.target[name]=digest(bytes);
    }
    save();
  } else if(mode==='swap') {
    const set=rest[0];requireThat(['previous','target'].includes(set),'Invalid copy set.');
    if(rest[1])requireThat(rest[1]==='first-file'&&set==='target'&&r.allowTestBundle&&r.target.releaseStatus==='NOT A RELEASE','Partial-swap hook requires an admitted test bundle.');
    // Validate BOTH complete sets before the first live-file mutation.
    for(const check of ['previous','target']) for(const name of replaceable) {
      const expected=r.files[check][name];requireThat(expected==='absent'||(typeof expected==='string'&&digest(fs.readFileSync(regular(path.join(dir,check,name))))===expected),'Saved file checksum mismatch; refusing reconciliation.');
      if(expected==='absent') requireThat(!fs.existsSync(path.join(dir,check,name)),'Absent saved file unexpectedly exists.');
    }
    for(const name of replaceable) {
      if(set==='target'&&name==='.env'&&r.appendedEnvKeys.length===0) continue;
      const dest=path.join(install,name),expected=r.files[set][name];
      if(fs.existsSync(dest)) {
        const live=digest(fs.readFileSync(regular(dest)));
        requireThat([r.files.previous[name],r.files.target[name]].includes(live),'Live file matches neither previous nor target; refusing reconciliation.');
      } else requireThat(r.files.previous[name]==='absent','Unexpected missing live file; refusing reconciliation.');
      if(expected==='absent') {if(fs.existsSync(dest))fs.unlinkSync(dest);}
      else atomic(dest,fs.readFileSync(path.join(dir,set,name)));
      r.fileRenames.push({file:name,set,completed:now()});save();
      if(rest[1]==='first-file')return;
    }
  } else if(mode==='classify') {
    let schema='unknown',grants='unknown';
    try {
      const db=canonicalSnapshot(JSON.parse(fs.readFileSync(0,'utf8')));
      const baseline=r.quiescentSnapshot??r.preflightSnapshot;
      requireThat(baseline,'No source snapshot.');
      if(!r.quiescentSnapshot)r.earlyFailureSnapshot=db;
      schema=JSON.stringify(db.hashes)===JSON.stringify(baseline.hashes)?'source':r.migrationHashes.target.length>baseline.hashes.length&&JSON.stringify(db.hashes)===JSON.stringify(r.migrationHashes.target)?'migrated':'unknown';
      grants=db.privilegeSha256===baseline.privilegeSha256?'source':'changed';
      if(!r.failureDatabase || (grants!=='source' && r.databaseState?.grants==='source'))r.failureDatabase=db;r.databaseAfter=db;r.migrationHashes.after=db.hashes;
    }catch { /* A command response or JSON error is not proof of a database state. */ }
    const state={schema,grants,rule:failureRule(r.ACCEPTED,schema,grants)};r.databaseState=state;r.stateObservations??=[];r.stateObservations.push({...state,observedAt:now()});save();console.log(state.rule);
  } else if(mode==='continuity') {
    const db=canonicalSnapshot(JSON.parse(fs.readFileSync(0,'utf8')));
    requireThat(JSON.stringify(db.projects)===JSON.stringify((r.quiescentSnapshot??r.earlyFailureSnapshot)?.projects),'Database project sequence continuity failed.');console.log(JSON.stringify(db.projects));
  } else if(mode==='target-check') {
    const db=canonicalSnapshot(JSON.parse(fs.readFileSync(0,'utf8')));
    requireThat(JSON.stringify(db.hashes)===JSON.stringify(r.migrationHashes.target),'Applied hashes do not equal the full target migration list.');
  } else if(mode==='backup-verify') {
    const backupDir=path.join(dir,'backup'),files=fs.readdirSync(backupDir);
    const names=files.filter(n=>n.endsWith('.dump'));requireThat(names.length===1&&files.length===2,'Backup copy must be one dump and metadata pair.');
    const dump=names[0],metadata=readJSON(path.join(backupDir,dump+'.json')),bytes=fs.statSync(regular(path.join(backupDir,dump))).size,sha256=fileDigest(path.join(backupDir,dump));
    requireThat(metadata.status==='COMPLETE'&&metadata.backup.filename===dump&&metadata.backup.bytes===bytes&&metadata.backup.sha256===sha256,'Backup copy checksum or metadata mismatch.');
    if(r.backupVerified)requireThat(r.backup.sha256===sha256&&r.backup.metadataSha256===digest(fs.readFileSync(path.join(backupDir,dump+'.json'))),'Verified backup changed since the update.');
    r.backup={dumpFile:dump,metadataFile:dump+'.json',bytes,sha256,metadataSha256:digest(fs.readFileSync(path.join(backupDir,dump+'.json'))),copyPath:`updates/${id}/backup/`};r.backupVerified=true;save();
  } else if(mode==='image-cleanup') {
    const keep=new Set([...Object.values(r.images.previous),...Object.values(r.images.target)].map(i=>i.name));
    const eligible=fs.readFileSync(0,'utf8').trim().split('\n').filter(name=>{
      const match=/^scopesigma-release-(?:runtime|migration|operations|postgres):(v.+)-[a-f0-9]{40}$/.exec(name);
      if(!match||keep.has(name))return false;
      try{return compareVersions(match[1].slice(1),r.source.version)<0;}catch{return false;}
    }).sort();
    console.log(eligible.length?'Review other installations first; remove these older image references manually if unused:\n  docker image rm -- '+eligible.join(' '):'No older versioned release images found; current and previous image sets are kept.');
  } else if(mode==='outcome') {
    requireThat(['SUCCESS','ROLLED_BACK','RESTORED','STOPPED_UNKNOWN_STATE','STOPPED_NEEDS_DECISION'].includes(rest[0]),'Invalid outcome.');
    r.outcome=rest[0];r.finishedAt=now();save();
    const history=path.join(install,'update-history.jsonl');if(fs.existsSync(history))regular(history);
    const fd=fs.openSync(history,fs.constants.O_WRONLY|fs.constants.O_APPEND|fs.constants.O_CREAT|fs.constants.O_NOFOLLOW,0o600);
    try{fs.writeFileSync(fd,JSON.stringify({updateId:id,source:r.source,target:r.target,outcome:r.outcome,ACCEPTED:r.ACCEPTED,finishedAt:r.finishedAt,record:`updates/${id}/update.json`})+'\n');fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
    console.log(`${r.outcome}: updates/${id}/update.json`);
  } else throw Error('Unsupported record operation.');
}

async function main() {
  const [mode,install,bundle,...args]=process.argv.slice(process.argv[1]==='probe'?1:2);
  if(mode==='status') console.log(JSON.stringify(status(install,JSON.parse(fs.readFileSync(0,'utf8')),bundle),null,2));
  else if(mode==='select') console.log(selectedRecord(install,args[0]).updateId);
  else if(mode==='identity') console.log(JSON.stringify(identity(install,bundle,args[0])));
  else if(mode==='snapshot-sql') console.log(snapshotSQL);
  else if(mode==='overrides') {
    const t=readJSON(path.join(bundle,'manifest.json')),keys=fs.readFileSync(0,'utf8').trim().split('\n');
    requireThat(!t.envDefaults.some(e=>keys.includes(e.key)),'Unset exported .env key overrides before updating.');
  }
  else if(mode==='plan-fields') {
    const p=JSON.parse(fs.readFileSync(0,'utf8'));
    console.log([p.source.revision,p.source.migrationCount,p.source.label,p.source.images.operations.name,p.postgresChanged,p.target.revision,p.target.migrationCount,p.target.label].join('\n'));
  } else if(mode==='backup-name') {
    const text=fs.readFileSync(0,'utf8');let value;
    for(let i=0;i<text.length;i++) if(text[i]==='{') {try{const r=JSON.parse(text.slice(i));if(r.status==='COMPLETE')value=r;}catch{/* Try the next object after pnpm's non-JSON preamble. */}}
    requireThat(value&&typeof value.dumpPath==='string'&&/^\/backups\/scopesigma-[A-Za-z0-9._-]+\.dump$/.test(value.dumpPath)&&value.metadataPath===value.dumpPath+'.json','Backup did not return a complete dump/metadata receipt.');
    console.log(path.basename(value.dumpPath));
  }

  else if(mode==='admit') {
    const {plan:p,database:db,about}=JSON.parse(fs.readFileSync(0,'utf8'));
    requireThat(about.releaseLabel===p.source.label&&about.sourceRevision===p.source.revision&&about.migration?.status==='available'&&about.migration.appliedCount===p.source.migrationCount,'Live About and installed identity disagree.');
    requireThat(Array.isArray(db.hashes)&&db.hashes.length===p.source.migrationCount&&db.hashes.every((h,i)=>h===p.target.migrations[i]?.hash),'migration-prefix mismatch; no downgrade or divergent schema is allowed.');
    if(p.source.formatVersion===2) requireThat(JSON.stringify(db.hashes)===JSON.stringify(p.source.migrations.map(m=>m.hash)),'Installed manifest and applied migration hashes disagree.');
    p.preflightSnapshot=canonicalSnapshot(db);p.migrationsToApply=p.target.migrations.slice(db.hashes.length);console.log(JSON.stringify(p));
  } else if(mode==='incomplete-check') {
    const updates=path.join(install,'updates');
    if(fs.existsSync(updates)) {
      requireThat(fs.lstatSync(updates).isDirectory()&&!fs.lstatSync(updates).isSymbolicLink(),'Invalid updates directory.');
      for(const name of fs.readdirSync(updates)) {
        requireThat(/^u[0-9]{8}t[0-9]{6}z$/.test(name),'Unrecognized update directory.');
        const r=readJSON(path.join(updates,name,'update.json'));
        requireThat(['SUCCESS','ROLLED_BACK','RESTORED'].includes(r.outcome),'Incomplete or stopped update exists; run update.sh status and resume or operator-confirmed restore.');
      }
    }
  } else if(mode==='print-plan') {
    const p=JSON.parse(fs.readFileSync(0,'utf8'));
    console.log(`Update ${p.source.version} (${p.source.revision}) → ${p.target.version} (${p.target.revision})\nMigrations: ${p.migrationsToApply.length} ${p.migrationsToApply.map(m=>m.tag).join(', ')}\nPostgreSQL image changes: ${p.postgresChanged}\nExpected downtime: backup, migration and probes (usually minutes; database-size dependent).\nVerified backup copy: <install-dir>/updates/<update-id>/backup/\nAppended .env keys: ${p.appendedKeys.join(', ')}\nUnused .env keys retained: ${p.unusedKeys.join(', ')}`);
  } else if(mode==='about'||mode==='probe') await probe(mode,[install,bundle,...args]);
  else recordOperation(mode,install,bundle,args);
}
if(process.argv[1]==='probe'||process.argv[1]==='-'||(process.argv[1]&&pathToFileURL(path.resolve(process.argv[1])).href===import.meta.url)) main().catch(e=>{console.error(`Error: ${e.message}`);process.exitCode=1;});
