import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { gunzipSync } from "node:zlib";
import { afterAll, expect, it as test } from "vitest";
import { LIVE_PROJECT } from "./live-compose-project";

// Overlap asynchronous runbook subprocesses, up to config/vitest.config.ts maxConcurrency.
// The direct checks using spawnSync and the five finalization-failure cases stay sequential.
const it = test.concurrent;

const temporary: string[] = [];
const running = new Set<ChildProcess>();
afterAll(() => {
  // A stalled runbook child (and the processes it started) must not outlive its fixtures.
  for (const child of running) if (child.pid) try { process.kill(-child.pid, "SIGKILL"); } catch { /* already gone */ }
  for (const directory of temporary.splice(0)) rmSync(directory, { recursive: true, force: true });
});
const checksum = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");
const project = "scopesigma-dev-task-fixture";
function recoveryConfig() {
  const environment = { DATABASE_ADMIN_URL: "postgresql://owner:fixture-password@recovery-postgres:5432/postgres", APPLICATION_DATABASE_URL: "postgresql://app:fixture-password@recovery-postgres:5432/postgres" };
  return {
    name: project, volumes: { recovery: { name: `${project}_scopesigma_recovery_postgres19_data`, external: false }, working: { name: `${project}_scopesigma_postgres19_data` } },
    services: {
      operations: { image: `${project}-operations:local` }, "recovery-operations": { image: `${project}-operations:local`, environment, container_name: "", build: { context: "." } },
      "recovery-postgres": { environment: { POSTGRES_USER: "owner" }, volumes: [{ type: "volume", source: "recovery", target: "/var/lib/postgresql" }], ports: [] as object[], container_name: "" },
      postgres: { volumes: [{ type: "volume", source: "working", target: "/var/lib/postgresql" }] }, pilot: { image: `${project}-pilot:latest`, build: { context: "." } },
    },
  };
}
// Cases own mkdtemp directories and child-only environments. Keep all fixtures
// until the concurrent suite finishes so one case cannot remove another's files.
function fixture(offDevice = false) {
  const directory = mkdtempSync(path.join(tmpdir(), "scopesigma-d081-")); temporary.push(directory);
  const root = path.join(directory, "task-fixture"), bin = path.join(directory, "bin");
  for (const name of ["scripts/ops", "scripts/lib", ".git/worktrees/task", ".git/common", "reports/private/backups"]) mkdirSync(path.join(root, name), { recursive: true });
  for (const name of ["bin", "medium", "pair", "scopesigma-d081-fixture"]) mkdirSync(path.join(directory, name));
  for (const name of ["ops/restore-drill.sh", "isolated-dev-env.sh", "lib/served-checkout.sh"]) copyFileSync(`scripts/${name}`, path.join(root, "scripts", name));
  const envFile = `# scopesigma-isolated-dev-env\nCOMPOSE_PROJECT_NAME=${project}\nCOMPOSE_FILE=compose.yaml:compose.isolated.yaml\nCOMPOSE_PROFILES=\nSCOPESIGMA_PORT=3419\nSCOPESIGMA_OPERATIONS_IMAGE=${project}-operations:local\n`;
  writeFileSync(path.join(root, ".env"), envFile);
  const config = recoveryConfig();
  const saveConfig = () => writeFileSync(path.join(bin, "config.json"), JSON.stringify(config)); saveConfig();
  writeFileSync(path.join(bin, "git"), `#!/bin/bash
case "$*" in
 *--git-common-dir) printf '%s/.git/common\\n' "$PWD" ;;
 *--git-dir) printf '%s/.git/worktrees/task\\n' "$PWD" ;;
 *--show-toplevel) printf '%s\\n' "$PWD" ;;
 *'rev-parse HEAD') printf 'fixture-revision\\n' ;;
 check-ignore*) exit 0 ;;
 *) exit 1 ;;
esac
`, { mode: 0o700 });
  // The stub checks effective inspection identity, not only the spelling of the CLI.
  writeFileSync(path.join(bin, "docker"), `#!/usr/bin/env python3
import json,os,pathlib,sys,urllib.parse
b=pathlib.Path(__file__).parent; root=b.parent/'task-fixture'; args=sys.argv[1:]; text=' '.join(args)
project='scopesigma-dev-task-fixture'
with open(b/'calls','a') as f: f.write(text+'\\n')
with open(b/'argv.jsonl','a') as f: f.write(json.dumps(args)+'\\n')
assert not any('postgresql://' in v or 'fixture-password' in v for v in args), 'credentials leaked to argv'
assert 'SCOPESIGMA_OPERATIONS_IMAGE' not in os.environ, 'image override was not sanitized'
def flag(n): return (b/n).exists()
def finish(value=''):
 if value: print(value)
 sys.exit(0)
if text.endswith('config --services'): finish('recovery-postgres')
if text.endswith('config --volumes'): finish('recovery')
if text.endswith('config --format json'):
 assert any(args[i:i+2]==['--profile','tools'] for i in range(len(args))), 'operations profile not resolved'
 finish((b/'config.json').read_text())
if args[:2]==['ps','--format']: finish('127.0.0.1:3400-3499->3000/tcp' if flag('full-ports') else '')
if args[:5]==['ps','-a','-q','--no-trunc','--filter']:
 assert args[5]=='name=^/'+project+'-d081-inspect$'
 if flag('fail-inspection-list'): sys.exit(1)
 finish(json.load(open(b/'inspection.json'))['Id'] if flag('inspection.json') and not flag('removed') else '')
if 'build' in args: finish('built isolated image')
if 'up' in args: finish()
if text.endswith('ps -a -q recovery-postgres'): finish('fixture-recovery' if flag('existing-recovery') else '')
if text.endswith('ps -q recovery-postgres'): finish('fixture-recovery')
if args[0]=='inspect' and args[-1]=='fixture-recovery':
 c={'Id':'fixture-recovery','Config':{'Labels':{'com.docker.compose.project':(b/'label').read_text().strip() if flag('label') else project,'com.docker.compose.project.working_dir':(b/'working-dir').read_text().strip() if flag('working-dir') else str(root)}},'Mounts':[{'Type':'volume','Name':project+'_scopesigma_recovery_postgres19_data','Destination':'/var/lib/postgresql'}]}
 if flag('bad-mount'): c['Mounts'][0]['Name']=project+'_scopesigma_postgres19_data'
 if flag('bad-mount-type'): c['Mounts'][0]['Type']='bind'
 if flag('bad-mount-target'): c['Mounts'][0]['Destination']='/other'
 if flag('bad-mount-extra'): c['Mounts'].append(c['Mounts'][0].copy())
 finish(json.dumps(c))
if 'run' in args:
 runtime=pathlib.Path(args[args.index('-f')+1]); c=json.load(open(runtime))
 assert runtime.name=='run.json' and runtime.stat().st_mode & 0o777==0o600
 assert not any('build' in svc for svc in c['services'].values()), 'build survived in run config'
 assert c['services']['recovery-operations']['image']==project+'-operations:local' and c['services']['pilot']['image']==project+'-pilot:latest'
 with open(b/'run-config-paths','a') as f: f.write(str(runtime)+'\\n')
 if flag('vanish-operations') and 'recovery-operations' in args: sys.exit(1)
 if flag('vanish-pilot') and 'pilot' in args: sys.exit(1)
if 'db:restore' in args:
 dump=args[args.index('--')+1]; target=args[-1]; host=root/'reports/private/backups'/dump.removeprefix('/backups/')
 m=json.load(open(str(host)+'.json')); receipt=str(host)+'.restore-'+target+'-fixture.json'
 r=dict(status='PASS',backup=dict(sha256=m['backup']['sha256']),target=dict(host='recovery-postgres',port=5432,databaseName=target),applicationRole=dict(name='app',verified=True))
 kind=(b/'receipt-mismatch').read_text().strip() if flag('receipt-mismatch') else ''
 if kind=='host': r['target']['host']='postgres'
 if kind=='target': r['target']['databaseName']='scopesigma_restore_wrong'
 if kind=='port': r['target']['port']=5433
 if kind=='sha': r['backup']['sha256']='0'*64
 if kind=='verified': r['applicationRole']['verified']=False
 if kind=='role': r['applicationRole']['name']='owner'
 json.dump(r,open(receipt,'w')); json.dump(r,open(b/'last-receipt.json','w'))
 if kind=='file': json.dump({'different':True},open(receipt,'w'))
 r['receiptPath']=dump+'.restore-'+target+'-fixture.json'
 if kind=='path': r['receiptPath']='/backups/outside.json'
 finish('pnpm output before JSON\\n'+json.dumps(r,indent=2))
if 'psql' in args:
 if 'json_build_object' in text: finish(json.dumps({'schema':'public','name':'projects','rowCount':2 if flag('bad-counts') else 1}))
 if 'json_agg' in text:
  folder=next((root/'reports/private/backups').glob('d081-drill-*')); stamp=folder.name.removeprefix('d081-drill-')
  if flag('fail-projects'): sys.exit(1)
  if flag('fail-summary'): (folder/'summary.txt').mkdir()
  if flag('fail-receipt-copy'): (b.parent/'scopesigma-d081-fixture'/('restore-receipt-'+stamp+'.json')).mkdir()
  if flag('fail-record-copy'): (b.parent/'scopesigma-d081-fixture'/('drill-record-'+stamp+'.json')).mkdir()
  finish('[{"code":"SYNTHETIC","change_sequence":3}]')
if args[:2]==['image','inspect']:
 if flag('missing-pilot') and 'pilot' in text: sys.exit(1)
 if flag('missing-operations') and 'operations' in text: sys.exit(1)
 finish('fixture-image')
if args[:2]==['container','inspect']:
 if flag('inspection.json') and not flag('removed'): finish((b/'inspection.json').read_text())
 sys.exit(1)
if 'run' in args and '--detach' in args:
 assert any(args[i:i+2]==['-e','DATABASE_URL'] for i in range(len(args))), 'missing DATABASE_URL override'
 u=urllib.parse.urlsplit(os.environ.get('DATABASE_URL','')); r=json.load(open(b/'last-receipt.json'))
 assert u.hostname=='recovery-postgres' and u.path=='/'+r['target']['databaseName'] and u.username==r['applicationRole']['name'] and not u.query and not u.fragment, 'wrong effective inspection target'
 stamp=next(x.split('=',1)[1] for x in args if x.startswith('scopesigma.d081.drill='))
 c={'Id':'inspection-'+stamp,'Config':{'Labels':{'com.docker.compose.project':project,'com.docker.compose.project.working_dir':str(root),'scopesigma.d081.drill':stamp}},'Mounts':[]}
 if flag('foreign-inspection-label'): c['Config']['Labels']['scopesigma.d081.drill']='foreign'
 json.dump(c,open(b/'inspection.json','w')); json.dump({'host':u.hostname,'database':u.path,'role':u.username},open(b/'effective-target.json','w'))
 if flag('fail-inspection-start-after-create'): sys.exit(1)
 finish(c['Id'])
if args[0]=='inspect' and args[-1]==project+'-d081-inspect':
 if not flag('inspection.json'): sys.exit(1)
 finish((b/'inspection.json').read_text())
if args[:3]==['rm','-f','--'] and args[-1].startswith('inspection-'): (b/'removed').write_text('removed'); finish()
sys.exit(1)
`, { mode: 0o700 });
  writeFileSync(path.join(bin, "curl"), `#!/usr/bin/env python3
import json,pathlib,sys
b=pathlib.Path(__file__).parent; args=sys.argv[1:]
if args[-1].endswith('/api/projects'):
 json.dump([dict(code='SYNTHETIC',changeSequence=4 if (b/'bad-sequence').exists() else 3)],open(args[args.index('--output')+1],'w'))
 print('302' if (b/'bad-project-http').exists() else '200',end='')
else: print('200',end='')
`, { mode: 0o700 });
  const copyDir = offDevice ? mkdtempSync("/dev/shm/scopesigma-d081-fixture-") : path.join(directory, "scopesigma-d081-fixture"), archive = path.join(copyDir, "synthetic.tar.gz"), pair = path.join(directory, "pair");
  if (offDevice) temporary.push(copyDir);
  const metadata = { status: "COMPLETE", backup: { filename: "synthetic.dump", bytes: 14, sha256: checksum("synthetic dump") }, manifest: { tables: [{ schema: "public", name: "projects", rowCount: 1 }] } };
  writeFileSync(path.join(pair, "synthetic.dump"), "synthetic dump");
  const refreshProvenance = () => {
    const artifact = (p: string) => ({ filename: path.basename(p), bytes: statSync(p).size, sha256: checksum(readFileSync(p)) });
    const record = { status: "PASS", sameDevice: !offDevice, rehearsalOnly: !offDevice, archive: artifact(archive), dump: artifact(path.join(pair, "synthetic.dump")), metadata: artifact(path.join(pair, "synthetic.dump.json")) };
    writeFileSync(path.join(copyDir, "copy-record.json"), JSON.stringify(record));
    writeFileSync(path.join(copyDir, "SHA256SUMS"), [record.archive, record.dump, record.metadata].map(v => `${v.sha256}  ${v.filename}\n`).join(""));
  };
  const pack = () => {
    writeFileSync(path.join(pair, "synthetic.dump.json"), JSON.stringify(metadata));
    const r = spawnSync("tar", ["-czf", archive, "-C", pair, "synthetic.dump", "synthetic.dump.json"], { stdio: ["ignore", "pipe", "pipe"] });
    expect(r.status, r.stderr?.toString()).toBe(0); refreshProvenance();
  }; pack();
  const run = (args: string[], overrides: Partial<NodeJS.ProcessEnv> = {}, rehearsal = true) => {
    const env: NodeJS.ProcessEnv = { ...process.env, PATH: `${bin}:${process.env.PATH}`, ...overrides };
    for (const key of Object.keys(env)) if ((key.startsWith("COMPOSE_") || ["DOCKER_HOST", "DOCKER_CONTEXT", "SCOPESIGMA_OPERATIONS_IMAGE"].includes(key)) && !(key in overrides)) delete env[key];
    return new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve, reject) => {
      const child = spawn("bash", [path.join(root, "scripts/ops/restore-drill.sh"), ...args, ...(args[0] === "drill" && rehearsal ? ["--rehearsal"] : [])], { cwd: root, env, stdio: ["ignore", "pipe", "pipe"], detached: true });
      child.stdout.setEncoding("utf8"); child.stderr.setEncoding("utf8");
      let stdout = "", stderr = "";
      child.stdout.on("data", chunk => { stdout += chunk; });
      child.stderr.on("data", chunk => { stderr += chunk; });
      running.add(child);
      child.once("error", error => { running.delete(child); reject(error); });
      child.once("close", status => { running.delete(child); resolve({ status, stdout, stderr }); });
    });
  };
  const calls = () => existsSync(path.join(bin, "calls")) ? readFileSync(path.join(bin, "calls"), "utf8") : "";
  const flag = (name: string, value = "") => writeFileSync(path.join(bin, name), value);
  return { directory, root, bin, config, saveConfig, archive, copyDir, pair, metadata, pack, refreshProvenance, run, calls, flag, envFile, medium: path.join(directory, "medium") };
}
type Fixture = ReturnType<typeof fixture>;
async function refusedBeforeStart(f: Fixture, message: RegExp) {
  for (const args of [["drill", f.archive, "--skip-app-check"], ["prepare"]]) {
    const r = (await f.run(args)); expect(r.status, r.stdout + r.stderr).not.toBe(0); expect(r.stdout + r.stderr).toMatch(message);
    expect(f.calls()).not.toMatch(/\b(up|run|build)\b/);
  }
}
function record(f: Fixture) {
  const name = readdirSync(path.join(f.root, "reports/private/backups")).find(n => n.startsWith("d081-drill-"));
  expect(name).toBeTruthy(); const folder = path.join(f.root, "reports/private/backups", name!);
  return { folder, value: JSON.parse(readFileSync(path.join(folder, "drill-record.json"), "utf8")) };
}
async function failedNoPass(f: Fixture, args = ["drill", f.archive]) {
  const r = (await f.run(args)); expect(r.status, r.stdout + r.stderr).not.toBe(0); expect(r.stdout).not.toContain("DRILL PASS");
  const folders = [f.copyDir, ...readdirSync(path.join(f.root, "reports/private/backups")).map(n => path.join(f.root, "reports/private/backups", n))];
  for (const folder of folders) {
    if (!statSync(folder).isDirectory()) continue;
    for (const name of readdirSync(folder)) {
      const file = path.join(folder, name); if (!statSync(file).isFile()) continue;
      if (/^(?:drill-record|drill-record-.*)\.json(?:\.pending)?$/.test(name)) expect(JSON.parse(readFileSync(file, "utf8"))).toMatchObject({ status: "FAIL", resultLabel: "DRILL FAIL" });
      if (/^(?:summary|drill-summary-.*)\.txt(?:\.pending)?$/.test(name)) expect(readFileSync(file, "utf8").split("\n")[0]).toBe("DRILL FAIL");
    }
  }
  return r;
}

