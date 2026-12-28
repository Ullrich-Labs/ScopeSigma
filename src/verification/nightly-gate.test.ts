import { spawn, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import contract from "./gate-evidence.json" with { type: "json" };

const HEAD = "c".repeat(40);
const GREEN = "a".repeat(40);
const flaky = { lane: "unit", file: "src/domain/example.test.ts", name: "suite handles [input]" };
const axeTitle = "axe all screens and dialogs 1440 dark";
const axeReport = (status: "expected" | "unexpected") => JSON.stringify({
  stats: { expected: status === "expected" ? 1 : 11, unexpected: status === "unexpected" ? 1 : 0, flaky: 0 },
  suites: [{
    title: "axe-smoke.spec.ts",
    file: "axe-smoke.spec.ts",
    specs: [{
      title: axeTitle, tags: [], file: "axe-workflows.ts", line: 175, column: 5,
      tests: [{ status, projectName: "chromium", results: [{ status: status === "expected" ? "passed" : "failed" }] }],
    }],
  }],
});
const renamedF19 = { name: "renamed-budgets", lane: "renamed-f19" };
let temporary: string, repo: string, state: string, bin: string, worktree: string;

// The real script runs; git, gh and the worktree's isolated-dev-env.sh and gate.sh are
// fakes whose results come from FAKE_* variables, so every failure path really executes.
function stubs() {
  const calls = path.join(temporary, "calls");
  const fakeWorktreeScripts = {
    "isolated-dev-env.sh": `printf 'env %s\\n' "$*" >> "${calls}"
      case "$1" in
        init) echo "init output"; [ "\${FAKE_INIT_EXIT:-0}" = 0 ] || exit "$FAKE_INIT_EXIT"
          printf '# scopesigma-isolated-dev-env\\nPOSTGRES_PASSWORD=x\\nCOMPOSE_PROJECT_NAME=scopesigma-dev-nightly-fixture\\n' > .env; exit 0 ;;
        check) exit 0 ;;
        destroy) grep -Fxq '# scopesigma-isolated-dev-env' .env 2>/dev/null || { echo "Error: .env has no isolated-development marker." >&2; exit 1; }
          echo "destroy output: volume in use"; exit "\${FAKE_DESTROY_EXIT:-0}" ;;
      esac; exit 9`,
    "nightly-axe-audit.sh": `printf 'audit %s\\n' "$*" >> "${calls}"
      if flock -n "$NIGHTLY_GATE_LOCK" true; then echo 'audit ran without host lock' >&2; exit 9; fi
      mkdir -p "$1"; echo 'synthetic audit evidence' > "$1/summary.json"
      if [[ "\${FAKE_AXE_FAILURE:-0}" == 1 ]]; then
        printf '%s\\n' '  1) [chromium] › tests/e2e/axe-workflows.ts:175:5 › ${axeTitle} ────' '  1 failed'
        if [[ "\${FAKE_AXE_EVIDENCE:-}" == log ]]; then
          echo '    [chromium] › tests/e2e/axe-workflows.ts:175:5 › ${axeTitle} ────'
        else
          echo '${axeReport("unexpected")}' > "$1/playwright.json"
        fi
        printf '%s\\n' '  11 passed (1.0m)' 'Full axe audit wall time: 60 s; exit: 1; evidence: fixture'
      fi
      echo 'full axe audit output'; exit "\${FAKE_AUDIT_EXIT:-0}"`,
    "gate.sh": `printf 'gate %s\\n' "$*" >> "${calls}"
      if [[ "\${FAKE_RESOURCE_ERROR:-0}" == 1 ]]; then
        path="reports/private/gate/resource-\${GATE_LOWEST_WORKERS:-0}"
        mkdir -p "$path"
        if [[ "\${GATE_LOWEST_WORKERS:-0}" == 1 && "\${FAKE_RESOURCE_RECOVERS:-0}" == 1 ]]; then
          echo "Evidence: $path"; exit 0
        fi
        echo '{"result":"RUNNER_ERROR","error":"RUNNER_ERROR: resource (exit 137)"}' > "$path/gate-run.json"
        echo "Evidence: $path"; exit 75
      fi
      [ -z "\${FAKE_GATE_NO_EVIDENCE:-}" ] || exit 1
      if [ -n "\${FAKE_REPORTED_EVIDENCE:-}" ]; then
        echo "Evidence: $FAKE_REPORTED_EVIDENCE"; exit 1
      fi
      if [ "\${FAKE_OCCUPIED_ARCHIVE:-0}" = 1 ]; then
        for run in "$NIGHTLY_STATE_DIR"/runs/*; do
          mkdir "$run/evidence"
          echo '{"result":"FAIL","error":"stale archive record"}' > "$run/evidence/gate-run.json"
        done
      fi
      mkdir -p reports/private/gate/run
      if [ "\${FAKE_GATE_EXIT:-0}" != 0 ]; then
        printf '%s\\n' '{"commands":[{"command":"pnpm lint","status":"PASS"},{"command":"pnpm test","status":"FAIL"}]}' > reports/private/gate/run/verification-run.json
        if [ "\${FAKE_PARTIAL_COVERAGE:-0}" = 1 ]; then
          printf '%s\\n' '{"commands":[{"command":"pnpm test","status":"PASS_WITH_SKIPS","steps":[{"name":"f19-budgets","lane":"f19","status":"NOT_RUN","reason":"no trigger"}]},{"command":"pnpm build","status":"FAIL"}]}' > reports/private/gate/run/verification-run.json
        fi
        if [ "\${FAKE_F19_FAIL:-0}" = 1 ]; then
          printf '%s\\n' '{"commands":[{"command":"pnpm test","status":"FAIL","steps":[{"name":"unit-without-F19","lane":"unit","status":"PASS"},{"name":"f19-budgets","lane":"f19","status":"FAIL"}]}]}' > reports/private/gate/run/verification-run.json
        fi
        if [ "\${FAKE_RENAMED_F19_FAIL:-0}" = 1 ]; then
          printf '%s\\n' '${JSON.stringify({ commands: [{ command: "pnpm test", status: "FAIL", steps: [{ ...renamedF19, status: "FAIL" }] }] })}' > reports/private/gate/run/verification-run.json
          printf '%s\\n' '${JSON.stringify({ ...contract, testSteps: { ...contract.testSteps, f19: renamedF19 } })}' > src/verification/gate-evidence.json
        fi
        printf 'early line that falls outside the tail\\n'; for i in $(seq 0 44); do echo "line $i"; done
        printf '\\033[31mFAIL\\033[0m connect postgresql://scopesigma:hunter2@postgres:5432/x\\nPURGE_DB_PASSWORD=abc123\\nremote https://ghp_tokenonly123@github.com/rene-ullrich/ScopeDelta.git\\n'
      fi
      if [[ "\${FAKE_NIGHTLY_FAILURES:-0}" == 1 ]]; then
        mkdir -p reports/private/gate/run/lanes
        echo '{"commands":[{"command":"pnpm test","status":"FAIL","steps":[{"name":"unit-without-F19","lane":"unit","status":"FAIL","startedAt":"2026-01-01T00:00:00Z","finishedAt":"2026-01-01T00:00:03Z"}]}]}' > reports/private/gate/run/verification-run.json
        printf '%s\\n' ' FAIL  |pure| ${flaky.file} > suite > handles [input]' ' FAIL  pure  src/domain/other.test.ts:12:1 > still fails' '[unit total] files=2 tests=2 passed=0 failed=2 durationMs=3000' > reports/private/gate/run/lanes/unit.log
        echo '{"unit":{"warningAtMs":4000}}' > reports/private/gate/run/lanes/unit-timings.json
      fi
      if [[ -n "\${FAKE_SUITE_FAILURE:-}" ]]; then
        lanes=reports/private/gate/run/lanes
        mkdir -p "$lanes"
        case "$FAKE_SUITE_FAILURE" in
          import) printf '%s\\n' '⎯⎯⎯ Failed Suites 1 ⎯⎯⎯' ' FAIL  serial src/domain/other.test.ts [ src/domain/other.test.ts ]' > "$lanes/unit.log" ;;
          nested) printf '%s\\n' '⎯⎯⎯ Failed Suites 1 ⎯⎯⎯' ' FAIL  serial src/domain/other.test.ts > shared setup' > "$lanes/unit.log" ;;
          json) echo '{"testResults":[{"name":"/app/src/domain/other.test.ts","status":"failed","message":"fixture setup failed","assertionResults":[{"fullName":"first","status":"skipped"},{"fullName":"second","status":"skipped"}]}]}' > "$lanes/f19-vitest.json" ;;
        esac
      fi
      if [[ -n "\${FAKE_BROWSER_RESULTS:-}" ]]; then
        lanes=reports/private/gate/run/lanes
        mkdir -p "$lanes"
        : > "$lanes/browser-result.json"
        echo '{"commands":[{"command":"pnpm test:e2e:gate","lane":"e2e","status":"FAIL"}]}' > reports/private/gate/run/verification-run.json
        if [[ "$FAKE_BROWSER_RESULTS" == widespread ]]; then
          {
            echo '$ pnpm test:e2e:gate'; echo 'Running 573 tests using 5 workers'; echo '  40 failed'
            for i in $(seq 1 40); do
              printf '    [chromium] › editing.spec.ts:175:5 › saves revised phase assignments after filter change %02d\\n' "$i"
            done
            echo '  533 passed (5.3m)'
          } > "$lanes/e2e.log"
          # Even a single line in a phase tail can consume the issue body limit.
          head -c 80000 /dev/zero | tr '\\0' x; echo
        elif [[ "$FAKE_BROWSER_RESULTS" == recorded* ]]; then
          if [[ "$FAKE_BROWSER_RESULTS" == recorded-partial ]]; then
            echo '{"stats":{"expected":1,"unexpected":1,"flaky":0,"skipped":1},"suites":[]}' > "$lanes/browser-result.json"
          fi
          printf '%s\\n' '$ pnpm test:e2e:gate' 'Running 3 tests using 3 workers' \\
            '  ✓    1 [chromium] › tests/e2e/workspace-address.spec.ts:21:1 › a copied address opens the same item (1.4s)' \\
            '  ✘    2 [chromium] › tests/e2e/m6-user-guide.spec.ts:110:3 › User guide › walkthrough at laptop @core (28.9s)' \\
            '  1) [chromium] › tests/e2e/m6-user-guide.spec.ts:110:3 › User guide › walkthrough at laptop @core › Save a title ────' \\
            '  1 failed' '    [chromium] › tests/e2e/m6-user-guide.spec.ts:110:3 › User guide › walkthrough at laptop @core ────' \\
            '  1 did not run' '  1 passed (30s)' > "$lanes/e2e.log"
        fi
      fi
      echo "Evidence: reports/private/gate/run"; exit "\${FAKE_GATE_EXIT:-0}"`,
  };
  const scriptDir = path.join(temporary, "fake-worktree-scripts");
  mkdirSync(scriptDir, { recursive: true });
  for (const [name, code] of Object.entries(fakeWorktreeScripts)) writeFileSync(path.join(scriptDir, name), `#!/bin/bash\n${code}\n`, { mode: 0o700 });
  const date = spawnSync("bash", ["-c", "type -P date"], { encoding: "utf8" });
  const realDate = date.stdout.trim();
  if (date.status !== 0 || !path.isAbsolute(realDate)) throw new Error("Could not resolve the real date executable");
  // Some uutils builds also check the name of the executable path.
  mkdirSync(path.join(bin, "real"));
  symlinkSync(realDate, path.join(bin, "real", "date"));
  const commands = {
    date: `if [[ "$#" == 2 && "$1" == -u && "$2" == +%u ]]; then
        printf '%s\\n' "\${FAKE_WEEKDAY:-3}"
      else
        exec "\${0%/*}/real/date" "$@"
      fi`,
    git: `printf 'git %s\\n' "$*" >> "${calls}"
      case "$*" in
        *"fetch --quiet origin main") [ "\${FAKE_FETCH_EXIT:-0}" = 0 ] || { echo "fatal: unable to access origin" >&2; exit "$FAKE_FETCH_EXIT"; } ;;
        *"rev-parse --verify origin/main^{commit}") echo ${HEAD} ;;
        *"worktree add --detach "*) [ "\${FAKE_ADD_EXIT:-0}" = 0 ] || { echo "fatal: cannot add worktree" >&2; exit "$FAKE_ADD_EXIT"; }
          wt="\${@: -2:1}"; mkdir -p "$wt/scripts" "$wt/src/verification"; cp -R "${scriptDir}"/* "$wt/scripts/"
          cp -R "${path.join(repo, "src/verification")}/." "$wt/src/verification/"
          if [[ -d "${repo}/config" ]]; then cp -R "${repo}/config" "$wt/"; fi ;;
        "rev-parse --verify --quiet ${HEAD}^{commit}"|"rev-parse HEAD") echo ${HEAD} ;;
        "show -s --format=%cI HEAD") echo 2026-11-18T00:00:00Z ;;
        "merge-base --is-ancestor "*|"tag --points-at "*|"diff --name-only "*|"ls-tree -r --name-only "*|"ls-files --others --exclude-standard"|"ls-files -z --cached --others --exclude-standard"|"status --porcelain") ;;
        *"merge-base --is-ancestor ${GREEN} ${HEAD}") ;;
        *"log --first-parent --format=%H %P ${GREEN}..${HEAD}")
          if [[ "$FAKE_BROWSER_RESULTS" == widespread ]]; then
            echo "${HEAD} $(printf '%040x' 57)"
            for i in $(seq 57 -1 2); do printf '%040x %040x\\n' "$i" "$((i-1))"; done
            printf '%040x %s\\n' 1 ${GREEN}
          else
            echo "${HEAD} ${GREEN}"
          fi ;;
        *"diff --name-only --no-renames -z "*) printf 'src/domain/example.ts\\0' ;;
        *"worktree remove --force "*) rm -rf "\${@: -1}" ;;
        *"worktree prune") ;;
        *) echo "unexpected git $*" >&2; exit 9 ;;
      esac`,
    gh: `printf 'gh %s\\n' "$*" >> "${calls}"
      case "$1 $2" in
        "issue list") [ "\${FAKE_LIST_EXIT:-0}" = 0 ] || { echo "HTTP 502" >&2; exit "$FAKE_LIST_EXIT"; }
          jq='' limit=30
          while [ $# -gt 0 ]; do
            case "$1" in
              --jq) jq=$2; shift ;;
              --limit) limit=$2; shift ;;
            esac
            shift
          done
          case "$jq" in
            '.[0].number // empty') [ -z "\${FAKE_OPEN_ISSUE:-}" ] || printf '%s\\n' "$FAKE_OPEN_ISSUE" ;;
            '.[].number')
              if [ -n "\${FAKE_OPEN_ISSUE:-}" ]; then
                printf '%s\\n' "$FAKE_OPEN_ISSUE"
                # More issues follow: keep writing until the reader has closed the pipe,
                # then fail like a real gh killed by SIGPIPE. head always closes after one
                # line, so the old pipe fails deterministically, not by write scheduling.
                if [ "$limit" -gt 1 ]; then
                  # Bounded: a caller that never closes the pipe fails fast instead of hanging.
                  for _ in $(seq 1000); do printf '7\\n' 2>/dev/null || exit 141; sleep 0.01; done
                  echo "reader never closed the pipe" >&2; exit 9
                fi
              fi ;;
            *) echo "unexpected gh jq: $jq" >&2; exit 9 ;;
          esac ;;
        "label list") echo gate-runner-error ;;
        "issue create"|"issue comment") while [ $# -gt 0 ]; do
          if [ "$1" = --body-file ]; then
            [ "$(wc -c < "$2")" -le 65536 ] || { echo 'GitHub rejected the oversized issue body' >&2; exit 9; }
            cp "$2" "${path.join(temporary, "body.md")}"
          fi
          shift
        done ;;
        *) exit 9 ;;
      esac`,
    docker: `[[ "\${FAKE_NIGHTLY_FAILURES:-0}" == 1 || "\${FAKE_AXE_FAILURE:-0}" == 1 || -n "\${FAKE_BROWSER_RESULTS:-}" || -n "\${FAKE_SUITE_FAILURE:-}" ]] || { echo "docker must not run here" >&2; exit 9; }
      if flock -n "$NIGHTLY_GATE_LOCK" true; then echo 'relabel ran without host lock' >&2; exit 9; fi
      case "$*" in
        *"nightly-report.mjs select")
          cat >/dev/null
          [[ "\${FAKE_SELECTION_NOISE:-0}" != 1 ]] || echo 'unexpected selection stdout'
          echo '[{"sha":"${HEAD}","tier":"change","selected":[true,false]}]'; exit 0 ;;
        *"playwright test"*)
          while [[ "$1" != -v ]]; do shift; done
          target="\${2%:/nightly-output}"
          printf 'browser relabel %s\\n' "$*" >> "${calls}"
          [[ "\${FAKE_RELABEL_CLOCK:-0}" != 1 ]] || touch "${path.join(temporary, "relabel-clock-expired")}"
          [[ "$FAKE_BROWSER_RESULTS" != widespread ]] || exit 1
          if [[ "\${FAKE_BROWSER_RESULTS:-}" == recorded* ]]; then
            echo '{"suites":[{"title":"m6-user-guide.spec.ts","file":"m6-user-guide.spec.ts","suites":[{"title":"User guide","specs":[{"title":"walkthrough at laptop","tags":["core"],"tests":[{"status":"expected","projectName":"chromium","results":[{"status":"passed"}]}]}]}]}]}' > "$target/result.json"
            exit 0
          fi
          echo '${axeReport("expected")}' > "$target/result.json"
          exit 0 ;;
        *"vitest run"*)
          while [[ "$1" != -v ]]; do shift; done
          target="\${2%:/nightly-output}"
          for arg; do case "$arg" in src/*.test.ts) file=$arg ;; esac; done
          printf 'relabel %s %s\\n' "$file" "\${@: -1}" >> "${calls}"
          case "$file" in
            "${flaky.file}") echo '{"testResults":[{"name":"/app/${flaky.file}","assertionResults":[{"fullName":"${flaky.name}","status":"passed"}]}]}' > "$target/result.json"; exit 0 ;;
            "src/domain/other.test.ts") echo '{"testResults":[{"name":"/app/src/domain/other.test.ts","assertionResults":[{"fullName":"still fails","status":"failed"}]}]}' > "$target/result.json"; exit 1 ;;
          esac ;;
      esac
      exit 9`,
  };
  for (const [name, code] of Object.entries(commands)) writeFileSync(path.join(bin, name), `#!/bin/bash\n${code}\n`, { mode: 0o700 });
}
const env = (extra: Record<string, string> = {}) => {
  const environment = { ...process.env };
  for (const name of ["GATE_LANES", "GATE_SHARD_WORKER", "GATE_EVIDENCE", "FAKE_WEEKDAY"]) delete environment[name];
  return { ...environment, PATH: `${bin}:${process.env.PATH}`, NIGHTLY_STATE_DIR: state, NIGHTLY_GATE_LOCK: path.join(temporary, "gate.lock"), ...extra };
};
const run = (extra: Record<string, string> = {}, args: string[] = []) => spawnSync("bash", [path.join(repo, "scripts/nightly-gate.sh"), ...args], { cwd: repo, encoding: "utf8", env: env(extra) });
const calls = () => existsSync(path.join(temporary, "calls")) ? readFileSync(path.join(temporary, "calls"), "utf8") : "";
const body = () => readFileSync(path.join(temporary, "body.md"), "utf8");
const reportDirectory = () => {
  const runs = path.join(state, "runs");
  return path.join(runs, readdirSync(runs)[0]!);
};
const nightlyReport = () => JSON.parse(readFileSync(path.join(reportDirectory(), "nightly-report.json"), "utf8"));
const nightlyMarkdown = () => readFileSync(path.join(reportDirectory(), "nightly-report.md"), "utf8");
const reportLane = (lane: string) => nightlyReport().lanes.find((row: { lane: string }) => row.lane === lane);
const issueCalls = () => calls().split("\n").filter(line => /^gh issue (create|comment)/.test(line));
const lastPass = () => existsSync(path.join(state, "last-full-audit-pass")) ? readFileSync(path.join(state, "last-full-audit-pass"), "utf8").trim() : null;

beforeEach(() => {
  temporary = mkdtempSync(path.join(tmpdir(), "scopesigma-nightly-"));
  repo = path.join(temporary, "main-checkout"); state = path.join(temporary, "state"); bin = path.join(temporary, "bin");
  worktree = path.join(state, "scopesigma-nightly");
  mkdirSync(path.join(repo, "scripts"), { recursive: true }); mkdirSync(bin);
  copyFileSync("scripts/nightly-gate.sh", path.join(repo, "scripts/nightly-gate.sh"));
  mkdirSync(path.join(repo, "scripts/lib"));
  copyFileSync("scripts/lib/gate-issue.sh", path.join(repo, "scripts/lib/gate-issue.sh"));
  mkdirSync(path.join(repo, "src/verification"), { recursive: true });
  copyFileSync("src/verification/gate-evidence.json", path.join(repo, "src/verification/gate-evidence.json"));
  stubs();
  mkdirSync(path.join(repo, "scripts/dev"));
  copyFileSync("scripts/dev/nightly-report.mjs", path.join(repo, "scripts/dev/nightly-report.mjs"));
  copyFileSync("src/verification/browser-cases.mjs", path.join(repo, "src/verification/browser-cases.mjs"));
  mkdirSync(path.join(repo, "config/gate"), { recursive: true });
  writeFileSync(path.join(repo, "config/gate/test-tiers.json"), JSON.stringify({ unit: {
    [flaky.file]: { tier: "core" }, "src/domain/other.test.ts": { tier: "select" },
  } }));
  writeFileSync(path.join(repo, "config/unit-test-groups.json"), "{}");
  writeFileSync(path.join(repo, "scripts/dev/task-cleanup.sh"), `#!/bin/bash\nprintf 'task-cleanup %s cwd=%s\\n' "$*" "$PWD" >> "${path.join(temporary, "calls")}"\necho "sweep output"\nexit "\${FAKE_SWEEP_EXIT:-0}"\n`, { mode: 0o700 });
});
afterEach(() => rmSync(temporary, { recursive: true, force: true }));

it("labels the performance lane using the contract from the gated worktree", () => {
  expect(run({ FAKE_GATE_EXIT: "1", FAKE_RENAMED_F19_FAIL: "1" }).status).toBe(1);
  expect(body()).toContain("Failing command: `pnpm test / renamed-budgets (performance lane)`");
});

it("runs the full gate in its own worktree under the host gate lock, destroys it and records the pass", () => {
  const result = run();
  expect(result.status, result.stderr + result.stdout).toBe(0);
  expect(calls()).toContain(`git -C ${repo} worktree add --detach ${worktree} ${HEAD}`);
  expect(calls().split("\n").filter(line => /^(env|gate|audit) /.test(line))).toEqual(["env init", `gate --base ${HEAD} --full`, expect.stringMatching(/^audit .*\/axe$/), "env destroy --keep-build-cache"]);
  expect(existsSync(worktree)).toBe(false);
  expect(lastPass()).toBe(HEAD);
  const runs = path.join(state, "runs");
  const directory = path.join(runs, readdirSync(runs)[0]!);
  expect(JSON.parse(readFileSync(path.join(directory, "nightly-report.json"), "utf8"))).toMatchObject({
    result: "PASS", head: HEAD, failedPhases: [], failures: [],
  });
  expect(readFileSync(path.join(directory, "nightly-report.md"), "utf8")).toContain("Nightly report · PASS");
  expect(issueCalls()).toEqual([]);
});

it("skips when origin/main equals the last full pass and nothing is pending", () => {
  mkdirSync(state, { recursive: true }); writeFileSync(path.join(state, "last-full-audit-pass"), `${HEAD}\n`);
  const result = run();
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout).toMatch(new RegExp(`Skip: origin/main ${HEAD} already passed the full gate`));
  expect(calls()).not.toMatch(/worktree add|^env |^gh /m);
});

