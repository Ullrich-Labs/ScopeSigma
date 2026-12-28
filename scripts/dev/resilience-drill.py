#!/usr/bin/env python3
"""Isolated, synthetic failure drill. Output contains status/counts only."""
import argparse
import concurrent.futures
import json
import os
from pathlib import Path
import re
import signal
import subprocess
import sys
import time
import urllib.error
import urllib.request
import uuid


def require(condition, message="guard refused"):
    if not condition:
        raise SystemExit("refused: " + message)

ROOT = Path(__file__).resolve().parents[2]
PROJECT_PATTERN = r"scopesigma-dev-[a-z0-9][a-z0-9_-]*"
# Keep in sync with load-test.py: libpq defaults must not redirect guarded SQL.
PG_REDIRECT = ("PGHOST", "PGHOSTADDR", "PGPORT", "PGSERVICE", "PGSERVICEFILE", "PGSYSCONFDIR", "PGPASSFILE", "PGDATABASE", "PGOPTIONS")


def isolated_settings(root):
    """Project and port come only from the marked .env written by isolated-dev-env.sh init."""
    try:
        lines = (root / ".env").read_text().splitlines()
    except FileNotFoundError:
        return None, None
    if not lines or lines[0].strip() != "# scopesigma-isolated-dev-env":
        return None, None
    values = dict(line.split("=", 1) for line in lines[1:] if "=" in line and not line.startswith("#"))
    project, port = values.get("COMPOSE_PROJECT_NAME", ""), values.get("SCOPESIGMA_PORT", "")
    if not re.fullmatch(PROJECT_PATTERN, project) or not port.isdigit() or port == "3000":
        return None, None
    return project, port


PROJECT, _PORT = isolated_settings(ROOT)
BASE = "http://127.0.0.1:" + (_PORT or "0")
TABLES = ["projects", "audit_events", "baseline_estimate_revisions", "baseline_membership_seals", "baseline_phase_revisions", "baseline_scope_item_revisions", "baselines", "change_sets", "department_revisions", "departments", "estimate_components", "estimate_revision_lookup_versions", "estimate_revisions", "estimates", "legacy_import_rows", "legacy_imports", "legacy_source_mappings", "phase_allocations", "phase_revisions", "phases", "project_dimension_value_revisions", "project_dimension_values", "project_dimensions", "project_mutation_requests", "resource_type_revisions", "resource_types", "scope_item_revision_dimension_values", "scope_item_revision_resource_assignments", "scope_item_revision_tags", "scope_item_revisions", "scope_items", "tag_revisions", "tags"]
REVISIONS = [("scope_item", "scope_items", "project_sequence"), ("estimate", "estimates", "project_sequence"), ("phase", "phases", "project_sequence"), ("tag", "tags", "change_sequence"), ("resource_type", "resource_types", "change_sequence"), ("project_dimension_value", "project_dimension_values", "change_sequence"), ("department", "departments", "change_sequence")]


def run(args, check=True, **kwargs):
    result = subprocess.run(args, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, timeout=300, **kwargs)
    if check and result.returncode:
        raise RuntimeError("command failed; exit=" + str(result.returncode))
    return result.stdout


def compose(*args, **kwargs):
    return run(["docker", "compose", *args], **kwargs)


def label_guard(service):
    require(PROJECT and re.fullmatch(PROJECT_PATTERN, PROJECT), "isolated .env (scripts/isolated-dev-env.sh init) required")
    ids = compose("ps", "-a", "-q", service).split()
    require(len(ids) == 1, "one task container required")
    require(run(["docker", "inspect", "-f", '{{index .Config.Labels "com.docker.compose.project"}}', ids[0]]).strip() == PROJECT, "container label refused")
    if service in ("postgres", "recovery-postgres"):
        env = dict(item.partition("=")[::2] for item in json.loads(run(["docker", "inspect", "-f", "{{json .Config.Env}}", ids[0]])) or [])
        require(not env.keys() & set(PG_REDIRECT), "postgres container must not set libpq connection defaults")
        for key in ("POSTGRES_DB", "POSTGRES_USER"):
            require(re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]{0,62}", env.get(key, "")), "postgres container " + key + " must be a simple identifier")
        mounts = json.loads(run(["docker", "inspect", "-f", "{{json .Mounts}}", ids[0]]))
        require(mounts and all(m.get("Type") == "volume" and m.get("Name", "").startswith(PROJECT + "_") for m in mounts), "database mounts refused")
    return ids[0]


