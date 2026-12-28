import { createHash } from "node:crypto";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, readdirSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { LIVE_PROJECT } from "./live-compose-project";

const BASE = "a".repeat(40), HEAD = "b".repeat(40);
let temporary: string, root: string, bin: string;

// Git and Docker are synthetic; the real scripts/gate.sh runs in a disposable copy.
function setup(options: { marker?: boolean; ancestor?: boolean; dirty?: boolean; dockerExit?: number; checkExit?: number; effectiveProject?: string; verificationJson?: string | null } = {}) {
  const { marker = true, ancestor = true, dirty = true, dockerExit = 0, checkExit = 0, effectiveProject = "scopesigma-dev-task-fixture", verificationJson = JSON.stringify({ sourceRevision: HEAD }) } = options;
  const record = verificationJson === null ? "exit 1" : `printf '%s\\n' '${verificationJson.replaceAll("'", "'\\''")}' > "$target"`;
  writeFileSync(path.join(root, "scripts/isolated-dev-env.sh"), `#!/bin/bash\nprintf 'CHECK %s\\n' "$*" >> "${path.join(bin, "checks")}"\nexit ${checkExit}\n`, { mode: 0o700 });
  writeFileSync(path.join(root, ".env"), `${marker ? "# scopesigma-isolated-dev-env\n" : ""}COMPOSE_PROJECT_NAME=scopesigma-dev-task-fixture\n`);
  const commands = {
    git: `case "$*" in
      "rev-parse --verify --quiet base^{commit}") echo ${BASE} ;;
      "rev-parse --verify --quiet nope^{commit}") exit 1 ;;
      "rev-parse HEAD") echo ${HEAD} ;;
      "rev-parse --show-toplevel") pwd -P ;;
      "cat-file -e ${HEAD}^{commit}") exit 0 ;;
      "tag --points-at ${HEAD} --list v[0-9]* --sort=refname") printf '%s\\n' "\${FAKE_RELEASE_TAG:-}" ;;
      "show -s --format=%cI HEAD") echo 2026-11-10T10:00:00+01:00 ;;
      "merge-base --is-ancestor ${BASE} ${HEAD}") exit ${ancestor ? 0 : 1} ;;
      "diff --name-only --no-renames ${BASE}...${HEAD}") printf 'src/features/shell/app-bar.tsx\\ndocs/a.md\\n' ;;
      "diff --name-only --no-renames HEAD") printf 'docs/a.md\\nsrc/app/styles/03-shell.css\\n' ;;
      "ls-files -z --cached --others --exclude-standard") if [[ -n "$FIXTURE_SCAN_PATH" ]]; then printf '%s\\0' "$FIXTURE_SCAN_PATH"; fi ;;
      "ls-tree -r --name-only ${BASE} -- config/gate/former-names.json") if [[ "$FIXTURE_TRACKED_POLICY" == 1 || "$FIXTURE_TRACKED_POLICY" == base ]]; then echo config/gate/former-names.json; fi ;;
      "ls-tree -r --name-only ${HEAD} -- config/gate/former-names.json") if [[ "$FIXTURE_TRACKED_POLICY" == 1 || "$FIXTURE_TRACKED_POLICY" == head ]]; then echo config/gate/former-names.json; fi ;;
      "ls-files --others --exclude-standard")
        if [[ -n "$STALL_GIT_INVENTORY" ]]; then touch "$STALL_GIT_INVENTORY"; exec sleep infinity; fi
        printf 'tests/e2e/new.spec.ts\\n' ;;
      "status --porcelain") ${dirty ? "echo ' M docs/a.md'" : "true"} ;;
      *) echo "unexpected git $*" >&2; exit 9 ;;
    esac`,
    docker: `if [[ "$1" == rm ]]; then
        container="$(dirname "$0")/$3"
        rm -f -- "$container"
        printf 'ARGS %s\\n' "$*" >> "$(dirname "$0")/calls"
        if [[ "\${HOLD_GATE_OPEN:-}" == create-then-exit && -f "$container.starting" ]]; then
          touch "$container.release"
          while [[ ! -f "$container.done" ]]; do sleep 0.01; done
          # Hold the first removal until the pipeline exits so no retry can remove the container.
          while kill -0 "$(cat "$container.runner")" 2>/dev/null; do sleep 0.01; done
        fi
        if [[ "\${HOLD_GATE_OPEN:-}" == stalled ]]; then
          trap '' TERM
          exec sleep infinity
        fi
        if [[ -n "$STALL_REMOVAL" ]]; then
          echo "$$" > "$(dirname "$0")/remove-pid"
          exec sleep infinity
        fi
        exit "\${FAKE_RM_EXIT:-0}"
      fi
      { printf 'ARGS %s\\n' "$*"; printf 'ENV %s=%s\\n' GATE_HOST_ROLE "$GATE_HOST_ROLE" GATE_BASE "$GATE_BASE" GATE_HEAD "$GATE_HEAD" GATE_FORCE_FULL "$GATE_FORCE_FULL" GATE_PLAN_ONLY "$GATE_PLAN_ONLY" SOURCE_REVISION "$SOURCE_REVISION" SOURCE_DIRTY "$SOURCE_DIRTY" GATE_RELEASE_TAG "$GATE_RELEASE_TAG" VERIFICATION_MILESTONE "$VERIFICATION_MILESTONE"; printf 'PATHS<%s>\\n' "$GATE_CHANGED_PATHS"; } >> "$(dirname "$0")/calls"
      case "$1" in
        compose) case "$*" in *" config --format json") printf '{"name": "${effectiveProject}", "services": {}}\\n'; exit 0 ;; esac
          case "$*" in *" build quality")
            if [[ "$FAKE_SETUP_KILL" == always || ( "$FAKE_SETUP_KILL" == once && ! -f "$(dirname "$0")/setup-killed" ) ]]; then
              touch "$(dirname "$0")/setup-killed"
              exit 137
            fi
            exit 0 ;;
          esac
          if [[ "$*" == *" --no-deps "* ]]; then
            if [[ -t 0 ]]; then echo terminal
            elif [[ /proc/$$/fd/0 -ef /dev/null ]]; then echo dev-null
            else echo other; fi >> "$(dirname "$0")/plan-stdin"
          fi
          args=("$@")
          for ((i=0; i<\${#args[@]}; i++)); do
            if [[ "\${args[i]}" == --volume ]]; then
              target="\${args[i+1]%:/gate-evidence}"
              break
            fi
          done
          if [[ -n "$FIXTURE_LOG_PATH" ]]; then
            evidence="$FIXTURE_LOG_PATH"
            if [[ "$evidence" == auto ]]; then
              for file in reports/private/gate/*/gate-exit; do evidence="\${file%/gate-exit}"; done
            fi
            ln -s /dev/full "$evidence/gate.log"
          fi
          if [[ "$HOLD_GATE_OPEN" != flooding ]]; then echo "Gate tier: \${FAKE_TIER:-FAST} (fixture)"; fi
          if [[ -n "\${HOLD_GATE_OPEN:-}" ]]; then
            while [[ "$1" != --name ]]; do shift; done
            container="$(dirname "$0")/$2"
            if [[ "$HOLD_GATE_OPEN" == stalled ]]; then
              trap '' TERM
              echo "$$" > "$container.runner"
              echo "$$" > "$container.pid"
              exec sleep infinity
            fi
            if [[ "$HOLD_GATE_OPEN" == term-retry ]]; then
              term_count=0
              trap '((++term_count)); if (( term_count == 2 )); then touch "$container.done"; exit 0; fi' TERM
              echo "$$" > "$container.pid"
              while true; do sleep 0.05; done
            fi
            if [[ "$HOLD_GATE_OPEN" == running || "$HOLD_GATE_OPEN" == flooding ]]; then
              trap 'touch "$container.done"; exit 0' TERM
            else
              # Exercise cleanup while Compose continues to start after the signal.
              trap '' TERM
            fi
            echo "$$" > "$container.pid"
            if [[ "$HOLD_GATE_OPEN" != running && "$HOLD_GATE_OPEN" != flooding ]]; then
              echo "$$" > "$container.runner"
              touch "$container.starting"
              while [[ ! -f "$container.release" ]]; do sleep 0.01; done
              rm -f -- "$container.starting"
            fi
            touch "$container"
            if [[ "$HOLD_GATE_OPEN" == flooding ]]; then head -c 4194304 /dev/zero;
            else echo "gate output"; fi
            if [[ "$HOLD_GATE_OPEN" == create-then-exit ]]; then touch "$container.done"; exit 1; fi
            while [[ -f "$container" ]]; do sleep 0.05; done
            touch "$container.done"
          else
            if [[ -n "$GATE_FIXTURE_FLOOD" && "$GATE_PLAN_ONLY" != 1 ]]; then
              while [[ "$1" != --name ]]; do shift; done
              echo "$$" > "$(dirname "$0")/$2.pid"
              head -c 4194304 /dev/zero
            fi
            echo "gate output"
            if [[ -n "\${CLOSE_STDOUT_MARKER:-}" ]]; then
              while [[ ! -e "$CLOSE_STDOUT_MARKER" ]]; do sleep 0.01; done
              echo "gate output after stdout closed"
            fi
          fi
          if [[ -n "$target" && "$FAKE_SETUP_KILL" == once ]]; then
            counts="$GATE_WORKER_CEILINGS"
            printf '{"event":"initial","data":%s}\\n' "$counts" > "$target/resource-attempts.jsonl"
            printf '{"at":1,"currentBytes":4321,"oomKills":0}\\n' > "$target/resource-progress.jsonl"
            printf '{"head":"${HEAD}","tier":"full","result":"PASS","resources":{"initial":%s,"workers":%s}}\\n' "$counts" "$counts" > "$target/gate-run.json"
            printf '{"sourceRevision":"${HEAD}"}\\n' > "$target/verification-run.json"
            exit 0
          fi
          if [[ -n "$target" && "$FAKE_RESOURCE_RETRY" == 1 ]]; then
            counts=\${GATE_WORKER_CEILINGS:-'{"browser":5,"serial":2,"database":2}'}
            printf '{"event":"initial","data":%s}\\n' "$counts" > "$target/resource-attempts.jsonl"
            printf '{"at":1,"currentBytes":2345,"oomKills":0}\\n' > "$target/resource-progress.jsonl"
            if [[ "$counts" != *'"browser":3'* ]]; then
              printf '{"head":"${HEAD}","tier":"full","result":"RUNNER_ERROR","resources":{"initial":%s,"workers":%s,"resource":"exit 137","retryWhole":true,"retries":0}}\\n' "$counts" "$counts" > "$target/gate-run.json"
              exit 75
            fi
            printf '{"head":"${HEAD}","tier":"full","result":"PASS","resources":{"initial":%s,"workers":%s}}\\n' "$counts" "$counts" > "$target/gate-run.json"
            printf '{"sourceRevision":"${HEAD}"}\\n' > "$target/verification-run.json"
            exit 0
          fi
          if [[ -n "$target" ]]; then
            if [[ -z "$OMIT_GATE_EXPORT" ]]; then
              if [[ -n "$FAKE_GATE_RUN" ]]; then echo "$FAKE_GATE_RUN"
              elif [[ "$GATE_FORCE_FULL" == 1 ]]; then echo '{"head":"${HEAD}","tier":"full"}'
              else echo '{"head":"${HEAD}","tier":"fast"}'; fi > "$target/gate-run.json"
            fi
            if [[ "$GATE_FORCE_FULL" == 1 || "$FAKE_GATE_RUN" == *'"tier":"full"'* ]]; then
              stage="$target"
              target="$stage/verification-run.json"
              ( ${record} ) || true
              mkdir -p "$stage/lanes"
              printf 'unit output\\n' > "$stage/lanes/unit.log"
            fi
          fi
          exit ${dockerExit} ;;
      esac
      exit 9`,
  };
  for (const [name, code] of Object.entries(commands)) writeFileSync(path.join(bin, name), `#!/bin/bash\n${code}\n`, { mode: 0o700 });
}
const INHERITED = ["COMPOSE_PROJECT_NAME", "COMPOSE_FILE", "COMPOSE_PROFILES", "SCOPESIGMA_PORT", "SCOPESIGMA_UID", "SCOPESIGMA_GID", "SCOPESIGMA_OPERATIONS_IMAGE", "SCOPESIGMA_ISOLATED_OWNER_TOKEN", "DOCKER_HOST", "DOCKER_CONTEXT", "DOCKER_CONFIG"];
const cleanEnvironment = () => {
  const environment: NodeJS.ProcessEnv = { ...process.env };
  for (const name of [...INHERITED, "GATE_LANES", "SOURCE_TREE", "GATE_SHARD_WORKER", "GATE_SHARD_RELEASE_TAG", "GATE_SHARD_FORCE_FULL", "GATE_EVIDENCE", "GATE_CLEANUP_TIMEOUT", "TEST_CASE_BUDGET"]) delete environment[name];
  return environment;
};
const run = (args: string[], extra: Record<string, string> = {}, timeout?: number) => spawnSync("bash", ["scripts/gate.sh", ...args], { cwd: root, encoding: "utf8", timeout, env: { ...cleanEnvironment(), PATH: `${bin}:${process.env.PATH}`, GATE_CHANGED_PATHS: "", GATE_FORCE_FULL: "", ...extra } });
const PINNED = `--project-directory ROOT --env-file ROOT/.env --project-name scopesigma-dev-task-fixture -f ROOT/compose.yaml -f ROOT/compose.isolated.yaml`;
const pinned = () => PINNED.replaceAll("ROOT", root);
const calls = () => readFileSync(path.join(bin, "calls"), "utf8");