it("copies byte-identically, records provenance, uses private disk staging, and supports labelled retries without overwrite", async () => {
  const f = fixture(), before = readFileSync(f.archive);
  const r = (await f.run(["copy", f.archive, f.medium, "--allow-same-device"])); expect(r.status, r.stderr).toBe(0);
  const dest = path.join(f.medium, "scopesigma-d081-synthetic");
  expect(readFileSync(f.archive)).toEqual(before); expect(readFileSync(path.join(dest, "synthetic.tar.gz"))).toEqual(before);
  expect(statSync(dest).mode & 0o777).toBe(0o700);
  expect(JSON.parse(readFileSync(path.join(dest, "copy-record.json"), "utf8"))).toMatchObject({ sameDevice: true, rehearsalOnly: true, archive: { sha256: checksum(before) } });
  expect((await f.run(["copy", f.archive, f.medium, "--allow-same-device"])).stdout).toContain("COPY FAIL:");
  expect((await f.run(["copy", f.archive, f.medium, "--allow-same-device", "--label", "retry2"])).status).toBe(0);
  expect(readdirSync(path.join(f.root, "reports/private")).filter(n => n.startsWith("d081-copy."))).toEqual([]);
  expect(f.calls()).toBe("");
});
it("refuses same-device copies without the flag and prints COPY FAIL", async () => {
  const f = fixture(), r = (await f.run(["copy", f.archive, f.medium])); expect(r.status).not.toBe(0); expect(r.stdout).toContain("COPY FAIL: Same filesystem device");
});
it("refuses medium inside repo or symlink resolving there", async () => {
  const f = fixture(); symlinkSync(f.root, path.join(f.medium, "link"));
  for (const medium of [f.root, path.join(f.medium, "link")]) expect((await f.run(["copy", f.archive, medium, "--allow-same-device"])).stderr).toContain("outside the worktree");
});
it.each(["symlink", "directory"])("refuses %s archive", async kind => {
  const f = fixture(), input = path.join(f.directory, "bad.tar.gz"); if (kind === "symlink") symlinkSync(f.archive, input); else mkdirSync(input);
  expect((await f.run(["copy", input, f.medium, "--allow-same-device"])).stderr).toContain("regular non-symlink");
});
it.each(["extra", "directory", "symlink", "dotdot", "absolute", "duplicate"])("rejects unsafe archive %s", async kind => {
  const f = fixture();
  const r = spawnSync("python3", ["-I", "-c", `import io,tarfile,sys
p,kind=sys.argv[1:]
with tarfile.open(p,'w:gz') as t:
 for n in (['synthetic.dump','synthetic.dump.json'] if kind in ('extra','duplicate') else ['synthetic.dump']):
  i=tarfile.TarInfo(n); i.size=1; t.addfile(i,io.BytesIO(b'x'))
 i=tarfile.TarInfo({'extra':'extra','directory':'dir/','symlink':'link','dotdot':'../escape','absolute':'/escape','duplicate':'synthetic.dump'}[kind])
 if kind=='directory': i.type=tarfile.DIRTYPE
 elif kind=='symlink': i.type=tarfile.SYMTYPE; i.linkname='/escape'
 t.addfile(i)
`, f.archive, kind], { stdio: ["ignore", "pipe", "pipe"] }); expect(r.status).toBe(0);
  expect((await f.run(["copy", f.archive, f.medium, "--allow-same-device"])).stderr).toContain("Unsafe archive entries");
});
it.each(["filename", "bytes", "sha256", "status"])("rejects metadata %s mismatch", async key => {
  const f = fixture(); if (key === "status") f.metadata.status = "INCOMPLETE"; else if (key === "bytes") f.metadata.backup.bytes++; else if (key === "filename") f.metadata.backup.filename = "other.dump"; else f.metadata.backup.sha256 = "0".repeat(64);
  f.pack(); expect((await f.run(["copy", f.archive, f.medium, "--allow-same-device"])).stderr).toContain("Archive metadata verification failed");
});
it.each(["marker", "override", "override-alias"])("refuses served checkout by %s before drill or prepare", async kind => {
  const f = fixture(), alias = path.join(f.directory, "served alias");
  const overrides: Partial<NodeJS.ProcessEnv> = {};
  if (kind === "marker") writeFileSync(path.join(f.root, ".scopesigma-served-checkout"), "");
  else {
    symlinkSync(f.root, alias);
    overrides.SCOPESIGMA_SERVED_CHECKOUTS = `${path.join(f.directory, "other")}:${kind === "override-alias" ? alias : f.root}/`;
  }
  for (const args of [["prepare"], ["drill", f.archive]]) {
    const result = await f.run(args, overrides);
    expect(result.status).not.toBe(0); expect(result.stderr).toContain("served checkout");
    expect(f.calls()).not.toMatch(/\b(up|run|build)\b/);
  }
});
it("keeps the L-5 copy operation available from marked served tooling", async () => {
  const f = fixture(); writeFileSync(path.join(f.root, ".scopesigma-served-checkout"), "");
  const result = await f.run(["copy", f.archive, f.medium, "--allow-same-device"]);
  expect(result.status, result.stderr).toBe(0); expect(result.stdout).toContain("COPY PASS");
  expect(f.calls()).toBe("");
});
it.each(["marker", "override"])("refuses a copy medium inside a served tree by %s", async kind => {
  const f = fixture(), medium = path.join(f.medium, "nested"); mkdirSync(medium);
  if (kind === "marker") writeFileSync(path.join(f.medium, ".scopesigma-served-checkout"), "");
  const result = await f.run(["copy", f.archive, medium, "--allow-same-device"], kind === "override" ? { SCOPESIGMA_SERVED_CHECKOUTS: f.medium } : {});
  expect(result.status).not.toBe(0); expect(result.stderr).toContain("Medium must be outside the worktree and served checkout");
});

