import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it, onTestFinished } from "vitest";
import { LIVE_PROJECT_PREFIX } from "./live-compose-project";

function fixture() {
  const temporary = mkdtempSync(path.join(tmpdir(), "scopesigma-isolated-init-"));
  onTestFinished(() => rmSync(temporary, { recursive: true, force: true }));
  const root = path.join(temporary, "task-fixture"), bin = path.join(temporary, "bin");
  for (const directory of ["scripts/lib", ".git/worktrees/task", ".git/common"]) mkdirSync(path.join(root, directory), { recursive: true });
  mkdirSync(bin);
  copyFileSync("scripts/lib/served-checkout.sh", path.join(root, "scripts/lib/served-checkout.sh"));
  copyFileSync("scripts/lib/isolated-compose-ownership.sh", path.join(root, "scripts/lib/isolated-compose-ownership.sh"));
  copyFileSync("scripts/isolated-dev-env.sh", path.join(root, "scripts/isolated-dev-env.sh"));
  writeFileSync(path.join(root, ".env.example"), readFileSync(".env.example", "utf8")
    + "\nCOMPOSE_PROJECT_NAME=conflicting-project\nCOMPOSE_PROFILES=pilot\nSCOPESIGMA_ALLOW_LOCAL_DEFAULT_PASSWORDS=true\n");
  // Run the real script in a disposable copy with synthetic Git and Docker commands.
  const commands = {
    git: `case "$*" in
      '-C '*--git-common-dir) printf '%s/.git/common\\n' "$2" ;;
      *--git-common-dir) printf '%s/.git/common\\n' "$PWD" ;;
      *--git-dir) printf '%s/.git/worktrees/task\\n' "$PWD" ;;
      *--show-toplevel) printf '%s\\n' "$PWD" ;;
      'worktree list --porcelain -z')
        printf 'worktree %s\\0\\0' "$PWD"
        if [[ -n "$FIXTURE_OTHER_WORKTREE" ]]; then
          printf 'worktree %s\\0' "$FIXTURE_OTHER_WORKTREE"
          if [[ ! -d "$FIXTURE_OTHER_WORKTREE" ]]; then printf 'prunable missing worktree\\0'; fi
          printf '\\0'
        fi ;;
      check-ignore*) exit 0 ;;
      *) exit 1 ;;
    esac`,
    netstat: `true`,
    ss: `printf '%s' "$FIXTURE_LISTENERS"`,
    docker: `printf '%s\\n' "$*" >> "$(dirname "$0")/calls"
      case "$*" in
        'ps -a --filter label=com.docker.compose.project=scopesigma-dev-task-fixture '*)
          printf '%s' "$FIXTURE_WORKING_DIRS"
          exit "\${FIXTURE_PS_EXIT:-0}" ;;
        'volume ls --filter label=com.docker.compose.project=scopesigma-dev-task-fixture '*) printf '%s' "$FIXTURE_VOLUMES" ;;
        'network ls --filter label=com.docker.compose.project=scopesigma-dev-task-fixture '*) printf '%s' "$FIXTURE_NETWORKS" ;;
        'context inspect --format {{.Endpoints.docker.Host}}') printf '%s\\n' "\${FIXTURE_ENDPOINT:-unix:///fixture.sock}" ;;
        'ps --format {{.Ports}}')
          if [[ -n "$FIXTURE_CONCURRENT_ENV" ]]; then
            printf '%s' "$FIXTURE_CONCURRENT_ENV" > "$PWD/.env"
          fi
          printf '%s' "$FIXTURE_PORTS" ;;
        *'config --services') printf 'postgres\\napp\\nrecovery-postgres\\nrecovery-test-postgres\\n' ;;
        *'config --volumes') printf 'scopesigma_postgres19_data\\nscopesigma_recovery_postgres19_data\\n' ;;
        *'config --format json')
          if [[ -f "$(dirname "$0")/rendered-compose.json" ]]; then
            cat "$(dirname "$0")/rendered-compose.json"
          else
            printf '%s\\n' '{"volumes":{"working":{"name":"scopesigma-dev-task-fixture_scopesigma_postgres19_data"},"recovery":{"name":"scopesigma-dev-task-fixture_scopesigma_recovery_postgres19_data"}}}'
          fi ;;
        *'--profile * down --volumes --remove-orphans --rmi local')
          rm -f -- "$(dirname "$0")/postgres-volume" ;;
        'image inspect -- scopesigma-dev-task-fixture-recovery-test-postgres:latest') exit 0 ;;
        'rmi -- scopesigma-dev-task-fixture-recovery-test-postgres:latest') exit 0 ;;
        *) exit 1 ;;
      esac`,
    jq: `exec python3 -c 'import json,sys; print(*[v["name"] for v in json.load(sys.stdin)["volumes"].values()],sep="\\n")'`,
  };
  for (const [name, code] of Object.entries(commands)) writeFileSync(path.join(bin, name), `#!/bin/bash\n${code}\n`, { mode: 0o700 });
  const run = (command: string[], extra: Record<string, string> = {}, cwd = root) => spawnSync("bash", ["scripts/isolated-dev-env.sh", ...command], {
    cwd, encoding: "utf8", env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, ...extra },
  });
  const destroy = (directories: string[], extra: Record<string, string> = {}, options: string[] = []) =>
    run(["destroy", "--keep-build-cache", ...options], {
      FIXTURE_WORKING_DIRS: directories.map(directory => JSON.stringify(["", directory])).join("\n"), ...extra,
    });
  const log = path.join(bin, "calls");
  const calls = () => existsSync(log) ? readFileSync(log, "utf8") : "";
  const volume = path.join(bin, "postgres-volume");
  const scopedDown = `--project-name scopesigma-dev-task-fixture -f ${root}/compose.yaml -f ${root}/compose.isolated.yaml --profile * down --volumes --remove-orphans --rmi local`;
  const writeEnv = (project = "scopesigma-dev-task-fixture", file = path.join(root, ".env")) =>
    writeFileSync(file, `# scopesigma-isolated-dev-env\nCOMPOSE_PROJECT_NAME=${project}\n`);
  return { temporary, root, bin, run, destroy, calls, scopedDown, writeEnv, volume, queriedDocker: () => existsSync(log) };
}

