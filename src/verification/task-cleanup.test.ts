import { spawnSync } from "node:child_process";
import { chownSync, chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { LIVE_PROJECT } from "./live-compose-project";

let temporary: string, repo: string, origin: string, bin: string, archive: string;
const git = (args: string[], cwd = repo) => {
  const result = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (result.status !== 0) throw new Error(result.stderr);
  return result.stdout.trim();
};
const write = (file: string, text: string) => { mkdirSync(path.dirname(file), { recursive: true }); writeFileSync(file, text); };
const run = (args: string[], extra: Record<string, string> = {}, cwd = repo, script = "scripts/dev/task-cleanup.sh") => spawnSync("bash", [path.join(repo, script), ...args], {
  cwd, encoding: "utf8", env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, SCOPESIGMA_EVIDENCE_DIR: archive, FAKE_DESTROY_LOG: path.join(temporary, "destroy.log"), NIGHTLY_STATE_DIR: path.join(temporary, "nightly"), ...extra },
});
const branchExists = (branch = "task/done") => git(["branch", "--list", branch]) !== "";
function task(branch = "task/done", merged = true, directory = path.join(temporary, branch.replaceAll("/", "-"))) {
  git(["worktree", "add", "-b", branch, directory, "main"]);
  write(path.join(directory, "task.txt"), branch);
  git(["add", "."], directory); git(["commit", "-m", "task"], directory);
  if (merged) { git(["merge", "--ff-only", branch]); git(["push", "origin", "main"]); }
  git(["push", "origin", branch]);
  return directory;
}
beforeEach(() => {
  temporary = mkdtempSync(path.join(tmpdir(), "scopesigma-task-cleanup-"));
  repo = path.join(temporary, "repo"); origin = path.join(temporary, "origin.git"); bin = path.join(temporary, "bin"); archive = path.join(temporary, "evidence");
  mkdirSync(repo); mkdirSync(bin);
  git(["init", "--bare", origin]); git(["init", "-b", "main"]);
  git(["config", "user.email", "test@example.invalid"]); git(["config", "user.name", "Test"]);
  write(path.join(repo, ".gitignore"), ".scopesigma-served-checkout\nreports/private/\nnode_modules/\n.env\n.env.*\n.next/\n*.tsbuildinfo\n");
  mkdirSync(path.join(repo, "scripts/dev"), { recursive: true });
  mkdirSync(path.join(repo, "scripts/lib"));
  copyFileSync("scripts/lib/served-checkout.sh", path.join(repo, "scripts/lib/served-checkout.sh"));
  write(path.join(repo, "scripts/lib/isolated-compose-ownership.sh"), readFileSync("scripts/lib/isolated-compose-ownership.sh", "utf8"));
  copyFileSync("scripts/dev/task-cleanup.sh", path.join(repo, "scripts/dev/task-cleanup.sh"));
  write(path.join(repo, "scripts/isolated-dev-env.sh"), `#!/bin/bash
[[ "$1" == destroy && "$2" == --worktree ]] && cd -- "$3" || exit 1
printf "%s|%s|%s\\n" "$*" "\${DOCKER_HOST:-unset}" "\${DOCKER_CONTEXT:-unset}" >> "$FAKE_DESTROY_LOG"
[ -z "\${FAKE_DESTROY_WRITE:-}" ] || { mkdir -p reports/private; echo late > "reports/private/$FAKE_DESTROY_WRITE"; }
[ -z "\${FAKE_DESTROY_RESTRICT:-}" ] || chmod 555 "$FAKE_DESTROY_RESTRICT"
exit "\${FAKE_DESTROY_EXIT:-0}"
`);
  git(["add", "."]); git(["commit", "-m", "initial"]); git(["remote", "add", "origin", origin]); git(["push", "-u", "origin", "main"]);
  writeFileSync(path.join(bin, "docker"), '#!/bin/bash\nprintf "%s\\n" "$*" >> "$FAKE_DOCKER_LOG"\nprintf "%s" "${FAKE_CONTAINERS:-}"\nexit "${FAKE_DOCKER_EXIT:-0}"\n', { mode: 0o700 });
  writeFileSync(path.join(bin, "gh"), '#!/bin/bash\n[ "${FAKE_GH_EXIT:-0}" = 0 ] || exit "$FAKE_GH_EXIT"\nprintf "%s" "${FAKE_PRS:-}"\n', { mode: 0o700 });
  process.env.FAKE_DOCKER_LOG = path.join(temporary, "docker.log");
});
afterEach(() => { rmSync(temporary, { recursive: true, force: true }); delete process.env.FAKE_DOCKER_LOG; });

it("keeps an unmerged branch and reports how many commits are ahead", () => {
  task("task/open", false);
  const result = run(["task/open"]);
  expect(result.status, result.stderr + result.stdout).toBe(1);
  expect(result.stdout).toContain("KEEP task/open: unmerged (1 commits ahead)");
  expect(branchExists("task/open")).toBe(true);
});

it("deletes a merged branch without a worktree but retains origin and tags by default", () => {
  const directory = task();
  const sha = git(["rev-parse", "task/done"]);
  git(["tag", "keep-tag", sha]); git(["worktree", "remove", directory]);
  const result = run(["task/done"]);
  expect(result.status, result.stderr + result.stdout).toBe(0);
  expect(result.stdout).toContain(`DELETE branch task/done ${sha}`);
  expect(branchExists()).toBe(false);
  expect(git(["ls-remote", "origin", "refs/heads/task/done"])).toContain(sha);
  expect(git(["rev-parse", "refs/tags/keep-tag"])).toBe(sha);
});

it.each([
  ["main", "protected branch"],
  ["HEAD", "protected branch"],
  ["task/fresh", "no own commits"],
  ["task/missing-log", "no reflog"],
])("keeps %s when sweeping: %s", (branch, reason) => {
  if (branch === "task/fresh" || branch === "task/missing-log") git(["branch", branch]);
  if (branch === "task/missing-log") rmSync(path.join(repo, ".git/logs/refs/heads", branch));
  const result = run(branch === "HEAD" ? ["HEAD"] : ["--sweep"]);
  expect(result.status).toBe(branch === "HEAD" ? 1 : 0);
  expect(result.stdout).toContain(`KEEP ${branch}: ${reason}`);
  expect(branchExists(branch === "HEAD" ? "main" : branch)).toBe(true);
});