function stubStatusPost(body: string) {
  writeFileSync(path.join(root, "scripts/gate-status.sh"), `#!/bin/bash
if [[ "$1" != post ]]; then exec "$(dirname "$0")/gate-status-reader.sh" "$@"; fi
if [[ "$3" == --finalize-pass ]]; then
  [[ $(< "$2/gate-exit") == pending ]] || exit 2
  printf '0\\n' > "$2/gate-exit"
fi
${body}
`, { mode: 0o700 });
}

beforeEach(() => {
  temporary = mkdtempSync(path.join(tmpdir(), "scopesigma-gate-wrapper-"));
  root = path.join(temporary, "task-fixture"); bin = path.join(temporary, "bin");
  mkdirSync(path.join(root, "scripts"), { recursive: true }); mkdirSync(bin);
  copyFileSync("scripts/gate.sh", path.join(root, "scripts/gate.sh"));
  mkdirSync(path.join(root, "scripts/dev"));
  for (const file of ["gate.mjs", "gate-process.mjs", "gate-docker.mjs", "gate-resources.mjs", "gate-profile.mjs", "check-former-names.mjs"]) {
    copyFileSync(`scripts/dev/${file}`, path.join(root, "scripts/dev", file));
  }
  copyFileSync("scripts/gate-status.sh", path.join(root, "scripts/gate-status-reader.sh"));
  stubStatusPost("exit 1");
  writeFileSync(path.join(root, "scripts/quality-cache.sh"), "#!/bin/bash\necho scopesigma-gate-quality-deps:fixture\n", { mode: 0o700 });
  mkdirSync(path.join(root, "config/gate"), { recursive: true });
  writeFileSync(path.join(root, "config/gate/former-names.json"), JSON.stringify({
    denied: [{
      category: "former product name", prefix: retiredFixture.slice(0, 2), length: retiredFixture.length,
      sha256: createHash("sha256").update(retiredFixture).digest("hex"),
    }],
    allowedRecords: [createHash("sha256").update("history/").digest("hex")],
    existingLines: {},
  }));
  copyFileSync("config/gate/gate-map.json", path.join(root, "config/gate/gate-map.json"));
  copyFileSync("config/gate/shards.json", path.join(root, "config/gate/shards.json"));
  copyFileSync("config/gate/cleanup-budget.py", path.join(root, "config/gate/cleanup-budget.py"));
  copyFileSync("config/gate/performance-lane.json", path.join(root, "config/gate/performance-lane.json"));
  mkdirSync(path.join(root, "src/verification"), { recursive: true });
  copyFileSync("src/verification/gate-classification.mjs", path.join(root, "src/verification/gate-classification.mjs"));
  copyFileSync("src/verification/gate-evidence.json", path.join(root, "src/verification/gate-evidence.json"));
});
afterEach(() => rmSync(temporary, { recursive: true, force: true }));

const retiredFixture = "retired-project-fixture";

function plantRetiredFixture(file: string) {
  const target = path.join(root, file);
  mkdirSync(path.dirname(target), { recursive: true });
  writeFileSync(target, `prefix-${retiredFixture.toUpperCase()}-suffix\n`);
}