it("initializes with no served override or existing port publications", () => {
  const { run } = fixture();
  const result = run(["init"], { FIXTURE_PORTS: "", SCOPESIGMA_SERVED_CHECKOUTS: "" });
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout).toMatch(/Port: 34[0-9]{2} /);
});

it("fresh isolated init/check and all-profile destroy include the disposable gate service", () => {
  const { temporary, root, run, destroy, calls, scopedDown } = fixture();
  const alias = path.join(temporary, "served alias");
  symlinkSync(root, alias);
  for (const marker of [".scopesigma-served-checkout", ".scopedelta-served-checkout"]) {
    const servedMarker = path.join(root, marker);
    for (const protection of ["marker", "dangling-marker", "override", "override-alias", "relative-override"]) {
      if (protection === "marker") writeFileSync(servedMarker, "");
      if (protection === "dangling-marker") symlinkSync(path.join(root, "absent"), servedMarker);
      const extra: Record<string, string> = protection === "relative-override" ? { SCOPESIGMA_SERVED_CHECKOUTS: "relative" }
        : protection.startsWith("override") ? { SCOPESIGMA_SERVED_CHECKOUTS: `${path.join(temporary, "other")}:${protection === "override-alias" ? alias : root}/` } : {};
      for (const command of ["init", "check", "destroy"]) {
        const result = run([command], extra);
        expect(result.status, result.stderr).toBe(1);
        expect(result.stderr).toContain(protection === "relative-override" ? "requires colon-separated absolute paths" : "live checkout");
      }
      if (protection === "marker" || protection === "dangling-marker") rmSync(servedMarker);
    }
  }
  // The pre-v0.4.0 override name alone refuses instead of silently dropping the guard.
  for (const command of ["init", "check", "destroy"]) {
    const renamed = run([command], { SCOPEDELTA_SERVED_CHECKOUTS: root, SCOPESIGMA_SERVED_CHECKOUTS: "" });
    expect(renamed.status, renamed.stderr).toBe(1);
    expect(renamed.stderr).toContain("SCOPEDELTA_SERVED_CHECKOUTS was renamed in v0.4.0");
  }
  const migrated = run(["check"], { SCOPEDELTA_SERVED_CHECKOUTS: root, SCOPESIGMA_SERVED_CHECKOUTS: root });
  expect(migrated.status).toBe(1);
  expect(migrated.stderr).toContain("live checkout");
  const init = run(["init", "--port", "3419"]);
  expect(init.status, init.stderr).toBe(0);
  const envPath = path.join(root, ".env"), contents = readFileSync(envPath, "utf8");
  const entries = contents.split("\n").filter(line => /^[A-Z][A-Z0-9_]*=/.test(line)).map(line => line.split("=", 2));
  expect(new Set(entries.map(([key]) => key)).size).toBe(entries.length);
  expect(entries.filter(([key]) => key === "COMPOSE_FILE")).toEqual([["COMPOSE_FILE", "compose.yaml:compose.isolated.yaml"]]);
  expect(entries).toContainEqual(["COMPOSE_PROJECT_NAME", "scopesigma-dev-task-fixture"]);
  expect(entries).toContainEqual(["COMPOSE_PROFILES", ""]);
  expect(contents).not.toMatch(/^SCOPESIGMA_ALLOW_LOCAL_DEFAULT_PASSWORDS=/m);
  expect(contents).toMatch(/^PURGE_DB_PASSWORD=[a-f0-9]{64}$/m);
  const token = contents.match(/^SCOPESIGMA_ISOLATED_OWNER_TOKEN=([a-f0-9]{64})$/m)?.[1];
  expect(token).toBeDefined();
  const reinit = run(["init", "--force", "--port", "3419"], {
    FIXTURE_WORKING_DIRS: JSON.stringify([token, root]),
    FIXTURE_VOLUMES: JSON.stringify([token, null]),
  });
  expect(reinit.status, reinit.stderr).toBe(0);
  expect(readFileSync(envPath, "utf8")).toContain(`SCOPESIGMA_ISOLATED_OWNER_TOKEN=${token}\n`);
  expect(statSync(envPath).mode & 0o777).toBe(0o600);
  const check = run(["check"]);
  expect(check.status, check.stderr).toBe(0);
  expect(calls()).toContain(`--project-name scopesigma-dev-task-fixture -f ${root}/compose.yaml -f ${root}/compose.isolated.yaml config --services`);
  expect(calls()).not.toContain("compose.local.yaml");
  const result = destroy([root, alias]);
  expect(result.status, result.stderr).toBe(0);
  expect(result.stderr).not.toContain("vanished");
  const cleanupCalls = calls();
  expect(cleanupCalls).toContain(scopedDown);
  expect(cleanupCalls).toContain("rmi -- scopesigma-dev-task-fixture-recovery-test-postgres:latest");
  expect(cleanupCalls).not.toContain("builder prune");
  expect(cleanupCalls).not.toContain(LIVE_PROJECT_PREFIX);
});