it.each([
  ["fetch", { FAKE_FETCH_EXIT: "128" }, "unable to access origin", false],
  ["worktree", { FAKE_ADD_EXIT: "128" }, "cannot add worktree", false],
  ["init", { FAKE_INIT_EXIT: "1" }, "init output", false],
])("reports a failure in the %s phase as a gate-red issue with its log and cleans up", (phase, fake, logLine, environmentCreated) => {
  const result = run(fake);
  expect(result.status).toBe(1);
  expect(issueCalls()).toEqual([expect.stringMatching(new RegExp(`^gh issue create --label gate-red --title Nightly full gate red on main( \\w+)?: ${phase} phase failed`))]);
  expect(body()).toContain(`Failed phase: \`${phase}\``);
  expect(body()).toContain(logLine);
  expect(existsSync(path.join(state, "runs"))).toBe(true);
  expect(calls()).not.toMatch(/^gate /m);
  expect(calls().includes("env destroy")).toBe(environmentCreated);
  expect(existsSync(worktree)).toBe(false);
  expect(lastPass()).toBeNull();
});

it("reports a failing gate command with a redacted log tail and still destroys the environment", () => {
  const result = run({ FAKE_GATE_EXIT: "1" });
  expect(result.status).toBe(1);
  expect(issueCalls()).toEqual([expect.stringMatching(new RegExp(`^gh issue create --label gate-red --title Nightly full gate red on main ${HEAD.slice(0, 12)}: gate phase failed \\(pnpm test\\)`))]);
  const text = body();
  expect(text).toContain("Failed phase: `gate`");
  expect(text).toContain("Failing command: `pnpm test`");
  expect(text).toContain(HEAD);
  expect(text).toContain("line 44");
  expect(text).not.toContain("early line");
  expect(text).not.toContain("hunter2");
  expect(text).not.toContain("abc123");
  expect(text).not.toContain("ghp_tokenonly123");
  expect(text).toContain("https://***@github.com/rene-ullrich/ScopeDelta.git");
  expect(text).not.toContain("\u001b[");
  expect(calls()).toContain("env destroy --keep-build-cache");
  expect(existsSync(worktree)).toBe(false);
  expect(lastPass()).toBeNull();
});

