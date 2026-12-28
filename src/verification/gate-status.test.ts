import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { evaluateCommandEvidence, verificationCommands } from "./command-evidence";
import { commandLanes, concurrencyEvidenceSchema, testCommand, testSteps } from "./gate-evidence";
import contract from "./gate-evidence.json" with { type: "json" };
import { gateConcurrency } from "./gate-concurrency";
import { createGateRun, runGateLanes } from "./gate-lanes";
import performanceConfig from "../../config/gate/performance-lane.json" with { type: "json" };

const unitSuites = ["gate-tooling", "release-update", "release-cutover"].map(name => ({ name, runs: true }));
let root: string, bin: string, head: string;
const git = (...args: string[]) => {
  const r = spawnSync("git", args, { cwd: root, encoding: "utf8" });
  if (r.status !== 0) throw new Error(r.stderr);
  return r.stdout.trim();
};
const timestamp = new Date("2026-11-17T12:00:00Z").toISOString();
const passingTiming = { status: "PASS", exitCode: 0, startedAt: timestamp, finishedAt: timestamp };
const performanceFiles = performanceConfig.files.map(file => ({ file, durationMs: 1 }));
const shardWorkers = [{ name: "primary", lanes: ["fail-fast", "unit", "f19"] }, { name: "remote", lanes: ["e2e"] }];
const combinedDecisions = { concurrency: undefined, shardConcurrency: { primary: gateConcurrency(4), remote: gateConcurrency(10, { prioritizeBrowserWorkflows: true }) } };
const writeManifest = (manifest: unknown) => {
  const json = JSON.stringify(manifest);
  writeFileSync(path.join(root, "evidence/verification-run.json"), json);
  return JSON.parse(json) as unknown;
};

const record = (tier = "full", result = "PASS", extra = {}) => {
  mkdirSync(path.join(root, "evidence"), { recursive: true });
  const performanceLane = { runs: true, reason: "required" };
  writeFileSync(path.join(root, "evidence/gate-run.json"), JSON.stringify({ head, sourceRevision: head, sourceDirty: "false", tier, result, performanceLane, unitSuites, commands: [{ ...passingTiming, command: "pnpm verify" }], ...extra }));
  writeManifest({
    sourceRevision: head, sourceDirty: "false", startedAt: timestamp, generatedAt: timestamp, concurrency: gateConcurrency(4),
    performanceLane,
    commands: verificationCommands.map(command => ({ command, lane: commandLanes[command], ...passingTiming, steps: command === testCommand ? [
      { ...passingTiming, ...testSteps.unit },
      { ...passingTiming, ...testSteps.f19, performance: { files: performanceFiles } },
    ] : undefined })),
  });
};
const run = (args = ["from-record", "evidence"], extra = {}, script = path.resolve("scripts/gate-status.sh")) => spawnSync("bash", [script, ...args], { cwd: root, encoding: "utf8", env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, ...extra } });
const writeGateExit = (code: string) => writeFileSync(path.join(root, "evidence/gate-exit"), code + "\n");
const postEnv = () => ({ SOURCE_REVISION: head, SOURCE_DIRTY: "false", GATE_EXIT_CODE: "0" });
const modeArgs = (mode: string) => mode === "carry-over"
  ? [mode, "--from", head, "--to", head, "--record", "evidence"]
  : [mode, "evidence"];
const finalizeToken = "0123456789abcdef0123456789abcdef";
function statusArgs(mode: string, evidence: string) {
  const args = modeArgs(mode === "finalize-pass" ? "post" : mode);
  args[args.length - 1] = evidence;
  writeGateExit(mode === "finalize-pass" ? "pending" : "0");
  if (mode === "finalize-pass") {
    args.push("--finalize-pass");
    writeFileSync(path.join(root, "evidence/gate-finalize.sha256"),
      `${createHash("sha256").update(`${finalizeToken}\n`).digest("hex")}\n`);
  }
  return args;
}
const calls = (): string[][] => existsSync(path.join(root, "calls")) ? readFileSync(path.join(root, "calls"), "utf8").trim().split("\n").map(line => JSON.parse(line)) : [];
const posts = () => calls().filter(args => args.includes("POST"));
beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "gate-status-")); bin = path.join(root, "bin"); mkdirSync(bin);
  git("init", "-q"); git("config", "user.email", "test@example.invalid"); git("config", "user.name", "Test");
  writeFileSync(path.join(root, "code.ts"), "base"); git("add", "."); git("commit", "-qm", "base"); head = git("rev-parse", "HEAD");
  writeFileSync(path.join(bin, "gh"), `#!/usr/bin/env python3
import json, os, sys
with open("calls", "a") as f: f.write(json.dumps(sys.argv[1:])+"\\n")
is_post = "POST" in sys.argv
sys.exit(int(os.environ.get("POST_EXIT" if is_post else "LOOKUP_EXIT", "0")))
`, { mode: 0o755 });
  record();
});
afterEach(() => rmSync(root, { recursive: true, force: true }));
it("posts a full PASS without an exit record on the exact head", () => {
  const r = run(); expect(r.status, r.stderr).toBe(0);
  expect(calls()[0]).toEqual(["api", `repos/{owner}/{repo}/commits/${head}`]);
  expect(posts()).toEqual([["api", "--method", "POST", `repos/{owner}/{repo}/statuses/${head}`, "-f", "state=success", "-f", "context=scopesigma/gate", "-f", "description=full PASS · evidence"]]);
});

function changeRecord(base: string | undefined, warn = false) {
  record("change", "PASS", {
    schema: "scopesigma-gate-run/2", base, startedAt: timestamp, generatedAt: "2026-11-17T12:01:27.000Z",
    plan: { base, head },
    lanes: [
      { lane: "static", status: "PASS", exitCode: 0 },
      { lane: "unit", status: "PASS", exitCode: 0, seconds: 62, tests: 3232, files: 248, recordedSeconds: 50, growthWarning: warn },
      { lane: "build", status: "PASS", exitCode: 0 },
      { lane: "browser", status: "PASS", exitCode: 0, seconds: 50, tests: 44, files: 9 },
    ],
  });
  writeGateExit("0");
}