function repositoryFixture() {
  const files = fixture();
  const { temporary, bin } = files;
  rmSync(path.join(bin, "git"));
  const git = (args: string[], cwd = temporary) => {
    const result = spawnSync("git", args, { cwd, encoding: "utf8" });
    expect(result.status, result.stderr).toBe(0);
  };
  const source = path.join(temporary, "source");
  git(["init", "-b", "main", source]);
  mkdirSync(path.join(source, "scripts/lib"), { recursive: true });
  for (const file of ["scripts/isolated-dev-env.sh", "scripts/lib/served-checkout.sh", "scripts/lib/isolated-compose-ownership.sh", ".env.example"]) {
    copyFileSync(file, path.join(source, file));
  }
  writeFileSync(path.join(source, ".gitignore"), ".env\n");
  git(["add", "."], source);
  git(["-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-m", "fixture"], source);
  return { ...files, git, source };
}

it("refuses to initialize the main checkout before querying Docker", () => {
  const { source, run, queriedDocker } = repositoryFixture();
  const result = run(["init"], {}, source);
  expect(result.status, result.stderr).toBe(1);
  expect(result.stderr).toContain("refusing the main checkout");
  expect(existsSync(path.join(source, ".env"))).toBe(false);
  expect(queriedDocker()).toBe(false);
});