it("loads only JavaScript from the host gate entry and its local imports", () => {
  const pending = ["scripts/dev/gate.mjs"];
  const seen = new Set<string>();
  while (pending.length) {
    const file = pending.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    const source = readFileSync(file, "utf8");
    for (const [, dependency] of source.matchAll(/(?:\bfrom\s+|\bimport(?:\s+|\s*\(\s*))["'](\.[^"']+)["']/g)) {
      expect(dependency, file).toMatch(/\.[cm]?js$/);
      pending.push(path.join(path.dirname(file), dependency!));
    }
  }
});

it("refuses retired identifiers in active files before invoking Docker", () => {
  setup();
  const file = "src/current.ts";
  plantRetiredFixture(file);
  const result = run(["--base", "base"], { FIXTURE_SCAN_PATH: file });
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("src/current.ts:1: former product name");
  expect(result.stderr.toLowerCase()).not.toContain(retiredFixture);
  expect(existsSync(path.join(bin, "calls"))).toBe(false);
});

it("allows the same retired identifier under an explicitly listed history directory", () => {
  setup();
  const file = "history/rename.md";
  plantRetiredFixture(file);
  const result = run(["--base", "base"], { FIXTURE_SCAN_PATH: file });
  expect(result.status, result.stderr).toBe(0);
  expect(calls()).toContain("quality pnpm verify:tiered");
});

it("redacts retired identifiers found in source file names", () => {
  setup();
  const file = `src/${retiredFixture}.ts`;
  mkdirSync(path.join(root, "src"), { recursive: true });
  writeFileSync(path.join(root, file), "export {};\n");
  const result = run(["--base", "base", "--full"], { FIXTURE_SCAN_PATH: file });
  expect(result.status).toBe(1);
  expect(result.stderr).toContain(`src/${"*".repeat(retiredFixture.length)}.ts: former product name in file name`);
  expect(result.stderr).not.toContain(retiredFixture);
});

it("allows a listed historical line once and refuses a duplicate in the same active file", () => {
  setup();
  const file = "src/compatibility.ts";
  const policyFile = path.join(root, "config/gate/former-names.json");
  const policy = JSON.parse(readFileSync(policyFile, "utf8"));
  const line = `import { adapter } from "${retiredFixture}";`;
  const fileDigest = createHash("sha256").update(file).digest("hex");
  policy.existingLines[fileDigest] = [createHash("sha256").update(line).digest("hex")];
  writeFileSync(policyFile, JSON.stringify(policy));
  mkdirSync(path.join(root, "src"), { recursive: true });
  writeFileSync(path.join(root, file), `${line}\n${line}\n`);
  const result = run(["--base", "base"], { FIXTURE_SCAN_PATH: file });
  expect(result.status).toBe(1);
  expect(result.stderr).not.toContain(`${file}:1:`);
  expect(result.stderr).toContain(`${file}:2: former product name`);
});

it.each(["cleaned", "deleted"])("requires removal of an exception when its file is %s", disposition => {
  setup();
  const file = "src/compatibility.ts";
  const policyFile = path.join(root, "config/gate/former-names.json");
  const policy = JSON.parse(readFileSync(policyFile, "utf8"));
  const line = `import { adapter } from "${retiredFixture}";`;
  const fileDigest = createHash("sha256").update(file).digest("hex");
  policy.existingLines[fileDigest] = [createHash("sha256").update(line).digest("hex")];
  writeFileSync(policyFile, JSON.stringify(policy));
  mkdirSync(path.join(root, "src"), { recursive: true });
  if (disposition === "cleaned") writeFileSync(path.join(root, file), "export {};\n");
  const env = { FIXTURE_SCAN_PATH: disposition === "cleaned" ? file : "" };
  const stale = run(["--base", "base", "--plan"], env);
  expect(stale.status).toBe(1);
  expect(stale.stderr).toContain("unused former-name line exception");
  delete policy.existingLines[fileDigest];
  writeFileSync(policyFile, JSON.stringify(policy));
  expect(run(["--base", "base", "--plan"], env).status).toBe(0);
  writeFileSync(path.join(root, file), line + "\n");
  const restored = run(["--base", "base"], { FIXTURE_SCAN_PATH: file });
  expect(restored.status).toBe(1);
  expect(restored.stderr).toContain(`${file}:1: former product name`);
});

it("skips the former-names check with a clear message when the policy file is absent and untracked", () => {
  setup();
  rmSync(path.join(root, "config/gate/former-names.json"));
  const file = "src/current.ts";
  plantRetiredFixture(file);
  const result = run(["--base", "base"], { FIXTURE_SCAN_PATH: file });
  expect(result.status, result.stderr).toBe(0);
  expect(result.stderr).toContain("Skipping former-names check: config/gate/former-names.json is absent");
  expect(calls()).toContain("quality pnpm verify:tiered");
});

it.each(["head", "base"])("refuses to skip the former-names check when a policy file tracked in %s is missing from the working tree", trackedAt => {
  setup();
  rmSync(path.join(root, "config/gate/former-names.json"));
  const file = "src/current.ts";
  plantRetiredFixture(file);
  const result = run(["--base", "base"], { FIXTURE_SCAN_PATH: file, FIXTURE_TRACKED_POLICY: trackedAt });
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("Former-names policy config/gate/former-names.json is tracked");
  expect(existsSync(path.join(bin, "calls"))).toBe(false);
});

it("bounds and cancels child processes using the portable runner", () => {
  expect(() => execFileSync(process.execPath, ["--test", "scripts/dev/gate-process.test.mjs"], { stdio: "pipe" })).not.toThrow();
});

it("launches the requested gate with user-local Node when SSH PATH omits it", () => {
  const home = path.join(temporary, "peer-home");
  const localBin = path.join(home, ".local/bin");
  mkdirSync(localBin, { recursive: true });
  symlinkSync("/bin/bash", path.join(bin, "bash"));
  symlinkSync("/usr/bin/dirname", path.join(bin, "dirname"));
  const args = ["--base", "base", "--full", "--milestone", "m7"];
  const env = { HOME: home, PATH: bin };
  const missing = run(args, env);
  expect(missing.status).toBe(1);
  expect(missing.stderr).toContain("Node.js is required");

  writeFileSync(path.join(localBin, "node"), '#!/bin/bash\n[[ $(command -v node) == "$0" ]] || exit 24\nprintf "%s\\n" "$@"\nexit 23\n', { mode: 0o700 });
  const result = run(args, env);
  expect(result.status).toBe(23);
  expect(result.stdout.trim().split("\n")).toEqual([path.join(root, "scripts/dev/gate.mjs"), ...args]);
});

it("passes the union of committed, uncommitted and untracked paths to the tiered runner and keeps the records", () => {
  setup();
  const profile = path.join(temporary, "profile.json");
  writeFileSync(profile, JSON.stringify({ schema: 1, hostRole: "recorded-gate" }));
  const result = (() => {
    const previous = process.env.GATE_LANES;
    process.env.GATE_LANES = "unit"; // A real sharded unit run supplies this to its tests.
    try { return run(["--base", "base"], { SCOPESIGMA_GATE_PROFILE: profile, GATE_HOST_ROLE: "inherited-role" }); }
    finally { if (previous === undefined) delete process.env.GATE_LANES; else process.env.GATE_LANES = previous; }
  })();
  expect(result.status, result.stderr).toBe(0);
  const log = calls();
  expect(log).toContain(`PATHS<docs/a.md\nsrc/app/styles/03-shell.css\nsrc/features/shell/app-bar.tsx\ntests/e2e/new.spec.ts>`);
  expect(readFileSync(path.join(bin, "checks"), "utf8")).toBe("CHECK check\n");
  expect(log).toContain(`ARGS compose ${pinned()} config --format json\n`);
  expect(log).toContain(`ARGS compose ${pinned()} --profile tools build quality\n`);
  expect(log).toContain(`ARGS compose ${pinned()} --profile tools run --name scopesigma-dev-task-fixture-gate-`);
  expect(log).toContain("-e GATE_HOST_ROLE");
  expect(log).toContain("ENV GATE_HOST_ROLE=recorded-gate\n");
  expect(log).toMatch(/--volume .*:\/gate-evidence -e GATE_EXPORT_DIRECTORY=\/gate-evidence quality pnpm verify:tiered/);
  for (const line of [`GATE_BASE=${BASE}`, `GATE_HEAD=${HEAD}`, `SOURCE_REVISION=${HEAD}`, "SOURCE_DIRTY=true", "GATE_FORCE_FULL=", "GATE_PLAN_ONLY=", "VERIFICATION_MILESTONE=m7"]) expect(log).toContain(`ENV ${line}\n`);
  expect(log).not.toMatch(/ARGS cp /);
  expect(log.match(/ARGS rm -f scopesigma-dev-task-fixture-gate-\d+/g)).toHaveLength(1);
  const evidence = result.stdout.match(/Evidence: (\S+)/)![1]!;
  expect(evidence).toMatch(new RegExp(`^reports/private/gate/${HEAD.slice(0, 12)}-`));
  expect(readFileSync(path.join(root, evidence, "gate.log"), "utf8")).toContain("gate output");
  expect(existsSync(path.join(root, evidence, "gate-run.json"))).toBe(true);
});

it.each([
  [[], true],
  [["--full"], false],
] as const)("reports an absent host role only when comparing timings with flags %j", (flags, warns) => {
  setup();
  const profile = path.join(temporary, "profile.json");
  writeFileSync(profile, JSON.stringify({ schema: 1 }));
  const result = run(["--base", "base", ...flags], { SCOPESIGMA_GATE_PROFILE: profile });
  expect(result.status, result.stderr).toBe(0);
  expect(result.stderr.includes("Gate host role is missing from the host profile")).toBe(warns);
});

it("rejects a malformed host role before Compose starts", () => {
  setup();
  const profile = path.join(temporary, "profile.json");
  writeFileSync(profile, JSON.stringify({ schema: 1, hostRole: "bad role" }));
  const result = run(["--base", "base"], { SCOPESIGMA_GATE_PROFILE: profile });
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("Invalid gate profile hostRole.");
  expect(existsSync(path.join(bin, "calls"))).toBe(false);
});

it("forces the full gate with --full and records a clean tree", () => {
  setup({ dirty: false });
  expect(run(["--base", "base", "--full", "--milestone", "m6"]).status).toBe(0);
  expect(calls()).toContain("ENV GATE_FORCE_FULL=1\n");
  expect(calls()).toContain("ENV SOURCE_DIRTY=false\n");
  expect(calls()).toContain("ENV VERIFICATION_MILESTONE=m6\n");
  const evidence = path.join(root, "reports/private/gate");
  expect(existsSync(path.join(evidence, readdirSync(evidence)[0]!, "verification-run.json"))).toBe(true);
});

it("prints the plan in a throwaway container without databases", () => {
  setup();
  const result = spawnSync("script", ["-qefc", "bash scripts/gate.sh --base base --plan", "/dev/null"], {
    cwd: root, encoding: "utf8", env: { ...cleanEnvironment(), PATH: `${bin}:${process.env.PATH}` },
  });
  expect(result.status, result.stderr).toBe(0);
  expect({
    args: calls().split("\n").find(line => line.includes(" --no-deps ")),
    stdin: readFileSync(path.join(bin, "plan-stdin"), "utf8").trim(),
  }).toEqual({
    args: expect.stringContaining(`ARGS compose ${pinned()} --profile tools run -T --rm --no-deps -e GATE_BASE`),
    stdin: "dev-null",
  });
  expect(calls()).toMatch(/quality pnpm verify:tiered/);
  expect(calls()).toContain("ENV GATE_PLAN_ONLY=1\n");
  expect(calls()).not.toMatch(/ARGS (cp|rm) /);
});

it("propagates a failing gate after keeping its records", () => {
  setup({ dockerExit: 3 });
  const result = run(["--base", "base"]);
  expect(result.status).toBe(3);
  expect(calls()).not.toMatch(/ARGS cp /);
  expect(calls()).toMatch(/ARGS rm -f /);
});

it.each([
  { tier: "fast", dockerExit: 0, expectedExit: 1, gateResult: "PASS", gateError: undefined },
  { tier: "fast", dockerExit: 23, expectedExit: 23, gateResult: "FAIL", gateError: "Compose fixture failure" },
  { tier: "none", dockerExit: 0, expectedExit: 1, gateResult: "NOT_REQUIRED", gateError: undefined },
])("posts $tier failure on a gate.log write error with Compose exit $dockerExit", ({ tier, dockerExit, expectedExit, gateResult, gateError }) => {
  setup({ dockerExit, dirty: false });
  copyFileSync("scripts/gate-status.sh", path.join(root, "scripts/gate-status.sh"));
  const ghCalls = path.join(bin, "gh-calls");
  writeFileSync(ghCalls, "");
  writeFileSync(path.join(bin, "gh"), `#!/bin/bash
printf '%s\\n' "$*" >> "$(dirname "$0")/gh-calls"
`, { mode: 0o700 });
  const gateRun = { head: HEAD, sourceRevision: HEAD, sourceDirty: "false", tier, result: gateResult, error: gateError };

  const result = run(["--base", "base"], { FAKE_TIER: tier.toUpperCase(), FAKE_GATE_RUN: JSON.stringify(gateRun), FIXTURE_LOG_PATH: "auto" });

  expect(result.stderr).toContain("gate.log: ENOSPC");
  const evidence = result.stdout.match(/Evidence: (\S+)/)![1]!;
  expect({ exit: result.status, recorded: readFileSync(path.join(root, evidence, "gate-exit"), "utf8") })
    .toEqual({ exit: expectedExit, recorded: `${expectedExit}\n` });
  expect({
    record: JSON.parse(readFileSync(path.join(root, evidence, "gate-run.json"), "utf8")),
    posts: readFileSync(ghCalls, "utf8").split("\n").filter(line => line.includes("--method POST")),
  }, result.stderr).toEqual({
    record: { ...gateRun, backend: "docker", hostArch: process.arch, result: "FAIL", error: gateError ?? expect.stringContaining("gate.log") },
    posts: [expect.stringContaining(`/statuses/${HEAD} -f state=failure -f context=scopesigma/gate -f description=${tier} FAIL`)],
  });
});

it.each([
  { problem: "gate record export", dockerExit: 0, tier: "fast", expectedExit: 1, stub: true },
  { problem: "gate record export", dockerExit: 23, tier: "fast", expectedExit: 23, stub: true },
  { problem: "malformed gate record", dockerExit: 0, tier: "fast", expectedExit: 1, stub: true },
  { problem: "wrong-head gate record", dockerExit: 23, tier: "fast", expectedExit: 23, stub: true },
  { problem: "stale verification record", dockerExit: 0, tier: "full", expectedExit: 1, stub: false },
  { problem: "incomplete verification record", dockerExit: 0, tier: "full", expectedExit: 1, stub: false },
])("posts failure after $problem fails with Compose exit $dockerExit", ({ problem, dockerExit, tier, expectedExit, stub }) => {
  setup({ dockerExit, dirty: false, verificationJson: JSON.stringify({ sourceRevision: problem === "stale verification record" ? BASE : HEAD }) });
  copyFileSync("scripts/gate-status.sh", path.join(root, "scripts/gate-status.sh"));
  const ghCalls = path.join(bin, "gh-calls");
  writeFileSync(ghCalls, "");
  writeFileSync(path.join(bin, "gh"), '#!/bin/bash\nprintf "%s\\n" "$*" >> "$(dirname "$0")/gh-calls"\n', { mode: 0o700 });
  const evidence = path.join(root, "collection-evidence");
  const recordHead = problem === "wrong-head gate record" ? BASE : HEAD;
  const gateRun = { head: recordHead, base: BASE, sourceRevision: recordHead, sourceDirty: "false", tier, result: dockerExit ? "FAIL" : "PASS" };
  const result = run(["--base", "base"], {
    GATE_EVIDENCE: evidence,
    FAKE_GATE_RUN: problem === "malformed gate record" ? "{\"tier\": \"fast\"" : JSON.stringify(gateRun),
    OMIT_GATE_EXPORT: problem === "gate record export" ? "1" : "",
  });

  expect({
    exit: result.status,
    recorded: readFileSync(path.join(evidence, "gate-exit"), "utf8"),
    posts: readFileSync(ghCalls, "utf8").split("\n").filter(line => line.includes("--method POST")),
  }, result.stderr).toEqual({
    exit: expectedExit,
    recorded: `${expectedExit}\n`,
    posts: [expect.stringContaining(`/statuses/${HEAD} -f state=failure -f context=scopesigma/gate`)],
  });
  expect(JSON.parse(readFileSync(path.join(evidence, "gate-run.json"), "utf8"))).toMatchObject({
    head: HEAD, base: BASE, sourceRevision: HEAD, sourceDirty: "false",
    tier: stub ? "full" : tier,
    ...(stub ? { schema: "scopesigma-gate-run/1" } : {}),
    result: "FAIL", error: expect.stringContaining("Gate evidence collection failed"),
  });
  expect(existsSync(path.join(evidence, "verification-run.json"))).toBe(problem === "incomplete verification record");
});

it("records the dirty source when evidence collection has to write a stub", () => {
  setup({ dirty: true });
  const evidence = path.join(root, "dirty-evidence");
  const result = run(["--base", "base"], { GATE_EVIDENCE: evidence, OMIT_GATE_EXPORT: "1" });
  expect(result.status).toBe(1);
  expect(JSON.parse(readFileSync(path.join(evidence, "gate-run.json"), "utf8"))).toMatchObject({
    head: HEAD, base: BASE, sourceRevision: HEAD, sourceDirty: "true", result: "FAIL",
  });
});

it("finalizes failure after staging setup throws", () => {
  setup({ dirty: false });
  writeFileSync(path.join(root, ".tmp"), "blocks the staging directory");
  const evidence = path.join(root, "failed-staging");
  const posts = path.join(bin, "status-call");
  stubStatusPost(`cat "$2/gate-exit" > "${posts}"`);

  const result = run(["--base", "base"], { GATE_EVIDENCE: evidence });

  expect(result.status, result.stderr).toBe(1);
  expect(readFileSync(posts, "utf8")).toBe("1\n");
  expect(JSON.parse(readFileSync(path.join(evidence, "gate-run.json"), "utf8"))).toMatchObject({
    head: HEAD, result: "FAIL", error: expect.stringContaining("Gate evidence collection failed"),
  });
});

it("keeps the unsharded gate exit when TERM arrives during status posting", () => {
  setup({ dockerExit: 23 });
  const evidence = path.join(root, "commit-evidence");
  const posts = path.join(bin, "status-call");
  stubStatusPost(`printf '%s\\n' "$GATE_EXIT_CODE" >> "${posts}"
kill -TERM "$PPID"
`);

  const result = run(["--base", "base"], { GATE_EVIDENCE: evidence });

  expect({
    exit: result.status,
    recorded: readFileSync(path.join(evidence, "gate-exit"), "utf8"),
    posts: readFileSync(posts, "utf8"),
  }).toEqual({ exit: 23, recorded: "23\n", posts: "23\n" });
});

it.each([
  { mode: "unsharded", runnerExit: 0 },
  { mode: "unsharded", runnerExit: 23 },
  { mode: "sharded", runnerExit: 0 },
  { mode: "sharded", runnerExit: 23 },
])("finalizes $mode evidence when stdout closes mid-output with runner exit $runnerExit", async ({ mode, runnerExit }) => {
  const sharded = mode === "sharded";
  setup({ dockerExit: sharded ? 0 : runnerExit, dirty: false });
  copyFileSync("scripts/gate-status.sh", path.join(root, "scripts/gate-status.sh"));
  writeFileSync(path.join(bin, "gh"), '#!/bin/bash\nprintf "%s\\n" "$*" >> "$(dirname "$0")/gh-calls"\n', { mode: 0o700 });
  const gateRun = { head: HEAD, sourceRevision: HEAD, sourceDirty: "false", tier: sharded ? "full" : "fast", result: runnerExit ? "FAIL" : "PASS" };
  if (sharded) {
      writeFileSync(path.join(root, "scripts/dev/gate-shards.py"), `import os, sys, time
from pathlib import Path

evidence = Path(sys.argv[sys.argv.index("--evidence") + 1])
(evidence / "gate-run.json").write_text('${JSON.stringify(gateRun)}')
print("shard output", flush=True)
while not Path(os.environ["SHARD_STDOUT_MARKER"]).exists():
    time.sleep(0.01)
print("shard output after stdout closed", flush=True)
sys.exit(${runnerExit})
`);
  }
  const marker = path.join(bin, "stdout-closed");
  const args = ["scripts/gate.sh", "--base", "base", ...(sharded ? ["--shards"] : [])];
  const child = spawn("bash", args, {
    cwd: root, stdio: ["ignore", "pipe", "pipe"],
    env: { ...cleanEnvironment(), PATH: `${bin}:${process.env.PATH}`, FAKE_TIER: sharded ? "FULL" : "FAST",
      FAKE_GATE_RUN: JSON.stringify(gateRun), CLOSE_STDOUT_MARKER: sharded ? "" : marker,
      SHARD_STDOUT_MARKER: marker },
  });
  let stdout = "", stderr = "";
  child.stdout.on("data", chunk => {
    stdout += chunk;
    if (stdout.includes(sharded ? "shard output" : "gate output")) {
      child.stdout.destroy();
      writeFileSync(marker, "");
    }
  });
  child.stderr.on("data", chunk => { stderr += chunk; });
  const timeout = setTimeout(() => child.kill("SIGTERM"), 20000);
  try {
    const exit = await new Promise<number | null>(resolve => child.once("close", resolve));
    const records = path.join(root, "reports/private/gate");
    const evidence = path.join(records, readdirSync(records)[0]!);
    expect(existsSync(marker)).toBe(true);
    const recorded = readFileSync(path.join(evidence, "gate-exit"), "utf8").trim();
    expect(recorded, stderr).toMatch(/^[1-9]\d*$/);
    expect(exit).toBe(runnerExit || Number(recorded));
    if (runnerExit) expect(Number(recorded)).toBe(runnerExit);
    expect(readFileSync(path.join(evidence, "gate.log"), "utf8")).toContain("output after stdout closed");
    const record = JSON.parse(readFileSync(path.join(evidence, "gate-run.json"), "utf8"));
    expect(record.result).toBe("FAIL");
    if (runnerExit === 0) {
      expect(record.error).toContain("gate output write failure (gate.log or stdout)");
      expect(record.error).not.toContain("gate.log write failure");
    }
    expect(JSON.parse(readFileSync(path.join(evidence, "gate-status.json"), "utf8")).outcome).toBe("posted");
    expect(readFileSync(path.join(bin, "gh-calls"), "utf8")).toMatch(/--method POST .* -f state=failure /);
  } finally {
    clearTimeout(timeout);
  }
}, 25000);

it.each([
  ["no base", [], /Usage/],
  ["an unknown option", ["--base", "base", "--fast"], /Usage/],
  ["an unknown base", ["--base", "nope"], /not a commit/],
  ["a bad milestone", ["--base", "base", "--milestone", "m9"], /milestone/],
])("refuses %s", (_name, args, message) => {
  setup();
  const result = run(args as string[]);
  expect(result.status).not.toBe(0);
  expect(result.stderr).toMatch(message);
  expect(existsSync(path.join(bin, "calls"))).toBe(false);
});

it("refuses a base that is not an ancestor of HEAD", () => {
  setup({ ancestor: false });
  const result = run(["--base", "base"]);
  expect(result.status).not.toBe(0);
  expect(result.stderr).toMatch(/ancestor/);
  expect(existsSync(path.join(bin, "calls"))).toBe(false);
});

it("refuses a checkout without the isolated-environment .env", () => {
  setup({ marker: false });
  const result = run(["--base", "base"]);
  expect(result.status).not.toBe(0);
  expect(result.stderr).toMatch(/isolated/);
  expect(existsSync(path.join(bin, "calls"))).toBe(false);
});

it("refuses every inherited Compose or Docker override before any Docker call", () => {
  setup();
  for (const name of INHERITED) {
    const result = run(["--base", "base"], { [name]: name === "COMPOSE_PROJECT_NAME" ? LIVE_PROJECT : "x" });
    expect(result.status, name).not.toBe(0);
    expect(result.stderr, name).toContain(name);
    expect(existsSync(path.join(bin, "calls")), name).toBe(false);
  }
});

it("refuses when the isolated-environment check fails", () => {
  setup({ checkExit: 1 });
  const result = run(["--base", "base"]);
  expect(result.status).not.toBe(0);
  expect(existsSync(path.join(bin, "calls"))).toBe(false);
});

it.each([LIVE_PROJECT, "scopesigma-dev-other-worktree"])("refuses when the effective Compose project is %s, before any container starts", project => {
  setup({ effectiveProject: project });
  const result = run(["--base", "base"]);
  expect(result.status).not.toBe(0);
  expect(result.stderr).toMatch(/effective Compose project/);
  expect(calls()).not.toMatch(/ARGS .* run /);
});


it.each([
  ["older revision", JSON.stringify({ sourceRevision: BASE })],
  ["missing source revision", "{}"],
  ["non-object JSON", "[]"],
  ["malformed JSON", "not JSON"],
  ["missing record", null],
])("omits a full verification record with %s without hiding the gate failure", (_name, verificationJson) => {
  setup({ dockerExit: 3, verificationJson });
  const result = run(["--base", "base", "--full"]);
  expect(result.status).toBe(3);
  const evidence = result.stdout.match(/Evidence: (\S+)/)![1]!;
  expect(existsSync(path.join(root, evidence, "gate-run.json"))).toBe(true);
  expect(existsSync(path.join(root, evidence, "verification-run.json"))).toBe(false);
  expect(calls()).not.toMatch(/ARGS cp .*\/lanes /);
  expect(calls()).toMatch(/ARGS rm -f /);
});

it("keeps a matching verification record even for a failed full gate", () => {
  setup({ dockerExit: 3 });
  const result = run(["--base", "base", "--full"]);
  expect(result.status).toBe(3);
  const evidence = result.stdout.match(/Evidence: (\S+)/)![1]!;
  expect(JSON.parse(readFileSync(path.join(root, evidence, "verification-run.json"), "utf8"))).toEqual({ sourceRevision: HEAD });
  expect(calls()).not.toMatch(/ARGS cp /);
  expect(readFileSync(path.join(root, evidence, "lanes/unit.log"), "utf8")).toBe("unit output\n");
});

it.each(["gate-run.json", ".hidden"])("refuses to reuse evidence containing %s before running the gate container", file => {
  setup();
  const evidence = path.join(root, "existing-evidence");
  mkdirSync(evidence);
  writeFileSync(path.join(evidence, file), "prior run\n");
  const result = run(["--base", "base"], { GATE_EVIDENCE: evidence });
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("requires an empty evidence directory");
  expect(existsSync(path.join(bin, "calls"))).toBe(false);
  expect(readFileSync(path.join(evidence, file), "utf8")).toBe("prior run\n");
});

it.each([
  ["TERM while running", "SIGTERM", "running", 143, false, false],
  ["INT while running", "SIGINT", "running", 130, false, false],
  ["TERM while starting", "SIGTERM", "starting", 143, false, false],
  ["TERM then INT while starting", "SIGTERM", "starting", 143, true, false],
  ["TERM before create-then-exit", "SIGTERM", "create-then-exit", 143, false, false],
  ["terminal Ctrl-C while running", "SIGINT", "running", 130, false, true],
] as const)("handles %s in the unsharded gate", async (_name, signal, state, expectedExit, sendInt, terminal) => {
  setup();
  const evidence = path.join(root, "interrupted-evidence");
  const log = path.join(evidence, "gate.log");
  const args = ["scripts/gate.sh", "--base", "base", "--full"];
  const ttyPid = path.join(bin, "tty-pid");
  const child = spawn(terminal ? "script" : "bash", terminal
    ? ["-qefc", 'echo $$ > "$TTY_PID"; exec bash scripts/gate.sh --base base --full', "/dev/null"]
    : args, {
    cwd: root, detached: true, stdio: "pipe",
    env: { ...cleanEnvironment(), PATH: `${bin}:${process.env.PATH}`, GATE_EVIDENCE: evidence, HOLD_GATE_OPEN: state, TTY_PID: ttyPid },
  });
  child.stdout.resume();
  child.stderr.resume();
  const exited = new Promise<number | null>(resolve => child.once("close", resolve));
  let deadlineTimer: ReturnType<typeof setTimeout> | undefined;
  let gatePid = child.pid;
  try {
    if (terminal) {
      await expect.poll(() => existsSync(ttyPid) && readFileSync(ttyPid, "utf8").trim(), { timeout: 5000 }).toMatch(/^\d+$/);
      gatePid = Number(readFileSync(ttyPid, "utf8"));
    }
    const container = `scopesigma-dev-task-fixture-gate-${gatePid}`;
    const ready = state === "running"
      ? () => existsSync(log) && readFileSync(log, "utf8").includes("gate output")
      : () => existsSync(path.join(bin, `${container}.starting`));
    await expect.poll(ready, { timeout: 5000, interval: 10 }).toBe(true);
    expect(existsSync(path.join(bin, container))).toBe(state === "running");
    if (terminal) child.stdin.write("\x03");
    else expect(child.kill(signal)).toBe(true);
    const removal = `ARGS rm -f ${container}\n`;
    if (state === "starting") {
      await expect.poll(() => calls().includes(removal), { timeout: 5000, interval: 10 }).toBe(true);
      expect(child.exitCode).toBeNull();
      expect(child.signalCode).toBeNull();
      if (sendInt) expect(child.kill("SIGINT")).toBe(true);
      writeFileSync(path.join(bin, `${container}.release`), "");
    }
    const code = await Promise.race([exited, new Promise<never>((_, reject) => deadlineTimer = setTimeout(() => reject(new Error("unsharded gate did not stop")), 5000))]);
    expect(code).toBe(expectedExit);
    expect(calls()).toContain(removal);
    if (sendInt || terminal || state === "create-then-exit") expect(existsSync(path.join(bin, `${container}.done`))).toBe(true);
    expect(existsSync(path.join(bin, container))).toBe(false);
    expect(existsSync(path.join(bin, `${container}.starting`))).toBe(false);
    expect(readFileSync(log, "utf8")).toContain("gate output");
    expect(calls()).not.toMatch(/ARGS cp /);
    expect(readFileSync(path.join(evidence, "gate-exit"), "utf8")).toBe("pending\n");
  } finally {
    if (deadlineTimer) clearTimeout(deadlineTimer);
    const pidFile = path.join(bin, `scopesigma-dev-task-fixture-gate-${gatePid}.pid`);
    if (child.exitCode === null && existsSync(pidFile)) {
      const pid = Number(readFileSync(pidFile, "utf8"));
      if (pid > 0) { try { process.kill(pid, "SIGKILL"); } catch { /* Already reaped. */ } }
    }
    for (const pid of new Set([gatePid, child.pid])) {
      if (pid) { try { process.kill(-pid, "SIGKILL"); } catch { /* Already reaped. */ } }
    }
    await exited;
  }
}, 15000);

it.each([
  ["unsharded", "exit", 23, "23", "23"],
  ["sharded", "exit", 23, "23", "23"],
  ["unsharded", "SIGINT", 130, "pending", ""],
  ["sharded", "SIGINT", 1, "1", "1"],
  ["unsharded", "SIGTERM", 143, "pending", ""],
  ["sharded", "SIGTERM", 1, "1", "1"],
] as const)("finalizes %s %s with full, unread stdout", (mode, action, code, receipt, posted) => {
  const sharded = mode === "sharded";
  setup({ dirty: false, dockerExit: sharded ? 0 : 23 });
  const budget = path.join(root, "config/gate/cleanup-budget.py");
  writeFileSync(budget, readFileSync(budget, "utf8").replace("shard_logger_drain = 5", "shard_logger_drain = 1"));
  const posts = path.join(bin, "status-call");
  stubStatusPost(`printf '%s %s\\n' "$GATE_EXIT_CODE" "$(cat "$2/gate-exit")" >> "${posts}"`);
  writeFileSync(path.join(root, "scripts/dev/gate-shards.py"), `import os, signal, sys, time
from pathlib import Path

evidence = Path(sys.argv[sys.argv.index("--evidence") + 1])
(evidence / "gate-run.json").write_text('{"result":"FAIL"}')
signal.signal(signal.SIGTERM, lambda *_: sys.exit(1))
Path("supervisor-pid").write_text(str(os.getpid()))
while not Path("producer-start").exists():
    time.sleep(0.01)
sys.stdout.buffer.write(b"x" * 16384)
sys.stdout.flush()
Path("producer-done").touch()
if os.environ["GATE_FIXTURE_ACTION"] != "exit":
    while True:
        time.sleep(0.1)
sys.exit(23)
`);

  const result = spawnSync("python3", ["-B", "-c", String.raw`
import array, fcntl, os, signal, subprocess, sys, termios, time
from pathlib import Path

bin_dir, mode, action, code, receipt, posted = sys.argv[1:]
sharded = mode == "sharded"
read_fd, write_fd = os.pipe()
capacity = fcntl.fcntl(read_fd, fcntl.F_SETPIPE_SZ, 4096)
if not sharded:
    os.write(write_fd, b"x" * capacity)
gate = subprocess.Popen(
    ["bash", "scripts/gate.sh", "--base", "base", *(["--shards"] if sharded else [])],
    start_new_session=True, stdout=write_fd,
)
container = Path(bin_dir) / f"scopesigma-dev-task-fixture-gate-{gate.pid}"
producer_pid = Path("supervisor-pid") if sharded else container.with_suffix(".pid")
try:
    available = array.array("i", [0])
    deadline = time.monotonic() + 5
    while not producer_pid.exists():
        assert gate.poll() is None and time.monotonic() < deadline, "producer did not start"
        time.sleep(0.01)
    if sharded:
        fcntl.ioctl(read_fd, termios.FIONREAD, available)
        os.write(write_fd, b"x" * (capacity - available[0]))
        Path("producer-start").touch()
    evidence = next(Path("reports/private/gate").iterdir())
    while not (evidence / "gate.log").exists() and time.monotonic() < deadline:
        time.sleep(0.01)
    assert (evidence / "gate.log").exists(), "producer did not write to gate.log"
    if action != "exit":
        gate.send_signal(getattr(signal, action))
    elif sharded:
        while not Path("producer-done").exists() and time.monotonic() < deadline:
            time.sleep(0.01)
        assert Path("producer-done").exists(), "supervisor did not reach exit"
    status_file = Path(bin_dir) / "status-call"
    try:
        actual = gate.wait(timeout=8)
    except subprocess.TimeoutExpired:
        raise AssertionError(f"wrapper hung: gate-exit={(evidence / 'gate-exit').read_text().strip()}, posted={status_file.exists()}") from None
    assert actual == int(code), actual
    assert (evidence / "gate-exit").read_text() == receipt + "\n"
    assert (status_file.read_text() if status_file.exists() else "") == (f"{posted} {posted}\n" if posted else "")
    if not sharded:
        assert f"ARGS rm -f {container.name}\n" in (container.parent / "calls").read_text()
        assert not container.exists()
    if action == "exit":
        assert (evidence / "gate.log").stat().st_size >= (16384 if sharded else 4194304)
    fcntl.ioctl(read_fd, termios.FIONREAD, available)
    assert available[0] == capacity, "the reader must leave stdout full"
finally:
    if gate.poll() is None:
        if producer_pid.exists():
            try:
                os.killpg(int(producer_pid.read_text()), signal.SIGKILL)
            except ProcessLookupError:
                pass
        gate.kill()
        gate.wait()
    os.close(read_fd)
    os.close(write_fd)
`, bin, mode, action, String(code), receipt, posted], {
    cwd: root, encoding: "utf8", timeout: 15000,
    env: {
      ...cleanEnvironment(), PATH: `${bin}:${process.env.PATH}`, GATE_CLEANUP_TIMEOUT: "1",
      GATE_FIXTURE_ACTION: action, FAKE_TIER: sharded ? "FULL" : "FAST",
      GATE_FIXTURE_FLOOD: !sharded && action === "exit" ? "1" : "",
      HOLD_GATE_OPEN: !sharded && action !== "exit" ? "flooding" : "",
    },
  });
  expect(result.status, result.stderr).toBe(0);
}, 18000);

it("lets the status writer finish when its diagnostics fill unread stderr", async () => {
  setup({ dockerExit: 23, dirty: false });
  const evidence = path.join(root, "status-output");
  const posted = path.join(bin, "status-finished");
  stubStatusPost(`head -c 4194304 /dev/zero >&2\ncat "$2/gate-exit" > "${posted}"`);
  const child = spawn("bash", ["scripts/gate.sh", "--base", "base"], {
    cwd: root, stdio: ["ignore", "ignore", "pipe"],
    env: { ...cleanEnvironment(), PATH: `${bin}:${process.env.PATH}`, GATE_EVIDENCE: evidence },
  });
  const exited = new Promise<number | null>(resolve => child.once("exit", resolve));
  const timeout = setTimeout(() => child.kill("SIGKILL"), 7000);
  try {
    expect(await exited).toBe(23);
    expect(readFileSync(posted, "utf8")).toBe("23\n");
    expect(readFileSync(path.join(evidence, "gate-exit"), "utf8")).toBe("23\n");
  } finally {
    clearTimeout(timeout);
    child.stderr.destroy();
  }
}, 10000);

function processAlive(pid: number) {
  // The quality container's PID 1 may leave a dead process as a zombie.
  try { return !/^\d+ \(.+\) Z /.test(readFileSync(`/proc/${pid}/stat`, "utf8")); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return false; throw error; }
}

it("finalizes an overall deadline as a gate failure and removes the hung container", async () => {
  setup();
  const evidence = path.join(root, "deadline-evidence");
  const preload = path.join(root, "deadline-fixture.mjs");
  writeFileSync(preload, `
    import { readdirSync } from "node:fs";
    const schedule = globalThis.setTimeout;
    globalThis.setTimeout = (callback, delay, ...args) => {
      if (delay !== 60 * 60 * 1000) return schedule(callback, delay, ...args);
      const timer = setInterval(() => {
        if (!readdirSync(${JSON.stringify(bin)}).some(file => file.endsWith(".pid"))) return;
        clearInterval(timer);
        callback(...args);
      }, 10);
      return timer;
    };
  `);
  const child = spawn("bash", ["scripts/gate.sh", "--base", "base", "--full"], {
    cwd: root, stdio: "ignore",
    env: { ...cleanEnvironment(), PATH: `${bin}:${process.env.PATH}`, GATE_EVIDENCE: evidence,
      HOLD_GATE_OPEN: "running", GATE_CLEANUP_TIMEOUT: "1", NODE_OPTIONS: `--import=${preload}` },
  });
  const closed = new Promise<number | null>(resolve => child.once("close", resolve));
  try {
    await expect.poll(() => child.exitCode, { timeout: 5_000 }).toBe(124);
    const container = `scopesigma-dev-task-fixture-gate-${child.pid}`;
    expect(processAlive(Number(readFileSync(path.join(bin, `${container}.pid`), "utf8")))).toBe(false);
    expect(readFileSync(path.join(evidence, "gate-exit"), "utf8")).toBe("124\n");
    expect(JSON.parse(readFileSync(path.join(evidence, "gate-run.json"), "utf8")))
      .toMatchObject({ result: "FAIL", error: expect.stringContaining("overall gate timeout") });
    const timings = JSON.parse(readFileSync(path.join(evidence, "gate-timings.json"), "utf8"));
    expect(timings).toMatchObject({
      timedOut: true,
      steps: expect.arrayContaining([expect.objectContaining({ step: "verification", durationMs: expect.any(Number) })]),
    });
    expect(timings.gateTimeoutMs - timings.fullGateBaselineMs).toBeGreaterThanOrEqual(10 * 60_000);
  } finally {
    if (child.exitCode === null) child.kill("SIGTERM");
    await closed;
  }
}, 10_000);

it("bounds stalled Git inventory before classifying a possible change run", () => {
  setup();
  const ready = path.join(root, "git-inventory-started");
  const preload = path.join(root, "inventory-deadline-fixture.mjs");
  writeFileSync(preload, `
    import { existsSync } from "node:fs";
    Object.defineProperty(performance, "now", { value: () => 0 });
    const schedule = globalThis.setTimeout;
    globalThis.setTimeout = (callback, delay, ...args) => {
      if (delay !== 10 * 60 * 1000) return schedule(callback, delay, ...args);
      const timer = setInterval(() => {
        if (!existsSync(${JSON.stringify(ready)})) return;
        clearInterval(timer);
        callback(...args);
      }, 10);
      return timer;
    };
  `);
  const result = run(["--base", "base", "--plan"], {
    NODE_OPTIONS: `--import=${preload}`, STALL_GIT_INVENTORY: ready,
  }, 3_000);
  expect(result.status, result.stderr).toBe(124);
  expect(result.stderr).toContain("10-minute overall gate timeout");
  expect(existsSync(path.join(bin, "calls"))).toBe(false);
});

it("arms the change deadline before quality setup begins", () => {
  setup();
  const ready = path.join(root, "cache-started");
  writeFileSync(path.join(root, "scripts/quality-cache.sh"),
    `#!/bin/bash\ntouch "${ready}"\nexec sleep infinity\n`, { mode: 0o700 });
  const preload = path.join(root, "change-deadline-fixture.mjs");
  writeFileSync(preload, `
    import { existsSync } from "node:fs";
    Object.defineProperty(performance, "now", { value: () => 0 });
    const schedule = globalThis.setTimeout;
    globalThis.setTimeout = (callback, delay, ...args) => {
      if (delay !== 10 * 60 * 1000) return schedule(callback, delay, ...args);
      const timer = setInterval(() => {
        if (!existsSync(${JSON.stringify(ready)})) return;
        clearInterval(timer);
        callback(...args);
      }, 10);
      return timer;
    };
  `);
  const result = run(["--base", "base"], { NODE_OPTIONS: `--import=${preload}` }, 5_000);
  expect(result.status, result.stderr).toBe(124);
  expect(result.stderr).toContain("10-minute overall gate timeout");
});

it("records a sharded setup hang as an overall gate timeout", () => {
  setup({ dirty: false });
  const ready = path.join(root, "cache-started");
  writeFileSync(path.join(root, "scripts/quality-cache.sh"),
    `#!/bin/bash\ntouch "${ready}"\nexec sleep infinity\n`, { mode: 0o700 });
  const preload = path.join(root, "deadline-fixture.mjs");
  writeFileSync(preload, `
    import { existsSync } from "node:fs";
    const schedule = globalThis.setTimeout;
    globalThis.setTimeout = (callback, delay, ...args) => {
      if (delay !== 60 * 60 * 1000) return schedule(callback, delay, ...args);
      const timer = setInterval(() => {
        if (!existsSync(${JSON.stringify(ready)})) return;
        clearInterval(timer);
        callback(...args);
      }, 10);
      return timer;
    };
  `);
  const result = run(["--base", "base", "--full", "--shards"], { NODE_OPTIONS: `--import=${preload}` }, 5_000);
  expect(result.status, result.stderr).toBe(124);
  const evidence = result.stdout.match(/Evidence: (\S+)/)?.[1];
  expect(evidence).toBeDefined();
  expect(readFileSync(path.join(root, evidence!, "gate-exit"), "utf8")).toBe("124\n");
  expect(JSON.parse(readFileSync(path.join(root, evidence!, "gate-run.json"), "utf8")))
    .toMatchObject({ head: HEAD, result: "FAIL", error: expect.stringContaining("overall gate timeout") });
  expect(JSON.parse(readFileSync(path.join(root, evidence!, "gate-timings.json"), "utf8"))).toMatchObject({
    timedOut: true,
    steps: expect.arrayContaining([expect.objectContaining({ step: "dependency cache" })]),
  });
});

it("excludes the remote shard queue from the overall deadline and resumes it after the lock", () => {
  setup({ dirty: false });
  const fixture = path.join(root, "queue-clock");
  const preload = path.join(root, "queue-clock.mjs");
  writeFileSync(fixture, "0");
  writeFileSync(preload, `
    import { appendFileSync, readFileSync } from "node:fs";
    const clock = ${JSON.stringify(fixture)};
    const now = () => Number(readFileSync(clock, "utf8"));
    Object.defineProperty(performance, "now", { value: now });
    const schedule = globalThis.setTimeout;
    globalThis.setTimeout = (callback, delay, ...args) => {
      if (delay < 30 * 60 * 1000) return schedule(callback, delay, ...args);
      appendFileSync(clock + ".armed", delay + "\\n");
      const until = now() + delay;
      const timer = setInterval(() => {
        if (now() < until) return;
        clearInterval(timer);
        callback(...args);
      }, 5);
      return timer;
    };
  `);
  writeFileSync(path.join(root, "scripts/dev/gate-shards.py"), `
import argparse, os, time
from pathlib import Path

parser = argparse.ArgumentParser()
parser.add_argument('--evidence')
args, _ = parser.parse_known_args()
clock = Path(${JSON.stringify(fixture)})
timers = clock.with_suffix('.armed')

def notify(message):
    try:
        os.write(3, message)
    except OSError:
        pass  # The old wrapper lacks the queue channel.

def armed(count):
    limit = time.monotonic() + 2
    while time.monotonic() < limit:
        values = timers.read_text().splitlines()
        if len(values) >= count:
            return list(map(int, values))
        time.sleep(0.005)
    raise AssertionError("gate deadline was not rearmed")

def advance(ms):
    pending = clock.with_suffix('.pending')
    pending.write_text(str(ms))
    pending.replace(clock)

advance(5 * 60_000)  # Setup uses five minutes of the deadline.
notify(b'Q')
try:
    armed(2)
finally:
    advance(75 * 60_000)  # Queue for 70 minutes on the virtual clock.
notify(b'R')
assert armed(3)[-1] == 55 * 60_000
Path(args.evidence, 'gate-run.json').write_text('{"result":"PASS"}')
`);
  const result = run(["--base", "base", "--full", "--shards"], {
    FAKE_TIER: "FULL", NODE_OPTIONS: `--import=${preload}`,
  }, 5_000);
  expect(result.status, result.stderr).toBe(0);
  const evidence = result.stdout.match(/Evidence: (\S+)/)?.[1];
  expect(evidence).toBeDefined();
  expect(JSON.parse(readFileSync(path.join(root, evidence!, "gate-timings.json"), "utf8")))
    .toMatchObject({ remoteQueueMs: 70 * 60_000, timedOut: false });
});

it("bounds a stalled container removal and releases the gate lock", async () => {
  setup({ dockerExit: 23 });
  const evidence = path.join(root, "timeout-evidence"), lock = path.join(bin, "gate.lock");
  const child = spawn("flock", ["--no-fork", lock, "bash", "scripts/gate.sh", "--base", "base"], {
    cwd: root, stdio: "ignore",
    env: { ...cleanEnvironment(), PATH: `${bin}:${process.env.PATH}`, GATE_EVIDENCE: evidence,
      STALL_REMOVAL: "1", GATE_CLEANUP_TIMEOUT: "1" },
  });
  try {
    const code = await new Promise<number | null>(resolve => child.once("close", resolve));
    expect(code).toBe(23);
    expect(spawnSync("flock", ["-n", lock, "true"]).status).toBe(0);
    expect(processAlive(Number(readFileSync(path.join(bin, "remove-pid"), "utf8")))).toBe(false);
    expect(readFileSync(path.join(evidence, "gate-exit"), "utf8")).toBe("23\n");
  } finally {
    if (child.exitCode === null) child.kill("SIGKILL");
  }
}, 6000);

it.each(["stalled", "term-retry"] as const)("releases the gate lock after TERM with %s Compose", async state => {
  setup();
  const evidence = path.join(root, "stalled-evidence"), lock = path.join(bin, "gate.lock");
  const child = spawn("flock", ["--no-fork", lock, "bash", "scripts/gate.sh", "--base", "base"], {
    cwd: root, detached: true, stdio: "ignore",
    env: {
      ...cleanEnvironment(), PATH: `${bin}:${process.env.PATH}`, GATE_EVIDENCE: evidence,
      HOLD_GATE_OPEN: state, GATE_CLEANUP_TIMEOUT: "1",
    },
  });
  const closed = new Promise<void>(resolve => child.once("close", () => resolve()));
  const pidFile = path.join(bin, `scopesigma-dev-task-fixture-gate-${child.pid}.pid`);
  const lockStatus = () => spawnSync("flock", ["-n", lock, "true"]).status;
  let composePid: number | undefined;
  try {
    await expect.poll(() => existsSync(pidFile) && readFileSync(pidFile, "utf8").trim(), { timeout: 5000 }).toMatch(/^\d+$/);
    composePid = Number(readFileSync(pidFile, "utf8"));
    expect(lockStatus()).toBe(1);
    expect(child.kill("SIGTERM")).toBe(true);
    // The wrapper can exit before the kernel closes a surviving descendant's inherited lock descriptor.
    // Allow the stalled path its full TERM, reap and final removal budget before checking the lock.
    await expect.poll(() => ({
      exitCode: child.exitCode,
      lockStatus: lockStatus(),
      composeAlive: processAlive(composePid!),
    }), { timeout: state === "stalled" ? 10000 : 5000 }).toEqual({
      exitCode: 143, lockStatus: 0, composeAlive: false,
    });
    if (state === "stalled") {
      expect(calls().match(/ARGS rm -f /g)!.length).toBeGreaterThanOrEqual(2);
    } else {
      expect(existsSync(pidFile.replace(/\.pid$/, ".done"))).toBe(true);
    }
    expect(readFileSync(path.join(evidence, "gate-exit"), "utf8")).toBe("pending\n");
  } finally {
    if (composePid) { try { process.kill(composePid, "SIGKILL"); } catch { /* Already reaped. */ } }
    if (child.exitCode === null && child.pid) {
      try { process.kill(-child.pid, "SIGKILL"); } catch { /* Already reaped. */ }
    }
    await closed;
  }
}, 18000);

// The standalone repeat command can run alongside the full gate's lanes.
const stalledWorkerRepeats = Number(process.env.GATE_TEST_STALLED_WORKER_REPEATS ?? "1");
it.each(Array.from({ length: stalledWorkerRepeats }, (_, index) => index + 1))(
  "lets a stalled local shard worker finish cleanup before the supervisor reaps it (run %i)", async () => {
  setup({ dirty: false });
  const evidence = path.join(root, "worker-evidence"), lock = path.join(bin, "gate.lock");
  const workerPidFile = path.join(bin, "worker-pid");
  // Exercise the actual supervisor cleanup with a session-owning worker and stubbed SSH.
  const child = spawn("python3", ["-B", "-c", `
import json, runpy, subprocess, sys
from pathlib import Path

transport = runpy.run_path(sys.argv[1])
worker = subprocess.Popen(
    ["flock", "--no-fork", sys.argv[2], "bash", "scripts/gate.sh", "--base", "base"],
    start_new_session=True, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
)
Path(sys.argv[3]).write_text(str(worker.pid))
input()
peer = subprocess.Popen(["true"])
errors = transport["cleanup_workers"](worker, peer, lambda: subprocess.CompletedProcess([], 0), transport["cleanup_budget"]())
print(json.dumps({"workerExit": worker.returncode, "errors": errors}))
`, path.resolve("scripts/dev/gate-shards.py"), lock, workerPidFile], {
    cwd: root, stdio: "pipe",
    env: {
      ...cleanEnvironment(), PATH: `${bin}:${process.env.PATH}`, GATE_EVIDENCE: evidence,
      GATE_SHARD_WORKER: "1", GATE_LANES: "unit", SOURCE_TREE: "tree",
      HOLD_GATE_OPEN: "stalled", GATE_CLEANUP_TIMEOUT: "3",
    },
  });
  let stdout = "", stderr = "";
  child.stdout.on("data", chunk => { stdout += chunk; });
  child.stderr.on("data", chunk => { stderr += chunk; });
  const exited = new Promise<number | null>(resolve => child.once("close", resolve));
  const lockStatus = () => spawnSync("flock", ["-n", lock, "true"]).status;
  let workerPid: number | undefined, runnerPid: number | undefined, composePid: number | undefined;
  let deadlineTimer: ReturnType<typeof setTimeout> | undefined;
  try {
    await expect.poll(() => existsSync(workerPidFile) && readFileSync(workerPidFile, "utf8"), { timeout: 5000 }).toMatch(/^\d+$/);
    workerPid = Number(readFileSync(workerPidFile, "utf8"));
    const container = path.join(bin, `scopesigma-dev-task-fixture-gate-${workerPid}`);
    await expect.poll(() => existsSync(`${container}.pid`) && readFileSync(`${container}.pid`, "utf8").trim(), { timeout: 5000 }).toMatch(/^\d+$/);
    composePid = Number(readFileSync(`${container}.pid`, "utf8"));
    runnerPid = Number(readFileSync(`${container}.runner`, "utf8"));
    expect(lockStatus()).toBe(1);
    child.stdin.end("\n");
    const status = await Promise.race([exited, new Promise<never>((_, reject) => {
      deadlineTimer = setTimeout(() => reject(new Error("shard supervisor did not finish cancellation")), 27000);
    })]);
    expect(status, stderr).toBe(0);
    expect({ ...JSON.parse(stdout), composeAlive: processAlive(composePid), lockStatus: lockStatus() }, stderr)
      .toEqual({ workerExit: 143, errors: [], composeAlive: false, lockStatus: 0 });
  } finally {
    if (deadlineTimer) clearTimeout(deadlineTimer);
    if (composePid && processAlive(composePid) && runnerPid) {
      try { process.kill(-runnerPid, "SIGKILL"); } catch { /* Already exited. */ }
    }
    if (workerPid && processAlive(workerPid)) {
      try { process.kill(-workerPid, "SIGKILL"); } catch { /* Already exited. */ }
    }
    if (child.exitCode === null) child.kill("SIGKILL");
    await exited;
  }
}, 40000);

it.each([0, 3])("warns on a failed normal removal without changing gate exit %i", dockerExit => {
  setup({ dockerExit });
  const result = run(["--base", "base"], { GATE_CLEANUP_TIMEOUT: "7", FAKE_RM_EXIT: "1" });
  expect(result.status).toBe(dockerExit);
  expect(calls().match(/ARGS rm -f /g)).toHaveLength(1);
  expect(result.stderr).toMatch(/WARNING: .*scopesigma-dev-task-fixture-gate-\d+/);
});

it("uses the same cleanup default and validation on both entry points", () => {
  setup();
  const budget = path.join(root, "config/gate/cleanup-budget.py");
  const original = readFileSync(budget, "utf8");
  // Change the source only. A hard-coded default or validator in either
  // consumer will disagree with the fixture.
  const altered = original.replace("DEFAULT_CLEANUP_TIMEOUT = 30", "DEFAULT_CLEANUP_TIMEOUT = 17")
    .replace("[1-9][0-9]{0,8}", "17|23");
  writeFileSync(budget, altered);
  copyFileSync("scripts/dev/gate-shards.py", path.join(root, "scripts/dev/gate-shards.py"));
  copyFileSync("scripts/dev/gate-shards-transport-test.py", path.join(root, "scripts/dev/gate-shards-transport-test.py"));
  mkdirSync(path.join(root, "src/verification"), { recursive: true });
  copyFileSync("src/verification/gate-evidence.json", path.join(root, "src/verification/gate-evidence.json"));
  const supervisorEnv = { ...cleanEnvironment(), SCOPESIGMA_GATE_SHARDS_FILE: path.join(root, "missing-site") };
  expect(run(["--base", "base"]).status).toBe(0);
  const transport = spawnSync("python3", ["-I", "-B", "-c", [
    "import runpy",
    "tests = runpy.run_path('scripts/dev/gate-shards-transport-test.py')['TransportTests']()",
    "tests.assertEqual(tests.scenario(expected_cleanup_timeout='17'), 0)",
  ].join("\n")], { cwd: root, env: supervisorEnv, encoding: "utf8" });
  expect(transport.status, transport.stderr).toBe(0);
  rmSync(path.join(bin, "calls"));

  for (const [source, invalid] of [[altered, ["19"]], [original, ["0", "-1", "01", "1.5", " 2", "١", "1000000000"]]] as const) {
    writeFileSync(budget, source);
    for (const value of invalid) {
      const testEnv = { GATE_CLEANUP_TIMEOUT: value };
      const wrapper = run(["--base", "base"], testEnv);
      const supervisor = spawnSync("python3", ["-I", "scripts/dev/gate-shards.py", "--base", "base", "--evidence", "fixture"], {
        cwd: root, env: { ...supervisorEnv, ...testEnv }, encoding: "utf8",
      });
      expect([wrapper.status, supervisor.status], value).toEqual([1, 1]);
      const diagnostic = wrapper.stderr.replace(/^Error: /, "");
      expect(diagnostic).toContain("GATE_CLEANUP_TIMEOUT must be a positive whole number");
      expect(supervisor.stderr).toBe("Shard transport FAIL: " + diagnostic);
      expect(existsSync(path.join(bin, "calls"))).toBe(false);
    }
  }
});

it("does not probe the reaped runner during normal cleanup", () => {
  setup();
  const probes = path.join(bin, "kill-probes"), bashEnv = path.join(bin, "bash-env");
  writeFileSync(bashEnv, 'kill() { if [[ "$1" == -0 ]]; then echo "$*" >> "$KILL_PROBES"; fi; builtin kill "$@"; }\n');
  const result = run(["--base", "base"], { BASH_ENV: bashEnv, KILL_PROBES: probes });
  expect(result.status, result.stderr).toBe(0);
  expect(calls()).toMatch(/ARGS rm -f /);
  expect(existsSync(probes)).toBe(false);
});

// Status trouble must never become a gate-red result in the nightly caller.
it.each([0, 3])("preserves gate exit %i when status posting fails", dockerExit => {
  setup({ dockerExit });
  stubStatusPost(`printf '%s %s %s %s %s' "$*" "$SOURCE_REVISION" "$SOURCE_DIRTY" "$GATE_EXIT_CODE" "$PWD" > "${path.join(bin, "status-call")}"\ncat "$2/gate-exit" > "${path.join(bin, "exit-at-post")}"\necho 'status attempted'\nexit 1\n`);
  const r = run(["--base", "base"]);
  expect(r.status).toBe(dockerExit);
  expect(r.stdout).toMatch(/status attempted\nEvidence:/);
  const evidence = r.stdout.match(/Evidence: (\S+)/)![1]!;
  expect(readFileSync(path.join(root, evidence, "gate-exit"), "utf8")).toBe(`${dockerExit}\n`);
  expect(readFileSync(path.join(bin, "exit-at-post"), "utf8")).toBe(`${dockerExit}\n`);
  expect(readFileSync(path.join(bin, "status-call"), "utf8")).toMatch(new RegExp(`^post reports/private/gate/.* ${HEAD} true ${dockerExit} ${root}$`));
});

it.each([
  ["lookup timeout", 0, "GitHub SHA lookup timed out"],
  ["post timeout", 3, "GitHub status POST timed out"],
  ["post error", 0, "GitHub status POST failed"],
] as const)("preserves the gate result on GitHub %s", (fault, dockerExit, reason) => {
  setup({ dockerExit, dirty: false });
  copyFileSync("scripts/gate-status.sh", path.join(root, "scripts/gate-status.sh"));
  writeFileSync(path.join(bin, "gh"), `#!/bin/bash
printf '%s\\n' "$*" >> "$(dirname "$0")/gh-calls"
case "$*" in
  *"/commits/"*) [[ "$FAULT" != 'lookup timeout' ]] || sleep 2 ;;
  *"/statuses/"*)
    case "$FAULT" in
      'post timeout') sleep 2 ;;
      'post error') exit 2 ;;
    esac ;;
esac
`, { mode: 0o700 });
  const result = run(["--base", "base"], {
    FAKE_GATE_RUN: JSON.stringify({ head: HEAD, sourceRevision: HEAD, sourceDirty: "false", tier: "fast", result: dockerExit === 0 ? "PASS" : "FAIL" }),
    GATE_STATUS_GH_TIMEOUT: "0.2",
    FAULT: fault,
  });
  expect(result.status).toBe(dockerExit);
  expect(result.stderr).toContain(`WARNING: scopesigma/gate status NOT posted for ${HEAD}`);
  expect(result.stderr).toContain(reason);
  const ghCalls = readFileSync(path.join(bin, "gh-calls"), "utf8");
  expect(ghCalls).toContain(`/commits/${HEAD}`);
  expect(ghCalls.includes(`/statuses/${HEAD}`)).toBe(fault !== "lookup timeout");
  const evidence = result.stdout.match(/Evidence: (\S+)/)![1]!;
  expect(JSON.parse(readFileSync(path.join(root, evidence, "gate-status.json"), "utf8"))).toMatchObject({ outcome: "not-posted", reason });
});

it("passes the host release-candidate tag into the quality runner", () => {
  const tag = "v0.1.0-rc.1";
  setup();
  expect(run(["--base", "base", "--plan"], { FAKE_RELEASE_TAG: tag }).status).toBe(0);
  expect(calls()).toContain(`ENV GATE_RELEASE_TAG=${tag}\n`);
  expect(calls()).toContain("-e GATE_RELEASE_TAG");
});
it("uses the ordinary gate for a fast selection with --shards", () => {
  setup();
  const result = run(["--base", "base", "--shards"]);
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout).toContain("using the normal unsharded path");
  expect(calls()).toMatch(/run --name scopesigma-dev-task-fixture-gate-/);
});
it("refuses a dirty sharded full gate before remote dispatch", () => {
  setup();
  const result = run(["--base", "base", "--shards"], { FAKE_TIER: "FULL" });
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("clean committed tree");
});
it("does not post any status from a shard worker", () => {
  setup({ dirty: false });
  const status = path.join(bin, "status-call");
  writeFileSync(path.join(root, "scripts/gate-status.sh"), `#!/bin/bash\necho post >> '${status}'\n`, { mode: 0o700 });
  const evidence = path.join(root, "shards/primary");
  mkdirSync(evidence, { recursive: true }); // The runner creates this directory before dispatch.
  const result = run(["--base", "base", "--full"], {
    GATE_SHARD_WORKER: "1", GATE_SHARD_RELEASE_TAG: "v1.0.0-rc.1", GATE_LANES: "unit", SOURCE_TREE: "tree", GATE_EVIDENCE: evidence,
  });
  expect(result.status, result.stderr).toBe(0);
  expect(readFileSync(path.join(evidence, "gate-exit"), "utf8")).toBe("shard-worker\n");
  expect(existsSync(status)).toBe(false);
  expect(calls()).toContain("ENV GATE_RELEASE_TAG=v1.0.0-rc.1\n");
});
it.each([0, 1, 255])("posts once from the combined result when transport returns %i", exitCode => {
  setup({ dirty: false });
  const commands = [{ command: "pnpm verify", status: exitCode ? "FAIL" : "PASS", exitCode }];
  const python = execFileSync("which", ["python3"], { encoding: "utf8" }).trim();
  writeFileSync(path.join(bin, "python3"), `#!/bin/bash
if [[ "$1" == scripts/dev/gate-shards.py ]]; then
  shift
  while (( $# )); do if [[ "$1" == --evidence ]]; then mkdir -p "$2"; echo '${JSON.stringify({ result: exitCode === 0 ? "PASS" : "FAIL", commands })}' > "$2/gate-run.json"; fi; shift; done
  exit ${exitCode}
fi
exec '${python}' "$@"
`, { mode: 0o700 });
  const status = path.join(bin, "status-call");
  stubStatusPost(`printf '%s %s\\n' "$*" "$GATE_EXIT_CODE" >> '${status}'\ncat "$2/gate-exit" > "${path.join(bin, "exit-at-post")}"\nexit 1\n`);
  const result = run(["--base", "base", "--shards"], { FAKE_TIER: "FULL" });
  expect(result.status, result.stderr).toBe(exitCode);
  const evidence = result.stdout.match(/Evidence: (\S+)/)![1]!;
  expect(readFileSync(path.join(root, evidence, "gate-exit"), "utf8")).toBe(`${exitCode}\n`);
  expect(readFileSync(path.join(bin, "exit-at-post"), "utf8")).toBe(`${exitCode}\n`);
  expect(readFileSync(status, "utf8").trim().split("\n")).toHaveLength(1);
  expect(JSON.parse(readFileSync(path.join(root, evidence, "gate-run.json"), "utf8")).commands).toEqual(commands);
  expect(readFileSync(status, "utf8")).toContain(` ${exitCode}\n`);
});