it("keeps the main worktree even when it serves a merged task branch", () => {
  git(["checkout", "-b", "task/served"]);
  git(["commit", "--allow-empty", "-m", "own"]);
  git(["push", "origin", "HEAD:main"]);
  const result = run(["task/served"]);
  expect(result.status).toBe(1);
  expect(result.stdout).toContain("KEEP task/served: protected worktree");
  expect(existsSync(repo)).toBe(true);
  expect(branchExists("task/served")).toBe(true);
});

it("allows an explicitly named merged branch without a reflog", () => {
  git(["branch", "task/no-log"]); rmSync(path.join(repo, ".git/logs/refs/heads/task/no-log"));
  const result = run(["task/no-log"]);
  expect(result.status, result.stdout + result.stderr).toBe(0);
  expect(branchExists("task/no-log")).toBe(false);
});

it.each(["tracked", "untracked", "locked", "nightly"])("keeps a merged %s worktree", kind => {
  const directory = task("task/done", true, kind === "nightly" ? path.join(temporary, "nightly/task") : undefined);
  if (kind === "tracked") write(path.join(directory, "task.txt"), "edited");
  if (kind === "untracked") write(path.join(directory, "notes.txt"), "keep");
  if (kind === "locked") git(["worktree", "lock", directory]);
  const result = run(["task/done"]);
  expect(result.status).toBe(1);
  expect(result.stdout).toContain(`KEEP task/done: ${kind === "tracked" || kind === "untracked" ? "dirty" : kind}`);
  expect(existsSync(directory)).toBe(true);
  expect(branchExists()).toBe(true);
});

// Root bypasses chmod restrictions; the quality-container test below reruns these as node.
it.skipIf(process.getuid?.() === 0).each([0o555, 0o333, 0o666].flatMap(mode => [false, true].map(dryRun => ({ mode, dryRun }))))("permission check: keeps inaccessible evidence untouched (mode $mode, dry run: $dryRun; requires non-root)", ({ mode, dryRun }) => {
  const directory = task(), restricted = path.join(directory, "reports/private/sub"), evidence = path.join(restricted, "proof.txt");
  write(evidence, "keep"); write(path.join(directory, ".env"), isolatedEnv);
  const beforeTrees = git(["worktree", "list", "--porcelain"]), beforeRefs = git(["for-each-ref"]);
  chmodSync(restricted, mode);
  try {
    const result = run(["--sweep", ...(dryRun ? ["--dry-run"] : [])]);
    expect(result.status, result.stderr + result.stdout).toBe(0);
    expect(result.stdout).toContain(`KEEP task/done: foreign-owned files: ${restricted}`);
    expect(result.stdout).toContain("failures 0");
    expect(result.stdout).not.toMatch(/ARCHIVE |DESTROY |REMOVE worktree /);
    expect(existsSync(directory)).toBe(true);
    expect(branchExists()).toBe(true);
    expect(git(["for-each-ref"])).toBe(beforeRefs);
    expect(git(["worktree", "list", "--porcelain"])).toBe(beforeTrees);
    expect(existsSync(archive)).toBe(false);
    expect(existsSync(path.join(temporary, "destroy.log"))).toBe(false);
  } finally {
    if (existsSync(restricted)) chmodSync(restricted, 0o755);
  }
  expect(readFileSync(evidence, "utf8")).toBe("keep");
});

it.skipIf(process.getuid?.() === 0).each([false, true])("permission check: keeps a worktree whose parent directory is not writable (dry run: %s; requires non-root)", dryRun => {
  const parent = path.join(temporary, "locked-parent"); mkdirSync(parent);
  const directory = task("task/done", true, path.join(parent, "task-done")), evidence = path.join(directory, "reports/private/proof.txt");
  write(evidence, "keep");
  const beforeTrees = git(["worktree", "list", "--porcelain"]), beforeRefs = git(["for-each-ref"]);
  chmodSync(parent, 0o555);
  try {
    const result = run(["--sweep", ...(dryRun ? ["--dry-run"] : [])]);
    expect(result.status, result.stderr + result.stdout).toBe(0);
    expect(result.stdout).toContain(`KEEP task/done: foreign-owned files: ${parent} (parent not writable)`);
    expect(result.stdout).not.toMatch(/ARCHIVE |DESTROY |REMOVE worktree /);
    expect(readFileSync(evidence, "utf8")).toBe("keep");
    expect(git(["for-each-ref"])).toBe(beforeRefs);
    expect(git(["worktree", "list", "--porcelain"])).toBe(beforeTrees);
    expect(existsSync(archive)).toBe(false);
  } finally {
    chmodSync(parent, 0o755);
  }
});

it.skipIf(process.getuid?.() === 0)("permission check: rechecks permissions after Compose destroy and both archives (requires non-root)", () => {
  const directory = task(), restricted = path.join(directory, "reports/private/sub"), evidence = path.join(restricted, "proof.txt");
  write(evidence, "keep"); write(path.join(directory, ".env"), isolatedEnv);
  const beforeTrees = git(["worktree", "list", "--porcelain"]), beforeRefs = git(["for-each-ref"]);
  try {
    const result = run(["--sweep"], { FAKE_DESTROY_RESTRICT: "reports/private/sub" });
    expect(result.status, result.stderr + result.stdout).toBe(0);
    expect(result.stdout).toContain(`KEEP task/done: foreign-owned files: ${restricted}`);
    expect(result.stdout).toContain("DESTROY compose scopesigma-dev-test");
    expect(result.stdout).toContain(`ARCHIVE ${evidence}`);
    expect(result.stdout).not.toContain("REMOVE worktree ");
    expect(readFileSync(evidence, "utf8")).toBe("keep");
    expect(readFileSync(path.join(archive, "task-done/reports/private/sub/proof.txt"), "utf8")).toBe("keep");
    expect(branchExists()).toBe(true);
    expect(git(["for-each-ref"])).toBe(beforeRefs);
    expect(git(["worktree", "list", "--porcelain"])).toBe(beforeTrees);
  } finally {
    if (existsSync(restricted)) chmodSync(restricted, 0o755);
  }
});