it("refuses to overwrite an unmarked environment even with --force", () => {
  const { root, run, queriedDocker } = fixture();
  const file = path.join(root, ".env");
  writeFileSync(file, "FIXTURE_SETTING=keep\n");
  const result = run(["init", "--force"]);
  expect(result.status, result.stderr).toBe(1);
  expect(result.stderr).toContain("has no isolated-development marker");
  expect(readFileSync(file, "utf8")).toBe("FIXTURE_SETTING=keep\n");
  expect(queriedDocker()).toBe(false);
});

it.each([
  { source: "a host listener", key: "FIXTURE_LISTENERS", value: "LISTEN 0 4096 127.0.0.1:3419 0.0.0.0:*\n" },
  { source: "a container port range", key: "FIXTURE_PORTS", value: "127.0.0.1:3418-3420->3000-3002/tcp\n" },
])("refuses a port already occupied by $source", ({ key, value }) => {
  const { root, run, calls } = fixture();
  const result = run(["init", "--port", "3419"], { [key]: value });
  expect(result.status, result.stderr).toBe(1);
  expect(result.stderr).toContain("Port 3419 is listening or published by a container");
  expect(existsSync(path.join(root, ".env"))).toBe(false);
  const dockerCommands = calls().trimEnd().split("\n");
  expect(dockerCommands).toContain("ps --format {{.Ports}}");
  expect(dockerCommands.filter(command => !/^(?:ps |volume ls |network ls )/.test(command))).toEqual([]);
});

it("refuses to destroy when DOCKER_HOST overrides the daemon", () => {
  const { destroy, writeEnv, queriedDocker } = fixture();
  writeEnv();
  const result = destroy([], { DOCKER_HOST: "unix:///foreign.sock" });
  expect(result.status, result.stderr).toBe(1);
  expect(result.stderr).toContain("Unset DOCKER_HOST/DOCKER_CONTEXT before destroy");
  expect(queriedDocker()).toBe(false);
});

it("refuses to tear down a project with a rendered volume outside its namespace", () => {
  const { bin, root, destroy, writeEnv, calls } = fixture();
  writeEnv();
  const volume = "scopesigma-dev-sibling_data";
  writeFileSync(path.join(bin, "rendered-compose.json"), JSON.stringify({ volumes: { working: { name: volume } } }));
  const result = destroy([root]);
  expect(result.status, result.stderr).toBe(1);
  expect(result.stderr).toContain(`Refusing volume outside the project: ${volume}`);
  expect(calls()).toContain("config --format json");
  expect(calls()).not.toMatch(/ down |^rmi |^builder prune /m);
});

it("a second clone cannot destroy the original owner's moved project on the same daemon", () => {
  const { temporary, git, source, run, calls, volume } = repositoryFixture();
  const cloneA = path.join(temporary, "clone-a");
  const cloneB = path.join(temporary, "clone-b");
  const worktreeA = path.join(cloneA, "task-fixture");
  const worktreeB = path.join(cloneB, "task-fixture");
  for (const [clone, worktree] of [[cloneA, worktreeA], [cloneB, worktreeB]] as const) {
    git(["clone", source, clone]);
    git(["worktree", "add", "-b", "task/fixture", worktree], clone);
    const init = run(["init", "--port", "3419"], {}, worktree);
    expect(init.status, init.stderr).toBe(0);
  }
  const tokenFrom = (worktree: string) => readFileSync(path.join(worktree, ".env"), "utf8")
    .match(/^SCOPESIGMA_ISOLATED_OWNER_TOKEN=([a-f0-9]{64})$/m)?.[1];
  const owner = tokenFrom(worktreeB);
  expect(owner).toBeDefined();
  expect(tokenFrom(worktreeA)).not.toBe(owner);
  const renamed = path.join(cloneB, "renamed-worktree");
  git(["worktree", "move", worktreeB, renamed], cloneB);
  writeFileSync(volume, "synthetic database");

  const docker = {
    FIXTURE_WORKING_DIRS: JSON.stringify([owner, worktreeB]),
    FIXTURE_VOLUMES: JSON.stringify([owner, null]),
    FIXTURE_NETWORKS: JSON.stringify([owner, null]),
  };
  const reinit = run(["init", "--force", "--port", "3419"], docker, renamed);
  expect(reinit.status, reinit.stderr).toBe(0);
  expect(tokenFrom(renamed)).toBe(owner);
  const rejected = run(["destroy", "--keep-build-cache"], docker, worktreeA);
  expect(rejected.status, rejected.stderr).toBe(1);
  expect(rejected.stderr).toContain("different owner token");
  expect(calls()).not.toContain(" down ");
  expect(readFileSync(volume, "utf8")).toBe("synthetic database");

  const destroyed = run(["destroy", "--keep-build-cache"], docker, renamed);
  expect(destroyed.status, destroyed.stderr).toBe(0);
  expect(calls()).toContain(`--project-name scopesigma-dev-task-fixture -f ${renamed}/compose.yaml -f ${renamed}/compose.isolated.yaml --profile * down --volumes --remove-orphans --rmi local`);
  expect(existsSync(volume)).toBe(false);
});