it.each([[0, 1], [23, 23]])("fails closed on a sharded gate.log write error with runner exit %i", (runnerExit, expectedExit) => {
  setup({ dirty: false });
  const commands = [{ command: "pnpm verify", status: runnerExit ? "FAIL" : "PASS", exitCode: runnerExit }];
  writeFileSync(path.join(root, "scripts/dev/gate-shards.py"), `import sys
from pathlib import Path
evidence = Path(sys.argv[sys.argv.index("--evidence") + 1])
(evidence / "gate.log").symlink_to("/dev/full")
(evidence / "gate-run.json").write_text('${JSON.stringify({ result: runnerExit === 0 ? "PASS" : "FAIL", commands })}')
print("shard output")
sys.exit(${runnerExit})
`);

  const result = run(["--base", "base", "--shards"], { FAKE_TIER: "FULL" });

  expect(result.stderr).toContain("gate.log: ENOSPC");
  const evidence = result.stdout.match(/Evidence: (\S+)/)![1]!;
  expect({ exit: result.status, recorded: readFileSync(path.join(root, evidence, "gate-exit"), "utf8") })
    .toEqual({ exit: expectedExit, recorded: `${expectedExit}\n` });
  const record = JSON.parse(readFileSync(path.join(root, evidence, "gate-run.json"), "utf8"));
  expect(record.result).toBe("FAIL");
  if (runnerExit === 0) {
    expect(record.error).toContain("gate output write failure (gate.log or stdout)");
    expect(record.commands).toEqual(commands);
  }
});