it("distinguishes complete evidence from a full pass with an optional unit suite skipped", () => {
  for (const runs of [true, false]) {
    const gate = path.join(root, "evidence/verification-run.json");
    const manifest = JSON.parse(readFileSync(gate, "utf8"));
    manifest.commands.find((row: { command: string }) => row.command === contract.browser.test).browserProjects = contract.browser.projects;
    const unit = manifest.commands.find((row: { command: string }) => row.command === testCommand).steps[0];
    unit.argv = ["pnpm", "test", ...[...performanceConfig.files].sort().flatMap(file => ["--exclude", file])];
    if (!runs) unit.argv.push("--exclude", "src/verification/gate-wrapper.test.ts");
    writeManifest(manifest);
    const result = run();
    expect(result.status, result.stderr).toBe(0);
    expect(posts().at(-1)).toContain(runs
      ? "description=full PASS (complete) · evidence"
      : "description=full PASS · evidence");
  }
});

it.each([
  ["a skipped optional suite", { unitSuites: [{ ...unitSuites[0], runs: false }, ...unitSuites.slice(1)] }],
  ["an incomplete optional suite roster", { unitSuites: unitSuites.slice(1) }],
  ["a failed verification command", { commands: [{ ...passingTiming, command: "pnpm verify", status: "FAIL", exitCode: 1 }] }],
  ["a recorded unit file exclusion", { slowUnitFilesExcluded: ["src/verification/gate-wrapper.test.ts"] }],
  ["a reduced unit group plan", { unitPlan: { groups: ["write-protocol"], coreExcludes: [], files: [] } }],
  ["a change selection in a full record", { plan: { unit: { groups: ["write-protocol"] } } }],
])("withholds complete status when full evidence contains %s", (_name, selection) => {
  record("full", "PASS", selection);
  const manifest = JSON.parse(readFileSync(path.join(root, "evidence/verification-run.json"), "utf8"));
  manifest.commands.find((row: { command: string }) => row.command === testCommand).steps[0].argv =
    ["pnpm", "test", ...[...performanceConfig.files].sort().flatMap(file => ["--exclude", file])];
  manifest.commands.find((row: { command: string }) => row.command === contract.browser.test).browserProjects = contract.browser.projects;
  writeManifest(manifest);
  const result = run();
  expect(result.status, result.stderr).toBe(0);
  expect(posts().at(-1)).toContain("description=full PASS · evidence");
});

it("refuses a full pass with a reduced browser project list", () => {
  const manifest = JSON.parse(readFileSync(path.join(root, "evidence/verification-run.json"), "utf8"));
  manifest.commands.find((row: { command: string }) => row.command === testCommand).steps[0].argv =
    ["pnpm", "test", ...[...performanceConfig.files].sort().flatMap(file => ["--exclude", file])];
  manifest.commands.find((row: { command: string }) => row.command === contract.browser.test).browserProjects = ["chromium"];
  writeManifest(manifest);
  writeGateExit("0");
  const result = run(["post", "evidence"], postEnv());
  expect(result.status, result.stderr).toBe(2);
  expect(result.stderr).toContain("incomplete browser project list");
  expect(calls()).toEqual([]);
});

it("refuses contradictory change status evidence before calling GitHub", () => {
  const evidence = path.join(root, "evidence/gate-run.json");
  const cases: Array<[string, (record: { schema: string; tier: string; plan: { base: string; head: string }; lanes: Array<{ status: string; exitCode: number; tests: number }> }) => void]> = [
    ["change schema requires change tier", record => { record.tier = "full"; }],
    ["invalid change schema", record => { record.schema = "scopesigma-gate-run/1"; }],
    ["change plan identity", record => { record.plan.head = "f".repeat(40); }],
    ["change plan identity", record => { record.plan.base = "f".repeat(40); }],
    ["incomplete change lanes", record => { record.lanes.shift(); }],
    ["incomplete change lanes", record => { record.lanes[0] = record.lanes[2]!; }],
    ["unsuccessful change lane", record => { record.lanes[0]!.status = "FAIL"; }],
    ["unsuccessful change lane", record => { record.lanes[0]!.exitCode = 1; }],
    ["invalid change test count", record => { record.lanes[3]!.tests = 0; }],
  ];
  for (const [problem, invalidate] of cases) {
    changeRecord(head);
    const record = JSON.parse(readFileSync(evidence, "utf8"));
    invalidate(record);
    writeFileSync(evidence, JSON.stringify(record));
    const result = run();
    expect(result.status, problem).toBe(1);
    expect(result.stderr).toContain(problem);
  }
  changeRecord(head);
  rmSync(path.join(root, "evidence/gate-exit"));
  expect(run().stderr).toContain("missing gate-exit");
  expect(calls()).toEqual([]);
});

it("publishes a change PASS with run counts and its gate base", () => {
  const base = head;
  git("commit", "--allow-empty", "-qm", "change");
  head = git("rev-parse", "HEAD");
  changeRecord(base, true);

  const result = run(statusArgs("finalize-pass", "evidence"), { ...postEnv(), GATE_FINALIZE_TOKEN: finalizeToken });

  expect(result.status, result.stderr).toBe(0);
  expect(posts()[0]).toContain(`description=change PASS · 87 s · 3,232 unit · 44 browser · base ${base.slice(0, 12)} · WARN unit +24 %`);
  expect(JSON.parse(readFileSync(path.join(root, "evidence/gate-status.json"), "utf8"))).toMatchObject({ base, head, sha: head });
});

it("refuses a change PASS with no gate base before calling GitHub", () => {
  changeRecord(undefined);

  const result = run();

  expect(result.status).toBe(1);
  expect(result.stderr).toContain("base must be a full SHA");
  expect(calls()).toEqual([]);
});

it("publishes a carried change PASS with its original gate base and head", () => {
  const base = head;
  git("commit", "--allow-empty", "-qm", "change");
  head = git("rev-parse", "HEAD");
  changeRecord(base);
  mkdirSync(path.join(root, "logs"));
  writeFileSync(path.join(root, "logs/delivery.md"), "record");
  git("add", "logs/delivery.md");
  git("commit", "-qm", "delivery record");
  const target = git("rev-parse", "HEAD");

  const result = run(["carry-over", "--from", head, "--to", target, "--record", "evidence"]);

  expect(result.status, result.stderr).toBe(0);
  expect(posts()[0]).toContain(`repos/{owner}/{repo}/statuses/${target}`);
  expect(posts()[0]).toContain(`description=carry-over ${head.slice(0, 12)} · change PASS · 87 s · 3,232 unit · 44 browser · base ${base.slice(0, 12)}`);
  expect(JSON.parse(readFileSync(path.join(root, "evidence/gate-status.json"), "utf8"))).toMatchObject({ base, head, sha: target });
});