// quality inherits USER root; run the real chmod cases as its existing node UID/GID
// rather than letting root's permission bypass turn the gate into skipped coverage.
it.runIf(process.getuid?.() === 0)("runs permission cases as node in the root quality container", () => {
  const childTemporary = mkdtempSync(path.join(tmpdir(), "permission-node-"));
  chownSync(childTemporary, 1000, 1000);
  try {
    const result = spawnSync(process.execPath, [path.resolve("node_modules/vitest/vitest.mjs"), "run", "src/verification/task-cleanup.test.ts", "-t", "^permission check:", "--reporter=json"], {
      cwd: process.cwd(), encoding: "utf8", uid: 1000, gid: 1000, timeout: 30_000, env: { ...process.env, HOME: childTemporary, TMPDIR: childTemporary, TMP: childTemporary, TEMP: childTemporary },
    });
    expect(result.status, result.error?.message ?? result.stderr + result.stdout).toBe(0);
    expect(JSON.parse(result.stdout).numPassedTests).toBe(9);
  } finally { rmSync(childTemporary, { recursive: true, force: true }); }
}, 40_000);

it.each([
  [0, "warning: partial find listing"],
  [1, ""],
  [1, "find: Permission denied"],
])("keeps worktrees on find errors (exit %s, stderr %s)", (status, stderr) => {
  const directory = task(); write(path.join(directory, "reports/private/x"), "keep"); write(path.join(directory, ".env"), isolatedEnv);
  writeFileSync(path.join(bin, "find"), `#!/bin/bash\nprintf '%s' '${stderr}' >&2\nexit ${status}\n`, { mode: 0o700 });
  const result = run(["--sweep"]);
  expect(result.status, result.stderr + result.stdout).toBe(0);
  expect(result.stdout).toContain(`KEEP task/done: foreign-owned files: ${directory} (find failed:`);
  expect(existsSync(directory)).toBe(true); expect(branchExists()).toBe(true);
  expect(git(["worktree", "list"])).toContain(directory);
  expect(existsSync(archive)).toBe(false);
  expect(existsSync(path.join(temporary, "destroy.log"))).toBe(false);
});

it("lists detached worktrees for the owner and never removes them", () => {
  const directory = path.join(temporary, "detached"); git(["worktree", "add", "--detach", directory]);
  const result = run(["--sweep"]);
  expect(result.status).toBe(0);
  expect(result.stdout).toContain(`KEEP ${directory}: detached`);
  expect(existsSync(directory)).toBe(true);
});

it("removes a merged clean linked worktree before deleting its branch, including T3 paths", () => {
  const directory = task("task/done", true, path.join(temporary, ".t3/worktrees/ScopeSigma/one"));
  const result = run(["task/done"]);
  expect(result.status, result.stderr + result.stdout).toBe(0);
  expect(result.stdout).toContain(`REMOVE worktree ${directory} (branch task/done)`);
  expect(existsSync(directory)).toBe(false);
  expect(branchExists()).toBe(false);
  expect(git(["worktree", "list"])).not.toContain(directory);
  expect(existsSync(archive)).toBe(false);
});

it("prunes a deleted worktree and removes its eligible branches during a sweep", () => {
  const directory = task();
  rmSync(directory, { recursive: true });
  const result = run(["--sweep", "--remote"]);
  expect(result.status, result.stderr + result.stdout).toBe(0);
  expect(branchExists()).toBe(false);
  expect(git(["ls-remote", "origin", "refs/heads/task/done"])).toBe("");
  expect(git(["worktree", "list"])).not.toContain(directory);
  expect(existsSync(path.join(temporary, "destroy.log"))).toBe(false);
});

const isolatedEnv = "# scopesigma-isolated-dev-env\nCOMPOSE_PROJECT_NAME=scopesigma-dev-test\n";
it.each(["live", "unmarked", "symlink", "directory", "duplicate"])("keeps an unrecognised %s .env without destroying anything", kind => {
  const directory = task(), file = path.join(directory, ".env");
  if (kind === "symlink") { write(path.join(temporary, "env"), isolatedEnv); symlinkSync(path.join(temporary, "env"), file); }
  else if (kind === "directory") mkdirSync(file);
  else write(file, kind === "live" ? `# scopesigma-isolated-dev-env\nCOMPOSE_PROJECT_NAME=${LIVE_PROJECT}\n` : kind === "unmarked" ? "COMPOSE_PROJECT_NAME=scopesigma-dev-test\n" : `${isolatedEnv}COMPOSE_PROJECT_NAME=${LIVE_PROJECT}\n`);
  const result = run(["task/done"]);
  expect(result.status).toBe(1);
  expect(result.stdout).toContain("KEEP task/done: unrecognised .env");
  expect(existsSync(path.join(temporary, "destroy.log"))).toBe(false);
  expect(existsSync(directory)).toBe(true);
});

it("destroys only the marked isolated Compose project with Docker overrides unset", () => {
  const directory = task(); write(path.join(directory, ".env"), isolatedEnv);
  const result = run(["task/done"], { DOCKER_HOST: "bad", DOCKER_CONTEXT: "bad" });
  expect(result.status, result.stderr + result.stdout).toBe(0);
  expect(result.stdout).toContain("DESTROY compose scopesigma-dev-test");
  expect(readFileSync(path.join(temporary, "destroy.log"), "utf8")).toBe(`destroy --worktree ${directory} --keep-build-cache|unset|unset\n`);
  expect(existsSync(directory)).toBe(false);
});