def disrupt(service, command):
    # Mandatory immediately before EVERY kill/stop/restart/rm. No override flags.
    label_guard(service)
    compose(command, service)


def psql_command(*, holder=False):
    database = '"$POSTGRES_DB"' if holder else '"${1:-$POSTGRES_DB}"'
    app = " PGAPPNAME=scopesigma-n9-holder" if holder else ""
    return "exec env " + " ".join("-u " + key for key in PG_REDIRECT) + app + ' psql -X -v ON_ERROR_STOP=1 -Atq -h /var/run/postgresql -p 5432 -U "$POSTGRES_USER" -d ' + database


def sql(query, service="postgres", database=None):
    require(database is None or (isinstance(database, str) and re.fullmatch(r"[a-z_][a-z0-9_]{0,62}", database)), "database must be a lowercase simple identifier")
    container_id = label_guard(service)
    return run(["docker", "exec", "-i", container_id, "sh", "-c", psql_command(), "--", database or ""], input=query).strip()


def request(path, data=None, actor=None):
    headers = {"Content-Type": "application/json"}
    if actor:
        headers.update({"X-ScopeSigma-Actor-Key": actor, "X-ScopeSigma-Actor-Name": "Resilience%20drill"})
    req = urllib.request.Request(BASE + path, headers=headers, data=None if data is None else json.dumps(data).encode())
    try:
        with urllib.request.urlopen(req, timeout=45) as response:
            return response.status, json.loads(response.read())
    except urllib.error.HTTPError as error:
        return error.code, json.loads(error.read())
    except (OSError, ValueError):
        return 0, {}


def until(condition, seconds=90):
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        if condition():
            return
        time.sleep(0.25)  # poll interval only; the deadline bounds the wait
    raise RuntimeError("condition deadline exceeded")


def healthy():
    http_target_guard()
    until(lambda: request("/api/health")[0] == 200)
    require(request("/api/projects")[0] == 200)


def http_target_guard():
    label_guard("app")
    require(compose("port", "app", "3000").strip() == "127.0.0.1:" + _PORT, "app publication differs from the drill HTTP target")


def snapshot():
    # Compare all project-owned rows without exporting any content.
    parts = [f"(select coalesce(jsonb_agg(to_jsonb(t) order by to_jsonb(t)::text),'[]'::jsonb) from {table} t)" for table in TABLES]
    return sql("select md5(jsonb_build_array(" + ",".join(parts) + ")::text);")