const postingModes = ["post", "finalize-pass", "from-record", "carry-over"];
it.each(postingModes)("relativizes absolute in-repository evidence in %s", mode => {
  const result = run(statusArgs(mode, path.join(root, "evidence")), { ...postEnv(), GATE_FINALIZE_TOKEN: finalizeToken });
  const prefix = mode === "carry-over" ? `carry-over ${head.slice(0, 12)} · ` : "";

  expect(result.status, result.stderr).toBe(0);
  expect(posts()[0]).toContain(`description=${prefix}full PASS · evidence`);
});

const outsideCases = [
  ...postingModes.map(mode => ({ mode, kind: "absolute" })),
  { mode: "from-record", kind: "relative traversal" },
  { mode: "from-record", kind: "relative symlink" },
  { mode: "from-record", kind: "worktree prefix" },
];
it.each(outsideCases)("refuses $kind evidence outside the worktree in $mode", ({ mode, kind }) => {
  const outside = mkdtempSync(kind === "worktree prefix" ? `${root}-other-` : path.join(tmpdir(), "gate-status-outside-"));
  try {
    const outsideEvidence = path.join(outside, "evidence");
    const relative = path.relative(root, outsideEvidence);
    if (kind === "relative symlink") symlinkSync(relative, path.join(root, "evidence-link"), "dir");
    const args = statusArgs(mode, kind === "relative traversal" ? relative : kind === "relative symlink" ? "evidence-link" : outsideEvidence);
    cpSync(path.join(root, "evidence"), outsideEvidence, { recursive: true });
    const result = run(args, { ...postEnv(), GATE_FINALIZE_TOKEN: finalizeToken });

    expect(result.status).toBe(mode === "post" || mode === "finalize-pass" ? 2 : 1);
    expect(result.stderr).toContain("evidence path must be inside the worktree");
    expect(calls()).toEqual([]);
    expect(existsSync(path.join(outsideEvidence, "gate-status.json"))).toBe(false);
    if (mode === "finalize-pass") expect(readFileSync(path.join(outsideEvidence, "gate-exit"), "utf8")).toBe("pending\n");
  } finally {
    rmSync(outside, { recursive: true, force: true });
  }
});

it("shows the canonical root-relative path for successful tier none evidence", () => {
  record("none", "NOT_REQUIRED");
  symlinkSync("evidence", path.join(root, "evidence-link"), "dir");
  const result = run(["from-record", "evidence-link"]);

  expect(result.status, result.stderr).toBe(0);
  expect(posts()[0]).toContain("description=none: records/docs only · evidence");
});

it.each([["fast", "PASS", "success"], ["fast", "FAIL", "failure"], ["none", "NOT_REQUIRED", "success"]])("posts %s %s", (tier, result, state) => {
  record(tier, result); const r = run(); expect(r.status, r.stderr).toBe(0);
  expect(posts()[0]).toContain(`state=${state}`);
  expect(posts()[0]).toContain(`description=${tier === "none" ? "none: records/docs only" : `${tier} ${result}`} · evidence`);
});
it.each([
  ["NOT_REQUIRED", "0", "success", "none: records/docs only · evidence"],
  ["FAIL", "1", "failure", "none FAIL · evidence"],
])("posts tier none %s with exit %s from a saved record", (result, exit, state, description) => {
  record("none", result);
  writeGateExit(exit);
  const retry = run();
  expect(retry.status, retry.stderr).toBe(0);
  expect(posts()).toEqual([["api", "--method", "POST", `repos/{owner}/{repo}/statuses/${head}`, "-f", `state=${state}`, "-f", "context=scopesigma/gate", "-f", `description=${description}`]]);
});
it.each([["NOT_REQUIRED", "1"], ["FAIL", "0"]])("refuses tier none %s with exit %s", (result, exit) => {
  record("none", result);
  writeGateExit(exit);
  const retry = run();
  expect(retry.status).toBe(1);
  expect(retry.stderr).toContain("gate exit and record disagree");
  expect(calls()).toEqual([]);
});
it.each([["LOOKUP_EXIT", "SHA unknown"], ["POST_EXIT", "POST failed"]])("warns and saves deferred evidence on %s", (variable, reason) => {
  const r = run(undefined, { [variable]: "1" });
  expect(r.status).not.toBe(0); expect(r.stderr).toContain(`WARNING: scopesigma/gate status NOT posted for ${head}`);
  expect(r.stderr).toContain(reason); expect(r.stderr).toContain("scripts/gate-status.sh from-record evidence");
  expect(JSON.parse(readFileSync(path.join(root, "evidence/gate-status.json"), "utf8"))).toMatchObject({ outcome: "not-posted", state: "success", description: "full PASS · evidence" });
  if (variable === "LOOKUP_EXIT") expect(posts()).toEqual([]);
});
it.each([
  [124, "GitHub SHA lookup timed out"],
  [125, "timeout failed (exit 125)"],
  [126, "timeout could not invoke gh (exit 126)"],
  [127, "Python or gh was not found (exit 127)"],
])("records timeout exit %i with its own reason", (exitCode, reason) => {
  writeFileSync(path.join(bin, "gh"), `#!/bin/bash\nexit ${exitCode}\n`, { mode: 0o700 });

  const result = run();

  expect(result.status).toBe(1);
  expect(result.stderr).toContain(`WARNING: scopesigma/gate status NOT posted for ${head}`);
  expect(result.stderr).toContain(reason);
  expect(JSON.parse(readFileSync(path.join(root, "evidence/gate-status.json"), "utf8"))).toMatchObject({ outcome: "not-posted", reason });
  expect(calls()).toEqual([]);
});

