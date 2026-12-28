import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import contract from "./gate-evidence.json" with { type: "json" };
import plans from "../../config/gate/shards.json" with { type: "json" };
import performanceConfig from "../../config/gate/performance-lane.json" with { type: "json" };
import { gateConcurrency } from "./gate-concurrency";
import { combineShards } from "./gate-shards";
import { createGateRun, runGateLanes, type GateLane } from "./gate-lanes";
import { evaluateCommandEvidence } from "./command-evidence";

const head = "a".repeat(40);
const plan = plans["primary-f19"] as { primary: GateLane[]; remote: GateLane[] };
const workers = { shards: Object.entries(plan).map(([name, lanes]) => ({ name, lanes })) };
const f19Files = performanceConfig.files;
function evidenceOptions({ performanceLane }: ReturnType<typeof createGateRun>) {
  return { gateRecord: { ...workers, head, sourceRevision: head, performanceLane }, f19Files };
}
const browserProjects = [...contract.browser.projects, contract.browser.longWorkflowsProject];
const fileEvidence = f19Files.map(file => ({ file, durationMs: 1234 }));
function gateRecord(record: ReturnType<typeof createGateRun>) {
  return { schema: "scopesigma-gate-run/1", tier: "full", head: record.sourceRevision, sourceRevision: record.sourceRevision, sourceDirty: "false", result: "PASS", commands: [{ command: "pnpm verify", status: "PASS", exitCode: 0, startedAt: record.startedAt, finishedAt: record.generatedAt }] };
}
const shardCpus = { primary: 4, remote: 10 };
async function fixture(selectedPlan: Record<string, GateLane[]> = plan, cpusByShard: Record<string, number> = shardCpus) {
  const records: Record<string, unknown> = {};
  for (const [name, lanes] of Object.entries(selectedPlan)) {
    const record = createGateRun({
      sourceRevision: head, sourceDirty: "false", f19Files, now: () => new Date().toISOString(),
      f19Execution: lanes.includes("f19") ? {
        mode: "concurrent", cpus: 10, threshold: 8, reason: "10 available CPUs meet threshold 8",
        files: fileEvidence,
      } : undefined,
    });
    const cpus = cpusByShard[name];
    record.concurrency = gateConcurrency(cpus ?? 4, { prioritizeBrowserWorkflows: true });
    await runGateLanes(record, { now: () => new Date().toISOString(), run: async () => 0 }, lanes);
    if (lanes.includes("e2e")) record.commands.find(row => row.command === contract.browser.test)!.browserProjects = browserProjects;
    if (cpus === undefined) delete record.concurrency;
    records[name] = { schema: "scopesigma-gate-shard/1", sourceTree: "tree", lanes: [...lanes], record, gateRun: gateRecord(record), exitCode: 0 };
  }
  return records;
}
it("combines exactly covered lane evidence into the existing command contract", async () => {
  const result = combineShards(plan, await fixture(), head, "tree", f19Files);
  expect(result.result).toBe("PASS");
  expect(result.record.commands.find(row => row.command === contract.browser.test)?.browserProjects).toEqual(browserProjects);
  expect(evaluateCommandEvidence(result.record, head, evidenceOptions(result.record))).toBe("PASS");
  expect(result.record.commands.find(row => row.command === "pnpm test")?.steps?.[1]?.performance).toEqual({
    mode: "concurrent", cpus: 10, threshold: 8, reason: "10 available CPUs meet threshold 8",
    files: fileEvidence,
  });
});
it("rejects a sharded F-19 step that starts before its own recovery command finishes", async () => {
  const values = await fixture();
  const { record } = values.primary as { record: ReturnType<typeof createGateRun> };
  const f19 = record.commands.find(row => row.command === "pnpm test")!.steps![1]!;
  const recovery = record.commands.find(row => row.command === "pnpm test:recovery")!;
  recovery.finishedAt = new Date(Date.parse(f19.startedAt!) + 1).toISOString();
  const combined = combineShards(plan, values, head, "tree", f19Files);
  expect(combined.result).toBe("FAIL");
  expect(combined.errors).toContain("Combined command evidence failed");
  expect(evaluateCommandEvidence(combined.record, head, evidenceOptions(combined.record))).toBe("FAIL");
});
it("rejects a plan that splits the unit and performance lanes across workers", async () => {
  const split: Record<string, GateLane[]> = { primary: ["fail-fast", "unit"], remote: ["e2e", "f19"] };
  const combined = combineShards(split, await fixture(split), head, "tree", f19Files);
  expect(combined.result).toBe("FAIL");
  expect(combined.shards.remote?.reasons).toContain("Plan must assign unit and F-19 to the same worker");
});
it("preserves each host's concurrency decision in the combined manifest", async () => {
  const combined = combineShards(plan, await fixture(plan, shardCpus), head, "tree", f19Files);
  expect(combined.result).toBe("PASS");
  const manifest = JSON.parse(JSON.stringify(combined.record));
  expect(manifest).not.toHaveProperty("concurrency");
  expect(manifest.shardConcurrency).toEqual({
    primary: gateConcurrency(shardCpus.primary),
    remote: gateConcurrency(shardCpus.remote, { prioritizeBrowserWorkflows: true }),
  });
  expect(evaluateCommandEvidence(manifest, head, evidenceOptions(manifest))).toBe("PASS");
});
it("rejects a shard without a concurrency decision", async () => {
  const combined = combineShards(plan, await fixture(plan, { primary: shardCpus.primary }), head, "tree", f19Files);
  expect(combined.result).toBe("FAIL");
  expect(combined.errors).toContain("remote: missing concurrency decision");
  expect(combined.shards.primary).toEqual({ result: "PASS", reasons: [] });
  expect(combined.shards.remote).toEqual({ result: "FAIL", reasons: ["missing concurrency decision"] });
  expect(evaluateCommandEvidence(combined.record, head, evidenceOptions(combined.record))).toBe("FAIL");
});
it.each(["missing", "unreadable", "schema", "revision", "tree", "dirty", "transport", "failed", "not-run", "duplicate"])("fails closed on %s evidence", async fault => {
  const records = await fixture();
  const remote = records.remote as { schema: string; sourceTree: string; exitCode: number; lanes: GateLane[]; record: ReturnType<typeof createGateRun> };
  if (fault === "missing") delete records.remote;
  if (fault === "unreadable") records.remote = "{";
  if (fault === "schema") remote.schema = "unknown";
  if (fault === "revision") remote.record.sourceRevision = "other";
  if (fault === "tree") remote.sourceTree = "other";
  if (fault === "dirty") remote.record.sourceDirty = "true";
  if (fault === "transport") remote.exitCode = 255;
  if (fault === "failed") remote.record.commands.find(row => row.command === "pnpm build")!.status = "FAIL";
  if (fault === "not-run") remote.record.commands.find(row => row.command === "pnpm build")!.status = "NOT_RUN";
  if (fault === "duplicate") remote.lanes.push("unit");
  expect(combineShards(plan, records, head, "tree", f19Files).result).toBe("FAIL");
});
it("preserves an intentional performance skip", async () => {
  const records: Record<string, unknown> = {};
  for (const [name, lanes] of Object.entries(plan)) {
    const record = createGateRun({ sourceRevision: head, sourceDirty: "false", f19Files, performanceLane: { runs: false, reason: "no trigger" }, now: () => new Date().toISOString() });
    record.concurrency = gateConcurrency(shardCpus[name as keyof typeof shardCpus]);
    await runGateLanes(record, { now: () => new Date().toISOString(), run: async () => 0 }, lanes);
    records[name] = { schema: "scopesigma-gate-shard/1", sourceTree: "tree", lanes: [...lanes], record, gateRun: gateRecord(record), exitCode: 0 };
  }
  const combined = combineShards(plan, records, head, "tree", f19Files);
  expect(combined.result).toBe("PASS");
  expect(combined.record.commands.find(row => row.command === "pnpm test")?.status).toBe("PASS_WITH_SKIPS");
  expect(evaluateCommandEvidence(combined.record, head, evidenceOptions(combined.record))).toBe("PASS");
});
it("fails when the primary fails", async () => {
  const records = await fixture();
  (records.primary as { exitCode: number }).exitCode = 1;
  expect(combineShards(plan, records, head, "tree", f19Files).result).toBe("FAIL");
});
it("rejects commands executed on both shards even if they pass", async () => {
  const records = await fixture();
  const primary = records.primary as { record: ReturnType<typeof createGateRun> };
  const remote = records.remote as { record: ReturnType<typeof createGateRun> };
  Object.assign(remote.record.commands.find(row => row.command === "pnpm lint")!, primary.record.commands.find(row => row.command === "pnpm lint"));
  expect(combineShards(plan, records, head, "tree", f19Files).result).toBe("FAIL");
});
it.each(["unsharded", "sharded"])("posts one passing status from finalized %s evidence", async shape => {
  const combined = combineShards(plan, await fixture(), head, "tree", f19Files);
  expect(combined.result, combined.errors.join("; ")).toBe("PASS");
  const { shardConcurrency, ...commands } = combined.record;
  const manifest = shape === "unsharded"
    ? { ...commands, concurrency: gateConcurrency(shardCpus.remote, { prioritizeBrowserWorkflows: true }) }
    : { ...commands, shardConcurrency };
  const gateMetadata = {
    head, sourceRevision: head, performanceLane: combined.record.performanceLane,
    ...(shape === "sharded" ? workers : {}),
  };
  expect(evaluateCommandEvidence(manifest, head, { gateRecord: gateMetadata, f19Files })).toBe("PASS");
  const directory = mkdtempSync(join(tmpdir(), "combined-status-"));
  try {
    writeFileSync(join(directory, "verification-run.json"), JSON.stringify(manifest));
    writeFileSync(join(directory, "gate-run.json"), JSON.stringify({ schema: "scopesigma-gate-run/1", sourceDirty: "false", tier: "full", result: combined.result, ...gateMetadata }));
    writeFileSync(join(directory, "gate-exit"), "0\n");
    // gate-status.sh confines evidence to the worktree; the stub names the temp root as that worktree.
    writeFileSync(join(directory, "git"), `#!/bin/sh\ncase "$*" in "rev-parse --show-toplevel") echo "${tmpdir()}";; esac\nexit 0\n`, { mode: 0o755 });
    writeFileSync(join(directory, "gh"), '#!/bin/sh\ncase "$*" in *POST*) echo post >> "$POSTS";; esac\n', { mode: 0o755 });
    execFileSync("bash", ["scripts/gate-status.sh", "post", directory], { env: { ...process.env, PATH: `${directory}:${process.env.PATH}`, POSTS: join(directory, "posts"), SOURCE_REVISION: head, SOURCE_DIRTY: "false", GATE_EXIT_CODE: "0" } });
    expect(readFileSync(join(directory, "posts"), "utf8")).toBe("post\n");
  } finally { rmSync(directory, { recursive: true, force: true }); }
});
it("rejects a missing unassigned command rather than accepting a fabricated replacement", async () => {
  const records = await fixture();
  const remote = records.remote as { record: { commands: { command: string }[] } };
  remote.record.commands.find(row => row.command === "pnpm lint")!.command = "unknown";
  expect(combineShards(plan, records, head, "tree", f19Files).result).toBe("FAIL");
});
it("fails legacy command evidence too when identity validation fails", async () => {
  const records = await fixture();
  (records.remote as { sourceTree: string }).sourceTree = "wrong";
  const combined = combineShards(plan, records, head, "tree", f19Files);
  expect(evaluateCommandEvidence(combined.record, head, { gateRecord: {}, f19Files })).toBe("FAIL");
});

