import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';

const tool=path.resolve('tests/release/update-e2e-fixture.py');
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
function fixture(t,extra=[]) {
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'sd99-refresh-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const source=path.join(dir,'source'),dest=path.join(dir,'nomig'),root=path.join(dir,'repo'),evidence=path.join(dir,'evidence');
 for(const p of [source,dest,root,evidence,path.join(root,'scripts/release')])fs.mkdirSync(p,{recursive:true});
 const files=['INSTALL.md','LICENSE','LICENSING.md','THIRD_PARTY_NOTICES.md','compose.yaml','cutover-scopesigma.sh','images.tar','install.sh','manifest.json','release-common.sh','update-support.mjs','update.sh',...extra].sort();
 const original={formatVersion:2,releaseStatus:'NOT A RELEASE',revision:'7'.repeat(40),migrationCount:19,migrations:Array.from({length:19},(_,i)=>({tag:`migration_${i}`,hash:String(i).padStart(64,'0')})),images:{runtime:{name:'retained-runtime',id:'sha256:'+'1'.repeat(64)}},files:files.filter(name=>name!=='THIRD_PARTY_NOTICES.md'&&!extra.includes(name))};
 for(const name of original.files)fs.writeFileSync(path.join(source,name),name==='manifest.json'?JSON.stringify(original):`retained ${name}\n`);
 fs.writeFileSync(path.join(source,'SHA256SUMS'),original.files.map(name=>`${hash(fs.readFileSync(path.join(source,name)))}  ${name}\n`).join(''));
 for(const name of files.filter(n=>!['compose.yaml','images.tar','manifest.json'].includes(n))) {
  const folder=['LICENSE','LICENSING.md','THIRD_PARTY_NOTICES.md',...extra].includes(name)?root:path.join(root,'scripts/release');
  fs.writeFileSync(path.join(folder,name),name==='update.sh'?`#!/usr/bin/env bash\nallowed=(${files.join(' ')})\n`:`current ${name}\n`);
 }
 const run=()=>execFileSync('python3',[tool,source,dest,root,evidence,'a'.repeat(40)],{encoding:'utf8',stdio:['pipe','pipe','pipe']});
 return {source,dest,root,evidence,files,original,run};
}
test('19-migration fixture refresh supplies current notices, exact manifest/checksums and provenance while preserving old images/schema',t=>{
 const f=fixture(t),original=fs.readFileSync(path.join(f.source,'manifest.json'));
 f.run();
 assert.equal(fs.readFileSync(path.join(f.dest,'THIRD_PARTY_NOTICES.md'),'utf8'),'current THIRD_PARTY_NOTICES.md\n');
 assert.equal(fs.readFileSync(path.join(f.dest,'LICENSE'),'utf8'),'current LICENSE\n');
 const m=JSON.parse(fs.readFileSync(path.join(f.dest,'manifest.json')));
 assert.deepEqual(m.files,f.files);assert.deepEqual(m.migrations,f.original.migrations);assert.deepEqual(m.images,f.original.images);assert.equal(m.revision,f.original.revision);assert.equal(m.migrationCount,19);
 for(const name of ['images.tar','compose.yaml'])assert.deepEqual(fs.readFileSync(path.join(f.dest,name)),fs.readFileSync(path.join(f.source,name)));
 assert.deepEqual(fs.readFileSync(path.join(f.source,'manifest.json')),original);
 assert.deepEqual(fs.readdirSync(f.dest).sort(),[...f.files,'SHA256SUMS'].sort());
 execFileSync('sha256sum',['--check','--strict','SHA256SUMS'],{cwd:f.dest,stdio:['pipe','pipe','pipe']});
 const p=JSON.parse(fs.readFileSync(path.join(f.evidence,'nomig-provenance.json')));
 assert.equal(p.updaterHead,'a'.repeat(40));assert.equal(p.imageRevision,f.original.revision);assert.equal(p.migrationCount,19);assert.deepEqual(p.images,f.original.images);
 assert.equal(p.originalManifestSha256,hash(original));assert.equal(p.refreshedFiles['THIRD_PARTY_NOTICES.md'],hash('current THIRD_PARTY_NOTICES.md\n'));
 assert.equal(p.manifestSha256,hash(fs.readFileSync(path.join(f.dest,'manifest.json'))));assert.equal(p.sha256sumsSha256,hash(fs.readFileSync(path.join(f.dest,'SHA256SUMS'))));
 assert.equal(p.allowlistSha256,hash(fs.readFileSync(path.join(f.root,'scripts/release/update.sh'))));
});
test('fixture refresh follows a future allowlist addition and removes stale prepared files',t=>{
 const f=fixture(t,['FUTURE_NOTICE.md']);fs.writeFileSync(path.join(f.dest,'retired-notice.md'),'stale fixture file');
 f.run();
 const m=JSON.parse(fs.readFileSync(path.join(f.dest,'manifest.json')));
 assert.ok(m.files.includes('FUTURE_NOTICE.md'));
 assert.equal(fs.readFileSync(path.join(f.dest,'FUTURE_NOTICE.md'),'utf8'),'current FUTURE_NOTICE.md\n');
 assert.equal(fs.existsSync(path.join(f.dest,'retired-notice.md')),false);
 const first=fs.readFileSync(path.join(f.dest,'SHA256SUMS'));f.run();assert.deepEqual(fs.readFileSync(path.join(f.dest,'SHA256SUMS')),first);
 execFileSync('sha256sum',['--check','--strict','SHA256SUMS'],{cwd:f.dest,stdio:['pipe','pipe','pipe']});
 const p=JSON.parse(fs.readFileSync(path.join(f.evidence,'nomig-provenance.json')));
 assert.equal(p.files['FUTURE_NOTICE.md'].source,'FUTURE_NOTICE.md');
 assert.equal(p.refreshedFiles['FUTURE_NOTICE.md'],hash('current FUTURE_NOTICE.md\n'));
});