it("uses current evidence when the clock repeats a timestamp with older evidence", () => {
  const timestamp = "20261118T000000Z";
  const date = path.join(bin, "date");
  renameSync(date, path.join(bin, "weekday-date"));
  writeFileSync(date, `#!/bin/bash
if [[ "$#" == 2 && "$1" == -u && "$2" == +%Y%m%dT%H%M%SZ ]]; then
  printf '%s\\n' '${timestamp}'
else
  exec "\${0%/*}/weekday-date" "$@"
fi
`, { mode: 0o700 });
  const runs = path.join(state, "runs");
  const older = path.join(runs, timestamp);
  const oldRecord = JSON.stringify({ commands: [{ command: "old failure", status: "FAIL" }] });
  mkdirSync(older, { recursive: true });
  writeFileSync(path.join(older, "verification-run.json"), oldRecord);

  expect(run({ FAKE_GATE_EXIT: "1" }).status).toBe(1);
  expect(body()).toContain("Failing command: `pnpm test`");
  expect(run({ FAKE_GATE_EXIT: "1", FAKE_PARTIAL_COVERAGE: "1" }).status).toBe(1);
  expect(body()).toContain("Failing command: `pnpm build`");
  expect(readdirSync(runs)).toHaveLength(3);
  expect(readFileSync(path.join(older, "verification-run.json"), "utf8")).toBe(oldRecord);
});

it("records a refused evidence path outside the nightly worktree", () => {
  const outside = path.join(temporary, "outside");
  mkdirSync(outside);
  writeFileSync(path.join(outside, "gate-run.json"), JSON.stringify({ result: "FAIL", error: "outside record" }));
  expect(run({ FAKE_REPORTED_EVIDENCE: outside }).status).toBe(1);
  expect(body()).toContain("Refusing to copy gate evidence outside the nightly worktree");
  expect(body()).toContain("Failing command: `Gate failed without a recorded cause`");
  expect(body()).not.toContain("outside record");
});

it("refuses a GATE_EVIDENCE override outside the nightly worktree before the gate runs", () => {
  const elsewhere = path.join(temporary, "elsewhere-evidence");
  for (const override of [elsewhere, `${worktree}-other/evidence`, path.join(worktree, "..", "escaped")]) {
    const result = run({ GATE_EVIDENCE: override });
    expect(result.status, override).not.toBe(0);
    expect(result.stderr, override).toMatch(/GATE_EVIDENCE must be inside the nightly worktree/);
  }
  expect(existsSync(elsewhere)).toBe(false);
  // Literal traversal that canonicalizes back inside: refused before anything is created.
  for (const override of [`${worktree}/../stray/../scopesigma-nightly/evidence`, "../stray/../scopesigma-nightly/evidence"]) {
    const result = run({ GATE_EVIDENCE: override });
    expect(result.status, override).not.toBe(0);
    expect(result.stderr, override).toMatch(/GATE_EVIDENCE must not contain '\.\.' segments/);
  }
  expect(existsSync(path.join(state, "stray"))).toBe(false);
});

// realpath resolves `..` and symlinks the same way; a literal `..` exercises that
// canonicalization without depending on files inside the worktree the run recreates.
it.each(["dotdot", "sibling"])("refuses reported evidence that resolves outside the worktree via %s", kind => {
  const outside = kind === "dotdot" ? path.join(state, "escaped-evidence") : `${worktree}-other`;
  mkdirSync(outside, { recursive: true });
  writeFileSync(path.join(outside, "gate-run.json"), JSON.stringify({ result: "FAIL", error: "outside record" }));
  const reported = kind === "dotdot" ? `${worktree}/../escaped-evidence` : outside;
  expect(run({ FAKE_REPORTED_EVIDENCE: reported }).status).toBe(1);
  expect(body()).toContain("Refusing to copy gate evidence outside the nightly worktree");
  expect(body()).not.toContain("outside record");
});