it.each([
  { claim: "sole claimant", retry: false, legacy: false },
  { claim: "competing owner token", retry: false, legacy: false },
  { claim: "sole claimant", retry: true, legacy: false },
  { claim: "competing registration", retry: true, legacy: false },
  { claim: "sole claimant", retry: true, legacy: true },
  { claim: "competing registration", retry: true, legacy: true },
  { claim: "remaining legacy volume", retry: true, legacy: true },
])("uses current teardown with an old target script and a $claim (rename and retry: $retry, legacy: $legacy)", ({ claim, retry, legacy }) => {
  const directory = task("task/done", false);
  const project = "scopesigma-dev-task-done";
  const callerToken = legacy ? "" : "a".repeat(64);
  const env = isolatedEnv.replace("scopesigma-dev-test", project)
    + (legacy ? "" : `SCOPESIGMA_ISOLATED_OWNER_TOKEN=${callerToken}\n`);
  write(path.join(directory, "scripts/isolated-dev-env.sh"), `#!/bin/bash
printf '%s\\n' legacy >> "$FAKE_DESTROY_LOG"
while IFS= read -r directory; do
  [[ -z "$directory" || "$(cd -- "$directory" 2>/dev/null && pwd -P)" == "$PWD" ]] ||
    { printf 'Error: Project has containers from another worktree: %s\\n' "$directory" >&2; exit 1; }
done < <(docker ps -a --filter "label=com.docker.compose.project=${project}" --format '{{.Label "com.docker.compose.project.working_dir"}}')
`);
  git(["add", "."], directory); git(["commit", "-m", "legacy destroy fixture"], directory);
  git(["merge", "--ff-only", "task/done"]);
  write(path.join(repo, "scripts/isolated-dev-env.sh"), readFileSync("scripts/isolated-dev-env.sh", "utf8"));
  git(["add", "."]); git(["commit", "-m", "current teardown"]); git(["push", "origin", "main"]);
  write(path.join(directory, ".env"), env);
  const competing = claim !== "sole claimant";
  const foreignToken = claim === "competing owner token";
  const competingRegistration = claim === "competing registration";
  const remainingVolume = claim === "remaining legacy volume";
  const other = path.join(temporary, "other account", "other-worktree");
  if (foreignToken) {
    task("task/other", false, other);
    write(path.join(other, ".env"), env.replace(callerToken, "b".repeat(64)));
  }
  const target = retry ? path.join(temporary, "renamed-worktree") : directory;
  if (retry) git(["worktree", "move", directory, target]);
  const vanished = retry ? directory : path.join(temporary, "old account", "task-done");
  const resourceToken = foreignToken ? "b".repeat(64) : callerToken;
  const dockerLog = path.join(temporary, "docker.log");
  const destroyed = path.join(temporary, "destroyed");
  writeFileSync(path.join(bin, "docker"), `#!/bin/bash
printf '%s\\n' "$*" >> "${dockerLog}"
case "$*" in
  'ps -a --filter label=com.docker.compose.project=${project} '*json*) [[ -f "${destroyed}" ]] || printf '%s\\n' '${JSON.stringify([resourceToken, vanished])}' ;;
  'ps -a --filter label=com.docker.compose.project=${project} '*) printf '%s\\n' '${vanished}' ;;
  'volume ls --filter label=com.docker.compose.project=${project} '*)
    [[ -f "${destroyed}" && -z "$FAKE_LEGACY_VOLUME" ]] || printf '%s\\n' '${JSON.stringify([resourceToken, null])}' ;;
  'network ls --filter label=com.docker.compose.project=${project} '*) [[ -f "${destroyed}" ]] || printf '%s\\n' '${JSON.stringify([resourceToken, null])}' ;;
  'context inspect --format {{.Endpoints.docker.Host}}') printf 'unix:///fixture.sock\\n' ;;
  *'config --format json') printf '%s\\n' '{"volumes":{"data":{"name":"${project}_data"}}}' ;;
  *'config --services') printf 'postgres\\n' ;;
  *'--profile * down --volumes --remove-orphans --rmi local') touch "${destroyed}" ;;
  'image inspect -- '*) exit 1 ;;
  *) exit 1 ;;
esac
`, { mode: 0o700 });
  writeFileSync(path.join(bin, "jq"), '#!/bin/bash\nexec python3 -c \'import json,sys; print(json.load(sys.stdin)["volumes"]["data"]["name"])\'\n', { mode: 0o700 });
  const scopedDown = `--project-name ${project} -f ${target}/compose.yaml -f ${target}/compose.isolated.yaml --profile * down --volumes --remove-orphans --rmi local`;
  const adoption = legacy ? ["--adopt-vanished-path", vanished] : [];
  const first = retry ? run(["destroy", "--worktree", target, "--keep-build-cache", ...adoption], {}, repo, "scripts/isolated-dev-env.sh") : undefined;
  expect(first?.status, first?.stderr).toBe(retry ? 0 : undefined);
  expect(first?.stderr.includes("Adopting legacy project") ?? false).toBe(legacy);
  expect(existsSync(dockerLog) && readFileSync(dockerLog, "utf8").includes(scopedDown)).toBe(retry);
  expect(existsSync(destroyed)).toBe(retry);
  if (retry) rmSync(dockerLog);
  if (competingRegistration) {
    task("task/other", false, other);
    write(path.join(other, ".env"), env);
  }
  const result = run(["task/done"], { DOCKER_CONFIG: "fixture-override", FAKE_LEGACY_VOLUME: remainingVolume ? "1" : "" });
  expect(result.status, result.stderr + result.stdout).toBe(competing ? 1 : 0);
  expect(result.stderr.includes("different owner token")).toBe(foreignToken);
  expect(result.stderr.includes("also claimed by registered worktree")).toBe(competingRegistration);
  expect(result.stderr.includes("requires matching owner tokens")).toBe(remainingVolume);
  const calls = existsSync(dockerLog) ? readFileSync(dockerLog, "utf8") : "";
  expect(calls.includes(scopedDown)).toBe(!competing && !retry);
  expect(/^(compose|image|rmi|builder) /m.test(calls)).toBe(!competing && !retry);
  expect(existsSync(path.join(temporary, "destroy.log"))).toBe(false);
  expect(existsSync(target)).toBe(competing);
  expect(branchExists()).toBe(competing);
});

it("keeps the worktree and branch when Compose destroy fails", () => {
  const directory = task(); write(path.join(directory, ".env"), isolatedEnv);
  const result = run(["--sweep"], { FAKE_DESTROY_EXIT: "1" });
  expect(result.status).toBe(1);
  expect(result.stdout).toContain("KEEP task/done: compose destroy failed");
  expect(existsSync(directory)).toBe(true); expect(branchExists()).toBe(true);
});

