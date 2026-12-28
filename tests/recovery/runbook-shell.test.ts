import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { databaseConnection } from "../../scripts/ops/database-recovery";
import { purgeRoleConnection } from "../../scripts/ops/application-role";
import { LIVE_PROJECT } from "../../src/verification/live-compose-project";

// Execute whole fenced blocks, including the operator's final phase invocation.
function section(path: string, heading: string, nextHeading: string) {
  const document = readFileSync(path, "utf8");
  const start = document.indexOf(heading), end = document.indexOf(nextHeading, start);
  if (start < 0 || end < 0) throw new Error(`Missing runbook section: ${heading}`);
  return document.slice(start, end);
}
const recovery = section("docs/operations/RECOVERY_RUNBOOK.md", "## Recover live (Dell runtime)", "## Repeat the synthetic recovery proof");
const pilot = section("docs/operations/PILOT_RUNBOOK.md", "## Inspect a recovered database without replacing a running application", "## Verify a candidate");
it("documents the current migration count and final schema from the journal", () => {
  const journal = JSON.parse(readFileSync("drizzle/meta/_journal.json", "utf8")) as { entries: Array<{ tag: string }> };
  const current = /Current M7 requires all (\d+) entries through\s+`([^`]+)`/.exec(recovery);
  expect(current).not.toBeNull();
  expect(Number(current![1])).toBe(journal.entries.length);
  expect(current![2]).toBe(journal.entries.at(-1)!.tag);
  expect(recovery).toContain("Never downgrade images across 0012, 0013, 0014 or 0016.");
});

it("documents the milestone data-loss risk of image-only rollback", () => {
  const operations = readFileSync("docs/11_OPERATIONS_BACKUP_AND_SECURITY.md", "utf8");
  for (const document of [recovery, operations]) {
    expect(document.replace(/\s+/g, " ")).toContain("An older runtime can silently clear a saved milestone if it revises that phase, even before the first phase retirement.");
  }
});
// No CommonMark parser is installed. Keep executable fences at column zero so
// list continuation rules cannot detach a heredoc or swallow following prose.
function fencedBlocks(document: string) {
  const blocks: Array<{ language: string; code: string }> = [];
  let open: { language: string; indent: string; lines: string[] } | undefined;
  for (const line of document.split("\n")) {
    const fence = /^( *)```(\w*)\s*$/.exec(line);
    if (!fence) { open?.lines.push(line); continue; }
    if (open) {
      if (fence[2] || fence[1] !== open.indent) throw new Error("Unbalanced runbook fence");
      blocks.push({ language: open.language, code: open.lines.join("\n") + "\n" });
      open = undefined;
    } else {
      const language = fence[2] ?? "";
      if (!language) throw new Error("Closing runbook fence without opener");
      if (["bash", "python"].includes(language) && fence[1]) throw new Error("Executable fence must be outside the list");
      open = { language, indent: fence[1] ?? "", lines: [] };
    }
  }
  if (open) throw new Error("Unclosed runbook fence");
  return blocks;
}
function block(document: string, name: string) {
  const code = fencedBlocks(document).find(item => item.language === "bash" && item.code.includes(`${name}() {`))?.code;
  if (!code) throw new Error(`Missing runbook phase ${name}`);
  return code;
}