it("refuses to copy into an occupied evidence archive or use its records", () => {
  expect(run({ FAKE_GATE_EXIT: "1", FAKE_OCCUPIED_ARCHIVE: "1" }).status).toBe(1);
  expect(body()).toContain("Cannot create a fresh gate evidence archive");
  expect(body()).toContain("Failing command: `Gate failed without a recorded cause`");
  expect(body()).not.toContain("stale archive record");
});

it.each(["default", "absolute"])("reports the wrapper cause when gate.log fails with %s evidence", evidencePath => {
  const scripts = path.join(temporary, "fake-worktree-scripts");
  mkdirSync(path.join(scripts, "dev"));
  for (const script of ["gate.sh", "gate-status.sh", "dev/gate.mjs", "dev/gate-process.mjs", "dev/gate-docker.mjs", "dev/gate-profile.mjs", "dev/gate-resources.mjs", "dev/check-former-names.mjs"]) {
    copyFileSync(`scripts/${script}`, path.join(scripts, script));
  }
  mkdirSync(path.join(repo, "config/gate"), { recursive: true });
  copyFileSync("src/verification/gate-classification.mjs", path.join(repo, "src/verification/gate-classification.mjs"));
  for (const file of ["cleanup-budget.py", "gate-map.json"]) {
    copyFileSync(`config/gate/${file}`, path.join(repo, "config/gate", file));
  }
  writeFileSync(path.join(scripts, "quality-cache.sh"), "#!/bin/bash\necho fixture\n", { mode: 0o700 });
  const commands = [{ command: "pnpm test", status: "PASS", exitCode: 0 }];
  writeFileSync(path.join(bin, "docker"), `#!/bin/bash
case "$*" in
  "compose "*" config --format json") echo '{"name":"scopesigma-dev-nightly-fixture"}' ;;
  "compose "*" build quality"|"rm -f "*) ;;
  "compose "*" quality pnpm verify:tiered")
    while [[ "$1" != --volume ]]; do shift; done
    exported="\${2%:/gate-evidence}"
    evidence="$GATE_EVIDENCE"
    if [[ -z "$evidence" ]]; then
      for file in reports/private/gate/*/gate-exit; do evidence="\${file%/gate-exit}"; done
    fi
    ln -s /dev/full "$evidence/gate.log"
    echo '{"head":"${HEAD}","sourceRevision":"${HEAD}","sourceDirty":"false","tier":"full","result":"PASS","commands":${JSON.stringify(commands)}}' > "$exported/gate-run.json"
    echo '${JSON.stringify({ sourceRevision: HEAD, commands })}' > "$exported/verification-run.json"
    echo "Compose passed" ;;
  *) exit 9 ;;
esac
`, { mode: 0o700 });
  const result = run(evidencePath === "absolute" ? { GATE_EVIDENCE: path.join(worktree, "absolute evidence") } : {});
  expect(result.status, result.stderr + result.stdout).toBe(1);
  const runDirectory = path.join(state, "runs", readdirSync(path.join(state, "runs"))[0]!);
  expect(body()).toMatch(/Failing command: `[^\n]*gate wrapper exit 1/);
  const record = JSON.parse(readFileSync(path.join(runDirectory, "evidence/gate-run.json"), "utf8"));
  const manifest = JSON.parse(readFileSync(path.join(runDirectory, "evidence/verification-run.json"), "utf8"));
  expect(record).toMatchObject({ result: "FAIL", commands, error: expect.stringContaining("gate wrapper exit 1") });
  expect(manifest.commands).toEqual(commands);
  expect(body()).toContain(`Failing command: \`${record.error}\``);
  expect(body()).toContain("Compose passed");
  expect(body()).toContain("gate.log: ENOSPC");
  expect(issueCalls()).toEqual([expect.stringContaining(record.error)]);
});

it("reports a generic gate cause when no failure evidence is available", () => {
  expect(run({ FAKE_GATE_NO_EVIDENCE: "1" }).status).toBe(1);
  expect(body()).toContain("Failing command: `Gate failed without a recorded cause`");
  expect(nightlyReport()).toMatchObject({ result: "FAIL", missingResultSources: ["verification-run.json", "gate-run.json"] });
  expect(nightlyMarkdown()).toContain("Missing gate results: verification-run.json");
});

it("comments on the first open gate-red issue when several are open", () => {
  const result = run({ FAKE_GATE_EXIT: "1", FAKE_OPEN_ISSUE: "12" });
  expect(result.status).toBe(1);
  expect(issueCalls()).toEqual([expect.stringMatching(/^gh issue comment 12 --body-file /)]);
});

it("keeps the worktree and its .env when teardown fails, reports the cleanup phase and does not record a pass", () => {
  const result = run({ FAKE_DESTROY_EXIT: "1" });
  expect(result.status).toBe(1);
  expect(existsSync(path.join(worktree, ".env"))).toBe(true);
  expect(calls()).not.toMatch(/worktree remove/);
  expect(existsSync(path.join(state, "cleanup-pending"))).toBe(true);
  expect(lastPass()).toBeNull();
  expect(issueCalls()).toEqual([expect.stringMatching(/--title Nightly full gate red on main \w+: cleanup phase failed/)]);
  expect(body()).toContain("Failed phase: `cleanup`");
  expect(body()).toContain("volume in use");
});

it("reports both phases when the gate and the teardown fail", () => {
  const result = run({ FAKE_GATE_EXIT: "1", FAKE_DESTROY_EXIT: "1" });
  expect(result.status).toBe(1);
  expect(issueCalls()).toHaveLength(1);
  expect(body()).toContain("Failed phase: `gate`");
  expect(body()).toContain("Failed phase: `cleanup`");
  expect(existsSync(worktree)).toBe(true);
});

it("retries a pending cleanup before the unchanged-head skip", () => {
  expect(run({ FAKE_DESTROY_EXIT: "1" }).status).toBe(1);
  writeFileSync(path.join(state, "last-full-audit-pass"), `${HEAD}\n`);
  rmSync(path.join(temporary, "calls"));
  const retry = run();
  expect(retry.status, retry.stderr).toBe(0);
  expect(calls().split("\n")[0]).toBe("env destroy --keep-build-cache");
  expect(existsSync(worktree)).toBe(false);
  expect(existsSync(path.join(state, "cleanup-pending"))).toBe(false);
  expect(retry.stdout).toMatch(/Skip: origin\/main .* already passed/);
});

it("stops and reports again when the pending cleanup still fails", () => {
  expect(run({ FAKE_DESTROY_EXIT: "1" }).status).toBe(1);
  rmSync(path.join(temporary, "calls"));
  const retry = run({ FAKE_DESTROY_EXIT: "1" });
  expect(retry.status).toBe(1);
  expect(calls()).not.toMatch(/fetch|worktree add|^gate /m);
  expect(issueCalls()).toEqual([expect.stringMatching(/cleanup phase failed/)]);
  expect(existsSync(path.join(worktree, ".env"))).toBe(true);
});

it.each([
  { day: "a weekday", sunday: false },
  { day: "Sunday", sunday: true },
])("prints every mutating step in a dry run on $day without creating anything", ({ sunday }) => {
  const result = run({ NIGHTLY_SIMULATE: "pass", ...(sunday ? { FAKE_WEEKDAY: "7" } : {}) }, ["--dry-run"]);
  expect(result.status, result.stderr).toBe(0);
  const paretoStep = expect.stringMatching(/^DRY-RUN: .*gate-pareto\.mjs /);
  expect(result.stdout.split("\n").filter(line => line.startsWith("DRY-RUN: "))).toEqual([
    `DRY-RUN: git -C ${repo} worktree add --detach ${worktree} ${HEAD}`,
    `DRY-RUN: (in ${worktree}) scripts/isolated-dev-env.sh init`,
    `DRY-RUN: flock -w 7200 ${path.join(temporary, "gate.lock")}`,
    `DRY-RUN: (in ${worktree}) env GATE_NIGHTLY_BUDGET_DRIFT=1 scripts/gate.sh --base ${HEAD} --full`,
    expect.stringMatching(/DRY-RUN: .*scripts\/nightly-axe-audit.sh .*\/axe$/),
    expect.stringMatching(/^DRY-RUN: .*nightly-report\.mjs relabel /),
    `DRY-RUN: (in ${worktree}) scripts/isolated-dev-env.sh destroy --keep-build-cache`,
    `DRY-RUN: git -C ${repo} worktree remove --force ${worktree}`,
    expect.stringMatching(/^DRY-RUN: .*nightly-report\.mjs report /),
    `DRY-RUN: record last full pass ${HEAD}`,
    ...(sunday ? [paretoStep] : []),
    `DRY-RUN: (in ${repo}) scripts/dev/task-cleanup.sh --sweep --remote --dry-run`,
    `DRY-RUN: (in ${repo}) scripts/dev/task-cleanup.sh --sweep --remote`,
  ]);
  expect(calls()).not.toMatch(/worktree add|^env |^gate |^gh /m);
  expect(existsSync(worktree)).toBe(false);
  expect(lastPass()).toBeNull();
});

it("does not overlap itself", async () => {
  mkdirSync(state, { recursive: true });
  const holder = spawn("flock", [path.join(state, "nightly.lock"), "sleep", "5"]);
  try {
    await new Promise(resolve => setTimeout(resolve, 300));
    const result = run();
    expect(result.status).toBe(0);
    expect(result.stdout).toMatch(/Skip: another nightly gate holds/);
    expect(calls()).toBe("");
  } finally { holder.kill(); }
});

it("refuses a worktree location inside the checkout and unknown options", () => {
  const inside = run({ NIGHTLY_STATE_DIR: path.join(repo, "nightly") });
  expect(inside.status).not.toBe(0);
  expect(inside.stderr).toMatch(/outside the checkout/);
  const unknown = run({}, ["--now"]);
  expect(unknown.status).not.toBe(0);
  expect(unknown.stderr).toMatch(/Usage/);
});