it.each([{ sourceDirty: "true" }, { sourceDirty: "UNKNOWN" }, { sourceDirty: false }, { sourceRevision: "a".repeat(40) }, { head: "a".repeat(40), sourceRevision: "a".repeat(40) }, { tier: "none", result: "PASS" }, { result: "NOT_RUN" }])("refuses invalid evidence %j", extra => {
  record("full", "PASS", extra); expect(run().status).not.toBe(0); expect(posts()).toEqual([]);
});
it("posts a full FAIL without a verification manifest from post and from the deferred retry", () => {
  record("full", "FAIL"); rmSync(path.join(root, "evidence/verification-run.json"));
  writeGateExit("1");
  expect(run(["post", "evidence"], { SOURCE_REVISION: head, SOURCE_DIRTY: "false", GATE_EXIT_CODE: "1", POST_EXIT: "1" }).status).not.toBe(0);
  const retry = run(); expect(retry.status, retry.stderr).toBe(0);
  expect(posts()).toHaveLength(2);
  expect(posts()[1]).toEqual(["api", "--method", "POST", `repos/{owner}/{repo}/statuses/${head}`, "-f", "state=failure", "-f", "context=scopesigma/gate", "-f", "description=full FAIL · evidence"]);
});
it("publishes a confirmed complete failure without a verification manifest", () => {
  record("full", "FAIL", { forced: true, commands: [{ command: "pnpm verify", status: "FAIL", exitCode: 1 }] });
  rmSync(path.join(root, "evidence/verification-run.json"));
  writeGateExit("1");

  const result = run();

  expect(result.status, result.stderr).toBe(0);
  expect(posts()[0]).toContain("state=failure");
  expect(posts()[0]).toContain("description=full FAIL (complete) · evidence");
});
it("still refuses a full PASS without a verification manifest", () => {
  rmSync(path.join(root, "evidence/verification-run.json"));
  expect(run().status).not.toBe(0); expect(posts()).toEqual([]);
});
it("posts through post only when the gate environment agrees", () => {
  writeGateExit("0");
  expect(run(["post", "evidence"], { SOURCE_REVISION: head, SOURCE_DIRTY: "false", GATE_EXIT_CODE: "0" }).status).toBe(0);
  expect(posts()).toHaveLength(1);
});
it("refuses to overwrite a non-zero exit beside a stale PASS and refuses its retry", () => {
  writeGateExit("3");
  const initial = run(modeArgs("post"), postEnv());
  expect(initial.status).toBe(2);
  expect(initial.stderr).toContain("gate-exit does not match GATE_EXIT_CODE");
  expect(readFileSync(path.join(root, "evidence/gate-exit"), "utf8")).toBe("3\n");

  for (const mode of ["from-record", "carry-over"]) {
    const retry = run(modeArgs(mode));
    expect(retry.status).toBe(1);
    expect(retry.stderr).toContain("gate exit and record disagree");
  }
  expect(calls()).toEqual([]);
});
it.each([
  ["3", "gate exit and record disagree"],
  ["pending", "invalid gate exit code"],
])("refuses a PASS with gate-exit %s when PYTHONOPTIMIZE is set", (code, reason) => {
  writeGateExit(code);
  const result = run(modeArgs("from-record"), { PYTHONOPTIMIZE: "1" });
  expect(result.status).toBe(1);
  expect(result.stderr).toContain(reason);
  expect(posts()).toEqual([]);
  expect(JSON.parse(readFileSync(path.join(root, "evidence/gate-status.json"), "utf8"))).toMatchObject({ outcome: "not-posted" });
});
it.each([{ options: [] }, { options: ["--finalize-pass"] }])("refuses post without a gate exit file with options $options", ({ options }) => {
  const result = run([...modeArgs("post"), ...options], postEnv());
  expect(result.status).toBe(2);
  expect(result.stderr).toContain("missing gate-exit");
  expect(existsSync(path.join(root, "evidence/gate-exit"))).toBe(false);
  expect(calls()).toEqual([]);
});
it("refuses the internal finalize-pass mode as a direct subcommand", () => {
  writeGateExit("pending");
  const result = run(["finalize-pass", "evidence"], { ...postEnv(), evidence: "evidence", GATE_FINALIZE_TOKEN: "0".repeat(32) });
  expect(result.status).not.toBe(0);
  expect(result.stderr).toContain("Usage:");
  expect(calls()).toEqual([]);
  expect(readFileSync(path.join(root, "evidence/gate-exit"), "utf8")).toBe("pending\n");
});
it.each([["post"], ["post", "--finalize-pass"], ["from-record"], ["record-tier"]])("refuses an empty evidence directory for %s", (mode, ...options) => {
  const result = run([mode, "", ...options], { ...postEnv(), GATE_FINALIZE_TOKEN: "0".repeat(32) });
  expect(result.status).not.toBe(0);
  expect(result.stderr).toContain("Usage:");
  expect(calls()).toEqual([]);
});
it("finalizes a pending PASS only with the token of the run that claimed it", () => {
  const token = "0123456789abcdef0123456789abcdef";
  writeGateExit("pending");
  writeFileSync(path.join(root, "evidence/gate-finalize.sha256"),
    `${createHash("sha256").update(`${token}\n`).digest("hex")}\n`);
  for (const [env, reason] of [[{}, "finalize token missing"], [{ GATE_FINALIZE_TOKEN: "f".repeat(32) }, "finalize token does not match this run"]] as const) {
    const refused = run([...modeArgs("post"), "--finalize-pass"], { ...postEnv(), ...env });
    expect(refused.status).toBe(2);
    expect(refused.stderr).toContain(reason);
    expect(readFileSync(path.join(root, "evidence/gate-exit"), "utf8")).toBe("pending\n");
    expect(calls()).toEqual([]);
  }
  const finalized = run([...modeArgs("post"), "--finalize-pass"], { ...postEnv(), GATE_FINALIZE_TOKEN: token });
  expect(finalized.status, finalized.stderr).toBe(0);
  expect(readFileSync(path.join(root, "evidence/gate-exit"), "utf8")).toBe("0\n");
});
it.each(["pending", "shard-worker"])("refuses %s evidence without calling GitHub", marker => {
  writeGateExit(marker);
  for (const mode of ["from-record", "carry-over"]) {
    const result = run(modeArgs(mode));
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("invalid gate exit code");
  }
  expect(calls()).toEqual([]);
});
it.each(["post", "from-record", "carry-over"])("refuses evidence containing shard.json in %s", mode => {
  writeGateExit("0");
  writeFileSync(path.join(root, "evidence/shard.json"), "{}");
  const result = run(modeArgs(mode), postEnv());
  expect(result.status).toBe(mode === "post" ? 2 : 1);
  expect(result.stderr).toContain("shard.json");
  expect(calls()).toEqual([]);
});
it("never posts success for a dirty live gate even with a clean-looking record", () => {
  writeGateExit("0");
  expect(run(["post", "evidence"], { SOURCE_REVISION: head, SOURCE_DIRTY: "true", GATE_EXIT_CODE: "0" }).status).not.toBe(0);
  expect(posts()).toEqual([]);
});
it.each(["records", "code", "rename"])("checks carry-over paths itself: %s", kind => {
  const from = head;
  mkdirSync(path.join(root, "docs/agents"), { recursive: true });
  if (kind === "rename") git("mv", "code.ts", "docs/agents/moved.md");
  else writeFileSync(path.join(root, kind === "records" ? "docs/agents/record.md" : "code.ts"), "changed");
  git("add", kind === "code" ? "code.ts" : "docs/agents"); git("commit", "-qm", "next");
  const to = git("rev-parse", "HEAD");
  const r = run(["carry-over", "--from", from, "--to", to, "--record", "evidence"]);
  if (kind === "records") {
    expect(r.status, r.stderr).toBe(0);
    expect(posts()[0]).toContain(`repos/{owner}/{repo}/statuses/${to}`);
    expect(posts()[0]).toContain(`description=carry-over ${from.slice(0, 12)} · full PASS · evidence`);
  } else { expect(r.status).not.toBe(0); expect(posts()).toEqual([]); }
});
it("refuses carry-over when the record does not name --from or failed", () => {
  expect(run(["carry-over", "--from", "a".repeat(40), "--to", head, "--record", "evidence"]).status).not.toBe(0);
  record("fast", "FAIL");
  expect(run(["carry-over", "--from", head, "--to", head, "--record", "evidence"]).status).not.toBe(0);
  expect(posts()).toEqual([]);
});
it("prepares probe rules identical to the existing main ruleset's replacement rules", () => {
  const rules = JSON.parse(readFileSync("config/github/ruleset-main-rules.json", "utf8"));
  const probe = JSON.parse(readFileSync("config/github/ruleset-protection-probe.json", "utf8"));
  expect(probe.rules).toEqual(rules); expect(probe.bypass_actors).toEqual([]);
  expect(probe).toMatchObject({ target: "branch", enforcement: "active", conditions: { ref_name: { include: ["refs/heads/protection-probe/**"], exclude: [] } } });
  expect(probe.name).toMatch(/temporary.*probe/i);
  expect(rules.map((r: { type: string }) => r.type).sort()).toEqual(["deletion", "non_fast_forward", "required_linear_history", "required_status_checks"]);
  const context = readFileSync("scripts/gate-status.sh", "utf8").match(/readonly CONTEXT='([^']+)'/)![1];
  expect(rules.find((r: { type: string }) => r.type === "required_status_checks").parameters).toEqual({ strict_required_status_checks_policy: false, do_not_enforce_on_create: false, required_status_checks: [{ context }] });
});