it.each(Object.entries(plans))("covers all commands with the committed %s plan", async (_name, selected) => {
  const selectedPlan = selected as Record<string, GateLane[]>;
  expect(combineShards(selectedPlan, await fixture(selectedPlan), head, "tree", f19Files).result).toBe("PASS");
});
it.each(["missing", "fail", "wrong-head"])("rejects a %s raw worker gate record", async fault => {
  const records = await fixture();
  const remote = records.remote as { gateRun?: ReturnType<typeof gateRecord> };
  if (fault === "missing") delete remote.gateRun;
  if (fault === "fail") remote.gateRun!.result = "FAIL";
  if (fault === "wrong-head") remote.gateRun!.head = "other";
  expect(combineShards(plan, records, head, "tree", f19Files).result).toBe("FAIL");
});
it.each(["malformed", "missing-worker", "wrong-tree", "incomplete"])("reports the rejected %s shard as FAIL with its own reason", async fault => {
  const records = await fixture();
  const remote = records.remote as { sourceTree: string; gateRun?: unknown; record: ReturnType<typeof createGateRun> };
  if (fault === "malformed") records.remote = {};
  if (fault === "missing-worker") delete remote.gateRun;
  if (fault === "wrong-tree") remote.sourceTree = "other";
  if (fault === "incomplete") remote.record.commands.find(row => row.command === "pnpm build")!.status = "NOT_RUN";
  const combined = combineShards(plan, records, head, "tree", f19Files);
  expect(combined.shards.primary).toEqual({ result: "PASS", reasons: [] });
  expect(combined.shards.remote!.result).toBe("FAIL");
  expect(combined.shards.remote!.reasons.length).toBeGreaterThan(0);
  expect(combined.result).toBe("FAIL");
});