function prepareStatusFixture() {
  setup({ dirty: false });
  copyFileSync("scripts/gate-status.sh", path.join(root, "scripts/gate-status.sh"));
  const ghCalls = path.join(bin, "gh-calls");
  writeFileSync(ghCalls, "");
  writeFileSync(path.join(bin, "gh"), '#!/bin/bash\nprintf "%s\\n" "$*" >> "$(dirname "$0")/gh-calls"\n', { mode: 0o700 });
  return () => readFileSync(ghCalls, "utf8").split("\n").filter(line => line.includes("--method POST"));
}

function prepareIncompleteShard() {
  writeFileSync(path.join(root, "scripts/dev/gate-shards.py"), `import sys
from pathlib import Path
evidence = Path(sys.argv[sys.argv.index("--evidence") + 1])
(evidence / "gate-run.json").write_text('{"result":"PASS"}')
(evidence / "verification-run.json").write_text('{"sourceRevision":"${HEAD}"}')
`);
}

it("posts failure when the combined verification record is incomplete", () => {
  const posts = prepareStatusFixture();
  prepareIncompleteShard();
  const result = run(["--base", "base", "--shards"], { FAKE_TIER: "FULL" });
  const evidence = path.join(root, result.stdout.match(/Evidence: (\S+)/)![1]!);
  expect({
    exit: result.status,
    recorded: readFileSync(path.join(evidence, "gate-exit"), "utf8"),
    posts: posts(),
  }, result.stderr).toEqual({
    exit: 1,
    recorded: "1\n",
    posts: [expect.stringContaining(`/statuses/${HEAD} -f state=failure`)],
  });
  expect(JSON.parse(readFileSync(path.join(evidence, "gate-run.json"), "utf8"))).toMatchObject({
    result: "FAIL", error: expect.stringContaining("Gate evidence collection failed"),
  });
});

