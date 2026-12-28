#!/usr/bin/env python3
"""Host-side launcher for `pnpm load:test` (the only supported way to run it).

Before anything touches a database it proves, from the host, that the target is this
worktree's isolated Compose project: marked .env, explicit -p/-f, project-labelled running
postgres/pilot containers, project-owned data volumes and networks, and that pilot and
LOAD_TEST_DATABASE_URL both use that project's postgres and the requested restored database.
It also proves the runtime endpoints: no host networking, extra hosts or DNS overrides, operations
only on networks pilot is attached to, every declared or attached project network carrying only
project-labelled containers, and no other container answering to `postgres` or `pilot`. Only then,
on the proven postgres container itself (psql forced to its local socket, no PG* redirection), it
writes a marker (COMMENT ON DATABASE) that the driver requires and consumes before its first HTTP
request or write. All proofs are repeated with the same container ids right before the run and after
it. On Ctrl-C, SIGTERM, SIGHUP or an error during the run it stops the named run container and
confirms that, then clears the marker as a safety net (also on normal exit; not on SIGKILL).

Usage: scripts/dev/load-test.sh --database scopesigma_restore_<name> --out <host dir> -- <driver args>
Exit codes: 2 refused, launcher/driver failure, unconfirmed stop or marker-clear failure, otherwise the driver's exit code.
"Refused (no write was sent)" means before the marker; after it only the marker was written on the proven task database.
Never prints database URLs, the nonce or SQL output; the nonce reaches the driver only through the environment.
"""
import argparse
import json
import os
from pathlib import Path
import re
import secrets
import signal
import subprocess
import sys
import time
from urllib.parse import parse_qsl, unquote, urlsplit

ROOT = Path(__file__).resolve().parents[2]
SERVED_MARKERS = (".scopesigma-served-checkout", ".scopedelta-served-checkout")
PROJECT_PATTERN = re.compile(r"scopesigma-dev-[a-z0-9-]+")
DATABASE_PATTERN = re.compile(r"scopesigma_(restore|load)_[a-z0-9_]+")
FILES = ["-f", "compose.yaml", "-f", "compose.isolated.yaml", "-f", "compose.pilot.yaml", "--profile", "pilot", "--profile", "tools"]
OVERRIDES = {"host", "hostaddr", "db", "database", "dbname", "port", "service"}
BASE_URL = "http://pilot:3000"
REFUSED_KEYS = ("network_mode", "extra_hosts", "links", "external_links", "dns", "dns_search", "dns_opt")
# libpq connection defaults that could redirect psql inside the postgres container; PGDATA etc. stay allowed.
PG_REDIRECT = ("PGHOST", "PGHOSTADDR", "PGPORT", "PGSERVICE", "PGSERVICEFILE", "PGSYSCONFDIR", "PGPASSFILE", "PGDATABASE", "PGOPTIONS")
PSQL = "exec env " + " ".join("-u " + key for key in PG_REDIRECT) + ' psql -X -v ON_ERROR_STOP=1 -Atq -h /var/run/postgresql -p 5432 -U "$POSTGRES_USER" -d postgres'
STOPPED = {"exited", "dead", "created", "removing"}


class Refused(Exception):
    pass


def require(condition, message):
    if not condition:
        raise Refused(message)


def isolated_settings(root):
    """Project and port come only from the marked .env written by isolated-dev-env.sh init (data-only parse)."""
    try:
        lines = (root / ".env").read_text().splitlines()
    except (FileNotFoundError, NotADirectoryError):
        return None, None
    if not lines or lines[0].strip() != "# scopesigma-isolated-dev-env":
        return None, None
    values = dict(line.split("=", 1) for line in lines[1:] if "=" in line and not line.startswith("#"))
    project, port = values.get("COMPOSE_PROJECT_NAME", ""), values.get("SCOPESIGMA_PORT", "")
    if not PROJECT_PATTERN.fullmatch(project) or not port.isdigit() or port == "3000":
        return None, None
    return project, port