interface CoverageCase {
  name: string;
  pass: boolean;
  fault?: string;
  provenance?: object;
  gateDecision?: unknown;
  gate?: Record<string, unknown>;
  skip?: boolean;
  reason?: string;
  cpus?: number;
  f19Mode?: "serial" | "concurrent";
  wholeNumberFloat?: boolean;
}

const coverageCases: CoverageCase[] = [
  { name: "all lanes ran with toISOString timestamps", pass: true },
  { name: "combined record with per-shard decisions on separate timelines", provenance: combinedDecisions, gate: { shards: shardWorkers }, fault: "overlap-f19", pass: true },
  { name: "combined record missing a worker decision", provenance: { ...combinedDecisions, shardConcurrency: { primary: gateConcurrency(4) } }, gate: { shards: shardWorkers }, reason: "shard concurrency and gate workers disagree", pass: false },
  { name: "combined record with an extra worker decision", provenance: { ...combinedDecisions, shardConcurrency: { ...combinedDecisions.shardConcurrency, extra: gateConcurrency(4) } }, gate: { shards: shardWorkers }, reason: "shard concurrency and gate workers disagree", pass: false },
  { name: "combined record with a reserved worker key", provenance: { ...combinedDecisions, shardConcurrency: { ...combinedDecisions.shardConcurrency, ["__proto__"]: gateConcurrency(4) } }, gate: { shards: shardWorkers }, reason: "invalid concurrency decision", pass: false },
  { name: "combined record without gate workers", provenance: combinedDecisions, reason: "shard concurrency and gate workers disagree", pass: false },
  { name: "workers listed with an unsharded decision", gate: { shards: shardWorkers }, reason: "shard concurrency and gate workers disagree", pass: false },
  { name: "duplicate gate workers", provenance: combinedDecisions, gate: { shards: [...shardWorkers, shardWorkers[0]] }, reason: "shard concurrency and gate workers disagree", pass: false },
  { name: "current record without concurrency", fault: "no-concurrency", reason: "missing concurrency decision", pass: false },
  { name: "both concurrency forms", provenance: { shardConcurrency: { primary: gateConcurrency(4) } }, reason: "ambiguous concurrency decision", pass: false },
  { name: "empty shard decisions", provenance: { concurrency: undefined, shardConcurrency: {} }, reason: "invalid concurrency decision", pass: false },
  { name: "swapped concurrency shape", provenance: { concurrency: { primary: gateConcurrency(4) } }, reason: "invalid concurrency decision", pass: false },
  { name: "null concurrency decision", provenance: { concurrency: null }, reason: "invalid concurrency decision", pass: false },
  { name: "invalid overlap decision", provenance: { concurrency: { ...gateConcurrency(4), overlapUnitWork: undefined } }, reason: "invalid concurrency decision", pass: false },
  { name: "decision trimmed to lane mode and overlap flags", provenance: { concurrency: {
    laneMode: "sequential", overlapUnitWork: false, overlapDbWithSerial: false,
  } }, reason: "invalid concurrency decision", pass: false },
  { name: "decision without F-19", provenance: { concurrency: { ...gateConcurrency(4), f19: undefined } }, reason: "invalid concurrency decision", pass: false },
  { name: "decision with zero available CPUs", provenance: { concurrency: { ...gateConcurrency(4), availableCpus: 0 } }, reason: "invalid concurrency decision", pass: false },
  { name: "decision written with a whole-number float", wholeNumberFloat: true, pass: true },
  { name: "decision with a fractional CPU count", provenance: { concurrency: { ...gateConcurrency(4), availableCpus: 4.5 } }, reason: "invalid concurrency decision", pass: false },
  { name: "decision above the safe-integer bound", provenance: { concurrency: { ...gateConcurrency(4), availableCpus: 9007199254740992 } }, reason: "invalid concurrency decision", pass: false },
  { name: "decision with a string Chromium count", provenance: { concurrency: {
    ...gateConcurrency(4), playwright: { ...gateConcurrency(4).playwright, chromium: "3" },
  } }, reason: "invalid concurrency decision", pass: false },
  { name: "decision with an empty shard key", provenance: { concurrency: undefined, shardConcurrency: { "": gateConcurrency(4) } }, reason: "invalid concurrency decision", pass: false },
  { name: "wrong command lane", fault: "wrong-lane", reason: "invalid command lane", pass: false },
  { name: "planned F-19 skip", skip: true, pass: true },
  { name: "forced full gate with a planned F-19 skip", skip: true, gate: { forced: true }, reason: "forced gate skipped required performance evidence", pass: false },
  { name: "forced full gate with required F-19 completed", gate: { forced: true }, pass: true },
  { name: "legacy PASS without lane metadata", fault: "legacy", pass: false },
  { name: "dirty source", provenance: { sourceDirty: "true" }, reason: "dirty or unknown full source", pass: false },
  { name: "unknown source cleanliness", provenance: { sourceDirty: "UNKNOWN" }, reason: "dirty or unknown full source", pass: false },
  { name: "Boolean source cleanliness", provenance: { sourceDirty: false }, reason: "dirty or unknown full source", pass: false },
  { name: "wrong source revision", provenance: { sourceRevision: "a".repeat(40) }, reason: "full record sourceRevision mismatch", pass: false },
  { name: "lane steps without decision", fault: "no-decision", pass: false },
  { name: "skip without decision", skip: true, fault: "no-decision", pass: false },
  { name: "skip with a mismatched reason", skip: true, fault: "wrong-reason", pass: false },
  { name: "F-19 starts at the unit end and overlaps browser tests on nine CPUs", fault: "overlap-f19", cpus: 9, pass: true },
  { name: "F-19 overlaps browser tests on eight CPUs with concurrent lanes and F-19", fault: "overlap-f19", cpus: 8, reason: "F-19 started before the browser lane completed", pass: false },
  { name: "serial F-19 overlaps browser tests on nine CPUs with concurrent lanes", fault: "overlap-f19", cpus: 9, f19Mode: "serial", reason: "F-19 started before the browser lane completed", pass: false },
  { name: "unsharded sequential F-19 starts before browser completion", fault: "overlap-f19", reason: "F-19 started before the browser lane completed", pass: false },
  { name: "required F-19 is missing file evidence", fault: "no-f19-files", reason: "invalid F-19 file evidence", pass: false },
  { name: "required F-19 has empty file evidence", fault: "empty-f19-files", reason: "invalid F-19 file evidence", pass: false },
  { name: "required F-19 lists the wrong files", fault: "wrong-f19-files", reason: "invalid F-19 file evidence", pass: false },
  { name: "required F-19 lists duplicate files", fault: "duplicate-f19-files", reason: "invalid F-19 file evidence", pass: false },
  { name: "required F-19 lists the configured files out of order", fault: "reordered-f19-files", pass: true },
  { name: "F-19 starts before ordinary unit tests finish", fault: "early-f19-unit", reason: "F-19 started before the unit lane completed", pass: false },
  { name: "F-19 starts before recovery finishes", fault: "early-f19-recovery", reason: "F-19 started before the unit lane completed", pass: false },
  { name: "F-19 starts with a four-digit second fraction", fault: "sub-millisecond-f19", reason: "invalid verification timestamp", pass: false },
  { name: "F-19 follows a failed unit step", fault: "failed-unit-step", pass: false },
  { name: "required F-19 failed", fault: "failed-f19", pass: false },
  { name: "legacy PASS with a missing command", fault: "legacy-missing", pass: false },
  { name: "sub-millisecond reversal between build and browser", fault: "sub-millisecond", reason: "invalid verification timestamp", pass: false },
  { name: "new browser run starts before its build finishes", fault: "reversed-build", pass: false },
  { name: "historical browser row with a trailing build", fault: "old-browser-row", pass: false },
  { name: "renaming an early browser row cannot evade build ordering", fault: "renamed-browser-row", pass: false },
  { name: "record containing both browser rows", fault: "both-browser-rows", pass: false },
  { name: "PASS with invalid timing", fault: "bad-timing", pass: false },
  { name: "command timestamp without seconds", fault: "minute-timestamp", reason: "invalid verification timestamp", pass: false },
  { name: "manifest timestamp with hour 24", fault: "hour-24", reason: "invalid verification timestamp", pass: false },
  { name: "gate record without a performance decision", gateDecision: undefined, reason: "invalid gate performance decision", pass: false },
  { name: "gate record with a different performance decision", gateDecision: { runs: true, reason: "different" }, reason: "performance decisions disagree", pass: false },
  { name: "gate record with extra decision data", gateDecision: { runs: true, reason: "required", extra: true }, reason: "performance decisions disagree", pass: false },
  { name: "gate record with an own __proto__ decision key", gateDecision: { runs: true, reason: "required", ["__proto__"]: null }, reason: "performance decisions disagree", pass: false },
  { name: "gate record with numeric runs", gateDecision: { runs: 0, reason: "required" }, reason: "invalid gate performance decision", pass: false },
  { name: "gate record with empty decision reason", gateDecision: { runs: true, reason: "" }, reason: "invalid gate performance decision reason", pass: false },
  { name: "gate record with null decision", gateDecision: null, reason: "invalid gate performance decision", pass: false },
  { name: "skip on a non-test command", skip: true, fault: "unplanned-command-skip", pass: false },
  { name: "worker without its shard marker", skip: true, fault: "worker", pass: false },
  { name: "missing command", skip: true, fault: "missing", pass: false },
  { name: "command NOT_RUN", skip: true, fault: "not-run", pass: false },
  { name: "command FAIL", fault: "failed", pass: false },
  { name: "duplicate command", fault: "duplicate", pass: false },
];