it.each([
  ["unsharded", "stderr write failure"],
  ["sharded", "stderr write failure"],
  ["unsharded", "root shard marker"],
  ["sharded", "root shard marker"],
  ["unsharded", "hard stop during validation"],
  ["sharded", "hard stop during validation"],
] as const)("handles a refused %s PASS with %s", (mode, fault) => {
  const posts = prepareStatusFixture();
  const sharded = mode === "sharded";
  if (sharded) prepareIncompleteShard();
  const validationPath = path.join(bin, "validation-path");
  const python = execFileSync("which", ["python3"], { encoding: "utf8" }).trim();
  writeFileSync(path.join(bin, "python3"), `#!/bin/bash
if [[ "$1" == -I && "$2" == - && "$5" == */gate-evidence.json && "$4" != record-tier &&
      -n "\${TEST_GATE_PID:-}" && ! -e "$VALIDATION_PATH" ]]; then
  printf '%s\\n' "$3" > "$VALIDATION_PATH"
  case "$FAULT" in
    'root shard marker') printf '{}\\n' > "$3/shard.json" ;;
    'hard stop during validation') kill -KILL "$TEST_GATE_PID"; exit 137 ;;
  esac
fi
exec '${python}' "$@"
`, { mode: 0o700 });

  const args = ["--base", "base", "--full", ...(sharded ? ["--shards"] : [])];
  const env = {
    ...cleanEnvironment(), PATH: `${bin}:${process.env.PATH}`, TMPDIR: temporary, FAKE_TIER: "FULL",
    FAKE_GATE_RUN: JSON.stringify({ head: HEAD, sourceRevision: HEAD, sourceDirty: "false", tier: "full", result: "PASS" }),
    FAULT: fault, VALIDATION_PATH: validationPath,
  };
  const result = spawnSync("bash", ["-c", `
    export TEST_GATE_PID=$$
    if [[ "$FAULT" == 'stderr write failure' ]]; then exec 2>/dev/full; fi
    exec bash scripts/gate.sh "$@"
  `, "gate-fixture", ...args], { cwd: root, env, encoding: "utf8", timeout: 10000 });
  const evidence = path.resolve(root, readFileSync(validationPath, "utf8").trim());
  const recorded = readFileSync(path.join(evidence, "gate-exit"), "utf8");
  if (fault === "hard stop during validation") {
    const retry = spawnSync("bash", ["scripts/gate-status.sh", "from-record", evidence], { cwd: root, env, encoding: "utf8" });
    expect({ signal: result.signal, recorded, retry: retry.status, posts: posts() }).toEqual({
      signal: "SIGKILL", recorded: "pending\n", retry: 1, posts: [],
    });
    expect(retry.stderr).toContain("invalid gate exit code");
    return;
  }
  expect({ exit: result.status, recorded, posts: posts() }, result.stderr).toEqual({
    exit: 1, recorded: "1\n",
    posts: [expect.stringMatching(/state=failure .*description=.*status writer refused evidence/)],
  });
  expect(JSON.parse(readFileSync(path.join(evidence, "gate-run.json"), "utf8"))).toMatchObject({
    result: "FAIL", error: expect.stringContaining("status writer refused evidence"),
  });
  if (fault === "root shard marker") {
    expect(result.stderr).toContain("shard evidence contains shard.json");
    expect(readFileSync(path.join(evidence, "refused-shard.json"), "utf8")).toBe("{}\n");
  }
});