def integrity(service="postgres", database=None):
    checks = ["select count(*) from projects p where p.change_sequence <> coalesce((select max(committed_sequence) from project_mutation_requests m where m.project_id=p.id),0)",
              "select count(*) from audit_events a where not exists(select 1 from project_mutation_requests m where m.project_id=a.project_id and m.committed_sequence=a.project_sequence)",
              "select count(*) from baselines b where not exists(select 1 from baseline_membership_seals s where s.baseline_id=b.id and s.project_id=b.project_id)"]
    for prefix, stable, sequence in REVISIONS:
        table = prefix + "_revisions"
        entity = "dimension_value_id" if prefix == "project_dimension_value" else prefix + "_id"
        checks += [f"select count(*) from {table} r where not exists(select 1 from project_mutation_requests m where m.project_id=r.project_id and m.committed_sequence=r.{sequence})",
                   f"select count(*) from {stable} s where " + ("" if prefix in ("scope_item", "estimate", "phase") else "s.current_revision_id is not null and ") + f"not exists(select 1 from {table} r where r.id=s.current_revision_id and r.{entity}=s.id and r.project_id=s.project_id)",
                   f"select count(*) from (select {entity},{sequence} from {table} group by {entity},{sequence} having count(*)>1) d"]
        if prefix not in ("scope_item", "estimate", "phase"):
            checks.append(f"select count(*) from {stable} s where s.current_revision_id is null and exists(select 1 from {table} r where r.project_id=s.project_id and r.{entity}=s.id)")
    combined = " union all ".join(q.replace("select count(*)", "select count(*) as violations", 1) for q in checks)
    failures = int(sql("select sum(violations) from (" + combined + ") checks;", service, database))
    require(failures == 0, "integrity failures=" + str(failures))
    if service == "postgres":
        output = compose("exec", "-T", "app", "pnpm", "db:recalc-parity")
    else:
        output = compose("--profile", "recovery", "run", "--rm", "--no-deps", "recovery-operations", "sh", "-c", 'export DATABASE_URL="${APPLICATION_DATABASE_URL%/*}/$1"; exec pnpm db:recalc-parity', "--", database)
    parity = json.loads(next(line for line in output.splitlines() if line.startswith('{"')))
    require(parity["totals"]["mismatches"] == 0)
    print("integrity PASS violations=0 parity=" + json.dumps(parity["totals"], separators=(",", ":")), flush=True)


def fixture():
    label_guard("app")
    label_guard("postgres")
    nonce = uuid.uuid4().hex
    marker = "scopesigma-resilience-drill:" + PROJECT + ":" + nonce
    try:
        # sql() rechecks the postgres label/volumes and uses POSTGRES_DB inside
        # that container, never the fixture's ambient DATABASE_URL. Both marker
        # components have strict formats; format() quotes the database identifier.
        sql("select format('comment on database %I is %L', current_database(), '" + marker + "') \\gexec\n")
        output = compose("exec", "-T", "-e", "RESILIENCE_DRILL=" + PROJECT, "-e", "RESILIENCE_DRILL_NONCE=" + nonce,
                         "app", "pnpm", "exec", "tsx", "scripts/dev/resilience-drill-fixture.ts")
        return json.loads(next(line for line in output.splitlines() if line.startswith('{"actorKey"')))
    finally:
        # The app role need not own the database. Clear with the container's
        # superuser even if fixture execution or output parsing failed.
        sql("select format('comment on database %I is null', current_database()) \\gexec\n")


def hold(table):
    container_id = label_guard("postgres")
    process = subprocess.Popen(["docker", "exec", "-i", container_id, "sh", "-c", psql_command(holder=True)], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True)
    try:
        process.stdin.write(f"begin; lock table {table} in exclusive mode; select pg_backend_pid();\n")
        process.stdin.flush()
        pid = int(process.stdout.readline().strip())
    except BaseException:
        release(process)
        raise
    return process, pid


def release(process):
    if process.poll() is None:
        try:
            process.communicate("rollback;\n\\q\n", timeout=10)
        except (BrokenPipeError, subprocess.TimeoutExpired):
            # Terminate only the local docker exec client; never a container.
            process.terminate()
            process.wait(timeout=10)