it("refuses main checkout in drill and prepare", async () => {
  const f = fixture(), p = path.join(f.bin, "git"); writeFileSync(p, readFileSync(p, "utf8").replace(".git/worktrees/task", ".git/common")); (await refusedBeforeStart(f, /linked Git worktree/));
});
it.each(["missing", "unmarked", "symlink", "live-project", "port3000", "wrong-project"])("refuses .env guard %s in drill and prepare", async kind => {
  const f = fixture(), p = path.join(f.root, ".env");
  if (kind === "missing") rmSync(p); else if (kind === "symlink") { rmSync(p); symlinkSync(path.join(f.root, "absent"), p); }
  else writeFileSync(p, kind === "unmarked" ? f.envFile.replace("# scopesigma-isolated-dev-env", "# unmarked") : kind === "port3000" ? f.envFile.replace("3419", "3000") : f.envFile.replace(`COMPOSE_PROJECT_NAME=${project}`, `COMPOSE_PROJECT_NAME=${kind === "live-project" ? LIVE_PROJECT : "wrong"}`));
  (await refusedBeforeStart(f, /\.env|project name|Port must/));
});
it.each(["COMPOSE_PROJECT_NAME", "COMPOSE_FILE", "COMPOSE_PROFILES", "DOCKER_HOST", "DOCKER_CONTEXT"])("refuses inherited %s in drill and prepare", async key => {
  const f = fixture(); for (const args of [["drill", f.archive], ["prepare"]]) { const r = (await f.run(args, { [key]: "untrusted" })); expect(r.status).not.toBe(0); expect(r.stderr).toContain(`Unset inherited ${key}`); } expect(f.calls()).not.toMatch(/\b(up|run|build)\b/);
});
it("prepare sanitizes image interpolation and builds exactly the project operations and pilot images", async () => {
  const f = fixture(), r = (await f.run(["prepare"], { SCOPESIGMA_OPERATIONS_IMAGE: "foreign-registry/injected-operations:site" }));
  expect(r.status, r.stderr).toBe(0); expect(f.calls()).toContain("--profile tools build operations"); expect(f.calls()).toContain("--profile pilot build pilot"); expect(f.calls()).not.toContain("foreign-registry"); expect(f.calls()).not.toContain("injected-operations");
});
it.each(["DATABASE_ADMIN_URL", "APPLICATION_DATABASE_URL"] as const)("refuses host/query/fragment guard for %s in both modes", async key => {
  for (const value of ["postgresql://app:fixture-password@postgres:5432/postgres", "postgresql://app:fixture-password@recovery-postgres:5432/postgres?host=postgres", "postgresql://app:fixture-password@recovery-postgres:5432/postgres#fragment", "postgresql://app:fixture-password@recovery-postgres:5432/postgres?"]) {
    const f = fixture(); f.config.services["recovery-operations"].environment[key] = value; f.saveConfig(); (await refusedBeforeStart(f, /Resolved Compose recovery guards/));
  }
});
it("refuses resolved config guard volume-name in drill and prepare", async () => {
  const f = fixture();
  f.config.volumes.recovery.name = `${project}_other`;
  f.saveConfig();
  await refusedBeforeStart(f, /Resolved Compose recovery guards/);
});
it("refuses pre-existing recovery container label in both modes", async () => {
  const f = fixture();
  f.flag("existing-recovery");
  f.flag("label", "foreign");
  await refusedBeforeStart(f, /Recovery container ownership\/mount guard/);
});
it("refuses started recovery container label before restore", async () => {
  const f = fixture();
  f.flag("label", "foreign");
  const result = await failedNoPass(f);
  expect(result.stderr).toContain("Recovery container ownership/mount guard");
  expect(f.calls()).toContain(" up ");
  expect(f.calls()).not.toContain("db:restore");
});