def database_of(raw):
    """(host, database) of a postgres URL, or None when unparseable or overriding host/database by query."""
    try:
        url = urlsplit(raw or "")
        if url.scheme not in ("postgres", "postgresql") or any(key.lower() in OVERRIDES for key, _ in parse_qsl(url.query, keep_blank_values=True)):
            return None
        return (url.hostname or "", unquote(url.path[1:]))
    except ValueError:
        return None


def run(args, capture=True, input=None, env=None):
    result = subprocess.run(args, cwd=ROOT, input=input, env=env, text=True, stdout=subprocess.PIPE if capture else None, stderr=subprocess.PIPE if capture else None)
    if capture and result.returncode:
        raise RuntimeError("docker command failed; exit=" + str(result.returncode))
    return result.stdout if capture else result.returncode


def start(args, env):
    """The driver's compose client in its own process group (docker starts the Compose plugin as a child process),
    so cleanup can signal and supervise the whole group, not only the outer docker PID."""
    return subprocess.Popen(args, cwd=ROOT, env=env, stdin=subprocess.DEVNULL, start_new_session=True)


def signal_group(process, sig):
    """Signals the client's process group; False when no process of the group remains."""
    try:
        os.killpg(process.pid, sig)
        return True
    except ProcessLookupError:
        return False


def quiesce(process):
    """SIGTERM the client group, wait for the outer client, then until no group member (e.g. the Compose plugin) remains;
    SIGKILL the group after about 30 s (15 s client wait + 15 s polling), then up to 5 s more. True when the group is confirmed empty."""
    signal_group(process, signal.SIGTERM)
    try:
        process.wait(timeout=15)
    except subprocess.TimeoutExpired:
        pass
    for sig in (signal.SIGTERM, signal.SIGKILL):
        for _ in range(30 if sig == signal.SIGTERM else 10):
            process.poll()  # reap the outer client, or its zombie keeps the group visible
            if not signal_group(process, 0):
                return True
            time.sleep(0.5)
        signal_group(process, signal.SIGKILL)
    process.poll()
    return not signal_group(process, 0)


def compose(project, *args, **kwargs):
    return run(["docker", "compose", "-p", project, *FILES, *args], **kwargs)


def docker_json(*args):
    return json.loads(run(["docker", *args]))[0]


def inspect(project, service, expected=None):
    """The single running container of this project's service, after its label proof (and identity, if expected)."""
    ids = compose(project, "ps", "-q", service).split()
    require(len(ids) == 1, f"exactly one running {service} container of {project} required")
    require(expected is None or ids[0] == expected, f"{service} container was replaced since its proof")
    info = docker_json("inspect", ids[0])
    require(info.get("Id") == ids[0], f"{service} container identity refused")
    labels = info.get("Config", {}).get("Labels") or {}
    require(labels.get("com.docker.compose.project") == project and labels.get("com.docker.compose.service") == service, f"{service} container label refused")
    require(info.get("State", {}).get("Running") is True, f"{service} container is not running")
    return info


def label_guard(project, expected=None):
    """Mandatory immediately before every marker write: the postgres container and its data belong to the project."""
    info = inspect(project, "postgres", expected)
    mounts = info.get("Mounts") or []
    require(mounts and all(m.get("Type") == "volume" and m.get("Name", "").startswith(project + "_") for m in mounts), "postgres data mounts must be project-owned named volumes")
    env = {item.split("=", 1)[0] for item in (info.get("Config", {}).get("Env") or [])}
    require(not env & set(PG_REDIRECT), "postgres container must not set libpq connection defaults (" + ", ".join(PG_REDIRECT) + ")")
    return info


def sql(project, postgres_id, query, on_send=None):
    """Runs on the proven postgres container itself (docker exec <id>) over its local socket, never on a re-resolved service."""
    label_guard(project, postgres_id)
    if on_send:
        on_send()
    run(["docker", "exec", "-i", postgres_id, "sh", "-c", PSQL], input=query)