it("does not let a failed init block later nights: the uninitialized worktree is removed and the next run proceeds", () => {
  expect(run({ FAKE_INIT_EXIT: "1" }).status).toBe(1);
  expect(existsSync(worktree)).toBe(false);
  expect(existsSync(path.join(state, "cleanup-pending"))).toBe(false);
  rmSync(path.join(temporary, "calls"));
  const next = run();
  expect(next.status, next.stderr + next.stdout).toBe(0);
  expect(lastPass()).toBe(HEAD);
});

it("removes a left-over worktree without an initialized environment instead of trying to destroy it", () => {
  mkdirSync(path.join(worktree, "scripts"), { recursive: true });
  const result = run();
  expect(result.status, result.stderr + result.stdout).toBe(0);
  expect(calls().split("\n").filter(line => line.startsWith("env "))).toEqual(["env init", "env destroy --keep-build-cache"]);
  expect(calls()).toContain(`worktree remove --force ${worktree}`);
  expect(lastPass()).toBe(HEAD);
});

it("keeps an initialized environment whose destroy fails, also on the retry", () => {
  expect(run({ FAKE_DESTROY_EXIT: "1" }).status).toBe(1);
  expect(run({ FAKE_DESTROY_EXIT: "1" }).status).toBe(1);
  expect(readFileSync(path.join(worktree, ".env"), "utf8")).toContain("# scopesigma-isolated-dev-env");
});

it("never opens a new issue when the issue lookup fails, and keeps the report for the next run", () => {
  const result = run({ FAKE_GATE_EXIT: "1", FAKE_OPEN_ISSUE: "12", FAKE_LIST_EXIT: "1" });
  expect(result.status).not.toBe(0);
  expect(issueCalls()).toEqual([]);
  expect(result.stderr).toMatch(/issue lookup failed.*issue-body\.md/);
  const kept = result.stderr.match(/(\S+issue-body\.md)/)![1]!;
  expect(readFileSync(kept, "utf8")).toContain("Failed phase: `gate`");
});

it("masks token-only URL userinfo in a failed fetch log", () => {
  writeFileSync(path.join(bin, "git"), readFileSync(path.join(bin, "git"), "utf8").replace('echo "fatal: unable to access origin" >&2', 'echo "fatal: unable to access https://ghp_secret999@github.com/rene-ullrich/ScopeDelta.git/" >&2'));
  expect(run({ FAKE_FETCH_EXIT: "128" }).status).toBe(1);
  expect(body()).not.toContain("ghp_secret999");
  expect(body()).toContain("https://***@github.com/rene-ullrich/ScopeDelta.git/");
});

it.each(["pass", "skip", "red"])("sweeps from the root after nightly cleanup on %s", kind => {
  if (kind === "skip") { mkdirSync(state, { recursive: true }); writeFileSync(path.join(state, "last-full-audit-pass"), HEAD); }
  const result = run(kind === "red" ? { FAKE_GATE_EXIT: "1" } : {});
  expect(result.status).toBe(kind === "red" ? 1 : 0);
  const lines = calls().split("\n").filter(line => line.startsWith("task-cleanup "));
  expect(lines).toEqual([`task-cleanup --sweep --remote --dry-run cwd=${repo}`, `task-cleanup --sweep --remote cwd=${repo}`]);
  if (kind !== "skip") expect(calls().indexOf("env destroy")).toBeLessThan(calls().indexOf("task-cleanup "));
  const runDirectory = readdirSync(path.join(state, "runs"))[0]!;
  expect(readFileSync(path.join(state, "runs", runDirectory, "task-cleanup.log"), "utf8")).toContain("sweep output");
});

it.each(["pass", "skip", "red"])("warns about sweep failure without changing the %s gate result or issues", kind => {
  if (kind === "skip") { mkdirSync(state, { recursive: true }); writeFileSync(path.join(state, "last-full-audit-pass"), HEAD); }
  const result = run({ FAKE_SWEEP_EXIT: "1", ...(kind === "red" ? { FAKE_GATE_EXIT: "1" } : {}) });
  expect(result.status).toBe(kind === "red" ? 1 : 0);
  expect(result.stderr).toContain("Warning: task cleanup sweep failed");
  expect(issueCalls()).toHaveLength(kind === "red" ? 1 : 0);
  if (kind === "red") expect(body()).not.toContain("Failed phase: `task-cleanup`");
});


it("reports a failing full audit, preserves evidence and does not cache the head", () => {
  const result = run({ FAKE_AUDIT_EXIT: "1", FAKE_OPEN_ISSUE: "12" });
  expect(result.status).toBe(1);
  expect(body()).toContain("Failed phase: `audit`");
  expect(body()).toContain("Failing command: `A2_AUDIT=nightly axe-`");
  expect(body()).toContain("full axe audit output");
  expect(reportLane("axe")).toMatchObject({
    status: "FAIL", tests: null, resultsMissing: true, missingResultSources: ["axe/playwright.json", "audit.log"],
  });
  expect(nightlyMarkdown()).toContain("| axe | FAIL | — | results missing (axe/playwright.json, audit.log) |");
  expect(issueCalls()).toEqual([expect.stringMatching(/^gh issue comment 12 --body-file /)]);
  expect(lastPass()).toBeNull();
  expect(existsSync(worktree)).toBe(false);
  const directory = readdirSync(path.join(state, "runs"))[0]!;
  expect(readFileSync(path.join(state, "runs", directory, "axe/summary.json"), "utf8")).toContain("synthetic audit evidence");
});

it("runs the audit even when the full gate fails and reports both failures", () => {
  expect(run({ FAKE_GATE_EXIT: "1", FAKE_AUDIT_EXIT: "1" }).status).toBe(1);
  expect(body()).toContain("Failed phase: `gate`");
  expect(body()).toContain("Failed phase: `audit`");
  expect(lastPass()).toBeNull();
});

it("does not accept a historical pre-audit full-gate pass", () => {
  mkdirSync(state, { recursive: true }); writeFileSync(path.join(state, "last-full-pass"), HEAD);
  expect(run().status).toBe(0);
  expect(calls()).toMatch(/^audit /m);
  expect(lastPass()).toBe(HEAD);
});

it("reports an unopenable host gate lock as the lock phase and still destroys the environment", () => {
  const result = run({ NIGHTLY_GATE_LOCK: path.join(temporary, "missing-folder", "gate.lock") });
  expect(result.status).toBe(1);
  expect(body()).toContain("Failed phase: `lock`");
  expect(calls()).not.toMatch(/^(gate|audit) /m);
  expect(calls()).toContain("env destroy --keep-build-cache");
  expect(existsSync(worktree)).toBe(false);
  expect(lastPass()).toBeNull();
});

it.each([""])("reports a failed performance lane to gate-red (open issue=%s)", existing => {
  expect(run({ FAKE_GATE_EXIT: "1", FAKE_F19_FAIL: "1", FAKE_OPEN_ISSUE: existing }).status).toBe(1);
  expect(body()).toContain("Failing command: `pnpm test / f19-budgets (performance lane)`");
  if (existing) expect(issueCalls()).toEqual([expect.stringMatching(/^gh issue comment 12 --body-file /)]);
  else expect(issueCalls()[0]).toContain("gate phase failed (pnpm test / f19-budgets (performance lane))");
  expect(lastPass()).toBeNull();
});

it("nightly axe selector covers every axe partition, including Diagnosis (#275)", () => {
  const script = readFileSync(path.resolve("scripts/nightly-axe-audit.sh"), "utf8");
  const selection = script.match(/pnpm exec playwright test --config \S+ (.*?) --project chromium\b/);
  expect(selection, "nightly Playwright invocation").not.toBeNull();
  const filters = selection![1]!.trim().split(/\s+/).map(pattern => new RegExp(pattern));
  const partitions = readdirSync("tests/e2e").filter(file => /^axe-.+\.spec\.ts$/.test(file));
  expect(partitions).toContain("axe-diagnosis.spec.ts");
  for (const file of partitions) {
    expect(filters.some(filter => filter.test(path.resolve("tests/e2e", file))), file).toBe(true);
  }
});

it("reports the real failure after a planned partial-coverage aggregate", () => {
  expect(run({ FAKE_GATE_EXIT: "1", FAKE_PARTIAL_COVERAGE: "1" }).status).toBe(1);
  expect(body()).toContain("Failing command: `pnpm build`");
  expect(issueCalls()[0]).toContain("gate phase failed (pnpm build)");
});

it("retries nightly resource errors once at minimum workers and reports only the runner label", () => {
  const result = run({ FAKE_RESOURCE_ERROR: "1" });
  expect(result.status).toBe(1);
  const calls = readFileSync(path.join(temporary, "calls"), "utf8");
  expect(calls.match(/^gate --base .* --full$/gm)).toHaveLength(2);
  expect(calls).toContain("issue create --label gate-runner-error");
  expect(calls).not.toContain("issue create --label gate-red");
});

it("allows a nightly full pass after the minimum-worker retry", () => {
  const result = run({ FAKE_RESOURCE_ERROR: "1", FAKE_RESOURCE_RECOVERS: "1" });
  expect(result.status, result.stderr).toBe(0);
  expect(readFileSync(path.join(state, "last-full-audit-pass"), "utf8")).toBe(HEAD + "\n");
});

it("isolates each failure once, carries selection into gate-red and still exits red", () => {
  mkdirSync(state, { recursive: true });
  writeFileSync(path.join(state, "last-full-audit-pass"), GREEN);
  const result = run({ FAKE_GATE_EXIT: "1", FAKE_NIGHTLY_FAILURES: "1" });
  expect(result.status, result.stderr).toBe(1);
  expect(lastPass()).toBe(GREEN);
  expect(calls().split("\n").filter(line => line.startsWith("relabel "))).toEqual([
    "relabel src/domain/example.test.ts ^suite handles \\[input\\]$",
    "relabel src/domain/other.test.ts ^still fails$",
  ]);
  const runs = path.join(state, "runs");
  const report = JSON.parse(readFileSync(path.join(runs, readdirSync(runs)[0]!, "nightly-report.json"), "utf8"));
  expect(report).toMatchObject({
    result: "FAIL",
    suspects: [{ sha: HEAD, parent: GREEN }],
    lanes: expect.arrayContaining([{ lane: "unit", status: "FAIL", durationMs: 3000, tests: 2, budgetMs: 4000 }]),
    failures: [
      { ...flaky, tier: "core", label: "flaky under load", changeGateSelection: [{ sha: HEAD, tier: "change", selected: true }] },
      { tier: "select", label: "fails alone", changeGateSelection: [{ sha: HEAD, tier: "change", selected: false }] },
    ],
  });
  expect(body()).toContain(HEAD);
  expect(body()).toContain("core · flaky under load");
  expect(body()).toContain("select · fails alone");
  expect(issueCalls()).toHaveLength(1);
});