it("keeps PASS when writing the posted status outcome exits 2", () => {
  const posts = prepareStatusFixture();
  const python = execFileSync("which", ["python3"], { encoding: "utf8" }).trim();
  writeFileSync(path.join(bin, "python3"), `#!/bin/bash
if [[ "$1" == -I && "$2" == - && "$4" == posted && "$5" == success ]]; then
  touch "$(dirname "$0")/outcome-write-attempt"
  exit 2
fi
exec '${python}' "$@"
`, { mode: 0o700 });
  const evidence = path.join(root, "outcome-evidence");
  const result = run(["--base", "base"], {
    GATE_EVIDENCE: evidence,
    FAKE_GATE_RUN: JSON.stringify({ head: HEAD, sourceRevision: HEAD, sourceDirty: "false", tier: "fast", result: "PASS" }),
  });
  expect(existsSync(path.join(bin, "outcome-write-attempt"))).toBe(true);
  expect({
    exit: result.status, recorded: readFileSync(path.join(evidence, "gate-exit"), "utf8"), posts: posts(),
  }, result.stderr).toEqual({
    exit: 0, recorded: "0\n", posts: [expect.stringContaining("state=success")],
  });
});

it.each([[0, 1], [23, 23]])("warns when shard finalization fails after transport exits %i", (transportExit, expectedExit) => {
  setup({ dirty: false });
  writeFileSync(path.join(root, "scripts/dev/gate-shards.py"), `import sys
from pathlib import Path
evidence = Path(sys.argv[sys.argv.index("--evidence") + 1])
(evidence / "gate-run.json").mkdir()
sys.exit(${transportExit})
`);
  const status = path.join(bin, "status-call");
  writeFileSync(path.join(root, "scripts/gate-status.sh"), `#!/bin/bash\ntouch '${status}'\n`, { mode: 0o700 });

  const result = run(["--base", "base", "--shards"], { FAKE_TIER: "FULL" });

  expect(result.status).toBe(expectedExit);
  expect(result.stderr).toContain(`WARNING: scopesigma/gate status NOT posted for ${HEAD}`);
  const evidence = result.stdout.match(/Evidence: (\S+)/)![1]!;
  expect(readFileSync(path.join(root, evidence, "gate-exit"), "utf8")).toBe("pending\n");
  expect(existsSync(status)).toBe(false);
});