it("identifies the shard with a reversed mixed-precision step interval", async () => {
  const records = await fixture();
  const primary = records.primary as { record: ReturnType<typeof createGateRun> };
  const f19 = primary.record.commands.find(row => row.command === "pnpm test")!.steps![1]!;
  f19.startedAt = "2026-11-18T12:00:00.9Z";
  f19.finishedAt = "2026-11-18T12:00:00Z";
  const combined = combineShards(plan, records, head, "tree", f19Files);
  expect(combined.result).toBe("FAIL");
  expect(combined.shards.primary).toEqual({ result: "FAIL", reasons: ["incomplete step f19-budgets"] });
});

it("checks the transport plan against renamed contract lanes before invoking Git", () => {
  const root = mkdtempSync(join(tmpdir(), "gate-transport-plan-"));
  try {
    for (const directory of ["scripts/dev", "src/verification", "config/gate", "bin"]) {
      mkdirSync(join(root, directory), { recursive: true });
    }
    copyFileSync("scripts/dev/gate-shards.py", join(root, "scripts/dev/gate-shards.py"));
    copyFileSync("config/gate/cleanup-budget.py", join(root, "config/gate/cleanup-budget.py"));
    const rename = (lane: string) => `renamed-${lane}`;
    const laneEntries = Object.entries(contract.lanes);
    const lanes = Object.fromEntries(laneEntries.map(([lane, role]) => [rename(lane), role]));
    writeFileSync(join(root, "src/verification/gate-evidence.json"), JSON.stringify({ ...contract, lanes, testSteps: Object.fromEntries(Object.entries(contract.testSteps)
      .map(([role, step]) => [role, { ...step, lane: rename(step.lane) }])) }));
    writeFileSync(join(root, "site.env"), [
      "REMOTE_SSH_ALIAS=fixture", "REMOTE_CHECKOUT=/fixture/checkout",
      "REMOTE_WORKTREE_ROOT=/fixture/worktrees", "REMOTE_LOCK=/fixture/lock", "PRIMARY_LABEL=primary", "REMOTE_LABEL=remote",
    ].join("\n"));
    const env = {
      NODE_ENV: "test" as const,
      PATH: `${root}/bin:${process.env.PATH}`,
      SCOPESIGMA_GATE_SHARDS_FILE: join(root, "site.env"),
    };
    writeFileSync(join(root, "bin/git"), "#!/bin/sh\necho plan-reached-git >&2\nexit 42\n", { mode: 0o700 });
    const run = (primary: string[], remote: string[], cwd = root) => {
      writeFileSync(join(root, "config/gate/shards.json"), JSON.stringify({ balanced: { primary, remote } }));
      return spawnSync("python3", ["-I", join(root, "scripts/dev/gate-shards.py"), "--base", head, "--evidence", "evidence"], { cwd, env, encoding: "utf8" });
    };
    const primary = plan.primary.map(rename), remote = plan.remote.map(rename);
    const valid = run(primary, remote);
    expect(valid.stderr).toContain("returned non-zero exit status 42");
    expect(run(primary, remote, join(root, "bin")).stderr).toContain("returned non-zero exit status 42");
    const split = run([rename("fail-fast"), rename("unit")], [rename("e2e"), rename("f19")]);
    expect(split.status).toBe(1);
    expect(split.stderr).toContain("Shard plan must assign unit and F-19 to the same worker");
    expect(split.stderr).not.toContain("exit status 42");
    for (const invalid of [run(plan.primary, plan.remote), run(remote, primary), run(primary, [remote[0]!, primary[0]!])]) {
      expect(invalid.status).toBe(1);
      expect(invalid.stderr).toContain("Invalid shard plan");
      expect(invalid.stderr).not.toContain("exit status 42");
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