it.each([["container-id", "0", "compose containers without .env", 0], ["", "1", "container check failed", 1]])("keeps a worktree when the container check returns %s/%s", (containers, status, reason, exit) => {
  const directory = task();
  const result = run(["--sweep"], { FAKE_CONTAINERS: containers, FAKE_DOCKER_EXIT: status });
  expect(result.status).toBe(exit);
  expect(result.stdout).toContain(`KEEP task/done: ${reason}`);
  expect(existsSync(directory)).toBe(true);
  expect(readFileSync(path.join(temporary, "docker.log"), "utf8")).toContain(`ps -a --filter label=com.docker.compose.project.working_dir=${directory}`);
});

it("archives ignored evidence with mtimes before removal and excludes dependencies and credentials", () => {
  const directory = task();
  const evidence = path.join(directory, "reports/private/a file.txt");
  write(evidence, "evidence"); utimesSync(evidence, 1234567890, 1234567890);
  write(path.join(directory, "node_modules/y"), "dependency");
  write(path.join(directory, ".next/cache"), "cache");
  write(path.join(directory, ".env"), isolatedEnv);
  write(path.join(directory, ".env.secret"), "credential");
  write(path.join(directory, "reports/private/.env.secret"), "nested credential");
  const snapshot = "reports/private/disposable-site/compose-run.stale/compose.json";
  write(path.join(directory, snapshot), "resolved Compose credentials");
  const result = run(["task/done"]);
  expect(result.status, result.stderr + result.stdout).toBe(0);
  const destination = path.join(archive, "task-done/reports/private/a file.txt");
  expect(result.stdout).toContain(`ARCHIVE ${evidence} -> ${destination}`);
  expect(readFileSync(destination, "utf8")).toBe("evidence");
  expect(statSync(destination).mtimeMs).toBe(1234567890000);
  for (const excluded of ["node_modules", ".next", ".env", ".env.secret", "reports/private/.env.secret", snapshot]) expect(existsSync(path.join(archive, "task-done", excluded))).toBe(false);
  expect(existsSync(directory)).toBe(false);
});

it.each(["conflict", "failure", "copy", "verify", "symlink"])("keeps the worktree and branch on archive %s", kind => {
  const directory = task(); write(path.join(directory, "reports/private/x"), "new");
  if (kind === "conflict") write(path.join(archive, "task-done/reports/private/x"), "old");
  if (kind === "failure") write(archive, "not a directory");
  if (kind === "symlink") { mkdirSync(archive); symlinkSync(temporary, path.join(archive, "task-done")); }
  if (kind === "copy" || kind === "verify") writeFileSync(path.join(bin, "cp"), `#!/bin/bash\n${kind === "copy" ? "exit 1" : 'for destination; do :; done; printf corrupted > "$destination"'}\n`, { mode: 0o700 });
  const result = run(["--sweep"]);
  expect(result.status).toBe(1);
  expect(result.stdout).toContain(`KEEP task/done: archive ${kind === "conflict" ? "conflict" : "failed"}`);
  expect(existsSync(directory)).toBe(true); expect(branchExists()).toBe(true);
  if (kind === "conflict") expect(readFileSync(path.join(archive, "task-done/reports/private/x"), "utf8")).toBe("old");
});

it("keeps disposable-site env snapshots out of evidence archives", () => {
  const directory = task();
  const sites = [
    "reports/private/disposable-site",
    "reports/private/disposable-site/recovery.fixture",
    "reports/private/disposable-site-ended.fixture/site",
    "reports/private/disposable-site-ended.fixture/site/cutover",
  ];
  const snapshots = ["env-original", "env-isolated", "env-init", "env-target", "env-before", "env-after", "env-quarantined.2"];
  const keyReports = {
    "env-target-keys.txt": "SCOPESIGMA_SIGN_IN",
    "env-source-keys.txt": "SOURCE_REVISION",
    "env-values-keys.txt": "SOURCE_REVISION SCOPESIGMA_SIGN_IN",
  };
  for (const site of sites) {
    for (const snapshot of snapshots) write(path.join(directory, site, snapshot), "isolated fixture settings");
    for (const [name, keys] of Object.entries(keyReports)) write(path.join(directory, site, name), keys);
    write(path.join(directory, site, "result.txt"), "verified");
  }

  const result = run(["task/done"]);
  expect(result.status, result.stderr + result.stdout).toBe(0);
  for (const site of sites) {
    const archived = path.join(archive, "task-done", site);
    for (const snapshot of snapshots) expect(existsSync(path.join(archived, snapshot))).toBe(false);
    for (const [name, keys] of Object.entries(keyReports)) expect(readFileSync(path.join(archived, name), "utf8")).toBe(keys);
    expect(readFileSync(path.join(archived, "result.txt"), "utf8")).toBe("verified");
  }
});

it("accepts a pre-existing byte-identical archive", () => {
  const directory = task(); write(path.join(directory, "reports/private/x"), "same");
  write(path.join(archive, "task-done/reports/private/x"), "same");
  const result = run(["task/done"]);
  expect(result.status, result.stderr + result.stdout).toBe(0);
  expect(existsSync(directory)).toBe(false);
});

it("deletes merged origin branches with a lease, including remote-only branches with a merged PR, and keeps remote main and tags", () => {
  task(); const sha = git(["rev-parse", "task/done"]);
  git(["push", "origin", "main:refs/heads/task/remote-only"]);
  git(["tag", "keep-tag"]); git(["push", "origin", "refs/tags/keep-tag"]);
  task("task/open", false);
  const result = run(["--sweep", "--remote"], { FAKE_PRS: `task/remote-only ${sha}\n` });
  expect(result.status, result.stderr + result.stdout).toBe(0);
  expect(result.stdout).toContain(`DELETE remote origin/task/done ${sha}`);
  expect(result.stdout).toContain(`DELETE remote origin/task/remote-only ${sha}`);
  expect(result.stdout).toContain("KEEP origin/task/open: unmerged (1 commits ahead)");
  expect(git(["ls-remote", "origin", "refs/heads/task/done", "refs/heads/task/remote-only"])).toBe("");
  expect(git(["ls-remote", "origin", "refs/heads/main", "refs/tags/keep-tag"]).split("\n")).toHaveLength(2);
});