it.each(["", "42"])("publishes gate-red with 40 browser failures, 58 suspects and a large log (issue %j)", existing => {
  mkdirSync(state, { recursive: true });
  writeFileSync(path.join(state, "last-full-audit-pass"), GREEN);
  const result = run({ FAKE_GATE_EXIT: "1", FAKE_BROWSER_RESULTS: "widespread", FAKE_OPEN_ISSUE: existing });
  expect(result.status, result.stderr).toBe(1);
  expect(issueCalls()).toEqual([expect.stringContaining(existing ? "issue comment 42" : "issue create --label gate-red")]);
  expect(Buffer.byteLength(body())).toBeLessThan(50_000);
  expect(body()).toContain("filter change 01 · chromium · select");
  expect(body()).toContain("30 more failures, see");
  expect(body()).toContain("46 more suspect commits, see");
  expect(body()).toContain(path.join(reportDirectory(), "nightly-report.md"));
  expect(body()).toContain("Issue output truncated.");
  expect(Buffer.byteLength(nightlyMarkdown())).toBeGreaterThan(65_536);
  expect(nightlyReport()).toMatchObject({ result: "FAIL" });
  expect(nightlyReport().failures).toHaveLength(40);
  expect(nightlyReport().suspects).toHaveLength(58);
  expect(calls().match(/^browser relabel /gm)).toHaveLength(5);
  expect(nightlyReport().failures.slice(5).map((row: { label: string }) => row.label))
    .toEqual(Array(35).fill("not relabeled: cap reached"));
});

it("stops relabeling when the time budget expires before the rerun count cap", () => {
  const clock = path.join(temporary, "relabel-clock.cjs");
  // Advance the relabel CLI's monotonic clock after the first Compose rerun.
  writeFileSync(clock, `
    const { existsSync } = require("node:fs");
    Object.defineProperty(performance, "now", {
      value: () => existsSync(${JSON.stringify(path.join(temporary, "relabel-clock-expired"))}) ? 310_000 : 0,
    });
  `);
  const result = run({ FAKE_GATE_EXIT: "1", FAKE_BROWSER_RESULTS: "widespread", FAKE_RELABEL_CLOCK: "1", NODE_OPTIONS: `--require=${clock}` });
  expect(result.status, result.stderr).toBe(1);
  expect(calls().match(/^browser relabel /gm)).toHaveLength(1);
  expect(nightlyReport().failures.slice(1).map((row: { label: string }) => row.label))
    .toEqual(Array(39).fill("not relabeled: cap reached"));
  expect(issueCalls()).toEqual([expect.stringContaining("issue create --label gate-red")]);
});

it("keeps relabels and logs a warning when selector stdout is invalid JSON", () => {
  mkdirSync(state, { recursive: true });
  writeFileSync(path.join(state, "last-full-audit-pass"), GREEN);
  const result = run({ FAKE_GATE_EXIT: "1", FAKE_NIGHTLY_FAILURES: "1", FAKE_SELECTION_NOISE: "1" });
  expect(result.status, result.stderr).toBe(1);
  expect(result.stderr).not.toContain("nightly relabel failed");
  expect(readFileSync(path.join(reportDirectory(), "relabel.log"), "utf8")).toContain("selection replay was unavailable");
  expect(nightlyReport().failures[0]).toMatchObject({ label: "flaky under load", changeGateSelection: [{ selected: null }] });
});

it("lists a flake after three distinct UTC nights in seven days and opens only gate-red", () => {
  const runs = path.join(state, "runs");
  for (const [daysAgo, suffix] of [[1, "first"], [1, "repeat"], [6, "boundary"], [7, "expired"]] as const) {
    const date = new Date(Date.now() - daysAgo * 86_400_000).toISOString().slice(0, 10).replaceAll("-", "");
    const run = path.join(runs, `${date}T000000Z-${suffix}`);
    mkdirSync(run, { recursive: true });
    writeFileSync(path.join(run, "nightly-report.json"), JSON.stringify({ failures: [{ ...flaky, label: "flaky under load" }] }));
  }
  const result = run({ FAKE_GATE_EXIT: "1", FAKE_NIGHTLY_FAILURES: "1" });
  expect(result.status, result.stderr).toBe(1);
  const current = readdirSync(runs).sort().at(-1)!;
  const report = JSON.parse(readFileSync(path.join(runs, current, "nightly-report.json"), "utf8"));
  expect(report.needsTicket).toEqual([{ ...flaky, nights: [expect.any(String), expect.any(String), expect.any(String)] }]);
  expect(body()).toContain("flaky on 3 of the last seven UTC nights");
  expect(issueCalls()).toEqual([expect.stringContaining("--label gate-red")]);
});


it.each(["json", "log"])("isolates a helper-declared axe failure from %s evidence and leaves the night red", evidence => {
  const result = run({ FAKE_AXE_FAILURE: "1", FAKE_AUDIT_EXIT: "1", FAKE_AXE_EVIDENCE: evidence });
  expect(result.status, result.stderr).toBe(1);
  expect(lastPass()).toBeNull();
  const reruns = calls().split("\n").filter(line => line.startsWith("browser relabel "));
  expect(reruns).toEqual([expect.stringContaining("A2_AUDIT=nightly")]);
  expect(reruns[0]).toContain("--project chromium --workers 1 --retries 0");
  expect(reruns[0]).toContain("tests/e2e/axe-smoke\\.spec\\.ts$");
  expect(reruns[0]).toContain("--grep ^chromium axe-smoke\\.spec\\.ts " + axeTitle);
  expect(body()).toContain("tests/e2e/axe-smoke.spec.ts · " + axeTitle + " · chromium");
  expect(body()).toContain("nightly · flaky under load");
  expect(reportLane("axe").tests).toBe(12);
  expect(body()).toContain(evidence === "json" ? "details unavailable: audit.log" : "| axe | FAIL | 60.0 s | 12 | 1200.0 s |");
  expect(issueCalls()).toHaveLength(1);
});

it.each(["recorded", "recorded-partial"])("recovers browser counts and the failed case from list output with %s evidence", evidence => {
  const result = run({ FAKE_GATE_EXIT: "1", FAKE_BROWSER_RESULTS: evidence });
  expect(result.status, result.stderr).toBe(1);
  expect(calls().split("\n").filter(line => line.startsWith("browser relabel "))).toEqual([
    expect.stringContaining("--grep ^chromium m6-user-guide\\.spec\\.ts User guide walkthrough at laptop(?: @[^ ]+)*$"),
  ]);
  expect(reportLane("e2e").tests).toBe(2);
  const partial = evidence === "recorded-partial";
  expect(body()).toContain(partial ? "details unavailable: browser-result.json" : "| e2e | FAIL | — | 2 | — |");
  expect(reportLane("e2e").missingResultSources).toEqual(partial ? ["browser-result.json"] : undefined);
  expect(body()).toContain("User guide &gt; walkthrough at laptop · chromium · select · flaky under load");
});

it("reports results missing when the browser command ran without a result", () => {
  expect(run({ FAKE_GATE_EXIT: "1", FAKE_BROWSER_RESULTS: "missing" }).status).toBe(1);
  const sources = ["browser-result.json", "e2e.log"];
  const row = "| e2e | FAIL | — | results missing (browser-result.json, e2e.log) | — |";
  expect(reportLane("e2e")).toMatchObject({ status: "FAIL", tests: null, resultsMissing: true, missingResultSources: sources });
  expect(nightlyMarkdown()).toContain(row);
  expect(body()).toContain(row);
});

it("names unavailable browser failure evidence when the log still has a count", () => {
  const directory = path.join(state, "runs/20261202T010000Z");
  const archive = path.join(directory, "evidence");
  const lanes = path.join(archive, "lanes");
  mkdirSync(lanes, { recursive: true });
  writeFileSync(path.join(archive, "verification-run.json"), JSON.stringify({ commands: [
    { command: contract.browser.test, status: "FAIL" },
  ] }));
  writeFileSync(path.join(lanes, "browser-result.json"), "");
  writeFileSync(path.join(lanes, "e2e.log"), [
    "$ pnpm test:e2e:gate", "Running 573 tests using 5 workers", "  1 failed", "  572 passed (5.3m)",
  ].join("\n"));
  const result = spawnSync(process.execPath, ["scripts/dev/nightly-report.mjs", "report", directory, archive, HEAD, "", "FAIL", "gate"],
    { encoding: "utf8" });
  expect(result.status, result.stderr).toBe(0);
  expect(reportLane("e2e")).toMatchObject({
    tests: 573, resultsMissing: true, missingResultSources: ["browser-result.json", "e2e.log"],
  });
  expect(nightlyMarkdown()).toContain("| e2e | FAIL | — | 573 (failure results missing: browser-result.json, e2e.log) | — |");
});

it.each(["import", "nested", "json"])("labels a Vitest %s suite failure without launching a rerun", failure => {
  const result = run({ FAKE_GATE_EXIT: "1", FAKE_SUITE_FAILURE: failure });
  expect(result.status, result.stderr).toBe(1);
  expect(calls()).not.toMatch(/^relabel /m);
  expect(body()).toContain("suite failure (rerun unavailable)");
  expect(body()).toContain("src/domain/other.test.ts");
  expect(lastPass()).toBeNull();
});