def scenario(operation, victim):
    http_target_guard()
    print(f"{victim}/{operation} START", flush=True)
    data = fixture()
    item = data[operation]
    # Compile/warm the exact write route before taking the blocking lock.
    warm_status, _ = request(item["path"], {}, data["actorKey"])
    require(warm_status in (400, 422))
    before = snapshot()
    process, holder = hold("baseline_scope_item_revisions" if operation == "baseline" else "project_mutation_requests")
    with concurrent.futures.ThreadPoolExecutor() as executor:
        pending = executor.submit(request, item["path"], item["input"], data["actorKey"])
        try:
            until(lambda: sql(f"select count(*) from pg_stat_activity where application_name='scopesigma' and wait_event_type='Lock' and query ilike 'insert into%' and {holder}=any(pg_blocking_pids(pid));") == "1", 15)
            disrupt(victim, "kill")
            code, body = pending.result(timeout=45)
            if victim == "postgres":
                require(code == 503 and body["error"]["retryable"] is True)
                # Error helpers sanitize all private driver diagnostics.
                require("stack" not in body["error"])
                print(f"{victim}/{operation} HTTP=503 " + json.dumps(body, separators=(",", ":")), flush=True)
            else:
                require(code in (0, 502, 503), "killed app must not report success")
                print(f"{victim}/{operation} HTTP={code}", flush=True)
        finally:
            release(process)
            compose("up", "-d", "--no-deps", "--wait", victim)
    healthy()
    require(snapshot() == before)
    print(f"{victim}/{operation} rollback PASS state-identical=1 workspace=200", flush=True)
    integrity()
    code, committed = request(item["path"], item["input"], data["actorKey"])
    require(code == 200)
    code, replay = request(item["path"], item["input"], data["actorKey"])
    if operation == "baseline":
        require(code == 409 and replay["error"]["details"]["baselineId"] == committed["baselineId"])
    else:
        require(code == 200 and replay["replayed"] is True and replay["committedSequence"] == committed["committedSequence"])
    print(f"{victim}/{operation} recovery=200 replay={code} exactly-once=1", flush=True)
    if operation == "refresh":
        stale = dict(item["input"], requestId=str(uuid.uuid4()))
        code, _ = request(item["path"], stale, data["actorKey"])
        require(code == 409)
        print(f"{victim}/{operation} stale-preview=409", flush=True)
    integrity()