it.each(coverageCases)("validates full PASS evidence for $name in TypeScript and from-record", async fixture => {
  const { skip, fault } = fixture;
  const performanceLane = { runs: !skip, reason: skip ? "no trigger" : "required" };
  const concurrencyDecision = gateConcurrency(fixture.cpus ?? 4, { f19Mode: fixture.f19Mode });
  const manifest = createGateRun({ sourceRevision: head, sourceDirty: "false", f19Files: performanceConfig.files, performanceLane,
    f19Execution: skip ? undefined : { ...concurrencyDecision.f19, files: performanceFiles }, now: () => timestamp });
  manifest.concurrency = concurrencyDecision;
  // A primary worker returns success for its own lanes even with e2e/build unassigned.
  const lanes = fault === "worker" ? ["fail-fast", "unit"] as const : undefined;
  expect(await runGateLanes(manifest, { now: () => timestamp, run: async () => 0 }, lanes)).toBe(0);

  const testRow = manifest.commands.find(row => row.command === "pnpm test")!;
  const f19 = testRow.steps![1]!;
  if (fault === "no-f19-files") delete f19.performance!.files;
  if (fault === "empty-f19-files") f19.performance!.files = [];
  if (fault === "wrong-f19-files") f19.performance!.files = [...performanceFiles.slice(1), { file: "wrong.test.ts", durationMs: 1 }];
  if (fault === "duplicate-f19-files") f19.performance!.files = [...performanceFiles, performanceFiles[0]!];
  if (fault === "reordered-f19-files") f19.performance!.files = [...performanceFiles].reverse();
  const build = manifest.commands.find(row => row.command === "pnpm build")!;
  if (fault === "wrong-reason") testRow.steps![1]!.reason = "different decision";
  if (fault === "early-f19-unit") testRow.steps![0]!.finishedAt = "2026-11-17T12:00:01.000Z";
  if (fault === "early-f19-recovery") manifest.commands.find(row => row.command === "pnpm test:recovery")!.finishedAt = "2026-11-17T12:00:01.000Z";
  if (fault === "sub-millisecond-f19") {
    testRow.steps![1]!.startedAt = "2026-11-17T12:00:00.0001Z";
    testRow.steps![1]!.finishedAt = "2026-11-17T12:00:01.000Z";
  }
  if (fault === "failed-unit-step") testRow.steps![0]!.status = "FAIL";
  if (fault === "failed-f19") testRow.steps![1]!.status = "FAIL";
  if (fault === "missing" || fault === "legacy-missing") manifest.commands = manifest.commands.filter(row => row !== build);
  if (fault === "wrong-lane") build.lane = testSteps.unit.lane;
  if (fault === "not-run") Object.assign(build, { status: "NOT_RUN", exitCode: null, startedAt: null, finishedAt: null });
  if (fault === "failed") Object.assign(build, { status: "FAIL", exitCode: 1 });
  if (fault === "duplicate") Object.assign(build, { command: "pnpm lint" });
  if (fault === "bad-timing") build.finishedAt = "2026-11-17T11:59:59.999Z";
  if (fault === "minute-timestamp") build.startedAt = "2026-11-17T12:00Z";
  if (fault === "hour-24") manifest.startedAt = "2026-11-17T24:00:00Z";
  if (fault === "unplanned-command-skip") build.status = "PASS_WITH_SKIPS";
  const browser = manifest.commands.find(row => row.command === "pnpm test:e2e:gate")!;
  browser.browserProjects = fixture.provenance === combinedDecisions
    ? [...contract.browser.projects, contract.browser.longWorkflowsProject]
    : [...contract.browser.projects];
  if (fault === "overlap-f19") browser.finishedAt = "2026-11-17T12:00:01.000Z";
  if (fault === "sub-millisecond") {
    build.finishedAt = "2026-11-17T12:00:00.0009Z";
    browser.startedAt = "2026-11-17T12:00:00.0001Z";
  }
  if (fault === "reversed-build" || fault === "renamed-browser-row") build.finishedAt = "2026-11-17T12:00:01.000Z";
  if (fault === "old-browser-row") build.startedAt = build.finishedAt = "2026-11-17T12:00:01.000Z";
  if (fault === "old-browser-row" || fault === "renamed-browser-row") Object.assign(browser, { command: "pnpm test:e2e" });
  if (fault === "both-browser-rows") manifest.commands.push(Object.assign({ ...browser }, { command: "pnpm test:e2e" }));
  const legacy = fault === "legacy" || fault === "legacy-missing";
  if (legacy) delete testRow.steps;
  const decision = fault === "no-decision" || legacy ? undefined : performanceLane;
  record("full", "PASS", { performanceLane: "gateDecision" in fixture ? fixture.gateDecision : decision, ...fixture.gate });
  const concurrency = legacy || fault === "no-concurrency" ? undefined : manifest.concurrency;
  writeManifest({ ...manifest, performanceLane: decision, concurrency, ...fixture.provenance });
  const manifestFile = path.join(root, "evidence/verification-run.json");
  if (fixture.wholeNumberFloat) {
    const json = readFileSync(manifestFile, "utf8").replace('"availableCpus":4', '"availableCpus":4.0');
    expect(json).toContain('"availableCpus":4.0');
    writeFileSync(manifestFile, json);
  }
  writeGateExit("0");

  const evidence: unknown = JSON.parse(readFileSync(manifestFile, "utf8"));
  const gate: unknown = JSON.parse(readFileSync(path.join(root, "evidence/gate-run.json"), "utf8"));
  const tsVerdict = evaluateCommandEvidence(evidence, head, { gateRecord: gate, f19Files: performanceConfig.files });
  const expectedTsVerdict = fixture.pass ? "PASS" : "FAIL";
  const result = run();
  expect({ typescript: tsVerdict, python: result.status === 0 }, result.stderr)
    .toEqual({ typescript: expectedTsVerdict, python: fixture.pass });
  if (fixture.reason === "invalid concurrency decision") {
    expect(concurrencyEvidenceSchema.safeParse(evidence).success, fixture.reason).toBe(false);
  }
  if ("reason" in fixture) expect(result.stderr).toContain(fixture.reason);
  if (fixture.pass) {
    const posted = posts();
    expect(posted).toHaveLength(1);
    const description = posted[0]!.find(arg => arg.startsWith("description="))!.slice("description=".length);
    expect(description).toContain(skip ? "full PASS (performance lane skipped)" : "full PASS (complete) · evidence");
    expect(description.length).toBeLessThanOrEqual(140);
  } else {
    expect(calls()).toEqual([]);
  }
});