def parse(argv):
    launcher, driver = (argv[:argv.index("--")], argv[argv.index("--") + 1:]) if "--" in argv else (argv, [])
    parser = argparse.ArgumentParser(prog="scripts/dev/load-test.sh", description="Isolated concurrent load test launcher.")
    parser.add_argument("--database", required=True, help="scopesigma_restore_* or scopesigma_load_* database on the task postgres")
    parser.add_argument("--out", required=True, help="Host directory mounted at /out")
    args = parser.parse_args(launcher)
    require(DATABASE_PATTERN.fullmatch(args.database), "--database must match scopesigma_(restore|load)_[a-z0-9_]+")
    require(not any(a == "--base-url" or a.startswith("--base-url=") for a in driver), "--base-url is fixed to " + BASE_URL)
    out = Path(args.out).resolve()
    require(out.is_dir() and ":" not in str(out) and "," not in str(out), "--out must be an existing host directory without ':' or ','")
    return args.database, out, driver


def is_served_checkout(root, environ):
    """Match the local marker or colon-separated absolute paths, including descendants."""
    candidate = root.resolve()
    # The pre-v0.4.0 override name must not silently drop the extra guard (scripts/lib/served-checkout.sh).
    require(not environ.get("SCOPEDELTA_SERVED_CHECKOUTS") or environ.get("SCOPESIGMA_SERVED_CHECKOUTS"),
            "SCOPEDELTA_SERVED_CHECKOUTS was renamed in v0.4.0; export the same value as SCOPESIGMA_SERVED_CHECKOUTS.")
    override = environ.get("SCOPESIGMA_SERVED_CHECKOUTS", "")
    require("\n" not in override and "\r" not in override,
            "SCOPESIGMA_SERVED_CHECKOUTS requires colon-separated absolute paths")
    for entry in override.split(":"):
        if not entry:
            continue
        served = Path(entry)
        require(served.is_absolute(), "SCOPESIGMA_SERVED_CHECKOUTS requires colon-separated absolute paths")
        served = served.resolve()
        if candidate == served or served in candidate.parents:
            return True
    return any((parent / marker).exists() or (parent / marker).is_symlink()
               for parent in (candidate, *candidate.parents) for marker in SERVED_MARKERS)


def prove(root, environ, database):
    """Host-only proofs; no docker call. Returns the isolated project name."""
    require(not is_served_checkout(root, environ), "never run in the served checkout")
    require((root / ".git").is_file(), "run only in a linked task worktree")
    project, _port = isolated_settings(root)
    require(project, "isolated .env (scripts/isolated-dev-env.sh init) with a scopesigma-dev-* project and a port other than 3000 required")
    require(not any(key.startswith("COMPOSE_") or key in ("DOCKER_HOST", "DOCKER_CONTEXT") for key in environ), "unset inherited Compose/Docker overrides")
    require(database_of(environ.get("LOAD_TEST_DATABASE_URL")) == ("postgres", database), "LOAD_TEST_DATABASE_URL must use host postgres and the --database name")
    return project


def service_networks(service):
    networks = service.get("networks") or {"default": None}
    return set(networks) if isinstance(networks, (dict, list)) else set()