def backup_guard():
    # Use a CLI process in this task app container; no new port or mount.
    # /dev/shm is the process container's private tmpfs; its <2 GiB capacity refuses admission.
    http_target_guard()
    output = compose("exec", "-T", "app", "pnpm", "exec", "tsx", "-e", "import {backupDownloadResponse} from './src/application/backup-download-http'; import {createBackupDownload} from './src/application/backup-download-service'; import {mkdtemp,rm,readdir} from 'node:fs/promises'; (async()=>{const d=await mkdtemp('/dev/shm/n9-');try{const r=await backupDownloadResponse(new Request('http://localhost/api/backups/download',{method:'POST',headers:{host:'localhost','content-type':'application/json'},body:'{}'}),()=>createBackupDownload({...process.env,BACKUP_DIRECTORY:d}));const b=await r.json();if(r.status!==507||b.error.code!=='BACKUP_STORAGE_FULL'||(await readdir(d)).length)process.exitCode=1;console.log(JSON.stringify({http:r.status,code:b.error.code,files:(await readdir(d)).length}));}finally{await rm(d,{recursive:true,force:true});}})();")
    result = json.loads(next(line for line in output.splitlines() if line.startswith('{"')))
    require(result == {"http": 507, "code": "BACKUP_STORAGE_FULL", "files": 0})
    require(request("/api/projects")[0] == 200)
    print("backup/tmpfs " + json.dumps(result, separators=(",", ":")) + " workspace=200 PASS", flush=True)
    integrity()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--backup", required=True, help="Worktree backup basename (matching .dump.json required)")
    args = parser.parse_args()
    require(Path.cwd().resolve() == ROOT and (ROOT / ".git").is_file())
    require(not any(key.startswith("COMPOSE_") or key in ("DOCKER_HOST", "DOCKER_CONTEXT") for key in os.environ), "unset inherited Compose/Docker overrides")
    config = json.loads(compose("--profile", "recovery", "config", "--format", "json"))
    require(config["name"] == PROJECT)
    require(all(not value.get("external") and value["name"].startswith(PROJECT + "_") for value in config["volumes"].values()))
    for service in ("postgres", "recovery-postgres"):
        mounts = config["services"][service].get("volumes", [])
        require(mounts and all(m.get("type") == "volume" and m.get("source") in config["volumes"] for m in mounts), "database data must be project-owned named volumes")
    require(config["services"]["recovery-operations"]["image"].startswith(PROJECT + "-"))
    require(config["services"]["app"]["ports"] == [{"mode": "ingress", "host_ip": "127.0.0.1", "target": 3000, "published": _PORT, "protocol": "tcp"}])
    require(any(v.get("source") == str(ROOT) and v.get("target") == "/app" for v in config["services"]["app"]["volumes"]))
    require(Path(args.backup).name == args.backup and args.backup.endswith(".dump"))
    require((ROOT / "reports/private/backups" / args.backup).is_file())
    require((ROOT / "reports/private/backups" / (args.backup + ".json")).is_file())
    healthy()
    print("resilience START isolated=1 data=synthetic", flush=True)
    for operation in ("editing", "baseline", "transfer", "refresh"):
        scenario(operation, "postgres")
    for operation in ("transfer", "refresh"):
        scenario(operation, "app")
    backup_guard()
    # Realistic restored data stays on the dedicated recovery instance. It is never
    # exposed to fixture generation, HTTP output, or the destructive scenarios.
    compose("--profile", "recovery", "up", "-d", "--no-deps", "--wait", "recovery-postgres")
    label_guard("recovery-postgres")
    target = "scopesigma_restore_resilience_" + uuid.uuid4().hex[:12]
    output = compose("--profile", "recovery", "run", "--rm", "--no-deps", "recovery-operations", "pnpm", "db:restore", "--", "/backups/" + args.backup, "--database", target)
    receipt = json.loads(output[output.index("{\n"):])
    require(receipt["status"] == "PASS")
    print("restore PASS tables=" + str(receipt["verification"]["tableCount"]) + " baselines=" + str(receipt["verification"]["baselineCount"]), flush=True)
    integrity("recovery-postgres", target)
    capture = compose("--profile", "recovery", "run", "--rm", "--no-deps", "recovery-operations", "pnpm", "exec", "tsx", "-e",
        "import {createBackupDownload} from './src/application/backup-download-service'; (async()=>{const u=new URL(process.env.APPLICATION_DATABASE_URL!);u.pathname='/'+process.argv[1];const b=await createBackupDownload({...process.env,DATABASE_URL:u.toString()});console.log(JSON.stringify({bytes:b.bytes}));})().catch(()=>{console.error('Capture failed');process.exitCode=1;});", target)
    captured = json.loads(next(line for line in capture.splitlines() if line.startswith('{"bytes"')))
    http_target_guard()
    require(captured["bytes"] > 0 and request("/api/projects")[0] == 200)
    print("restored-backup PASS bytes=" + str(captured["bytes"]) + " workspace=200", flush=True)
    integrity("recovery-postgres", target)
    print("resilience PASS mid-write-ENOSPC=gate-tests restored-data=read-only app-data=synthetic", flush=True)


def interrupt_on_signal(signum, frame):
    # Route SIGTERM/SIGHUP through the normal finally blocks (marker clear,
    # lock release, container restart). SIGKILL or a lost database cannot be
    # handled; a leftover marker stays on this project's own database only and
    # is overwritten by the next fixture invocation's fresh nonce.
    raise KeyboardInterrupt


if __name__ == "__main__":
    for handled in (signal.SIGTERM, signal.SIGHUP):
        signal.signal(handled, interrupt_on_signal)
    try:
        main()
    except (Exception, KeyboardInterrupt) as error:
        # Never reflect SQL, HTTP payloads, pg_restore errors or restored names.
        print("resilience FAIL type=" + type(error).__name__, flush=True)
        sys.exit(1)