// The shell wiring above is shared per call site. Exercise each remaining
// invalid value against the actual embedded guard and its specific diagnostic.
function embeddedGuard(mode: "config" | "container", value: object, ...args: string[]) {
  const directory = mkdtempSync(path.join(tmpdir(), "scopesigma-d081-guard-"));
  try {
    const input = path.join(directory, "guard.json");
    writeFileSync(input, JSON.stringify(value));
    const source = readFileSync("scripts/ops/restore-drill.sh", "utf8").split("<<'PY'\n")[1]!.split("\nPY\n")[0]!;
    return spawnSync("python3", ["-I", "-", mode, input, project, ...args], { input: source, encoding: "utf8" });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}
type RecoveryConfig = ReturnType<typeof recoveryConfig>;
test.each([
  ["external", "wrong recovery volume name or ownership", c => { c.volumes.recovery.external = true; }],
  ["bind", "recovery requires exactly its PostgreSQL volume", c => { c.services["recovery-postgres"].volumes[0]!.type = "bind"; }],
  ["destination", "recovery requires exactly its PostgreSQL volume", c => { c.services["recovery-postgres"].volumes[0]!.target = "/var/lib/other"; }],
  ["extra-mount", "recovery requires exactly its PostgreSQL volume", c => {
    const mounts = c.services["recovery-postgres"].volumes;
    mounts.push({ ...mounts[0]! });
  }],
  ["overlap", "recovery volume overlaps working PostgreSQL volume", c => { c.services.postgres.volumes[0]!.source = "recovery"; }],
  ["aliased-overlap", "recovery volume aliases working PostgreSQL volume", c => { c.volumes.working.name = c.volumes.recovery.name; }],
  ["ports", "recovery must have no published ports/container override", c => { c.services["recovery-postgres"].ports = [{ published: "3000", target: 5432 }]; }],
  ["container", "recovery must have no published ports/container override", c => { c.services["recovery-postgres"].container_name = "foreign"; }],
  ["operations-image", "non-isolated operations image", c => { c.services.operations.image = "foreign-operations:site"; }],
  ["recovery-image", "non-isolated operations image", c => { c.services["recovery-operations"].image = "foreign-operations:site"; }],
  ["operations-container", "operations container override", c => { c.services["recovery-operations"].container_name = "foreign"; }],
  ["driver-options", "wrong recovery volume name or ownership", c => { Object.assign(c.volumes.recovery, { driver_opts: { device: "/working" } }); }],
  ["pilot-image", "non-isolated pilot image", c => { c.services.pilot.image = "foreign-pilot:site"; }],
] satisfies [string, string, (config: RecoveryConfig) => void][])("embedded config guard refuses %s", (_fault, diagnostic, mutate) => {
  const config = recoveryConfig();
  mutate(config);
  const result = embeddedGuard("config", config);
  expect(result.status).toBe(1);
  expect(result.stderr).toContain(diagnostic);
});

const recoveryMount = { Type: "volume", Name: `${project}_scopesigma_recovery_postgres19_data`, Destination: "/var/lib/postgresql" };
const containerWorktree = "/synthetic/worktree";
test.each([
  ["working-dir", "/another/worktree", [recoveryMount], "recovery container working_dir mismatch"],
  ["bad-mount", containerWorktree, [{ ...recoveryMount, Name: `${project}_scopesigma_postgres19_data` }], "existing recovery container mounts mismatch"],
  ["bad-mount-type", containerWorktree, [{ ...recoveryMount, Type: "bind" }], "existing recovery container mounts mismatch"],
  ["bad-mount-target", containerWorktree, [{ ...recoveryMount, Destination: "/other" }], "existing recovery container mounts mismatch"],
  ["bad-mount-extra", containerWorktree, [recoveryMount, recoveryMount], "existing recovery container mounts mismatch"],
])("embedded container guard refuses %s", (_fault, worktree, mounts, diagnostic) => {
  const result = embeddedGuard("container", {
    Config: { Labels: { "com.docker.compose.project": project, "com.docker.compose.project.working_dir": worktree } },
    Mounts: mounts,
  }, containerWorktree);
  expect(result.status).toBe(1);
  expect(result.stderr).toContain(diagnostic);
});
it("refuses inspection port exhaustion in both modes", async () => { const f = fixture(); f.flag("full-ports"); (await refusedBeforeStart(f, /No safe free inspection port/)); });
it.each(["missing-pilot", "missing-operations"])("drill requires prepare first when %s", async flag => {
  const f = fixture(); f.flag(flag); expect((await failedNoPass(f)).stderr).toContain("run prepare first"); expect(f.calls()).not.toMatch(/\b(up|run|build)\b/);
});
it.each(["SHA256SUMS", "copy-record.json"])("requires %s before startup", async name => {
  const f = fixture(); rmSync(path.join(f.copyDir, name)); (await failedNoPass(f)); expect(f.calls()).not.toMatch(/\b(up|run|build)\b/);
});
it("refuses an archive outside a named copy directory", async () => {
  const f = fixture(), source = path.join(f.directory, "source.tar.gz"); copyFileSync(f.archive, source); (await failedNoPass(f, ["drill", source])); expect(f.calls()).not.toMatch(/\b(up|run|build)\b/);
});
it.each(["archive", "dump", "metadata"])("checks SHA256SUMS %s line", async kind => {
  const f = fixture(), p = path.join(f.copyDir, "SHA256SUMS"), lines = readFileSync(p, "utf8").split("\n"); const n = ["archive", "dump", "metadata"].indexOf(kind); lines[n] = `${"0".repeat(64)}  ${lines[n]!.split("  ")[1]}`; writeFileSync(p, lines.join("\n")); (await failedNoPass(f)); expect(f.calls()).not.toMatch(/\b(up|run|build)\b/);
});
it.each(["archive", "dump", "metadata"])("checks copy-record %s hash", async kind => {
  const f = fixture(), p = path.join(f.copyDir, "copy-record.json"), r = JSON.parse(readFileSync(p, "utf8")); r[kind].sha256 = "0".repeat(64); writeFileSync(p, JSON.stringify(r)); (await failedNoPass(f)); expect(f.calls()).not.toMatch(/\b(up|run|build)\b/);
});
it("refuses same-device without --rehearsal", async () => {
  const f = fixture(), r = (await f.run(["drill", f.archive], {}, false)); expect(r.status).not.toBe(0); expect(r.stderr).toContain("requires --rehearsal"); expect(f.calls()).not.toMatch(/\b(up|run|build)\b/);
});
it("records rehearsal provenance and retains exact receipt/counts with source unchanged", async () => {
  const f = fixture(), before = readFileSync(f.archive), r = (await f.run(["drill", f.archive, "--skip-app-check"])); expect(r.status, r.stderr).toBe(0);
  expect(r.stdout.trim().split("\n").at(-1)).toBe("DRILL PASS (AUTOMATED ONLY — human browser check not done; not L-5 evidence)");
  const evidence = record(f); expect(evidence.value).toMatchObject({ status: "PASS", rehearsalOnly: true, sameDevice: true, checksums: { archive: "PASS", dump: "PASS", metadata: "PASS" }, humanCheck: "NOT_PERFORMED" });
  expect(readFileSync(path.join(evidence.folder, "summary.txt"), "utf8")).toContain("Rehearsal only: True"); expect(readFileSync(f.archive)).toEqual(before);
});
it.each(["host", "target", "port", "sha", "verified", "role", "path", "file"])("rejects receipt %s mismatch without PASS records", async kind => { const f = fixture(); f.flag("receipt-mismatch", kind); (await failedNoPass(f)); });
it.each(["bad-counts", "bad-sequence", "bad-project-http", "fail-projects", "fail-summary", "fail-receipt-copy", "fail-record-copy"])("refuses %s without PASS records", async flag => { const f = fixture(); f.flag(flag); (await failedNoPass(f)); });
it("passes the inspection URL only through the environment and checks its effective recovery identity", async () => {
  const f = fixture(), r = (await f.run(["drill", f.archive])); expect(r.status, r.stdout + r.stderr).toBe(0);
  expect(JSON.parse(readFileSync(path.join(f.bin, "effective-target.json"), "utf8"))).toMatchObject({ host: "recovery-postgres", role: "app", database: expect.stringMatching(/^\/scopesigma_restore_d081_/) });
  expect(readFileSync(path.join(f.bin, "argv.jsonl"), "utf8")).not.toMatch(/fixture-password|postgresql:/); expect(existsSync(path.join(f.bin, "removed"))).toBe(true);
  expect(f.calls()).toContain(`rm -f -- ${record(f).value.inspection.id}`);
  expect(f.calls()).not.toContain("ps -a -q --no-trunc --filter");
});
it("inspection run failure before container creation retains only the startup failure reason", async () => {
  const f = fixture(); f.flag("vanish-pilot");
  const r = (await failedNoPass(f)), e = record(f);
  expect(r.stdout).toContain("DRILL FAIL: Inspection runtime startup failed.");
  expect(r.stdout + r.stderr).not.toContain("inspection cleanup failed");
  expect(e.value.reason).toBe("Inspection runtime startup failed.");
  // Name every expected evidence file so a missing artifact fails instead of being skipped.
  const stamp = path.basename(e.folder).replace(/^d081-drill-/, "");
  const records = [path.join(e.folder, "drill-record.json"), path.join(f.copyDir, `drill-record-${stamp}.json`)];
  const summaries = [path.join(e.folder, "summary.txt"), path.join(f.copyDir, `drill-summary-${stamp}.txt`)];
  for (const file of records) expect(JSON.parse(readFileSync(file, "utf8"))).toMatchObject({ status: "FAIL", resultLabel: "DRILL FAIL", reason: "Inspection runtime startup failed." });
  for (const file of summaries) {
    const text = readFileSync(file, "utf8");
    expect(text.split("\n")[0]).toBe("DRILL FAIL"); expect(text).not.toContain("inspection cleanup failed");
  }
  expect(existsSync(path.join(f.bin, "inspection.json"))).toBe(false);
  expect(f.calls()).not.toContain("rm -f --");
});
it("inspection run failure after container creation still removes the guarded container by ID", async () => {
  const f = fixture(); f.flag("fail-inspection-start-after-create");
  const r = (await failedNoPass(f)), e = record(f);
  expect(r.stdout + r.stderr).not.toContain("inspection cleanup failed");
  expect(e.value.reason).toBe("Inspection runtime startup failed.");
  const container = JSON.parse(readFileSync(path.join(f.bin, "inspection.json"), "utf8"));
  expect(e.value.inspection.id).toBe(container.Id);
  expect(f.calls()).toContain(`rm -f -- ${container.Id}`);
  expect(existsSync(path.join(f.bin, "removed"))).toBe(true);
});
it("inspection run failure leaving a container that fails the ownership guard never removes it", async () => {
  const f = fixture(); f.flag("fail-inspection-start-after-create"); f.flag("foreign-inspection-label");
  const r = (await failedNoPass(f));
  expect(r.stdout).toContain("Inspection runtime startup failed.; inspection cleanup failed");
  expect(record(f).value.reason).toBe("Inspection runtime startup failed.; inspection cleanup failed");
  expect(f.calls()).toContain("ps -a -q --no-trunc --filter");
  expect(f.calls()).not.toContain("rm -f --"); expect(existsSync(path.join(f.bin, "removed"))).toBe(false);
});
it("inspection cleanup reports failure when the container existence query fails", async () => {
  const f = fixture(); f.flag("vanish-pilot"); f.flag("fail-inspection-list");
  const r = (await failedNoPass(f));
  expect(r.stdout).toContain("Inspection runtime startup failed.; inspection cleanup failed");
  expect(record(f).value.reason).toBe("Inspection runtime startup failed.; inspection cleanup failed");
  expect(f.calls()).not.toContain("rm -f --");
});
it("missing inspection DATABASE_URL override fails the effective-target assertion", async () => {
  const f = fixture(), p = path.join(f.root, "scripts/ops/restore-drill.sh"); writeFileSync(p, readFileSync(p, "utf8").replace("-e DATABASE_URL -e PURGE_DATABASE_URL=", "-e PURGE_DATABASE_URL=")); (await failedNoPass(f));
});
it("keeps inspection for the pending human check, then removes only the recorded identity", async () => {
  const f = fixture(), r = (await f.run(["drill", f.archive, "--keep-inspection"])); expect(r.status, r.stdout + r.stderr).toBe(0);
  const e = record(f); expect(e.value.humanCheck).toBe("PENDING"); expect(e.value.inspection.kept).toBe(true); expect(r.stdout).toContain("Stop command:"); expect(existsSync(path.join(f.bin, "removed"))).toBe(false);
  const stop = (await f.run(["stop-inspection", e.folder])); expect(stop.status, stop.stderr).toBe(0); expect(f.calls()).toContain(`rm -f -- ${e.value.inspection.id}`); expect(existsSync(path.join(f.bin, "removed"))).toBe(true);
});
// Stop guards need only a retained inspection receipt, not a complete restore,
// archive round-trip and browser probe for every field. The real drill → stop
// contract is still exercised immediately above.
function retainedInspection() {
  const f = fixture(), stamp = "stop_fixture", id = `inspection-${stamp}`;
  const folder = path.join(f.root, "reports/private/backups", `d081-drill-${stamp}`);
  mkdirSync(folder);
  const value = { inspection: { kept: true, container: `${project}-d081-inspect`, stamp, id, workingDir: f.root } };
  writeFileSync(path.join(folder, "drill-record.json"), JSON.stringify(value));
  const container = { Id: id, Config: { Labels: {
    "com.docker.compose.project": project, "com.docker.compose.project.working_dir": f.root, "scopesigma.d081.drill": stamp,
  } } };
  const inspectionPath = path.join(f.bin, "inspection.json");
  writeFileSync(inspectionPath, JSON.stringify(container));
  return { f, folder, value, container, inspectionPath };
}
it("stop-inspection accepts a matching retained inspection receipt", async () => {
  const { f, folder, value } = retainedInspection();
  const result = await f.run(["stop-inspection", folder]);
  expect(result.status, result.stderr).toBe(0);
  expect(f.calls()).toContain(`rm -f -- ${value.inspection.id}`);
});
it.each(["com.docker.compose.project", "com.docker.compose.project.working_dir", "scopesigma.d081.drill", "Id"] as const)("stop-inspection refuses changed %s", async key => {
  const { f, folder, container, inspectionPath } = retainedInspection();
  if (key === "Id") container.Id = "replacement"; else container.Config.Labels[key] = "foreign";
  writeFileSync(inspectionPath, JSON.stringify(container));
  const result = await f.run(["stop-inspection", folder]);
  expect(result.status).not.toBe(0);
  expect(result.stderr).toContain(key === "Id" ? "inspection container identity changed" : "inspection container ownership mismatch");
  expect(f.calls()).not.toContain("rm -f --");
  expect(existsSync(path.join(f.bin, "removed"))).toBe(false);
});

it.each(["owner", "%6fwner"])("refuses effective admin/app role equality %s before build/start", async role => {
  const f = fixture(); f.config.services["recovery-operations"].environment.APPLICATION_DATABASE_URL = `postgresql://${role}:fixture-password@recovery-postgres:5432/postgres`; f.saveConfig(); (await refusedBeforeStart(f, /Resolved Compose recovery guards/));
});
it.each(["id", "stamp"] as const)("stop-inspection refuses an empty recorded %s", async key => {
  const { f, folder, value } = retainedInspection();
  value.inspection[key] = "";
  writeFileSync(path.join(folder, "drill-record.json"), JSON.stringify(value));
  const result = await f.run(["stop-inspection", folder]);
  expect(result.status).not.toBe(0); expect(result.stderr).toContain("missing or inconsistent inspection identity");
  expect(f.calls()).not.toContain("rm -f --"); expect(existsSync(path.join(f.bin, "removed"))).toBe(false);
});

it("actual same-device storage still requires --rehearsal if recorded flags are false", async () => {
  const f = fixture(), p = path.join(f.copyDir, "copy-record.json"), c = JSON.parse(readFileSync(p, "utf8")); c.sameDevice = false; c.rehearsalOnly = false; writeFileSync(p, JSON.stringify(c));
  const r = (await f.run(["drill", f.archive], {}, false)); expect(r.status).not.toBe(0); expect(r.stderr).toContain("requires --rehearsal"); expect(f.calls()).not.toMatch(/\b(up|run|build)\b/);
});

it("rejects a receipt role mismatch even when the app probe is skipped", async () => { const f = fixture(); f.flag("receipt-mismatch", "role"); (await failedNoPass(f, ["drill", f.archive, "--skip-app-check"])); });

it.each(["vanish-operations", "vanish-pilot"])("image disappearance after preflight (%s) fails using a private config without build definitions", async name => {
  const f = fixture(); f.flag(name); (await failedNoPass(f)); expect(f.calls()).not.toMatch(/\bbuild\b/);
  const configs = readFileSync(path.join(f.bin, "run-config-paths"), "utf8").trim().split("\n");
  for (const config of configs) expect(existsSync(config)).toBe(false);
});
it.each([
  { keep: false, skip: false, rehearsal: false, label: "DRILL PASS (AUTOMATED ONLY — human browser check not done; not L-5 evidence)" },
  { keep: false, skip: true, rehearsal: false, label: "DRILL PASS (AUTOMATED ONLY — human browser check not done; not L-5 evidence)" },
  { keep: true, skip: false, rehearsal: false, label: "DRILL PASS" },
  { keep: true, skip: false, rehearsal: true, label: "DRILL PASS (REHEARSAL ONLY — not L-5 evidence)" },
  { keep: false, skip: false, rehearsal: true, label: "DRILL PASS (AUTOMATED ONLY — human browser check not done; not L-5 evidence)" },
])("result label matches human/rehearsal state: %j", async value => {
  const f = fixture(!value.rehearsal);
  const r = (await f.run(["drill", f.archive, ...(value.keep ? ["--keep-inspection"] : []), ...(value.skip ? ["--skip-app-check"] : [])], {}, value.rehearsal));
  expect(r.status, r.stdout + r.stderr).toBe(0); expect(r.stdout.trim().split("\n").at(-1)).toBe(value.label);
  const e = record(f); expect(e.value.resultLabel).toBe(value.label); expect(readFileSync(path.join(e.folder, "summary.txt"), "utf8").split("\n")[0]).toBe(value.label);
  expect(e.value.humanCheck).toBe(value.keep ? "PENDING" : "NOT_PERFORMED");
});
// Inject one I/O fault into the private runbook copy's real finalize branch.
// Wrapping every Python invocation previously paid two interpreter startups for
// every runbook stage and reached 5.03 s under build load. Keep the complete drill
// and all fault assertions, without that unrelated wrapper/process overhead.
test.each(["summary-flush", "summary-fsync", "final-record-create", "late-commit-fsync", "late-directory-fsync"])("finalization failure %s leaves only FAIL summaries/records locally and on medium", async fault => {
  const f = fixture();
  const injection = `import builtins
_original_open=builtins.open
_original_fsync=os.fsync
_fired=False
_fault=${JSON.stringify(fault)}
class _FaultFile:
 def __init__(self,f): self.f=f
 def __getattr__(self,k): return getattr(self.f,k)
 def __enter__(self): return self
 def __exit__(self,*a): return self.f.__exit__(*a)
 def flush(self):
  global _fired
  if not _fired and _fault=='summary-flush': _fired=True; raise OSError('injected summary flush failure')
  return self.f.flush()
def _open(p,*a,**kw):
 global _fired
 name=str(p)
 if not _fired and _fault=='final-record-create' and name.endswith('/drill-record.json') and a and a[0]=='x': _fired=True; raise OSError('injected final record creation failure')
 f=_original_open(p,*a,**kw)
 if name.endswith('/summary.txt.pending') and a and a[0]=='x' and _fault=='summary-flush': return _FaultFile(f)
 return f
def _fsync(fd):
 global _fired
 name=os.readlink('/proc/self/fd/'+str(fd))
 if not _fired and _fault=='summary-fsync' and name.endswith('/summary.txt.pending'): _fired=True; raise OSError('injected summary fsync failure')
 if not _fired and _fault=='late-directory-fsync' and os.path.isdir(name) and os.path.isfile(name+'/drill-record.json'):
  with _original_open(name+'/drill-record.json') as f: ready=__import__('json').load(f)['status']=='PASS'
  if ready: _fired=True; raise OSError('injected final directory fsync failure')
 if not _fired and _fault=='late-commit-fsync' and name.endswith('/summary.txt.pending'):
  with _original_open(name) as f: content=f.read()
  if content.startswith('DRILL PASS'): _fired=True; raise OSError('injected commit fsync failure')
 return _original_fsync(fd)
builtins.open=_open
os.fsync=_fsync
`;
  const runbook = path.join(f.root, "scripts/ops/restore-drill.sh");
  const source = readFileSync(runbook, "utf8"), branch = "    elif mode == 'finalize':";
  expect(source.split(branch)).toHaveLength(2);
  writeFileSync(runbook, source.replace(branch, `${branch}\n        exec(${JSON.stringify(injection)})`));
  const failure = await failedNoPass(f);
  expect(failure.stdout + failure.stderr).toContain("evidence finalization failed");
  const e = record(f); expect(e.value.status).toBe("FAIL");
}, 60_000);

test("operator setup keeps an interactive terminal open on guard failure and every L-5 block parses", () => {
  const f = fixture(), text = readFileSync("docs/operations/pilot/launch-checklist.md", "utf8");
  const section = text.slice(text.indexOf("## L-5 —"), text.indexOf("## L-7 —"));
  const blocks = [...section.matchAll(/^```bash\n([\s\S]*?)^```/gm)].map(match => match[1]!);
  expect(blocks.length).toBe(10);
  for (const block of blocks) {
    expect(block).not.toMatch(/(?:^|\n)\s*(?:set\s+-[^\n]*[eu]|exit\b)/);
    expect(spawnSync("bash", ["-n"], { input: block, encoding: "utf8" }).status).toBe(0);
  }
  const setup = blocks[0]!.replace("<served-checkout>", f.root).replace("<usb-mount>", f.medium);
  const r = spawnSync("bash", ["--noprofile", "--norc", "-ic", setup+"\nprintf 'TERMINAL_STILL_OPEN\n'"], { encoding: "utf8", cwd: f.root, env: { ...process.env, PATH: `${f.bin}:${process.env.PATH}` }, stdio: ["ignore", "pipe", "pipe"] });
  expect(r.status, r.stdout+r.stderr).toBe(0); expect(r.stdout).toContain("STOP: invalid SOURCE_REVISION"); expect(r.stdout).toContain("TERMINAL_STILL_OPEN");
}, 60_000);

it.each(["third", "oversize", "pax", "longname"])("refuses %s archive from headers before reading payload or extracting", async kind => {
  const f = fixture();
  // Deliberately truncate immediately after the decisive header. A full listing or
  // extraction would fail with unexpected end-of-data instead of the budget error.
  const made = spawnSync("python3", ["-I", "-c", `import gzip,tarfile,sys
p,kind=sys.argv[1:]
data=b''
if kind=='third':
 for n in ['synthetic.dump','synthetic.dump.json']:
  i=tarfile.TarInfo(n);i.size=1;data+=i.tobuf(format=tarfile.GNU_FORMAT)+b'x'+b'\\0'*511
 i=tarfile.TarInfo('third');i.size=1024**4
else:
 i=tarfile.TarInfo('synthetic.dump');i.size=1024**5
if kind=='pax': i.type=tarfile.XHDTYPE
if kind=='longname': i.type=tarfile.GNUTYPE_LONGNAME
data+=i.tobuf(format=tarfile.GNU_FORMAT)
with gzip.open(p,'wb') as f:f.write(data)
`, f.archive, kind], { encoding: "utf8" });
  expect(made.status, made.stderr).toBe(0);
  const result = (await f.run(["copy", f.archive, f.medium, "--allow-same-device"]));
  expect(result.status).not.toBe(0);
  expect(result.stderr).toContain(kind === "third" ? "third member refused" : kind === "oversize" ? "extraction free space minus 2 GiB" : "only plain regular files allowed");
  expect(result.stderr).not.toContain("unexpected end");
  expect(readdirSync(f.medium)).toEqual([]);
});

it.each(["concat", "concat-zero", "corrupt-header", "trailing-data", "bad-crc", "truncated-gzip", "metadata-limit"])("refuses %s without extracting any third file or copying to the medium", async kind => {
  const f = fixture();
  const made = spawnSync("python3", ["-I", "-c", `import gzip,pathlib,tarfile,sys
p,kind,pair_folder=sys.argv[1:]
def member(name,payload):
 i=tarfile.TarInfo(name);i.size=len(payload)
 return i.tobuf(format=tarfile.GNU_FORMAT)+payload+b'\\0'*((-len(payload))%512)
pair=member('synthetic.dump',(pathlib.Path(pair_folder)/'synthetic.dump').read_bytes())+member('synthetic.dump.json',(pathlib.Path(pair_folder)/'synthetic.dump.json').read_bytes())
third=member('evil.bin',b'x'*1024*1024)
if kind=='metadata-limit':
 i=tarfile.TarInfo('synthetic.dump.json');i.size=16*1024**2+1
 data=member('synthetic.dump',b'x')+i.tobuf(format=tarfile.GNU_FORMAT)
elif kind=='corrupt-header':
 bad=bytearray(tarfile.TarInfo('corrupt').tobuf(format=tarfile.GNU_FORMAT));bad[0]^=1
 data=pair+bad+third+b'\\0'*1024
elif kind=='trailing-data': data=pair+b'\\0'*1024+b'not a tar header'
else: data=pair+b'\\0'*1024
compressed=gzip.compress(data)
if kind=='concat': compressed+=gzip.compress(third+b'\\0'*1024)
if kind=='concat-zero': compressed+=gzip.compress(b'\\0'*1024)
if kind=='bad-crc': compressed=compressed[:-8]+bytes([compressed[-8]^1])+compressed[-7:]
if kind=='truncated-gzip': compressed=compressed[:-4]
with open(p,'wb') as out:out.write(compressed)
`, f.archive, kind, f.pair], { encoding: "utf8" });
  expect(made.status, made.stderr).toBe(0);
  const result = (await f.run(["copy", f.archive, f.medium, "--allow-same-device"]));
  expect(result.status).not.toBe(0);
  if (kind === "metadata-limit") expect(result.stderr).toContain("metadata member exceeds 16 MiB limit");
  if (kind.startsWith("concat")) expect(result.stderr).toContain("concatenated gzip members");
  if (["corrupt-header", "trailing-data"].includes(kind)) expect(result.stderr).toContain("third member refused or trailing non-zero data");
  expect(readdirSync(f.medium)).toEqual([]);
});

test("extracts only the expected pair with private modes, no owner/permission carry-over and no clobber", () => {
  const f = fixture(), source = readFileSync("scripts/ops/restore-drill.sh", "utf8").split("<<'PY'\n")[1]!.split("\nPY\n")[0]!;
  const folder = path.join(f.directory, "extraction"); mkdirSync(folder, { mode: 0o700 });
  const run = () => spawnSync("python3", ["-I", "-", "extract", f.archive, folder], { input: source, encoding: "utf8" });
  expect(run().status).toBe(0);
  expect(readdirSync(folder).sort()).toEqual(["synthetic.dump", "synthetic.dump.json"]);
  for (const name of readdirSync(folder)) expect(statSync(path.join(folder, name)).mode & 0o777).toBe(0o600);
  writeFileSync(path.join(folder, "synthetic.dump"), "keep original");
  expect(run().status).not.toBe(0);
  expect(readFileSync(path.join(folder, "synthetic.dump"), "utf8")).toBe("keep original");
}, 60_000);
test("accepts real GNU tar output for every final-member block position in a record (end padding up to 10,752 bytes)", () => {
  const f = fixture(), source = readFileSync("scripts/ops/restore-drill.sh", "utf8").split("<<'PY'\n")[1]!.split("\nPY\n")[0]!;
  const tails = new Set<number>();
  for (let blocks = 0; blocks < 20; blocks++) {
    const work = path.join(f.directory, `gnu-${blocks}`), folder = path.join(work, "out"); mkdirSync(folder, { recursive: true, mode: 0o700 });
    writeFileSync(path.join(work, "synthetic.dump"), Buffer.alloc(blocks * 512 + 100, 7)); writeFileSync(path.join(work, "synthetic.dump.json"), "{}");
    const archive = path.join(work, "synthetic.tar.gz");
    expect(spawnSync("tar", ["-czf", archive, "-C", work, "--", "synthetic.dump", "synthetic.dump.json"]).status).toBe(0);
    const raw = gunzipSync(readFileSync(archive)); let end = raw.length; while (end > 0 && raw[end - 1] === 0) end--;
    tails.add(raw.length - Math.ceil(end / 512) * 512);
    const r = spawnSync("python3", ["-I", "-", "extract", archive, folder], { input: source, encoding: "utf8" });
    expect(r.status, `${blocks}: ${r.stderr}`).toBe(0);
  }
  expect(Math.max(...tails)).toBe(10_752);
}, 60_000);