it.each(["chromium", contract.browser.longWorkflowsProject])("replays editing selection per test from the %s archive", project => {
  const file = "tests/e2e/editing.spec.ts";
  const inventory = [
    { lane: "e2e", file, project, name: "approved Legacy and Direct help with field errors at desktop (mocked responses)", tags: [] },
    { lane: "e2e", file, project, name: "safe item, estimate, resource, phase and retirement editing at laptop", tags: ["@core"] },
    { lane: "e2e", file: "tests/e2e/editor-session-guard.spec.ts", project: "chromium",
      name: "outside navigation asks for a dirty editor and leaves a clean editor at once", tags: ["@smoke"] },
  ];
  const result = spawnSync(process.execPath, ["--import", "tsx", "scripts/dev/nightly-report.mjs", "select"], {
    encoding: "utf8",
    input: JSON.stringify({
      suspects: [
        { sha: HEAD, parent: GREEN, paths: ["src/features/editing/api.ts"] },
        { sha: GREEN, parent: "b".repeat(40), paths: [file] },
      ],
      inventory,
      failures: inventory,
    }),
  });
  expect(result.status, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout)).toEqual([
    { sha: HEAD, tier: "change", selected: [false, true, true] },
    { sha: GREEN, tier: "change", selected: [true, true, true] },
  ]);
});

it.each([
  { scenario: "complete", source: null, tests: 5486 },
  { scenario: "unit log omitted", source: "unit.log", tests: null },
  { scenario: "unit log truncated after retry starts", source: "unit.log", tests: null },
  { scenario: "recovery JSON omitted", source: "recovery-vitest.json", tests: null },
  { scenario: "recovery never ran", source: null, tests: 5381 },
  { scenario: "F-19 JSON omitted", source: "f19-vitest.json", tests: null },
])("reports the lane count when archived evidence is $scenario", ({ scenario, source, tests }) => {
  const directory = path.join(state, "runs/20261202T010000Z");
  const archive = path.join(directory, "evidence");
  const lanes = path.join(archive, "lanes");
  mkdirSync(lanes, { recursive: true });
  writeFileSync(path.join(archive, "verification-run.json"), JSON.stringify({ commands: [
    { command: contract.testCommand, status: "PASS", steps: [
      { ...contract.testSteps.unit, status: "PASS" },
      { ...contract.testSteps.f19, status: "PASS" },
    ] },
    { command: contract.recoveryCommand, lane: "unit", status: scenario === "recovery never ran" ? "NOT_RUN" : "PASS" },
  ] }));
  const unitCommand = "$ pnpm test --exclude src/verification/lane-budgets.test.ts\n";
  if (scenario !== "unit log omitted") {
    const summary = "[unit total] files=318 tests=5381 passed=5381 failed=0 durationMs=315825\n";
    const retry = scenario === "unit log truncated after retry starts" ? unitCommand + "RUN  v4.1.12 /app\n" : "";
    writeFileSync(path.join(lanes, "unit.log"), unitCommand + summary + retry);
  }
  if (source !== "recovery-vitest.json" && scenario !== "recovery never ran") {
    writeFileSync(path.join(lanes, "recovery-vitest.json"), JSON.stringify({
      numTotalTests: 106, numPassedTests: 105, numFailedTests: 0, numPendingTests: 1, numTodoTests: 0, testResults: [],
    }));
  }
  if (source !== "f19-vitest.json") {
    writeFileSync(path.join(lanes, "f19-vitest.json"), JSON.stringify({
      numTotalTests: 8, numPassedTests: 8, numFailedTests: 0, numPendingTests: 0, numTodoTests: 0, testResults: [],
    }));
  }
  const result = spawnSync(process.execPath, ["scripts/dev/nightly-report.mjs", "report", directory, archive, HEAD, "", "PASS"],
    { encoding: "utf8" });
  expect(result.status, result.stderr).toBe(0);
  const report = JSON.parse(readFileSync(path.join(directory, "nightly-report.json"), "utf8"));
  expect(report.result).toBe("PASS");
  const lane = source === "f19-vitest.json" ? "f19" : "unit";
  const row = report.lanes.find((row: { lane: string }) => row.lane === lane);
  expect(row).toMatchObject({ status: "PASS", tests });
  expect(row.resultsMissing).toBe(source ? true : undefined);
  expect(row.missingResultSources).toEqual(source ? [source] : undefined);
  const markdown = readFileSync(path.join(directory, "nightly-report.md"), "utf8");
  const known = source === "unit.log" ? 105 : source === "recovery-vitest.json" ? 5381 : 0;
  const reportedTests = known ? `at least ${known} (results incomplete)` : source ? `results missing (${source})` : tests;
  expect(markdown).toContain(`| ${lane} | PASS | — | ${reportedTests} | — |`);
});

function archivedReport(files: Record<string, unknown>, phases = ["gate", "audit"]) {
  const directory = path.join(state, "runs/20261202T010000Z");
  const archive = path.join(directory, "evidence");
  mkdirSync(archive, { recursive: true });
  for (const [file, content] of Object.entries(files)) {
    if (content === undefined) continue;
    const target = path.join(directory, file);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, typeof content === "string" ? content : JSON.stringify(content));
  }
  const result = spawnSync(process.execPath, [path.join(repo, "scripts/dev/nightly-report.mjs"), "report",
    directory, archive, HEAD, "", "FAIL", ...phases], { encoding: "utf8" });
  expect(result.status, result.stderr).toBe(0);
  const report = nightlyReport();
  expect(report.result).toBe("FAIL");
  return report;
}

const snapshotStates = ["absent", "empty", "truncated", "partial", "overlap"] as const;
const archiveFile = (file: string) => "evidence/" + file;
const laneFile = (file: string) => archiveFile("lanes/" + file);
const verificationRecord = archiveFile("verification-run.json");
const wrapperRecord = archiveFile("gate-run.json");
const reportState = (state: typeof snapshotStates[number], partial: unknown, complete: unknown) =>
  ({ absent: undefined, empty: "", truncated: '{"unfinished":', partial, overlap: complete })[state];

const vitestResult = (file: string, total: number, names: string[]) => ({
  numTotalTests: total, numPassedTests: total - 2, numFailedTests: 2,
  numFailedTestSuites: 1, numPendingTests: 0, numTodoTests: 0,
  testResults: names.length ? [{
    name: "/app/" + file, status: "failed", message: "",
    assertionResults: names.map(fullName => ({ fullName, status: "failed" })),
  }] : [],
});
const vitestFailureLog = (file: string, total: number, names: string[]) => [
  "⎯⎯⎯ Failed Tests 2 ⎯⎯⎯",
  ...names.map(name => ` FAIL  |serial| ${file} > fixture > ${name}`),
  `      Tests  2 failed | ${total - 2} passed (${total})`,
].join("\n");

it.each(snapshotStates)("preserves grouped unit totals and identifies missing cases with a %s unit log", state => {
  const file = "src/domain/example.test.ts";
  const command = "$ pnpm test --exclude src/verification/lane-budgets.test.ts";
  const summary = "[unit total] files=318 tests=5415 passed=5407 failed=2 durationMs=315825";
  const failure = ` FAIL  |pure| ${file} > fixture > first case`;
  const log = { absent: undefined, empty: "", truncated: [command, failure].join("\n"),
    partial: [command, failure, summary].join("\n"),
    overlap: [command, failure, failure, ` FAIL  |pure| ${file} > fixture > second case`, summary].join("\n") }[state];
  const report = archivedReport({
    [verificationRecord]: { commands: [{ command: contract.testCommand, status: "FAIL" }] },
    [laneFile("unit.log")]: log,
  });
  const named = state === "overlap" ? ["fixture first case", "fixture second case"]
    : state === "partial" || state === "truncated" ? ["fixture first case"] : [];
  expect(report.failures.map((row: { name: string }) => row.name)).toEqual(named);
  expect(reportLane("unit").tests).toBe(state === "partial" || state === "overlap" ? 5409 : null);
  expect(reportLane("unit").missingResultSources?.includes("unit.log") ?? false).toBe(state !== "overlap");
  expect(nightlyMarkdown().includes("details unavailable: unit.log")).toBe(state !== "overlap");
});

it.each(["f19", "recovery"].flatMap(lane => snapshotStates.map(state => ({ lane, state }))))(
  "reconciles $lane cases when the JSON is $state", ({ lane, state }) => {
    const f19 = lane === "f19";
    const file = f19 ? "src/verification/lane-budgets.test.ts" : "tests/recovery/database-recovery.test.ts";
    const source = `${lane}-vitest.json`;
    const total = f19 ? 24 : 105;
    const report = archivedReport({
      [verificationRecord]: { commands: [f19
        ? { command: contract.testCommand, status: "FAIL", steps: [{ ...contract.testSteps.f19, status: "FAIL" }] }
        : { command: contract.recoveryCommand, status: "FAIL" }] },
      [laneFile(source)]: reportState(state, vitestResult(file, total, []), vitestResult(file, total, ["fixture first case", "fixture JSON case"])),
      [laneFile(f19 ? "f19.log" : "unit.log")]: (f19 ? "" : "$ pnpm test:recovery --reporter=default\n")
        + vitestFailureLog(file, total, state === "overlap" ? ["first case", "log case"] : ["first case", "second case"]),
    });
    const names = state === "overlap" ? ["fixture first case", "fixture JSON case", "fixture log case"]
      : ["fixture first case", "fixture second case"];
    expect(report.failures).toHaveLength(names.length);
    for (const name of names) {
      expect(report.failures).toContainEqual(expect.objectContaining({ lane, file, name, tier: "select", label: "rerun unavailable" }));
      expect(nightlyMarkdown()).toContain(`${name} · select · rerun unavailable`);
    }
    expect(reportLane(f19 ? "f19" : "unit").tests).toBe(total);
    const incomplete = state === "partial" || state === "truncated";
    expect(reportLane(f19 ? "f19" : "unit").missingResultSources?.includes(source) ?? false).toBe(incomplete);
    expect(nightlyMarkdown().includes("details unavailable: " + source)).toBe(incomplete);
  },
);