it("reports a rejected lease when an origin branch moves after fetch", () => {
  task(); const advanced = task("task/advance", false), moved = git(["rev-parse", "HEAD"], advanced);
  const realGit = spawnSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).stdout.trim();
  writeFileSync(path.join(bin, "git"), `#!/bin/bash\n"${realGit}" "$@" || exit $?\nif [[ "$*" == *'fetch --prune origin' ]]; then "${realGit}" --git-dir="${origin}" update-ref refs/heads/task/done ${moved}; fi\n`, { mode: 0o700 });
  const result = run(["--remote", "task/done"]);
  expect(result.status).toBe(1);
  expect(result.stdout).toContain("KEEP origin/task/done: remote deletion failed");
  expect(git(["ls-remote", "origin", "refs/heads/task/done"])).toContain(moved);
});

it("limits explicit remote cleanup to the named branch", () => {
  task(); git(["push", "origin", "main:refs/heads/task/other"]);
  const result = run(["--remote", "task/done"]);
  expect(result.status, result.stderr + result.stdout).toBe(0);
  expect(git(["ls-remote", "origin", "refs/heads/task/other"])).not.toBe("");
});

it("dry run fetches and lists planned actions without changing refs, worktrees, Compose or archives", () => {
  const directory = task(); write(path.join(directory, "reports/private/x"), "private"); write(path.join(directory, ".env"), isolatedEnv);
  const beforeRefs = git(["for-each-ref"]), beforeTrees = git(["worktree", "list", "--porcelain"]);
  // Prove dry run fetches too: add a new remote ref directly on the bare origin.
  git(["--git-dir", origin, "update-ref", "refs/heads/task/fetched", git(["rev-parse", "main"])]);
  const result = run(["--sweep", "--remote", "--dry-run"]);
  expect(result.status, result.stderr + result.stdout).toBe(0);
  expect(result.stdout).toContain("DRY-RUN: DESTROY compose scopesigma-dev-test");
  expect(result.stdout).toContain(`DRY-RUN: ARCHIVE ${directory}/reports/private/x`);
  expect(result.stdout).toContain(`DRY-RUN: REMOVE worktree ${directory}`);
  expect(result.stdout).toContain("DRY-RUN: DELETE branch task/done");
  expect(result.stdout).toContain("DRY-RUN: DELETE remote origin/task/done");
  expect(git(["for-each-ref"]).replace(/^.*refs\/remotes\/origin\/task\/fetched\n?/m, "").trim()).toBe(beforeRefs);
  expect(git(["worktree", "list", "--porcelain"])).toBe(beforeTrees);
  expect(git(["ls-remote", "origin", "refs/heads/task/done"])).not.toBe("");
  expect(existsSync(archive)).toBe(false);
  expect(existsSync(path.join(temporary, "destroy.log"))).toBe(false);
});

it("writes the owner's KEEP list to --report", () => {
  task("task/open", false); const report = path.join(temporary, "owner.txt");
  const result = run(["--sweep", "--report", report]);
  expect(result.status).toBe(0);
  expect(readFileSync(report, "utf8")).toContain("KEEP task/open: unmerged (1 commits ahead)");
  expect(readFileSync(report, "utf8")).toContain("KEEP main: protected branch");
});

it.each([[], ["--wat"], ["--report"], ["--sweep", "task/x"]].map(args => ({ args })))("rejects invalid usage $args with exit 2", ({ args }) => {
  const result = run(args); expect(result.status).toBe(2); expect(result.stderr).toContain("Usage:");
});

it("shows help, refuses a non-git cwd and resolves the script's repository from a nested cwd", () => {
  expect(run(["-h"]).status).toBe(0);
  const invalid = run(["--sweep"], {}, temporary);
  expect(invalid.status).toBe(1); expect(invalid.stderr).toContain("not a Git repository");
  task(); const valid = run(["task/done"], {}, path.join(repo, "scripts/dev"));
  expect(valid.status, valid.stderr + valid.stdout).toBe(0); expect(branchExists()).toBe(false);
});

it("keeps a worktree whose branch moves while cleanup checks are running", () => {
  const directory = task();
  writeFileSync(path.join(bin, "docker"), `#!/bin/bash\ngit -C "${directory}" commit --allow-empty -m concurrent >/dev/null\n`, { mode: 0o700 });
  const result = run(["--sweep"]);
  expect(result.status).toBe(1);
  expect(result.stdout).toContain("KEEP task/done: branch changed during cleanup");
  expect(existsSync(directory)).toBe(true); expect(branchExists()).toBe(true);
});

it("refuses an evidence destination inside the worktree being removed", () => {
  const directory = task(); write(path.join(directory, "reports/private/x"), "keep");
  const result = run(["--sweep"], { SCOPESIGMA_EVIDENCE_DIR: path.join(directory, "reports/private/archive") });
  expect(result.status).toBe(1); expect(result.stdout).toContain("KEEP task/done: archive failed");
  expect(existsSync(directory)).toBe(true);
});

function gitFailure(pattern: string) {
  const realGit = spawnSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).stdout.trim();
  writeFileSync(path.join(bin, "git"), `#!/bin/bash\nif [[ "$*" == *'${pattern}'* ]]; then echo 'injected git failure' >&2; exit 1; fi\nexec "${realGit}" "$@"\n`, { mode: 0o700 });
}
it.each([
  ["status --porcelain", "status failed", false],
  ["worktree remove", "worktree removal failed", false],
  ["worktree prune", "worktree prune failed", true],
  ["update-ref -d", "branch deletion failed", false],
])("reports an attempted %s failure", (command, reason, missing) => {
  const directory = task(); if (missing) rmSync(directory, { recursive: true });
  gitFailure(command);
  const result = run(["--sweep"]);
  expect(result.status).toBe(1); expect(result.stdout).toContain(`KEEP task/done: ${reason}`);
  expect(branchExists()).toBe(true);
  if (command === "status --porcelain" || command === "worktree remove") expect(existsSync(directory)).toBe(true);
});

it("keeps a branch that does not exist and stops on a failed fetch", () => {
  expect(run(["task/absent"]).stdout).toContain("KEEP task/absent: no local branch");
  task(); gitFailure("fetch --prune");
  const result = run(["--sweep"]);
  expect(result.status).toBe(1); expect(result.stderr).toContain("fetch failed; no cleanup attempted");
  expect(branchExists()).toBe(true);
});