def prove_docker(project, database, expected=None):
    """Read-only docker proofs of the project's configuration, running containers and network endpoints; returns their ids
    (when expected is given, the same containers must still be the proven ones)."""
    config = json.loads(compose(project, "config", "--format", "json"))
    require(config.get("name") == project, "compose project name refused")
    volumes = config.get("volumes") or {}
    require(all(not v.get("external") and v.get("name", "").startswith(project + "_") for v in volumes.values()), "compose volumes must be project-owned")
    networks = config.get("networks") or {}
    require(networks and all(not (n or {}).get("external") and (n or {}).get("name", "").startswith(project + "_") for n in networks.values()), "compose networks must be project-owned")
    for name in ("operations", "pilot", "postgres"):
        service = config["services"].get(name) or {}
        for key in REFUSED_KEYS:
            require(not service.get(key), f"{name} must not set {key}")
        require(service_networks(service) <= set(networks), f"{name} must use only project networks")
    mounts = config["services"]["postgres"].get("volumes", [])
    require(mounts and all(m.get("type") == "volume" and m.get("source") in volumes for m in mounts), "postgres data must be a project-owned named volume")
    require(config["services"]["operations"].get("image", "").startswith(project + "-"), "operations image must belong to the project")
    postgres = label_guard(project, expected and expected["postgres"])
    pilot = inspect(project, "pilot", expected and expected["pilot"])
    env = dict(item.split("=", 1) for item in (pilot.get("Config", {}).get("Env") or []) if "=" in item)
    require(database_of(env.get("DATABASE_URL")) == ("postgres", database), "pilot DATABASE_URL must use host postgres and the --database name")
    ids = {"postgres": postgres["Id"], "pilot": pilot["Id"]}
    attached = set()
    for service, info in (("postgres", postgres), ("pilot", pilot)):
        host = info.get("HostConfig") or {}
        require(not host.get("ExtraHosts") and not host.get("Dns"), f"{service} container must not set extra hosts or DNS servers")
        require(not host.get("DnsSearch") and not host.get("DnsOptions"), f"{service} container must not set DNS search domains or options")
        mode = host.get("NetworkMode") or ""
        require(mode != "host" and not mode.startswith("container:"), f"{service} container network mode refused")
        joined = (info.get("NetworkSettings") or {}).get("Networks") or {}
        require(joined and all(net.startswith(project + "_") for net in joined), f"{service} must be attached only to project networks")
        attached |= set(joined)
        if service == "pilot":
            pilot_networks = set(joined)
    operations = {networks[key]["name"] for key in service_networks(config["services"]["operations"])}
    require(operations <= pilot_networks, "operations must use only networks the proven pilot container is attached to")
    # Every declared network that exists, not only those postgres/pilot joined (operations may join any of them).
    existing = set(run(["docker", "network", "ls", "--format", "{{.Name}}"]).split())
    for net in sorted(attached | ({n["name"] for n in networks.values()} & existing)):
        network = docker_json("network", "inspect", net)
        require((network.get("Labels") or {}).get("com.docker.compose.project") == project, f"network {net} must belong to the project")
        for container_id in network.get("Containers") or {}:
            info = docker_json("inspect", container_id)
            require(info.get("Id") == container_id and (info.get("Config", {}).get("Labels") or {}).get("com.docker.compose.project") == project,
                    f"a foreign container is attached to network {net}")
            endpoint = ((info.get("NetworkSettings") or {}).get("Networks") or {}).get(net) or {}
            names = {info.get("Name", "").lstrip("/"), *(endpoint.get("Aliases") or []), *(endpoint.get("DNSNames") or [])}
            for service in ("postgres", "pilot"):
                require(service not in names or container_id == ids[service], f"another container answers to {service} on network {net}")
    return ids


class Terminated(Exception):
    pass


def terminate(signum, _frame):
    raise Terminated("signal " + str(signum))


def deferred(_signum, _frame):
    """During protected finalization a further signal is ignored, so cleanup always completes."""


def stop_driver(process, name):
    """Quiesces the compose client first, then stops the named run container; True only when it is confirmed gone or stopped."""
    # Even after the outer client exited, a surviving group member could still create the container: always quiesce the group.
    quiet = process is None or quiesce(process)
    try:
        run(["docker", "stop", "-t", "10", name])
    except RuntimeError:
        pass  # already removed (--rm) or never created; the listing below decides
    try:
        states = run(["docker", "ps", "-a", "--filter", f"name=^/{name}$", "--format", "{{.State}}"]).split()
        stopped = quiet and all(state in STOPPED for state in states)
    except RuntimeError:
        stopped = False
    try:
        run(["docker", "rm", "-f", name])
    except RuntimeError:
        pass
    return stopped


def container_running(name):
    """True unless the listing proves the named run container is gone or stopped (a failed listing counts as running)."""
    try:
        states = run(["docker", "ps", "-a", "--filter", f"name=^/{name}$", "--format", "{{.State}}"]).split()
    except RuntimeError:
        return True
    return not all(state in STOPPED for state in states)