function copyStatusReader(evidenceContract: object) {
  mkdirSync(path.join(root, "scripts"));
  mkdirSync(path.join(root, "src/verification"), { recursive: true });
  mkdirSync(path.join(root, "config/gate"), { recursive: true });
  const script = path.join(root, "scripts/gate-status.sh");
  copyFileSync("scripts/gate-status.sh", script);
  copyFileSync("config/gate/performance-lane.json", path.join(root, "config/gate/performance-lane.json"));
  copyFileSync("config/gate/gate-map.json", path.join(root, "config/gate/gate-map.json"));
  writeFileSync(path.join(root, "src/verification/gate-evidence.json"), JSON.stringify(evidenceContract));
  return script;
}

it("refuses a duplicate role in the lane contract in TypeScript and Python", async () => {
  const duplicated = { ...contract, lanes: { ...contract.lanes, extra: "unit" } };
  const result = run(undefined, {}, copyStatusReader(duplicated));
  vi.resetModules();
  vi.doMock("./gate-evidence.json", () => ({ default: duplicated }));
  try {
    const typescript = await import("./gate-evidence").then(() => "loaded", (error: unknown) => String(error));
    expect({ typescript, python: result.stderr }).toEqual({
      typescript: expect.stringMatching(/duplicate lane role/i),
      python: expect.stringContaining("duplicate lane role"),
    });
    expect(result.status).toBe(1);
  } finally {
    vi.doUnmock("./gate-evidence.json");
    vi.resetModules();
  }
});