it.each([
  ["owned database volume", "FIXTURE_VOLUMES", "a".repeat(64)],
  ["unlabelled legacy volume", "FIXTURE_VOLUMES", ""],
  ["owned network", "FIXTURE_NETWORKS", "a".repeat(64)],
])("refuses fresh init when a renamed worktree still has an %s", (_resource, variable, token) => {
  const { root, run, calls, volume } = fixture();
  writeFileSync(volume, "synthetic database");
  const result = run(["init", "--force"], {
    [variable]: JSON.stringify([token, null]),
  });
  expect(result.status, result.stderr).toBe(1);
  expect(result.stderr).toContain("already exists");
  expect(existsSync(path.join(root, ".env"))).toBe(false);
  expect(existsSync(path.join(root, "reports"))).toBe(false);
  expect(calls()).not.toContain(" down ");
  expect(readFileSync(volume, "utf8")).toBe("synthetic database");
});

it("keeps a concurrent initializer's owner token when forced init started without an .env", () => {
  const { root, run } = fixture();
  const winningEnv = "# scopesigma-isolated-dev-env\nCOMPOSE_PROJECT_NAME=scopesigma-dev-task-fixture\n"
    + `SCOPESIGMA_ISOLATED_OWNER_TOKEN=${"a".repeat(64)}\n`;
  const result = run(["init", "--force"], { FIXTURE_CONCURRENT_ENV: winningEnv });
  expect(result.status, result.stderr).toBe(1);
  expect(result.stderr).toContain("already exists");
  expect(readFileSync(path.join(root, ".env"), "utf8")).toBe(winningEnv);
});

it("refuses fresh init if another registered worktree kept the project name without Docker resources", () => {
  const { temporary, root, run, writeEnv } = fixture();
  const renamed = path.join(temporary, "renamed-worktree");
  mkdirSync(renamed);
  writeEnv(undefined, path.join(renamed, ".env"));
  const result = run(["init"], { FIXTURE_OTHER_WORKTREE: renamed });
  expect(result.status, result.stderr).toBe(1);
  expect(result.stderr).toContain("also claimed by registered worktree");
  expect(existsSync(path.join(root, ".env"))).toBe(false);
});

it.each([
  ["foreign owner token", "different owner token"],
  ["foreign legacy path", "has containers from another worktree"],
  ["unverified legacy volume", "without a local container path"],
])("keeps the existing .env when forced init encounters %s", (condition, message) => {
  const { temporary, root, run, writeEnv } = fixture();
  writeEnv();
  const envPath = path.join(root, ".env");
  const original = readFileSync(envPath, "utf8");
  const result = run(["init", "--force"], {
    FIXTURE_WORKING_DIRS: condition === "foreign legacy path" ? JSON.stringify(["", path.join(temporary, "old path")]) : "",
    FIXTURE_VOLUMES: JSON.stringify([condition === "foreign owner token" ? "a".repeat(64) : "", null]),
  });
  expect(result.status, result.stderr).toBe(1);
  expect(result.stderr).toContain(message);
  expect(readFileSync(envPath, "utf8")).toBe(original);
  expect(existsSync(path.join(root, "reports"))).toBe(false);
});