const playwrightResult = (file: string, declaration: string, titles: string[]) => ({
  stats: { expected: 571, unexpected: 2, flaky: 0, skipped: 0 },
  suites: [{ title: file, file, specs: titles.map(title => ({
    title, tags: [], file: declaration, line: 175, column: 5,
    tests: [{ status: "unexpected", projectName: "chromium", results: [{ status: "failed" }] }],
  })) }],
});
it.each(["e2e", "axe"].flatMap(lane => snapshotStates.map(state => ({ lane, state }))))(
  "preserves $lane failures and totals with $state Playwright JSON", ({ lane, state }) => {
    const axe = lane === "axe";
    const file = axe ? "axe-smoke.spec.ts" : "editing.spec.ts";
    const declaration = axe ? "axe-workflows.ts" : file;
    const names = axe ? [axeTitle, "axe all screens and dialogs 1024 light", "axe all screens and dialogs 1440 light"] as const
      : ["approved Legacy and Direct help with field errors", "safe item and estimate editing", "workspace editor guard"] as const;
    const logNames = state === "overlap" ? [names[0], names[2]] : names.slice(0, 2);
    const source = axe ? "axe/playwright.json" : "browser-result.json";
    const report = archivedReport({
      [verificationRecord]: { commands: [{ command: contract.browser.test, status: axe ? "NOT_RUN" : "FAIL" }] },
      [axe ? source : laneFile(source)]: reportState(state, playwrightResult(file, declaration, [names[0]]),
        playwrightResult(file, declaration, names.slice(0, 2))),
      [axe ? "audit.log" : laneFile("e2e.log")]: [
        "  2 failed", ...logNames.map(name => `    [chromium] › ${declaration}:175:5 › ${name}`), "  571 passed (5.3m)",
      ].join("\n"),
    });
    const expected = state === "overlap" ? names : names.slice(0, 2);
    expect(report.failures).toHaveLength(expected.length);
    for (const name of expected) {
      expect(report.failures).toContainEqual(expect.objectContaining({
        lane, file: "tests/e2e/" + file, name, tier: axe ? "nightly" : "select", label: "rerun unavailable",
      }));
      expect(nightlyMarkdown()).toContain(name);
    }
    expect(reportLane(lane).tests).toBe(573);
  },
);

it.each(snapshotStates)("keeps failures and counts with %s relabel results", state => {
  const extra = { lane: "unit", file: "src/domain/other.test.ts", name: "recorded only during relabel" };
  const results = (rows: object[]) => ({ failures: rows, selection: [] });
  const report = archivedReport({
    [verificationRecord]: { commands: [{ command: contract.testCommand, status: "FAIL" }] },
    [laneFile("unit.log")]: [
      ` FAIL  |pure| ${flaky.file} > suite > handles [input]`,
      "[unit total] files=318 tests=5415 passed=5414 failed=1 durationMs=315825",
    ].join("\n"),
    "relabel.json": reportState(state, results([{ ...extra, label: "fails alone" }]),
      results([{ ...flaky, label: "flaky under load" }, { ...extra, label: "fails alone" }])),
  });
  expect(reportLane("unit").tests).toBe(5415);
  expect(report.failures).toHaveLength(state === "partial" || state === "overlap" ? 2 : 1);
  expect(report.failures).toContainEqual(expect.objectContaining({
    ...flaky, tier: "core", label: state === "overlap" ? "flaky under load" : "rerun unavailable",
  }));
  expect(nightlyMarkdown().includes("details unavailable: relabel.json")).toBe(state !== "overlap");
});

it.each([verificationRecord, wrapperRecord].flatMap(source => snapshotStates.map(state => ({ source, state }))))(
  "preserves command and test failures with $state $source", ({ source, state }) => {
    const unit = { command: contract.testCommand, status: "FAIL" };
    const build = { command: contract.browser.build, status: "FAIL" };
    const other = source === verificationRecord ? wrapperRecord : verificationRecord;
    const report = archivedReport({
      [other]: { commands: [unit] },
      [source]: reportState(state, { commands: [build, { command: contract.browser.test }] }, { commands: [unit, build] }),
      [laneFile("unit.log")]: [
        ` FAIL  |pure| ${flaky.file} > suite > handles [input]`,
        "[unit total] files=318 tests=5415 passed=5414 failed=1 durationMs=315825",
      ].join("\n"),
    });
    expect(report.failures).toHaveLength(1);
    expect(reportLane("unit").tests).toBe(5415);
    expect(report.failedCommands).toHaveLength(state === "partial" || state === "overlap" ? 2 : 1);
    expect(report.failedCommands).toContain(contract.testCommand);
    expect(nightlyMarkdown()).toContain(contract.testCommand);
    expect(report.missingResultSources?.includes(path.basename(source)) ?? false).toBe(state !== "overlap");
  },
);

it.each(["absent", "empty", "truncated", "partial"] as const)(
  "preserves the F-19 summary count when its log is %s and names the missing failure details", state => {
    const file = "src/verification/lane-budgets.test.ts";
    const log = { absent: undefined, empty: "", truncated: "RUN  v4.1.12 /app", partial: vitestFailureLog(file, 23, ["only logged case"]) }[state];
    const report = archivedReport({
      [verificationRecord]: { commands: [
        { command: contract.testCommand, status: "FAIL", steps: [{ ...contract.testSteps.f19, status: "FAIL" }] },
      ] },
      [laneFile("f19-vitest.json")]: vitestResult(file, 24, []),
      [laneFile("f19.log")]: log,
    });
    expect(report.failures).toHaveLength(state === "partial" ? 1 : 0);
    expect(reportLane("f19")).toMatchObject({ tests: 24, missingResultSources: ["f19-vitest.json", "f19.log"] });
    expect(nightlyMarkdown()).toContain("details unavailable: f19-vitest.json, f19.log");
  },
);

it.each(["absent", "empty", "truncated", "partial"] as const)(
  "keeps the browser count from JSON when its log is %s", state => {
    const file = "editing.spec.ts";
    const names = ["keeps the selected row", "keeps the active editor"];
    const log = { absent: undefined, empty: "", truncated: "Running 573 tests using 5 workers",
      partial: "  1 failed\n    [chromium] › editing.spec.ts:175:5 › keeps draft changes\n  2 passed (8s)" }[state];
    const report = archivedReport({
      [verificationRecord]: { commands: [{ command: contract.browser.test, status: "FAIL" }] },
      [laneFile("browser-result.json")]: playwrightResult(file, file, names),
      [laneFile("e2e.log")]: log,
    });
    expect(reportLane("e2e").tests).toBe(573);
    expect(report.failures).toHaveLength(state === "partial" ? 3 : 2);
    expect(nightlyMarkdown().includes("details unavailable: e2e.log")).toBe(state === "partial" || state === "truncated");
  },
);

it.each([true, false])("accounts for a failed Vitest suite with file row present=%s", fileRow => {
  const file = "src/domain/other.test.ts";
  const report = archivedReport({
    [verificationRecord]: { commands: [{ command: contract.testCommand, status: "FAIL" }] },
    [laneFile("unit.log")]: [
      "$ pnpm test",
      ...(fileRow ? [` ❯  |serial| ${file} (0 test)`] : []),
      " Test Files  1 failed | 3 passed (4)",
      "      Tests  12 passed (12)",
      "[unit total] files=4 tests=12 passed=12 failed=0 durationMs=450",
    ].join("\n"),
  });
  expect(report.failures).toMatchObject(fileRow ? [{ lane: "unit", file, name: null, label: "suite failure (rerun unavailable)" }] : []);
  expect(reportLane("unit").missingResultSources).toEqual(fileRow ? undefined : ["unit.log"]);
  expect(nightlyMarkdown().includes("details unavailable: unit.log")).toBe(!fileRow);
  expect(reportLane("unit").tests).toBe(12);
});

it("detects missing unit failure details even when an earlier attempt identified a different failure", () => {
  const report = archivedReport({
    [verificationRecord]: { commands: [{ command: contract.testCommand, status: "FAIL" }] },
    [laneFile("unit.log")]: [
      "$ pnpm test",
      ` FAIL  |pure| ${flaky.file} > suite > handles [input]`,
      "$ pnpm test",
      " Test Files  1 failed | 3 passed (4)",
      "      Tests  1 failed | 11 passed (12)",
      "[unit total] files=4 tests=12 passed=11 failed=1 durationMs=450",
    ].join("\n"),
  });
  expect(report.failures).toMatchObject([flaky]);
  expect(reportLane("unit").missingResultSources).toContain("unit.log");
});

it("reports a lower bound when recovery starts but its command record and final results are missing", () => {
  const file = "tests/recovery/database-recovery.test.ts";
  const report = archivedReport({
    [verificationRecord]: { commands: [{ command: contract.testCommand, status: "PASS" }] },
    [laneFile("unit.log")]: [
      "$ pnpm test",
      "[unit total] files=318 tests=5381 passed=5381 failed=0 durationMs=315825",
      "$ pnpm test:recovery --reporter=default",
      ` FAIL  ${file} > recovery > restores a verified backup`,
    ].join("\n"),
  });
  expect(report.failures).toMatchObject([{ lane: "recovery", file, name: "recovery restores a verified backup" }]);
  expect(reportLane("unit")).toMatchObject({ tests: null, knownTests: 5382, missingResultSources: ["recovery-vitest.json"] });
  expect(nightlyMarkdown()).toContain("at least 5382 (results incomplete)");
});

it("keeps a recorded browser failure if a subsequent resource retry truncates the log", () => {
  const report = archivedReport({
    [verificationRecord]: { commands: [{ command: contract.browser.test, status: "FAIL" }] },
    [laneFile("e2e.log")]: [
      "$ pnpm test:e2e:gate", "Running 573 tests using 5 workers", "  1 failed",
      "    [chromium] › editing.spec.ts:175:5 › keeps the selected row", "  572 did not run",
      "$ pnpm test:e2e:gate", "Running 573 tests using 3 workers",
    ].join("\n"),
  });
  expect(report.failures).toContainEqual(expect.objectContaining({ name: "keeps the selected row", tier: "select" }));
  expect(reportLane("e2e")).toMatchObject({ tests: null, knownTests: 1, resultsMissing: true });
  expect(nightlyMarkdown()).toContain("details unavailable: e2e.log");
});