it("refuses cleanup without origin/main", () => {
  git(["--git-dir", origin, "update-ref", "-d", "refs/heads/main"]);
  const result = run(["--sweep"]);
  expect(result.status).toBe(1); expect(result.stderr).toContain("origin/main is missing");
});

it("keeps the HEAD branch of the script's linked worktree", () => {
  const directory = task();
  const result = spawnSync("bash", [path.join(directory, "scripts/dev/task-cleanup.sh"), "task/done"], { cwd: directory, encoding: "utf8" });
  expect(result.status).toBe(1); expect(result.stdout).toContain("KEEP task/done: HEAD");
  expect(existsSync(directory)).toBe(true); expect(branchExists()).toBe(true);
});

it.each(["marker", "override", "override-alias"])("protects a served linked worktree by %s", kind => {
  const directory = task(), alias = path.join(temporary, "served alias");
  const extra: Record<string, string> = {};
  if (kind === "marker") write(path.join(directory, ".scopesigma-served-checkout"), "");
  else {
    symlinkSync(directory, alias);
    extra.SCOPESIGMA_SERVED_CHECKOUTS = `${path.join(temporary, "other")}:${kind === "override-alias" ? alias : directory}/`;
  }
  const result = run(["task/done"], extra);
  expect(result.status).toBe(1); expect(result.stdout).toContain(`KEEP task/done: protected worktree ${directory}`);
  expect(existsSync(directory)).toBe(true); expect(branchExists()).toBe(true);
  expect(existsSync(path.join(temporary, "destroy.log"))).toBe(false);
});

it("a marker in the main tree is not inherited by linked task worktrees", () => {
  write(path.join(repo, ".scopesigma-served-checkout"), "");
  const directory = task();
  expect(existsSync(path.join(directory, ".scopesigma-served-checkout"))).toBe(false);
  const result = run(["task/done"]);
  expect(result.status, result.stdout + result.stderr).toBe(0);
  expect(existsSync(repo)).toBe(true); expect(existsSync(directory)).toBe(false);
});

it("skips the no-env container check when Docker is unavailable", () => {
  const directory = task(), toolbox = path.join(temporary, "toolbox"); mkdirSync(toolbox);
  for (const name of ["bash", "git", "dirname", "realpath", "find", "id"]) {
    const location = spawnSync("sh", ["-c", `command -v ${name}`], { encoding: "utf8" }).stdout.trim(); symlinkSync(location, path.join(toolbox, name));
  }
  const result = run(["task/done"], { PATH: toolbox });
  expect(result.status, result.stderr + result.stdout).toBe(0); expect(existsSync(directory)).toBe(false);
});

it("excludes every disposable directory while preserving other ignored evidence and private reports", () => {
  const excluded = ["node_modules/x", ".pnpm-store/x", ".next/x", "out/x", ".tmp/x", ".drizzle/x", "build.tsbuildinfo", "__pycache__/x", ".stryker-tmp/x", ".recovery-worker-old", ".server-hooks/x", ".DS_Store", ".env.secret/x"];
  write(path.join(repo, ".gitignore"), readFileSync(path.join(repo, ".gitignore"), "utf8") + "\n" + excluded.join("\n") + "\nnotes/\n");
  git(["add", ".gitignore"]); git(["commit", "-m", "ignore fixtures"]); git(["push", "origin", "main"]);
  const directory = task();
  for (const file of excluded) write(path.join(directory, file), "disposable");
  write(path.join(directory, "reports/private/node_modules/proof"), "private report");
  write(path.join(directory, "notes/evidence"), "other evidence");
  const result = run(["task/done"]);
  expect(result.status, result.stderr + result.stdout).toBe(0);
  for (const file of excluded) expect(existsSync(path.join(archive, "task-done", file)), file).toBe(false);
  expect(readFileSync(path.join(archive, "task-done/reports/private/node_modules/proof"), "utf8")).toBe("private report");
  expect(readFileSync(path.join(archive, "task-done/notes/evidence"), "utf8")).toBe("other evidence");
});

it("excludes ignored dependency/cache symlinks as well as directories", () => {
  write(path.join(repo, ".gitignore"), readFileSync(path.join(repo, ".gitignore"), "utf8") + "\nnode_modules\n.next\n");
  git(["add", ".gitignore"]); git(["commit", "-m", "ignore links"]); git(["push", "origin", "main"]);
  const directory = task(), shared = path.join(temporary, "shared-cache"); mkdirSync(shared);
  symlinkSync(shared, path.join(directory, "node_modules")); symlinkSync(shared, path.join(directory, ".next"));
  write(path.join(directory, "reports/private/x"), "proof");
  const result = run(["task/done"]);
  expect(result.status, result.stderr + result.stdout).toBe(0);
  expect(readFileSync(path.join(archive, "task-done/reports/private/x"), "utf8")).toBe("proof");
  expect(existsSync(path.join(archive, "task-done/node_modules"))).toBe(false);
  expect(existsSync(path.join(archive, "task-done/.next"))).toBe(false);
  expect(existsSync(shared)).toBe(true);
});

it("protects the caller's HEAD when invoked through another checkout's script", () => {
  const directory = task();
  const result = run(["task/done"], {}, directory);
  expect(result.status).toBe(1); expect(result.stdout).toContain("KEEP task/done: HEAD");
  expect(existsSync(directory)).toBe(true); expect(branchExists()).toBe(true);
});

it("keeps evidence when Git warns that its ignored-file listing is incomplete", () => {
  const directory = task(); write(path.join(directory, "reports/private/x"), "proof");
  const realGit = spawnSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).stdout.trim();
  writeFileSync(path.join(bin, "git"), `#!/bin/bash\n"${realGit}" "$@" || exit $?\nif [[ "$*" == *'ls-files --others --ignored'* ]]; then echo 'warning: could not open evidence directory: Permission denied' >&2; fi\n`, { mode: 0o700 });
  const result = run(["--sweep"]);
  expect(result.status).toBe(1); expect(result.stdout).toContain("KEEP task/done: archive failed");
  expect(existsSync(directory)).toBe(true); expect(branchExists()).toBe(true);
});