it.each(["post", "from-record", "carry-over"])("validates the planned skip before posting in %s", async mode => {
  const performanceLane = { runs: false, reason: "no trigger" };
  const manifest = createGateRun({ sourceRevision: head, sourceDirty: "false", f19Files: [], performanceLane, now: () => timestamp });
  manifest.concurrency = gateConcurrency(4);
  await runGateLanes(manifest, { now: () => timestamp, run: async () => 0 });
  record("full", "PASS", { performanceLane: { runs: false, reason: "different decision" } });
  writeManifest(manifest);
  writeGateExit("0");

  const refused = run(modeArgs(mode), postEnv());
  expect(refused.status).toBe(mode === "post" ? 2 : 1);
  expect(refused.stderr).toContain("performance decisions disagree");
  expect(calls()).toEqual([]);

  record("full", "PASS", { performanceLane });
  writeManifest(manifest);
  const accepted = run(modeArgs(mode), postEnv());
  const prefix = mode === "carry-over" ? `carry-over ${head.slice(0, 12)} · ` : "";
  expect(accepted.status, accepted.stderr).toBe(0);
  expect(posts()).toHaveLength(1);
  expect(posts()[0]).toContain(`description=${prefix}full PASS (performance lane skipped) · evidence`);
});

it("validates step assignments from a contract with renamed lanes and reordered roles", async () => {
  const rename = (lane: string) => `renamed-${lane}`;
  const renamedContract = {
    ...contract,
    lanes: Object.fromEntries(Object.entries(contract.lanes).map(([lane, role]) => [rename(lane), role])),
    commandLanes: Object.fromEntries(Object.entries(contract.commandLanes).map(([command, lane]) => [command, rename(lane)])),
    testSteps: {
      f19: { ...contract.testSteps.f19, lane: rename(contract.testSteps.f19.lane) },
      unit: { ...contract.testSteps.unit, lane: rename(contract.testSteps.unit.lane) },
    },
  };
  const manifest = createGateRun({ sourceRevision: head, sourceDirty: "false", f19Files: performanceConfig.files,
    f19Execution: { ...gateConcurrency(4).f19, files: performanceFiles }, now: () => timestamp });
  manifest.concurrency = gateConcurrency(4);
  expect(await runGateLanes(manifest, { now: () => timestamp, run: async () => 0 })).toBe(0);
  const gateRecord = { head, sourceRevision: head, performanceLane: manifest.performanceLane };
  const evidenceOptions = { gateRecord, f19Files: performanceConfig.files };
  record("full", "PASS", gateRecord);
  expect(evaluateCommandEvidence(manifest, head, evidenceOptions)).toBe("PASS");
  const evidence = writeManifest({
    ...manifest,
    commands: manifest.commands.map(row => ({
      ...row, lane: rename(row.lane), steps: row.steps?.map(step => ({ ...step, lane: rename(step.lane) })),
    })),
  });
  const script = copyStatusReader(renamedContract);

  vi.resetModules();
  vi.doMock("./gate-evidence.json", () => ({ default: renamedContract }));
  try {
    const { evaluateCommandEvidence: evaluateRenamedEvidence } = await import("./command-evidence");
    expect(evaluateRenamedEvidence(evidence, head, evidenceOptions)).toBe("PASS");
  } finally {
    vi.doUnmock("./gate-evidence.json");
    vi.resetModules();
  }

  const result = run(undefined, {}, script);
  expect(result.status, result.stderr).toBe(0);
  expect(posts()).toHaveLength(1);
});

it("publishes a finalized resource error and refuses to carry it over", () => {
  record("full", "RUNNER_ERROR", { error: "RUNNER_ERROR: resource (exit 137)" });
  writeGateExit("75");
  const result = run();
  expect(result.status, result.stderr).toBe(0);
  expect(posts()[0]).toEqual(expect.arrayContaining(["state=error", "description=gate runner error: resource"]));
  expect(run(["carry-over", "--from", head, "--to", head, "--record", "evidence"]).status).not.toBe(0);
});

it("records a downscaled pass with its complete coverage qualification", () => {
  record("full", "PASS", { downscaled: "browser 5→3" });
  const manifest = JSON.parse(readFileSync(path.join(root, "evidence/verification-run.json"), "utf8"));
  manifest.commands.find((row: { command: string }) => row.command === contract.browser.test).browserProjects = contract.browser.projects;
  manifest.commands.find((row: { command: string }) => row.command === testCommand).steps[0].argv = [
    "pnpm", "test", ...[...performanceConfig.files].sort().flatMap(file => ["--exclude", file]),
  ];
  writeManifest(manifest);
  writeGateExit("0");
  const result = run();
  expect(result.status, result.stderr).toBe(0);
  expect(posts()[0]).toContain("description=full PASS (complete) · downscaled browser 5→3 · evidence");
});