it("warns to keep the volume when reinitializing a verified legacy project", () => {
  const { root, run, writeEnv, calls, volume } = fixture();
  writeEnv();
  writeFileSync(volume, "synthetic database");
  const result = run(["init", "--force"], {
    FIXTURE_WORKING_DIRS: JSON.stringify(["", root]),
    FIXTURE_VOLUMES: JSON.stringify(["", null]),
  });
  expect(result.status, result.stderr).toBe(0);
  expect(result.stderr).toContain("answer no. Recreating the volume deletes its data.");
  expect(calls()).not.toContain(" down ");
  expect(readFileSync(volume, "utf8")).toBe("synthetic database");
});

it("refuses a matching legacy worktree path on a remote Docker endpoint", () => {
  const { root, run, writeEnv } = fixture();
  writeEnv();
  const envPath = path.join(root, ".env");
  const original = readFileSync(envPath, "utf8");
  const result = run(["init", "--force"], {
    FIXTURE_WORKING_DIRS: JSON.stringify(["", root]),
    FIXTURE_VOLUMES: JSON.stringify(["", null]),
    FIXTURE_ENDPOINT: "ssh://fixture.invalid",
  });
  expect(result.status, result.stderr).toBe(1);
  expect(result.stderr).toContain("remote Docker endpoint");
  expect(readFileSync(envPath, "utf8")).toBe(original);
  expect(existsSync(path.join(root, "reports"))).toBe(false);
});

it.each(["FIXTURE_VOLUMES", "FIXTURE_NETWORKS"])("checks %s ownership even when the project has no containers", resource => {
  const { destroy, calls, writeEnv, volume } = fixture();
  writeEnv();
  writeFileSync(volume, "synthetic database");
  const result = destroy([], { [resource]: JSON.stringify(["a".repeat(64), null]) });
  expect(result.status, result.stderr).toBe(1);
  expect(result.stderr).toContain("different owner token");
  expect(calls()).not.toContain(" down ");
  expect(readFileSync(volume, "utf8")).toBe("synthetic database");
});

it.each(["existing", "vanished"])("refuses a legacy %s foreign path by default", state => {
  const { temporary, destroy, calls, writeEnv } = fixture();
  writeEnv();
  const other = path.join(temporary, "other account", "task-fixture");
  if (state === "existing") mkdirSync(other, { recursive: true });
  const result = destroy([other]);
  expect(result.status, result.stderr).toBe(1);
  expect(result.stderr).toContain(`has containers from another worktree: ${other}`);
  expect(calls()).not.toContain(" down ");
});

it("adopts legacy leftovers only when every recorded path matches the exact vanished path", () => {
  const { temporary, destroy, calls, scopedDown, writeEnv, volume } = fixture();
  writeEnv();
  writeFileSync(volume, "synthetic database");
  const old = path.join(temporary, "old account", "task-fixture");
  const result = destroy([old, old], {}, ["--adopt-vanished-path", old]);
  expect(result.status, result.stderr).toBe(0);
  expect(result.stderr).toContain("Adopting legacy project");
  expect(calls()).toContain(scopedDown);
  expect(existsSync(volume)).toBe(false);
});

it("adopts legacy leftovers after a linked worktree changes basename", () => {
  const { temporary, git, source, run, calls, writeEnv, volume } = repositoryFixture();
  const old = path.join(source, "task-fixture");
  const renamed = path.join(temporary, "renamed-worktree");
  git(["worktree", "add", "-b", "task/fixture", old], source);
  writeEnv(undefined, path.join(old, ".env"));
  git(["worktree", "move", old, renamed], source);
  writeFileSync(volume, "synthetic database");
  const docker = { FIXTURE_WORKING_DIRS: JSON.stringify(["", old]) };
  const refused = run(["destroy", "--keep-build-cache"], docker, renamed);
  expect(refused.status, refused.stderr).toBe(1);
  const wrongBasename = path.join(source, "unrelated-worktree");
  const unrelated = run(["destroy", "--keep-build-cache", "--adopt-vanished-path", wrongBasename], {
    FIXTURE_WORKING_DIRS: JSON.stringify(["", wrongBasename]),
  }, renamed);
  expect(unrelated.status, unrelated.stderr).toBe(1);
  expect(unrelated.stderr).toContain("Unexpected Compose project name for the old path");
  expect(calls()).not.toContain(" down ");
  const result = run(["destroy", "--keep-build-cache", "--adopt-vanished-path", old], docker, renamed);
  expect(result.status, result.stderr).toBe(0);
  expect(result.stderr).toContain("Adopting legacy project scopesigma-dev-task-fixture");
  expect(calls()).toContain(`--project-name scopesigma-dev-task-fixture -f ${renamed}/compose.yaml -f ${renamed}/compose.isolated.yaml --profile * down --volumes`);
  expect(existsSync(volume)).toBe(false);
});