it.each([
  ["worktree list --porcelain", "could not list worktrees"],
  ["for-each-ref", "could not list local branches"],
])("refuses cleanup when %s fails", (command, reason) => {
  const directory = task(); gitFailure(command);
  const result = run(["--sweep"]);
  expect(result.status).toBe(1); expect(result.stderr).toContain(reason);
  expect(existsSync(directory)).toBe(true); expect(branchExists()).toBe(true);
});

it("reports a failed remote inventory without deleting origin branches", () => {
  task(); gitFailure("for-each-ref");
  const result = run(["--remote", "task/done"]);
  expect(result.status).toBe(1); expect(result.stderr).toContain("could not list remote branches");
  expect(git(["ls-remote", "origin", "refs/heads/task/done"])).not.toBe("");
});

it("keeps a fresh branch after a rename, because its reflog never left the tip", () => {
  git(["branch", "task/fresh"]); git(["branch", "-m", "task/fresh", "task/renamed"]);
  const result = run(["--sweep"]);
  expect(result.stdout).toContain("KEEP task/renamed: no own commits");
  expect(branchExists("task/renamed")).toBe(true);
});

it.each([
  ["no PR", ""],
  ["a merged PR at another commit", "task/pushed-fresh 0123456789abcdef0123456789abcdef01234567\n"],
])("keeps a freshly pushed remote branch at origin/main with %s", (_label, prs) => {
  git(["push", "origin", "main:refs/heads/task/pushed-fresh"]);
  const result = run(["--sweep", "--remote"], { FAKE_PRS: prs });
  expect(result.status, result.stderr + result.stdout).toBe(0);
  expect(result.stdout).toContain("KEEP origin/task/pushed-fresh: no merge evidence");
  expect(git(["ls-remote", "origin", "refs/heads/task/pushed-fresh"])).not.toBe("");
});

it("keeps remote-only branches and warns when merged PRs cannot be listed", () => {
  const sha = git(["rev-parse", "main"]);
  git(["push", "origin", "main:refs/heads/task/remote-only"]);
  const result = run(["--sweep", "--remote"], { FAKE_GH_EXIT: "1", FAKE_PRS: `task/remote-only ${sha}\n` });
  expect(result.stderr).toContain("merged pull requests could not be listed");
  expect(result.stdout).toContain("KEEP origin/task/remote-only: no merge evidence");
  expect(git(["ls-remote", "origin", "refs/heads/task/remote-only"])).not.toBe("");
});

it("does not delete a remote branch through local evidence when the local branch was kept", () => {
  const directory = task(); write(path.join(directory, "task.txt"), "changed");
  const result = run(["--sweep", "--remote"]);
  expect(result.stdout).toContain("KEEP task/done: dirty worktree");
  expect(result.stdout).toContain("KEEP origin/task/done: local branch kept");
  expect(git(["ls-remote", "origin", "refs/heads/task/done"])).not.toBe("");
});

it("archives evidence written while the isolated environment is destroyed", () => {
  const directory = task(); write(path.join(directory, ".env"), isolatedEnv);
  const result = run(["task/done"], { FAKE_DESTROY_WRITE: "late.txt" });
  expect(result.status, result.stderr + result.stdout).toBe(0);
  expect(readFileSync(path.join(archive, "task-done/reports/private/late.txt"), "utf8")).toBe("late\n");
  expect(existsSync(directory)).toBe(false);
});

it("keeps a fresh branch that was only fast-forwarded to a newer main", () => {
  const directory = path.join(temporary, "ff");
  git(["worktree", "add", "-b", "task/ff", directory, "main"]);
  git(["commit", "--allow-empty", "-m", "main moves"]); git(["push", "origin", "main"]);
  git(["merge", "--ff-only", "main"], directory);
  const result = run(["--sweep"]);
  expect(result.stdout).toContain("KEEP task/ff: no own commits");
  expect(existsSync(directory)).toBe(true); expect(branchExists("task/ff")).toBe(true);
});

it("accepts a merged PR at the tip as own-commit evidence for a branch without commit entries", () => {
  git(["branch", "task/from-pr"]); const sha = git(["rev-parse", "task/from-pr"]);
  const result = run(["--sweep"], { FAKE_PRS: `task/from-pr ${sha}\n` });
  expect(result.status, result.stderr + result.stdout).toBe(0);
  expect(branchExists("task/from-pr")).toBe(false);
});

it("keeps the remote branch when its local branch is kept, even with a merged PR at that commit", () => {
  const directory = task(); const sha = git(["rev-parse", "task/done"]);
  write(path.join(directory, "task.txt"), "changed");
  const result = run(["--sweep", "--remote"], { FAKE_PRS: `task/done ${sha}\n` });
  expect(result.stdout).toContain("KEEP task/done: dirty worktree");
  expect(result.stdout).toContain("KEEP origin/task/done: local branch kept");
  expect(git(["ls-remote", "origin", "refs/heads/task/done"])).not.toBe("");
});

it("keeps the remote branch of a kept local branch whose name starts with origin/, despite a merged PR", () => {
  const directory = task("origin/x"); const sha = git(["rev-parse", "refs/heads/origin/x"]);
  write(path.join(directory, "task.txt"), "changed");
  const result = run(["--sweep", "--remote"], { FAKE_PRS: `origin/x ${sha}\n` });
  expect(result.stdout).toContain("KEEP origin/x: dirty worktree");
  expect(result.stdout).toContain("KEEP origin/origin/x: local branch kept");
  expect(git(["ls-remote", "origin", "refs/heads/origin/x"])).toContain(sha);
});

it("protects the default nightly worktree under the operator home without an override", () => {
  const operatorHome = path.join(temporary, "operator-home");
  const directory = task("task/done", true, path.join(operatorHome, "tmp/scopesigma-nightly/task"));
  const result = run(["task/done"], { HOME: operatorHome, NIGHTLY_STATE_DIR: "" });
  expect(result.status, result.stdout + result.stderr).toBe(1);
  expect(result.stdout).toContain("KEEP task/done: nightly");
  expect(existsSync(directory)).toBe(true);
  expect(branchExists()).toBe(true);
});