it.each(["SIGTERM", "SIGINT"] as const)("finalizes a sharded wrapper once after %s, cancelling its worker", async signal => {
  setup({ dirty: false });
  const ready = path.join(bin, "runner-ready"), cancelled = path.join(bin, "runner-cancelled"), posts = path.join(bin, "posts");
  writeFileSync(path.join(root, "scripts/dev/gate-shards.py"), `import json,os,signal,subprocess,sys,time
worker=subprocess.Popen([sys.executable,"-c","import time;time.sleep(120)"],start_new_session=True)
def stop(sig,frame):
 open(${JSON.stringify(cancelled)},"w").write("cancelled")
 os.killpg(worker.pid,signal.SIGTERM)
 worker.wait(timeout=5)
 sys.exit(1)
signal.signal(signal.SIGTERM,stop)
signal.signal(signal.SIGINT,stop)
with open(${JSON.stringify(`${ready}.tmp`)},"w") as handle:
 handle.write(json.dumps({"runner":os.getpid(),"worker":worker.pid}))
os.replace(${JSON.stringify(`${ready}.tmp`)},${JSON.stringify(ready)})
while True: time.sleep(1)
`);
  writeFileSync(path.join(root, "scripts/gate-status.sh"), `#!/bin/bash\nprintf 'post %s %s\\n' "$GATE_EXIT_CODE" "$(cat "$2/gate-exit")" >> '${posts}'\n`, { mode: 0o700 });
  const child = spawn("bash", ["scripts/gate.sh", "--base", "base", "--shards"], { cwd: root, env: { ...cleanEnvironment(), PATH: `${bin}:${process.env.PATH}`, FAKE_TIER: "FULL" }, detached: true, stdio: "ignore" });
  const exited = new Promise<number | null>(resolve => child.once("close", code => resolve(code)));
  let pids: { runner: number; worker: number } | undefined;
  let deadlineTimer: ReturnType<typeof setTimeout> | undefined;
  try {
    const deadline = Date.now() + 5000;
    while (!existsSync(ready) && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 10));
    expect(existsSync(ready)).toBe(true);
    pids = JSON.parse(readFileSync(ready, "utf8"));
    child.kill(signal);
    const code = await Promise.race([exited, new Promise<never>((_, reject) => deadlineTimer = setTimeout(() => reject(new Error("wrapper did not finalize")), 5000))]);
    expect(code).not.toBe(0);
    expect(existsSync(cancelled)).toBe(true);
    expect(() => process.kill(pids!.worker, 0)).toThrow();
    const directories = readdirSync(path.join(root, "reports/private/gate"));
    expect(directories).toHaveLength(1);
    expect(JSON.parse(readFileSync(path.join(root, "reports/private/gate", directories[0]!, "gate-run.json"), "utf8")).result).toBe("FAIL");
    expect(readFileSync(path.join(root, "reports/private/gate", directories[0]!, "gate-exit"), "utf8")).toBe("1\n");
    expect(readFileSync(posts, "utf8")).toBe("post 1 1\n");
  } finally {
    if (deadlineTimer) clearTimeout(deadlineTimer);
    for (const pid of [pids?.worker, pids?.runner, child.pid]) if (pid) { try { process.kill(-pid, "SIGKILL"); } catch { /* Already reaped. */ } }
    await exited;
  }
}, 15000);

it("records lost-container retries and preserves explicit profile caps", () => {
  setup();
  const profile = path.join(temporary, "synthetic-profile.json");
  writeFileSync(profile, '{"schema":1,"caps":{"browser":5}}');
  const result = run(["--base", "base", "--full"], { FAKE_RESOURCE_RETRY: "1", SCOPESIGMA_GATE_PROFILE: profile });
  expect(result.status, result.stderr).toBe(0);
  const evidence = result.stdout.match(/^Evidence: (.+)$/m)![1]!;
  const gate = JSON.parse(readFileSync(path.join(root, evidence, "gate-run.json"), "utf8"));
  expect(gate).toMatchObject({ result: "PASS", downscaled: "browser 5→3, serial 2→1, database 2→1" });
  expect(gate.resources.wholeAttempts).toHaveLength(3);
  expect(gate.resources.wholeAttempts.map((row: { peakBytes: number }) => row.peakBytes)).toEqual([2345, 2345, 2345]);
  expect(JSON.parse(readFileSync(profile, "utf8"))).toMatchObject({
    caps: { browser: 5 }, suggestion: { tier: "full", workers: { browser: 3, serial: 1, database: 1 } },
  });
});

it.each([["once", 0], ["always", 75]] as const)("records a quality setup kill (%s) through the whole-gate retry budget", (kill, exit) => {
  setup();
  const preload = path.join(root, "quality-setup-memory.mjs");
  writeFileSync(preload, `
    import fs from "node:fs";
    import { syncBuiltinESMExports } from "node:module";
    const read = fs.readFileSync;
    fs.readFileSync = function(file, ...args) {
      if (file === "/proc/self/cgroup") return "0::/\\n";
      if (file === "/sys/fs/cgroup/memory.current") return "1234";
      return read.call(this, file, ...args);
    };
    syncBuiltinESMExports();
  `);
  const result = run(["--base", "base", "--full"], {
    FAKE_SETUP_KILL: kill, NODE_OPTIONS: `--import=${preload}`, GATE_LOWEST_WORKERS: "",
  });
  expect(result.status, result.stderr).toBe(exit);
  const evidence = result.stdout.match(/^Evidence: (.+)$/m)![1]!;
  const record = JSON.parse(readFileSync(path.join(root, evidence, "gate-run.json"), "utf8"));
  expect(record.result).toBe(exit ? "RUNNER_ERROR" : "PASS");
  expect(calls().match(/ build quality$/gm)).toHaveLength(2);
  const attempts = record.resources.wholeAttempts;
  expect(attempts).toHaveLength(2);
  expect(attempts[0]).toMatchObject({
    phase: "quality setup", exitCode: 137, resource: "quality setup exit 137", workers: null,
    pureWorkers: null, peakBytes: 1234, memoryScope: "wrapper cgroup", workerCeilings: null,
  });
  expect(attempts[1]).toMatchObject(exit ? {
    phase: "quality setup", exitCode: 137, resource: "quality setup exit 137",
    workers: null, pureWorkers: null, peakBytes: 1234, memoryScope: "wrapper cgroup",
    workerCeilings: { browser: 1, serial: 1, database: 1 },
  } : {
    exitCode: 0, workers: { browser: 1, serial: 1, database: 1 }, pureWorkers: 1, peakBytes: 4321,
  });
});