def finalize(state, code):
    """Protected cleanup: stop a still-running driver container first, only then clear the marker."""
    if state["driver"]:
        process, name = state["driver"]
        if not stop_driver(process, name):
            group = f" and kill process group {process.pid} (kill -KILL -- -{process.pid})" if process is not None else ""
            print(f"load-test FAIL: run container {name} is NOT confirmed stopped; stop it now with docker stop {name}{group}", file=sys.stderr, flush=True)
        code = 2
    if state["marked"]:
        project, database, postgres_id = state["marked"]
        # The driver consumes the marker; this clear is the safety net.
        try:
            sql(project, postgres_id, f"COMMENT ON DATABASE {database} IS NULL;")
        except (Exception, KeyboardInterrupt) as error:
            print("load-test marker NOT cleared type=" + type(error).__name__ + f"; run docker compose -p {project} exec -T postgres sh -c "
                  "'psql -U \"$POSTGRES_USER\" -d postgres -c \"COMMENT ON DATABASE <db> IS NULL\"'", file=sys.stderr, flush=True)
            code = 2
    return code


def main(argv, environ=os.environ, root=ROOT):
    state, code = {"marked": None, "driver": None}, 2
    signals = (signal.SIGINT, signal.SIGTERM, signal.SIGHUP)
    previous = {sig: signal.getsignal(sig) for sig in signals}
    signal.signal(signal.SIGTERM, terminate)
    signal.signal(signal.SIGHUP, terminate)
    try:
        database, out, driver = parse(argv)
        project = prove(root, environ, database)
        ids = prove_docker(project, database)
        nonce = secrets.token_hex(16)
        # Marked from the moment the SQL is sent: a lost acknowledgement still gets the clear attempt.
        sql(project, ids["postgres"], f"COMMENT ON DATABASE {database} IS 'scopesigma-load-test:{project}:{nonce}';",
            on_send=lambda: state.update(marked=(project, database, ids["postgres"])))
        # The full configuration, runtime and network proofs again, with the same container ids, right before the run.
        prove_docker(project, database, ids)
        name = f"{project}-load-test-{secrets.token_hex(6)}"
        print(f"load-test START project={project} database={database} container={name} isolated=1", flush=True)
        # Registered before spawning, with signals blocked until the process is recorded, so cleanup always knows the container.
        blocked = (signal.SIGINT, signal.SIGTERM, signal.SIGHUP)
        signal.pthread_sigmask(signal.SIG_BLOCK, blocked)
        state["driver"] = (None, name)
        try:
            process = start(["docker", "compose", "-p", project, *FILES, "run", "--rm", "--no-deps", "-T", "--name", name, "-v", f"{out}:/out",
                         "-e", f"COMPOSE_PROJECT_NAME={project}", "-e", "LOAD_TEST_DATABASE_URL", "-e", "LOAD_TEST_NONCE",
                             "operations", "pnpm", "load:test", "--", "--base-url", BASE_URL, *driver], {**environ, "LOAD_TEST_NONCE": nonce})
            state["driver"] = (process, name)
        finally:
            signal.pthread_sigmask(signal.SIG_UNBLOCK, blocked)
        code = process.wait()
        if code < 0 or signal_group(process, 0) or container_running(name):
            # The compose client died (e.g. OOM/SIGKILL) or the container outlived it: finalize stops it; never a pass.
            print(f"load-test FAIL: compose client ended abnormally (status {code}), left a group member, or {name} is still running", file=sys.stderr, flush=True)
            code = 2
        else:
            state["driver"] = None
        try:
            prove_docker(project, database, ids)
        except Refused as error:
            print("load-test WARNING: isolation proof failed after the run (" + str(error) + "); results are not proven isolated", file=sys.stderr, flush=True)
            code = 2
    except Refused as error:
        after = " (marker was written on the proven task database; no workload write was sent)" if state["marked"] else " (no write was sent)"
        print("refused: " + str(error) + after, file=sys.stderr, flush=True)
        code = 2
    except (Exception, KeyboardInterrupt) as error:
        # Never reflect docker output, URLs or SQL.
        print("load-test FAIL type=" + type(error).__name__, file=sys.stderr, flush=True)
        code = 2
    finally:
        for sig in signals:
            signal.signal(sig, deferred)
        try:
            code = finalize(state, code)
        finally:
            for sig, handler in previous.items():
                signal.signal(sig, handler)
    return code


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
