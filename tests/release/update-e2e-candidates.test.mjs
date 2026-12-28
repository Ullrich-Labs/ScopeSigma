import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scenarioPlan } from './update-e2e-candidates.mjs';
const migration=n=>({tag:String(n),hash:String(n).padStart(64,'0')});
const manifest=n=>({revision:'a'.repeat(40),label:`candidate-${n}`,migrationCount:n,migrations:Array.from({length:n},(_,i)=>migration(i))});
const candidates={source:{migrationCount:19},nomig:manifest(19),plain:manifest(20),fail:manifest(21),commit:manifest(21)};
test('head migration-bearing scenarios derive exact counts and hashes from their manifests',()=>{
  for(const [scenario,variant,outcome,count] of [['success','plain','SUCCESS',20],['probe-migrated','plain','STOPPED_NEEDS_DECISION',20],['committed','commit','STOPPED_NEEDS_DECISION',21],['migration','fail','ROLLED_BACK',19],['lost-commit','plain','STOPPED_UNKNOWN_STATE',20]]) {
    const p=scenarioPlan(scenario,candidates);assert.equal(p.variant,variant);assert.equal(p.outcome,outcome);assert.equal(p.expectedHashes.length,count);assert.deepEqual(p.expectedHashes,Array.from({length:count},(_,i)=>migration(i).hash));
  }
  const newer={...candidates,plain:manifest(23),fail:manifest(24),commit:manifest(24)};
  assert.equal(scenarioPlan('committed',newer).expectedHashes.length,24);
});
test('no-migration proofs use an explicitly compatible fixture, not the head candidate',()=>{
  for(const scenario of ['probe','provision','column-grant','postgres','backup']) {
    const p=scenarioPlan(scenario,candidates);assert.equal(p.variant,'nomig');assert.equal(p.outcome,'ROLLED_BACK');assert.equal(p.expectedHashes.length,19);
  }
  assert.throws(()=>scenarioPlan('probe',{...candidates,nomig:manifest(20)}),/no-migration/);
  assert.throws(()=>scenarioPlan('success',{...candidates,plain:manifest(19)}),/real migration/);
});
test('recovery scenarios use the migration-bearing head and restore/rollback expect the source schema',()=>{
  for(let i=1;i<=9;i++)assert.equal(scenarioPlan(`recovery-resume-${i}`,candidates).variant,'plain');
  for(const name of ['recovery-provision','recovery-accepted','recovery-rollback-migrated'])assert.equal(scenarioPlan(name,candidates).outcome,'SUCCESS');
  for(const name of ['recovery-restore','recovery-restore-created','recovery-restore-passed','recovery-restore-preserved','recovery-restore-promoted','recovery-restore-retry','recovery-rollback-source']) {
    const p=scenarioPlan(name,candidates);assert.equal(p.expectedHashes.length,19);
  }
  assert.throws(()=>scenarioPlan('recovery-unknown',candidates),/Unknown/);
});
test('recovery covers a partial file swap and a failed source-schema automatic rollback',()=>{
 const mixed=scenarioPlan('recovery-mid-swap',candidates);
 assert.equal(mixed.variant,'plain');assert.equal(mixed.outcome,'SUCCESS');assert.equal(mixed.expectedHashes.length,20);
 const retry=scenarioPlan('recovery-failed-rollback',candidates);
 assert.equal(retry.variant,'nomig');assert.equal(retry.outcome,'SUCCESS');assert.equal(retry.expectedHashes.length,19);
});