it.each(["wrong path", "no label", "existing path", "competing registration", "remote daemon", "token mismatch"])(
  "preserves legacy resources when adoption encounters %s", condition => {
    const { temporary, destroy, calls, writeEnv, volume } = fixture();
    writeEnv();
    writeFileSync(volume, "synthetic database");
    const old = path.join(temporary, "old account", "Task_Fixture");
    const extra: Record<string, string> = {};
    let requested = old;
    let directory = old;
    switch (condition) {
      case "wrong path": requested = old + "-wrong"; break;
      case "no label": directory = ""; break;
      case "existing path": mkdirSync(old, { recursive: true }); break;
      case "competing registration": extra.FIXTURE_OTHER_WORKTREE = old; break;
      case "remote daemon": extra.FIXTURE_ENDPOINT = "ssh://fixture.invalid"; break;
      case "token mismatch": extra.FIXTURE_VOLUMES = JSON.stringify(["a".repeat(64), null]); break;
    }
    const result = destroy([directory], extra, ["--adopt-vanished-path", requested]);
    expect(result.status, result.stderr).toBe(1);
    expect(calls()).not.toContain(" down ");
    expect(readFileSync(volume, "utf8")).toBe("synthetic database");
  },
);

it("removes a renamed legacy worktree's volume without containers after moving back", () => {
  const { temporary, git, source, run, calls, writeEnv, volume } = repositoryFixture();
  const old = path.join(source, "task-fixture");
  const renamed = path.join(temporary, "renamed-worktree");
  git(["worktree", "add", "-b", "task/fixture", old], source);
  writeEnv(undefined, path.join(old, ".env"));
  git(["worktree", "move", old, renamed], source);
  writeFileSync(volume, "synthetic database");
  const docker = { FIXTURE_VOLUMES: JSON.stringify(["", null]) };
  const refused = run(["destroy", "--keep-build-cache"], docker, renamed);
  expect(refused.status, refused.stderr).toBe(1);
  expect(readFileSync(volume, "utf8")).toBe("synthetic database");
  git(["worktree", "move", renamed, old], source);
  const result = run(["destroy", "--worktree", old, "--keep-build-cache"], docker, source);
  expect(result.status, result.stderr).toBe(0);
  expect(calls()).toContain(`--project-name scopesigma-dev-task-fixture -f ${old}/compose.yaml -f ${old}/compose.isolated.yaml --profile * down --volumes`);
  expect(existsSync(volume)).toBe(false);
});

it("refuses a worktree target from another repository before querying Docker", () => {
  const { temporary, run, queriedDocker } = fixture();
  const other = path.join(temporary, "other repository");
  for (const directory of [".git/worktrees/task", ".git/common"]) {
    mkdirSync(path.join(other, directory), { recursive: true });
  }
  const result = run(["destroy", "--worktree", other, "--keep-build-cache"]);
  expect(result.status, result.stderr).toBe(1);
  expect(result.stderr).toContain("The target worktree must belong to the script checkout repository.");
  expect(queriedDocker()).toBe(false);
});

it("refuses a marked non-development project before querying Docker", () => {
  const { destroy, writeEnv, root, queriedDocker } = fixture();
  writeEnv("production-fixture");
  const result = destroy([root]);
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("Unexpected Compose project name.");
  expect(queriedDocker()).toBe(false);
});

it("refuses teardown when Docker cannot list the project containers", () => {
  const { destroy, calls, writeEnv } = fixture();
  writeEnv();
  const result = destroy([], { FIXTURE_PS_EXIT: "1" });
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("Cannot inspect containers");
  expect(calls()).not.toContain(" down ");
});
