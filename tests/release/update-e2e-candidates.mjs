// Shared by the real-Docker harness and its host-only expectation tests.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
export function scenarioPlan(scenario,c) {
  const source=c.nomig.migrations.map(m=>m.hash),target=c.plain.migrations.map(m=>m.hash);
  if(source.length!==c.source.migrationCount||JSON.stringify(source)!==JSON.stringify(target.slice(0,source.length))) throw Error('Incompatible no-migration fixture; its hashes must equal the archived source prefix.');
  if(target.length<=source.length)throw Error('The head success candidate must apply at least one real migration.');
  for(const name of ['plain','fail','commit','nomig'])if(c[name].migrationCount!==c[name].migrations.length)throw Error('Invalid candidate migration count.');
  for(const name of ['fail','commit'])if(c[name].migrations.length!==target.length+1||JSON.stringify(c[name].migrations.slice(0,-1).map(m=>m.hash))!==JSON.stringify(target))throw Error('Injected candidate must extend the head target by one migration.');
  if(scenario==='recovery-failed-rollback')return {variant:'nomig',hook:'rollback-probe',outcome:'SUCCESS',expectedHashes:source,targetCount:c.nomig.migrationCount,targetLabel:c.nomig.label,pendingCount:0,sourceHashes:source};
  let variant='nomig',hook=scenario,outcome='ROLLED_BACK',expectedHashes=source;
  if(/^recovery-(resume-[1-9]|mid-swap|provision|accepted|rollback-source|rollback-migrated|restore(?:-(?:created|passed|preserved|promoted|retry))?)$/.test(scenario))return {variant:'plain',hook:'',outcome:scenario.startsWith('recovery-restore')?'RESTORED':scenario==='recovery-rollback-source'?'ROLLED_BACK':'SUCCESS',expectedHashes:scenario.startsWith('recovery-restore')||scenario==='recovery-rollback-source'?source:target,targetCount:c.plain.migrationCount,targetLabel:c.plain.label,pendingCount:target.length-source.length,sourceHashes:source};
  switch(scenario) {
    case 'success':variant='plain';hook='';outcome='SUCCESS';expectedHashes=target;break;
    case 'probe-migrated':variant='plain';hook='probe';outcome='STOPPED_NEEDS_DECISION';expectedHashes=target;break;
    case 'committed':variant='commit';hook='after-migration';outcome='STOPPED_NEEDS_DECISION';expectedHashes=c.commit.migrations.map(m=>m.hash);break;
    case 'migration':variant='fail';hook='';break;
    case 'lost-commit':variant='plain';outcome='STOPPED_UNKNOWN_STATE';expectedHashes=target;break;
    case 'probe':case 'provision':case 'column-grant':case 'postgres':case 'backup':break;
    default:throw Error('Unknown scenario.');
  }
  return {variant,hook,outcome,expectedHashes,targetCount:c[variant].migrationCount,targetLabel:c[variant].label,pendingCount:c[variant].migrationCount-source.length,sourceHashes:source};
}
if(process.argv[1]&&pathToFileURL(path.resolve(process.argv[1])).href===import.meta.url) {
  const [scratch,scenario]=process.argv.slice(2);
  const c=Object.fromEntries(['source','plain','fail','commit','nomig'].map(name=>[name,JSON.parse(fs.readFileSync(path.join(scratch,name,'manifest.json'),'utf8'))]));
  console.log(JSON.stringify(scenarioPlan(scenario,c)));
}