it.each(["fresh", "existing", "configured"].flatMap(install => [true, false].map(newline => ({ install, newline }))))("password-append instructions preserve credentials for $install installs (final newline: $newline)", ({ install, newline }) => {
  const document = readFileSync("docs/11_OPERATIONS_BACKUP_AND_SECURITY.md", "utf8");
  const [owner, roles] = fencedBlocks(document).filter(item => item.language === "bash");
  if (!owner || !roles) throw new Error("Missing separate owner and role password blocks");
  expect(owner.code).toContain("POSTGRES_PASSWORD=");
  expect(roles.code).not.toContain("POSTGRES_PASSWORD");
  expect(owner.code + roles.code).not.toContain("rg -q");
  const directory = mkdtempSync(join(tmpdir(), "scopesigma-password-docs-"));
  try {
    const initial = "SCOPESIGMA_BACKUP_LABEL=synthetic\n" + (install === "fresh" ? "" : "POSTGRES_PASSWORD=existing-owner\n"
      + (install === "configured" ? "APP_DB_PASSWORD=existing-app\nPURGE_DB_PASSWORD=existing-purge\n" : ""));
    writeFileSync(join(directory, ".env"), newline ? initial : initial.trimEnd());
    const code = `openssl() { printf 'synthetic-random'; }\n${install === "fresh" ? owner.code : ""}\n${roles.code}\n${roles.code}`;
    const result = spawnSync("bash", ["--noprofile", "--norc"], { cwd: directory, input: code, encoding: "utf8" });
    expect(result.status, result.stderr).toBe(0); expect(result.stdout).toBe("");
    const content = readFileSync(join(directory, ".env"), "utf8");
    expect(content.endsWith("\n")).toBe(true);
    const lines = content.trim().split("\n");
    expect(lines).toHaveLength(4);
    expect(lines).toContain("SCOPESIGMA_BACKUP_LABEL=synthetic");
    expect(lines).toContain(`POSTGRES_PASSWORD=${install === "fresh" ? "synthetic-random" : "existing-owner"}`);
    expect(lines).toContain(`APP_DB_PASSWORD=${install === "configured" ? "existing-app" : "synthetic-random"}`);
    expect(lines).toContain(`PURGE_DB_PASSWORD=${install === "configured" ? "existing-purge" : "synthetic-random"}`);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

it.each([
  { path: "docs/operations/PILOT_RUNBOOK.md", bash: 3, python: 2 },
  { path: "docs/operations/RECOVERY_RUNBOOK.md", bash: 12, python: 5 },
])("extracts intact balanced Bash/Python blocks from $path", ({ path, bash, python }) => {
  const blocks = fencedBlocks(readFileSync(path, "utf8"));
  const scripts = blocks.filter(item => item.language === "bash");
  expect(scripts).toHaveLength(bash);
  let pythonCount = 0;
  for (const { code } of scripts) {
    expect(spawnSync("bash", ["-n"], { input: code, encoding: "utf8" }).status).toBe(0);
    const starts = [...code.matchAll(/<<'?(PY\w*)'?/g)];
    const bodies = [...code.matchAll(/<<'?(PY\w*)'?[^\n]*\n([\s\S]*?)^\1$/gm)];
    expect(bodies).toHaveLength(starts.length);
    for (const match of bodies) {
      expect(spawnSync("python3", ["-c", "import sys; compile(sys.stdin.read(), '<runbook>', 'exec')"], { input: match[2], encoding: "utf8" }).status).toBe(0);
      pythonCount++;
    }
  }
  expect(pythonCount).toBe(python);
});
const prepare = block(recovery, "prepare_recovery")
  .replace(`RECOVERY_PROJECT=${LIVE_PROJECT}`, "RECOVERY_PROJECT=scopesigma-dev-shell-test")
  .replace("RECOVERY_PORT=3000", "RECOVERY_PORT=3430").replace("RECOVERY_HOST='<site-host>'", "RECOVERY_HOST=localhost");

const stubs = String.raw`
set +e +u
set +o pipefail
export STUB_CALLS="$PWD/calls"
: > "$STUB_CALLS"
record() { printf '%s\n' "$*" >> "$STUB_CALLS"; }
fails() { [[ ",$FAIL_STEPS," == *",$1,"* ]]; }
psql() {
  record "psql $*"
  if [[ "$*" == *"sh -v old="* ]]; then
    local sql
    sql=$(cat)
    record "SQL $sql"
    if [[ "$sql" == "SELECT EXISTS"* ]]; then
      fails existence && return 2
      printf '%s\n' "$DB_EXISTS"
    else
      fails rename && return 2
    fi
  elif [[ "$*" == *" -At sh "* ]]; then
    local sql
    sql=$(cat)
    record "SQL $sql"
    fails admin-table-check && return 2
    printf '%s\n' "$ADMIN_TABLE_EXISTS"
  elif [[ "$*" == *"copy (select"* ]]; then
    fails counters && return 2
    printf 'id,change_sequence\n00000000-0000-0000-0000-000000000001,%s\n' "$COUNTER"
  else
    fails migrations && return 2
    printf 'migrations\n'
  fi
  return 0
}
docker() {
  record "docker $*"
  case "$*" in
    *"config --format json"*)
      fails config && return 2
      python3 - <<'PYCONFIG'
import json,os
from pathlib import Path
values=dict(line.split('=',1) for line in Path('.env').read_text().splitlines() if '=' in line)
database=values['POSTGRES_DB']
app='postgresql://app:secret@postgres:5432/'+database
pilot=os.environ.get('PILOT_DATABASE_URL') or values.get('PILOT_DATABASE_URL') or app
purge=values.get('PURGE_DATABASE_URL') or 'postgresql://purge:secret@postgres:5432/'+database
failure=os.environ.get('FAIL_STEPS','').split(',')
if 'purge-host' in failure: purge=purge.replace('@postgres:', '@other:')
if 'purge-port' in failure: purge=purge.replace(':5432/', ':5433/')
if 'purge-database' in failure: purge+='other'
if 'purge-options' in failure: purge+='?host=other'
if 'wrong-config' in os.environ.get('FAIL_STEPS','').split(','): pilot='postgresql://app:secret@postgres:5432/scopesigma'
if os.environ.get('RESOLVED_COMPOSE'):
    c=json.loads(os.environ['RESOLVED_COMPOSE'])
    for service in c['services'].values():
        for key,value in service.get('environment',{}).items():
            if isinstance(value,str) and value.startswith('postgresql://'):
                service['environment'][key]=value.replace('/scopesigma','/'+database)
    c['services']['postgres']['environment']['POSTGRES_DB']=database
    print(json.dumps(c))
    raise SystemExit
print(json.dumps({'name':'scopesigma-dev-shell-test','services':{
 'pilot':{'image':os.environ.get('PILOT_IMAGE','shell-pilot:recorded'),'build':{'context':'.'},'environment':{'DATABASE_URL':pilot,'PURGE_DATABASE_URL':purge}},
 'postgres':{'image':'postgres:synthetic','environment':{'POSTGRES_DB':database}},
 'operations':{'image':'shell-operations:synthetic','environment':{'APPLICATION_DATABASE_URL':'postgresql://app:secret@postgres:5432/postgres'}},
 'migrate':{'environment':{'DATABASE_URL':app,'APPLICATION_DATABASE_URL':app}}
}}))
PYCONFIG
      ;;
    "image inspect "*) fails image && return 2; printf 'sha256:synthetic\n' ;;
    "inspect "*) printf 'shell-test-volume\n' ;;
    *"ps -q postgres") printf 'shell-postgres\n' ;;
    "compose exec "*)
      if [[ "$*" == *'test "$POSTGRES_DB"'* ]]; then return 0; fi
      psql "$@"; return $? ;;
    *"pg_restore --data-only"*)
      fails dump && return 2
      printf 'COPY public.projects (id, change_sequence) FROM stdin;\n00000000-0000-0000-0000-000000000001\t1\n\\.\n' ;;
    *"db:restore"*) fails restore && return 2; printf 'status: PASS\n' ;;
    *"admin:token clear"*) fails admin-token && return 2 ;;
    *"pnpm exec tsx"*) fails role && return 2 ;;
    *" run "*" migrate") fails migrate && return 2 ;;
    *" stop "*) fails stop && return 2 ;;
    *"--force-recreate"*) fails refresh && return 2 ;;
    *" up "*|*"--detach"*)
      if [[ "$*" == *"--detach"* ]]; then
        local config
        while [[ $# -gt 0 ]]; do
          if [[ "$1" == --file ]]; then config=$2; break; fi
          shift
        done
        python3 - "$config" <<'PYRUN' || return 2
import json,sys
c=json.load(open(sys.argv[1])); pilot=c["services"]["pilot"]
assert "build" not in pilot and pilot["image"]
assert pilot["environment"]["SCOPESIGMA_ADMIN_PASSWORD_HASH"]==""
assert pilot["environment"]["PURGE_DATABASE_URL"]==""
assert c["name"]=="scopesigma-dev-shell-test"
PYRUN
        record "inspection configuration has image and no build"
      fi
      fails start && return 2 ;;
    *" logs "*) fails logs && return 2; printf 'normal startup\n' ;;
  esac
  return 0
}
curl() {
  local url key output='' write_out='' body='{}' status=200
  for url do :; done
  key=$(printf '%s' "$url" | sed 's|.*/api/||')
  if [[ "$*" == *foreign.invalid* ]]; then key=foreign; fi
  record "curl $key"
  record "curl-args $*"
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --output) output=$2; shift ;;
      --write-out) write_out=$2; shift ;;
    esac
    shift
  done
  if [[ "$key" == foreign ]]; then
    if fails foreign; then status=200; else status=403; fi
  else
    fails "$key" && return 22
  fi
  if fails "$key-302"; then status=302; fi
  if fails "$key-500"; then status=500; fi
  if [[ "$key" == projects ]]; then
    if fails parse; then body='{}'; else body='[{"id":"project-a"},{"id":"project-b"}]'; fi
  fi
  if [[ -n "$output" ]]; then printf '%s' "$body" > "$output"; else printf '%s' "$body"; fi
  if [[ -n "$write_out" ]]; then printf '%s' "$status"; fi
}

`;

function execute(code: string, env: Record<string, string> = {}) {
  const dir = mkdtempSync(join(tmpdir(), "scopesigma-runbook-shell-"));
  try {
    writeFileSync(join(dir, ".env"), "POSTGRES_DB=scopesigma\n");
    writeFileSync(join(dir, "receipt.json"), JSON.stringify({ status: "PASS", target: { host: "recovery-postgres", port: 5432, databaseName: "scopesigma_restore_shell" }, applicationRole: { name: "app", verified: true } }));
    const result = spawnSync("bash", ["--noprofile", "--norc"], {
      cwd: dir, encoding: "utf8", env: { ...process.env, PILOT_DATABASE_URL: "", DB_EXISTS: "t", ADMIN_TABLE_EXISTS: "t", COUNTER: "1", FAIL_STEPS: "", ...env },
      input: `${stubs}\nmkdir -p reports/private\n${code}\nphase_status=$?\nprintf 'ALIVE status=%s target=%s\\n' "$phase_status" "$RECOVERY_TARGET"\ncat "$STUB_CALLS"\n`,
    });
    expect(result.error).toBeUndefined();
    expect(result.status).toBe(0);
    return { ...result, calls: readFileSync(join(dir, "calls"), "utf8") };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
const prepared = `${prepare}\n`;
const restored = `${prepared}${block(recovery, "preserve_and_restore_recovery")}\n`;

it.each([
  { exists: "f", approved: "no", failure: "", restored: false },
  { exists: "f", approved: "yes", failure: "", restored: true },
  { exists: "t", approved: "no", failure: "", restored: true },
  { exists: "f", approved: "yes", failure: "existence", restored: false },
  { exists: "unexpected", approved: "yes", failure: "", restored: false },
  { exists: "t", approved: "yes", failure: "rename", restored: false },
  { exists: "t", approved: "yes", failure: "stop", restored: false },
])("whole preserve/restore block: %j", scenario => {
  const result = execute(`${prepared}RECOVERY_MISSING_DB_APPROVED=${scenario.approved}\n${block(recovery, "preserve_and_restore_recovery")}`, { DB_EXISTS: scenario.exists, FAIL_STEPS: scenario.failure });
  expect(result.stdout, result.stderr).toContain(`ALIVE status=${scenario.restored ? 0 : 1}`);
  expect(result.calls.includes("pnpm db:restore")).toBe(scenario.restored);
  if (!scenario.restored) expect(result.stderr).toContain("FAILED:");
  if (scenario.exists === "f") expect(result.calls).not.toContain("ALTER DATABASE");
});

it.each(["config", "image", "dump"])("preparation stops on %s failure", failure => {
  const result = execute(prepare, { FAIL_STEPS: failure });
  expect(result.stdout).toContain("ALIVE status=1");
  expect(result.stderr).toContain("FAILED:");
  expect(result.calls).not.toContain("db:restore");
  if (failure === "config") expect(result.calls).not.toContain("image inspect");
});

it.each(["restore", "migrations", "counters"])("restore phase stops on %s failure", failure => {
  const result = execute(restored, { FAIL_STEPS: failure });
  expect(result.stdout).toContain("ALIVE status=1");
  expect(result.stderr).toContain("FAILED:");
  if (failure === "restore") expect(result.calls).not.toContain("drizzle.__drizzle_migrations");
});

const projectProbes = ["project-a", "project-b"].flatMap(id => ["scope", "plan", "baselines"].map(endpoint => `projects/${id}/${endpoint}`));
const projectProbe = "projects/project-a/scope";
it.each(["", "health", "foreign", "about", "projects", "parse", projectProbe, "counters", "logs", "health,about,projects/project-a/scope,logs"])("whole acceptance block retains failures: %s", failure => {
  const result = execute(`${restored}FAIL_STEPS='${failure}'\n${block(recovery, "accept_recovery")}`);
  expect(result.stdout, result.stderr).toContain(`ALIVE status=${failure ? 1 : 0}`);
  expect(result.calls).toContain("curl health");
  expect(result.calls).toContain("curl foreign");
  expect(result.calls).toContain("curl about");
  expect(result.calls).toContain("curl projects\n");
  expect(result.calls).toContain("logs --tail 100");
  if (!["projects", "parse"].includes(failure)) {
    for (const key of projectProbes) expect(result.calls).toContain(`curl ${key}`);
  }
  if (failure) {
    expect(result.stderr).toContain("FAILED: recovery acceptance");
    expect(result.stdout).not.toContain("Recovery acceptance PASS");
  } else expect(result.stdout).toContain("Recovery acceptance PASS");
  if (failure.includes(",")) {
    for (const step of ["allowed Host health", "About response", "project project-a endpoint scope", "read application logs"]) expect(result.stderr).toContain(`FAILED: ${step}`);
  }
});

it("counter mismatch fails acceptance and rollback preserves recovery exports", () => {
  const result = execute(`${restored}${block(recovery, "accept_recovery")}
cp "$RECOVERY_EVIDENCE/recovery.projects.json" projects.saved
cp "$RECOVERY_EVIDENCE/recovery.counters.after.csv" counters.saved
COUNTER=2
accept_recovery "$RECOVERY_TARGET" "$RECOVERY_EVIDENCE/counters.expected.csv" mismatch
printf 'MISMATCH status=%s\\n' "$?"
COUNTER=1
${block(recovery, "rollback_recovery")}
accept_recovery "$RECOVERY_OLD_DB" "$RECOVERY_EVIDENCE/counters.broken.csv" rollback
cmp projects.saved "$RECOVERY_EVIDENCE/recovery.projects.json" && cmp counters.saved "$RECOVERY_EVIDENCE/recovery.counters.after.csv"
test -f "$RECOVERY_EVIDENCE/rollback.projects.json" && test -f "$RECOVERY_EVIDENCE/rollback.counters.after.csv"`);
  expect(result.stdout).toContain("MISMATCH status=1");
  expect(result.stdout).toContain("ALIVE status=0");
  expect(result.stderr).toContain("FAILED: compare acceptance counters");
});

it.each(["wrong-config", "purge-host", "purge-port", "purge-database", "purge-options", "admin-token", "role", "start", ""])("whole cutover phase: %s", failure => {
  const result = execute(`${restored}FAIL_STEPS='${failure}'\n${block(recovery, "repoint_and_start_recovery")}`);
  expect(result.stdout, result.stderr).toContain(`ALIVE status=${failure ? 1 : 0}`);
  if (["wrong-config", "purge-host", "purge-port", "purge-database", "purge-options", "admin-token", "role"].includes(failure)) expect(result.calls).not.toContain("--wait pilot");
});

const localPasswordAllowance = "SCOPESIGMA_ALLOW_LOCAL_DEFAULT_PASSWORDS";

it("scopes the published password opt-in to local migration and restore", () => {
  const local = readFileSync("compose.local.yaml", "utf8");
  const services = [...local.matchAll(/^  (\S+):\n    environment:\n      SCOPESIGMA_ALLOW_LOCAL_DEFAULT_PASSWORDS: "true"$/gm)];
  expect(services.map(match => match[1]).sort()).toEqual(["migrate", "operations"]);
  expect(local.split(localPasswordAllowance)).toHaveLength(3);
});

it.each(["compose.pilot.yaml", "compose.isolated.yaml", "scripts/release/compose.yaml"])(
  "keeps the published password opt-in out of %s", file => {
    expect(readFileSync(file, "utf8")).not.toContain(localPasswordAllowance);
  },
);

it("runs the whole cutover with the real resolved Compose shape and verifies the constructed target URLs", () => {
  // Generated with the fixture's command on the host (no daemon interaction).
  // Bind/build paths are normalized; source hashes require regeneration on edits.
  const fixture = JSON.parse(readFileSync("tests/fixtures/recovery-compose.resolved.json", "utf8"));
  for (const [path, digest] of Object.entries(fixture.sourceHashes)) {
    expect(createHash("sha256").update(readFileSync(path)).digest("hex"), `Regenerate Compose fixture: ${path}`).toBe(digest);
  }
  const c = fixture.configuration;
  expect(["postgres", "recovery-postgres"].map(service => c.volumes[c.services[service].volumes[0].source].name)).toEqual([
    `${c.name}_scopesigma_postgres19_data`, `${c.name}_scopesigma_recovery_postgres19_data`,
  ]);
  expect(new URL(c.services.operations.environment.APPLICATION_DATABASE_URL).pathname).toBe("/postgres");
  const allowanceByService = Object.fromEntries(Object.entries(c.services).flatMap(([name, value]) => {
    const environment = (value as { environment?: Record<string, string> }).environment;
    return environment && localPasswordAllowance in environment ? [[name, environment[localPasswordAllowance]]] : [];
  }));
  // The synthetic quality runner has its own test-only opt-in.
  expect(allowanceByService).toEqual({ quality: "true" });
  expect(c.services.quality.environment.SCOPESIGMA_N9_TMPFS).toBe("/tmp/scopesigma-n9");
  expect(c.services.quality.tmpfs).toEqual(["/tmp/scopesigma-n9:size=64m,mode=1777"]);
  expect(c.services.quality.shm_size).toBeUndefined();
  const target = "scopesigma_restore_fixture";
  const app = databaseConnection(c.services.operations.environment.APPLICATION_DATABASE_URL, target);
  const purge = purgeRoleConnection(app, c.services.operations.environment);
  for (const value of [app, purge]) {
    const url = new URL(value);
    expect(url.hostname).toBe("postgres"); expect(url.port).toBe("5432"); expect(url.pathname).toBe(`/${target}`);
  }
  expect(new URL(app).username).toBe(new URL(c.services.pilot.environment.DATABASE_URL).username);
  expect(new URL(purge).username).not.toBe(new URL(app).username);
  const result = execute(`${restored}${block(recovery, "repoint_and_start_recovery")}`, { RESOLVED_COMPOSE: JSON.stringify(c) });
  expect(result.stdout, result.stderr).toContain("ALIVE status=0");
  expect(result.calls).toContain("--wait pilot");
});

it.each(["0013", "0014"])("executes the documented role verifier with %s operations exports", level => {
  const script = /^\s+'(import assert[^\n]+)' \\\n/m.exec(block(recovery, "repoint_and_start_recovery"))?.[1];
  if (!script) throw new Error("Missing role verification script");
  const directory = mkdtempSync(join(tmpdir(), "scopesigma-role-verifier-"));
  try {
    // An older recorded image has neither of the dedicated-purge helpers.
    // Run the actual documented script against both module export shapes.
    writeFileSync(join(directory, "package.json"), '{"type":"module"}');
    const recoveryModule = `export function databaseConnection(value, name) { const u=new URL(value); u.pathname="/"+name; return u.href; }
      export async function verifyApplicationRecoveryRole(value) { if(new URL(value).pathname!=="/scopesigma_restore_fixture") throw Error("Wrong app target"); console.log("Application role target PASS"); }
      ${level === "0014" ? 'export async function verifyPurgeRecoveryRole(value) { const u=new URL(value); if(u.pathname!=="/scopesigma_restore_fixture" || u.username!=="purge") throw Error("Wrong purge target"); console.log("Purge role target PASS"); }' : ""}`;
    const rolesModule = level === "0014" ? 'export function purgeRoleConnection(value) { const u=new URL(value); u.username="purge"; return u.href; }' : "export {};";
    // Node/tsx resolves the runbook's relative imports from this scratch folder.
    writeFileSync(join(directory, "database-recovery.ts"), recoveryModule);
    writeFileSync(join(directory, "application-role.ts"), rolesModule);
    const localScript = script.replaceAll("./scripts/ops/", "./");
    const result = spawnSync(join(process.cwd(), "node_modules/.bin/tsx"), ["-e", localScript, "scopesigma_restore_fixture"], {
      cwd: directory, encoding: "utf8", env: { ...process.env, APPLICATION_DATABASE_URL: "postgresql://app:synthetic@postgres:5432/postgres" },
    });
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain("Application role target PASS");
    expect(result.stdout.includes("Purge role target PASS")).toBe(level === "0014");
    expect(result.stdout).toContain("Restricted roles PASS");
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

it("repoints both explicit application and purge URLs together, preserving private credentials without printing them", () => {
  const result = execute(`${restored}printf '%s\\n' 'PILOT_DATABASE_URL=postgresql://app:private-app@postgres/scopesigma' 'PURGE_DATABASE_URL=postgresql://purge:private-purge@postgres:5432/scopesigma' >> .env\n${block(recovery, "repoint_and_start_recovery")}\npython3 - "$RECOVERY_TARGET" <<'PY'\nfrom pathlib import Path\nimport sys,urllib.parse\nvalues=dict(line.split('=',1) for line in Path('.env').read_text().splitlines() if '=' in line)\nfor key in ('PILOT_DATABASE_URL','PURGE_DATABASE_URL'):\n    assert urllib.parse.urlsplit(values[key]).path=='/'+sys.argv[1]\nPY`);
  expect(result.stdout, result.stderr).toContain("ALIVE status=0");
  expect(result.stdout + result.stderr + result.calls).not.toMatch(/private-app|private-purge/);
});

it("clears the restored admin token after migration and before the recovered runtime starts", () => {
  const result = execute(`${restored}RECOVERY_FORWARD_MIGRATION=yes\n${block(recovery, "repoint_and_start_recovery")}`);
  expect(result.stdout).toContain("ALIVE status=0");
  const migration = result.calls.indexOf("docker compose run --rm --no-deps --pull never migrate");
  const clear = result.calls.indexOf("pnpm admin:token clear");
  const start = result.calls.indexOf("--wait pilot");
  expect(migration).toBeGreaterThanOrEqual(0);
  expect(clear).toBeGreaterThan(migration);
  expect(start).toBeGreaterThan(clear);
});

it("skips token clearing with a recorded note for pre-0013 or 0014 recovery without a database admin secret", () => {
  const result = execute(`${restored}${block(recovery, "repoint_and_start_recovery")}
phase_status=$?
test -s "$RECOVERY_EVIDENCE/admin-token-skipped.txt" || exit 2
cat "$RECOVERY_EVIDENCE/admin-token-skipped.txt"
(exit "$phase_status")`, { ADMIN_TABLE_EXISTS: "f", FAIL_STEPS: "admin-token" });
  expect(result.stdout).toContain("ALIVE status=0");
  expect(result.stdout).toContain("SKIPPED: admin token clear; public.admin_settings is absent");
  expect(result.calls).not.toContain("pnpm admin:token clear");
  expect(result.calls).toContain("--wait pilot");
});

it.each([{ exists: "t", failure: "admin-table-check" }, { exists: "unexpected", failure: "" }])("refuses cutover after an unreliable admin table check: %j", ({ exists, failure }) => {
  const result = execute(`${restored}${block(recovery, "repoint_and_start_recovery")}`, { ADMIN_TABLE_EXISTS: exists, FAIL_STEPS: failure });
  expect(result.stdout).toContain("ALIVE status=1");
  expect(result.stderr).toContain("FAILED:");
  expect(result.calls).not.toContain("--wait pilot");
  expect(result.calls).not.toContain("pnpm admin:token clear");
});


it("whole refresh and reconnect blocks succeed with local-only image policy", () => {
  const result = execute(`${restored}${block(recovery, "repoint_and_start_recovery")}
${block(recovery, "refresh_recovery_postgres")}
RECOVERY_TARGET=changed
${block(recovery, "resume_recovery").replace("'reports/private/recovery-<recorded-directory>/vars'", '"$RECOVERY_EVIDENCE/vars"')}`);
  expect(result.stdout).toContain("ALIVE status=0");
  const imageOperations = result.calls.split("\n").filter(line => /docker compose .* (run|up) /.test(line));
  for (const call of imageOperations) expect(call).toContain("--pull never");
  expect(result.calls).toContain("image inspect --format {{.Id}} scopesigma-dev-shell-test-migrate");
  expect(result.stdout).not.toContain("target=changed");
});

it.each(["", "missing", "working", "wrong-database", "wrong-config", "image"])("whole inspection block exports a shell-local URL and checks receipt: %s", failure => {
  let url = "postgresql://app:secret@recovery-postgres:5432/scopesigma_restore_shell";
  if (failure === "missing") url = "";
  if (failure === "working") url = "postgresql://app:secret@postgres:5432/scopesigma";
  if (failure === "wrong-database") url += "_wrong";
  const inspection = block(pilot, "start_recovery_inspection")
    .replace("'<host-receipt-path>'", "'receipt.json'").replace("'scopesigma-recovery-check-<unique>'", "'shell-inspection'").replace("'<unused-port>'", "'3430'");
  const result = execute(`unset PILOT_DATABASE_URL\nPILOT_DATABASE_URL='${url}'\n${inspection}`, { FAIL_STEPS: ["wrong-config", "image"].includes(failure) ? failure : "" });
  expect(result.stdout, result.stderr).toContain(`ALIVE status=${failure ? 1 : 0}`);
  expect(result.calls.includes("--detach")).toBe(!failure);
  if (failure) expect(result.stderr).toContain("FAILED:");
  else {
    expect(result.stdout).toContain("Verified recovery inspection: recovery-postgres scopesigma_restore_shell app");
    expect(result.calls).toContain("image inspect --format {{.Id}} shell-pilot:recorded");
    expect(result.calls.indexOf("image inspect")).toBeLessThan(result.calls.indexOf("run --no-deps"));
    expect(result.calls).toContain("run --no-deps --pull never --detach");
    expect(result.calls).toContain("inspection configuration has image and no build");
  }
});

it.each([false, true])("Caddy block resolves loopback and uses readable CA when present: %s", readable => {
  const result = execute(`${prepared}RECOVERY_CA=${readable ? '"$PWD/receipt.json"' : '/missing/ca'}\n${block(recovery, "probe_recovery_caddy")}`);
  expect(result.stdout).toContain("ALIVE status=0");
  expect(result.calls).toContain("--resolve <site-host>:443:127.0.0.1");
  expect(result.calls).toContain(readable ? "--cacert" : " -k ");
  // This phase uses a stub only; tests never contact the live Caddy route.
  if (!readable) expect(result.stderr).toContain("trusted LAN client TLS/browser check remains required");
});

it.each(["missing", "empty"])("restore refuses %s checkpoint counters before stopping readers", failure => {
  const clear = failure === "missing" ? 'rm "$RECOVERY_EVIDENCE/counters.expected.csv"' : ': > "$RECOVERY_EVIDENCE/counters.expected.csv"';
  const result = execute(`${prepared}${clear}\n${block(recovery, "preserve_and_restore_recovery")}`);
  expect(result.stdout).toContain("ALIVE status=1");
  expect(result.stderr).toContain("FAILED: require dump-derived checkpoint counters");
  expect(result.calls).not.toContain("docker compose stop");
  expect(result.calls).not.toContain("pnpm db:restore");
});

it("acceptance still rejects a restore counter mismatch if the operator continues", () => {
  const result = execute(`${prepared}COUNTER=2\n${block(recovery, "preserve_and_restore_recovery")}\n${block(recovery, "accept_recovery")}`);
  expect(result.stderr).toContain("FAILED: compare restored checkpoint counters");
  expect(result.stderr).toContain("FAILED: compare acceptance counters");
  expect(result.stdout).toContain("ALIVE status=1");
  expect(result.stdout).not.toContain("Recovery acceptance PASS");
});

const httpProbes = ["health", "foreign", "about", "projects", projectProbe];
it.each(httpProbes.flatMap(key => [302, 500].map(status => ({ key, status }))))(
  "whole acceptance block rejects HTTP $status for $key", ({ key, status }) => {
    const result = execute(`${restored}FAIL_STEPS='${key}-${status}'\n${block(recovery, "accept_recovery")}`);
    expect(result.stdout).toContain("ALIVE status=1");
    expect(result.stdout).not.toContain("Recovery acceptance PASS");
    expect(result.stderr).toContain(`expected HTTP ${key === "foreign" ? 403 : 200}, got ${status}`);
    expect(result.stderr).toContain("FAILED: recovery acceptance");
    expect(result.calls).toContain("curl about");
    expect(result.calls).toContain("logs --tail 100");
  },
);

it("aggregates named unexpected HTTP statuses across independent probes", () => {
  const result = execute(`${restored}FAIL_STEPS='health-302,foreign-500,about-500,projects/project-a/plan-302'\n${block(recovery, "accept_recovery")}`);
  for (const name of ["allowed Host health", "foreign Host must return 403", "About response", "project project-a endpoint plan"]) {
    expect(result.stderr).toContain(`FAILED: ${name} (expected HTTP`);
  }
  expect(result.stdout).toContain("ALIVE status=1");
  expect(result.calls).toContain("curl projects/project-b/baselines");
});
