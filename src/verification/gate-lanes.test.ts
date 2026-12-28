import { expect, it } from "vitest";
import { evaluateCommandEvidence, verificationCommands } from "./command-evidence";
import { gateConcurrency } from "./gate-concurrency";
import { createChangeLaneRun, createGateRun, findF19BudgetFiles, runGateLanes, type ChangeLane } from "./gate-lanes";
import performanceConfig from "../../config/gate/performance-lane.json" with { type: "json" };

const head = "a".repeat(40);
const f19Files = [...performanceConfig.files].sort();
// A valid gate record for the manifest, so negative cases fail for their own reason.
const evidenceOptions = (manifest: { performanceLane?: unknown }) => ({ gateRecord: { head, sourceRevision: head, performanceLane: manifest.performanceLane }, f19Files });
const fileEvidence = f19Files.map(file => ({ file, durationMs: 1 }));
function fixture(concurrency = gateConcurrency(6)) {
  let tick = 0;
  const now = () => new Date(Date.UTC(2026, 10, 16, 0, 0, tick++)).toISOString();
  const record = createGateRun({ sourceRevision: head, sourceDirty: "false", f19Files, f19Execution: { ...concurrency.f19, files: fileEvidence }, now });
  record.concurrency = concurrency;
  return { record, now };
}

it("reports NOT_RUN after an abort before any command or concurrency decision", () => {
  const now = () => "2026-09-30T12:00:00.000Z";
  const manifest = createGateRun({ sourceRevision: head, sourceDirty: "false", f19Files, now });
  manifest.generatedAt = now();
  expect(evaluateCommandEvidence(manifest, head, evidenceOptions(manifest))).toBe("NOT_RUN");
});

it("rejects both concurrency decisions when all commands are NOT_RUN", () => {
  const { record, now } = fixture();
  record.generatedAt = now();
  const manifest = { ...record, shardConcurrency: { primary: gateConcurrency(4) } };
  expect(evaluateCommandEvidence(manifest, head, evidenceOptions(manifest))).toBe("FAIL");
});

it("passes all evidence commands while splitting unit and F-19 steps", async () => {
  const { record, now } = fixture();
  const calls: { lane: string; argv: readonly string[] }[] = [];
  const exitCode = await runGateLanes(record, { now, run: async (lane, argv) => { calls.push({ lane, argv }); return 0; } });
  expect(exitCode).toBe(0);
  expect(record.commands.map(row => row.command)).toEqual(verificationCommands);
  expect(evaluateCommandEvidence(record, head, evidenceOptions(record))).toBe("PASS");
  expect(record.commands.every(row => row.lane && row.startedAt && row.finishedAt && row.exitCode === 0)).toBe(true);
  expect(record.commands.find(row => row.command === "pnpm test")?.steps).toEqual([
    { name: "unit-without-F19", lane: "unit", argv: ["pnpm", "test", ...f19Files.flatMap(file => ["--exclude", file])], status: "PASS", exitCode: 0, startedAt: expect.any(String), finishedAt: expect.any(String) },
    { name: "f19-budgets", lane: "f19", argv: ["pnpm", "exec", "vitest", "run", "--config", "config/vitest.config.ts", "--project", "serial", ...f19Files], status: "PASS", exitCode: 0, startedAt: expect.any(String), finishedAt: expect.any(String), performance: { ...gateConcurrency(6).f19, files: fileEvidence } },
  ]);
  expect(calls.map(call => call.argv.join(" "))).toEqual([
    "pnpm lint", "pnpm typecheck", "pnpm test:budget", "pnpm db:check", "pnpm db:migrate:clean", "pnpm audit --prod",
    ["pnpm", "test", ...f19Files.flatMap(file => ["--exclude", file])].join(" "),
    "pnpm build", "pnpm test:recovery", "pnpm test:e2e:gate",
    ["pnpm", "exec", "vitest", "run", "--config", "config/vitest.config.ts", "--project", "serial", ...f19Files].join(" "),
  ]);
});

it.each(["pnpm lint", "pnpm audit --prod"])("stops before parallel lanes when %s fails", async command => {
  const { record, now } = fixture();
  expect(await runGateLanes(record, { now, run: async (_lane, argv) => argv.join(" ") === command ? 7 : 0 })).toBe(1);
  expect(record.commands.find(row => row.command === command)).toMatchObject({ status: "FAIL", exitCode: 7 });
  expect(record.commands.filter(row => row.lane !== "fail-fast").every(row => row.status === "NOT_RUN" && row.startedAt === null)).toBe(true);
  expect(record.commands.find(row => row.command === "pnpm test")?.steps?.every(step => step.status === "NOT_RUN")).toBe(true);
  expect(record.generatedAt).not.toBe("");
});

function deferred() {
  let resolve!: (code: number) => void;
  const promise = new Promise<number>(done => { resolve = done; });
  return { promise, resolve };
}
const flush = async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); };

it.each(["unit", "e2e"] as const)("lets the other lane finish after %s fails and runs F-19 only if unit passes", async failedLane => {
  const { record, now } = fixture();
  record.concurrency = gateConcurrency(failedLane === "unit" ? 10 : 6);
  const waiting = deferred();
  const calls: string[] = [];
  const running = runGateLanes(record, { now, run: async (lane, argv) => {
    calls.push(argv.join(" "));
    if (lane === failedLane && argv[1] !== "test:recovery") return 4;
    if (lane === (failedLane === "unit" ? "e2e" : "unit")) return waiting.promise;
    return 0;
  } });
  await flush();
  expect(record.generatedAt).toBe(""); // The surviving lane is still running.
  waiting.resolve(0);
  expect(await running).toBe(1);
  const survivor = record.commands.filter(row => row.lane === (failedLane === "unit" ? "e2e" : "unit"));
  expect(survivor.find(row => row.command === (failedLane === "unit" ? "pnpm build" : "pnpm test:recovery"))).toMatchObject({ status: "PASS" });
  expect(record.commands.find(row => row.command === "pnpm test")?.steps?.[1]?.status).toBe(failedLane === "unit" ? "NOT_RUN" : "PASS");
  expect(record.commands.find(row => row.command === "pnpm test:recovery")?.status).toBe("PASS");
  expect(record.commands.some(row => row.status === "FAIL")).toBe(true);
  expect(calls.some(call => call.startsWith("pnpm exec vitest"))).toBe(failedLane === "e2e");
});

it("starts F-19 on nine CPUs after the unit lane while browser tests are still running", async () => {
  const { record, now } = fixture(gateConcurrency(9));
  const recoveryWait = deferred();
  const browserWait = deferred();
  const f19Wait = deferred();
  const calls: string[] = [];
  const running = runGateLanes(record, { now, run: async (lane, argv) => {
    calls.push(lane);
    if (argv[1] === "test:recovery") return recoveryWait.promise;
    if (argv[1] === "test:e2e:gate") return browserWait.promise;
    if (lane === "f19") return f19Wait.promise;
    return 0;
  } });
  await flush();
  const unit = record.commands.find(row => row.command === "pnpm test")!;
  const recovery = record.commands.find(row => row.command === "pnpm test:recovery")!;
  const browser = record.commands.find(row => row.command === "pnpm test:e2e:gate")!;
  const f19 = unit.steps![1]!;
  expect(recovery.startedAt).not.toBeNull();
  expect(browser.startedAt).not.toBeNull();
  expect(f19.startedAt).toBeNull();

  recoveryWait.resolve(0);
  await flush();
  expect(f19.startedAt! > recovery.finishedAt!).toBe(true);
  expect(f19.startedAt! > unit.steps![0]!.finishedAt!).toBe(true);
  expect(browser.finishedAt).toBeNull();
  browserWait.resolve(0);
  await flush();
  expect(record.generatedAt).toBe(""); // F-19 still owns part of the unit pipeline.
  f19Wait.resolve(0);
  expect(await running).toBe(0);
  expect(calls.filter(lane => lane === "f19")).toHaveLength(1);
  expect(unit.finishedAt).toBe(f19.finishedAt);
  expect(evaluateCommandEvidence(record, head, evidenceOptions(record))).toBe("PASS");
});

it.each([6, 10])("skips F-19 on %i CPUs when recovery fails", async cpus => {
  const { record, now } = fixture();
  record.concurrency = gateConcurrency(cpus);
  const calls: string[] = [];
  expect(record.performanceLane.runs).toBe(true);
  const exitCode = await runGateLanes(record, { now, run: async (lane, argv) => {
    calls.push(lane);
    return argv.join(" ") === "pnpm test:recovery" ? 5 : 0;
  } });

  expect(exitCode).toBe(1);
  expect(calls).not.toContain("f19");
  const unit = record.commands.find(row => row.command === "pnpm test")!;
  expect(unit).toMatchObject({ status: "NOT_RUN", exitCode: null });
  expect(unit.steps![0]).toMatchObject({ status: "PASS" });
  expect(unit.steps![1]).toMatchObject({ status: "NOT_RUN", exitCode: null, startedAt: null, finishedAt: null });
  expect(record.commands.filter(row => row.status === "FAIL")).toMatchObject([
    { command: "pnpm test:recovery", exitCode: 5 },
  ]);
});

it.each([
  [4, "serial"],
  [6, "serial"],
  [8, "concurrent"],
] as const)("waits for browser tests before starting F-19 on %i CPUs in %s mode", async (cpus, mode) => {
  const { record, now } = fixture(gateConcurrency(cpus));
  const browserWait = deferred();
  const calls: string[] = [];
  const running = runGateLanes(record, { now, run: async (lane, argv) => {
    calls.push(lane);
    if (argv[1] === "test:e2e:gate") return browserWait.promise;
    return 0;
  } });

  const browser = record.commands.find(row => row.command === "pnpm test:e2e:gate")!;
  const f19 = record.commands.find(row => row.command === "pnpm test")!.steps![1]!;
  await flush();
  expect(browser.startedAt).not.toBeNull();
  expect(f19.startedAt).toBeNull();
  browserWait.resolve(0);
  expect(await running).toBe(0);
  expect(f19.startedAt! > browser.finishedAt!).toBe(true);
  expect(f19.performance?.mode).toBe(mode);
  if (mode === "concurrent") expect(f19.argv).toContain("config/vitest-f19.config.ts");
  expect(calls.filter(lane => lane === "f19")).toHaveLength(1);
  expect(evaluateCommandEvidence(record, head, evidenceOptions(record))).toBe("PASS");
});

it("waits for ordinary unit tests even after overlapping recovery passes", async () => {
  const { record, now } = fixture(gateConcurrency(10));
  const unitWait = deferred();
  const running = runGateLanes(record, { now, run: async (lane, argv) => lane === "unit" && argv[1] === "test" ? unitWait.promise : 0 });
  await flush();
  expect(record.commands.find(row => row.command === "pnpm test:recovery")?.status).toBe("PASS");
  const [unit, f19] = record.commands.find(row => row.command === "pnpm test")!.steps!;
  expect(f19!.startedAt).toBeNull();
  unitWait.resolve(0);
  expect(await running).toBe(0);
  expect(f19!.startedAt! > unit!.finishedAt!).toBe(true);
});

it.each(["unit", "e2e", "f19"] as const)("records a thrown spawn error in %s and finishes the record", async failedLane => {
  const { record, now } = fixture();
  expect(await runGateLanes(record, { now, run: async lane => { if (lane === failedLane) throw new Error("ENOENT"); return 0; } })).toBe(1);
  expect(record.generatedAt).not.toBe("");
  const timing = failedLane === "e2e" ? record.commands.find(row => row.command === "pnpm build") : record.commands.find(row => row.command === "pnpm test")!.steps!.find(step => step.lane === failedLane);
  expect(timing).toMatchObject({ status: "FAIL", exitCode: null, error: "ENOENT", startedAt: expect.any(String), finishedAt: expect.any(String) });
});

it("fails the combined unit result when only the F-19 invocation fails", async () => {
  const { record, now } = fixture();
  expect(await runGateLanes(record, { now, run: async lane => lane === "f19" ? 9 : 0 })).toBe(1);
  expect(record.commands.find(row => row.command === "pnpm test")).toMatchObject({ status: "FAIL", exitCode: 9 });
  expect(evaluateCommandEvidence(record, head, evidenceOptions(record))).toBe("FAIL");
});


it("discovers budget-importing test files from source text without Git", () => {
  expect(findF19BudgetFiles([
    { path: "src/application/new.integration.test.ts", source: 'import { budget } from "../../tests/f19-budgets";' },
    { path: "src/application/newer.integration.test.ts", source: "import '../../tests/f19-budgets.ts';" },
    { path: "src/application/regular.test.ts", source: 'import { fixture } from "../../tests/database-support";' },
    { path: "src/application/helper.ts", source: 'import { budget } from "../../tests/f19-budgets";' },
  ])).toEqual(["src/application/new.integration.test.ts", "src/application/newer.integration.test.ts"]);
});


it("ignores example import strings and comments when discovering F-19 files", () => {
  expect(findF19BudgetFiles([
    { path: "src/string.test.ts", source: `const example = 'import { budget } from "../../tests/f19-budgets";';` },
    { path: "src/comment.test.ts", source: '// import { budget } from "../../tests/f19-budgets";' },
  ])).toEqual([]);
});

it.each([
  [4, 0, "NOT_RUN", null],
  [10, 1, "PASS", 0],
] as const)("records a browser failure on %i CPUs with %i F-19 calls", async (cpus, f19Calls, status, unitExitCode) => {
  const { record, now } = fixture(gateConcurrency(cpus));
  const calls: string[] = [];
  expect(await runGateLanes(record, { now, run: async (lane, argv) => {
    calls.push(lane);
    return argv.join(" ") === "pnpm test:e2e:gate" ? 5 : 0;
  } })).toBe(1);
  expect(calls.filter(lane => lane === "f19")).toHaveLength(f19Calls);
  expect(record.commands.filter(row => row.status === "FAIL").map(row => row.command)).toEqual(["pnpm test:e2e:gate"]);
  const unit = record.commands.find(row => row.command === "pnpm test")!;
  expect(unit).toMatchObject({ status, exitCode: unitExitCode });
  expect(unit.steps!.map(step => step.status)).toEqual(["PASS", status]);
  expect(evaluateCommandEvidence(record, head, evidenceOptions(record))).toBe("FAIL");
});

it("passes a full gate with a deliberately skipped performance step and records the skip honestly", async () => {
  const { now } = fixture();
  const performanceLane = { runs: false, reason: "no changed path matches a performance-lane trigger" };
  const record = createGateRun({ sourceRevision: head, sourceDirty: "false", f19Files, now, performanceLane });
  record.concurrency = gateConcurrency(6);
  const lanes: string[] = [];
  expect(await runGateLanes(record, { now, run: async lane => { lanes.push(lane); return 0; } })).toBe(0);
  expect(lanes).not.toContain("f19");
  const unit = record.commands.find(row => row.command === "pnpm test")!;
  expect(unit).toMatchObject({ status: "PASS_WITH_SKIPS", exitCode: 0 });
  expect(unit.steps![1]).toMatchObject({ status: "NOT_RUN", exitCode: null, startedAt: null, finishedAt: null, reason: performanceLane.reason });
  expect(record.performanceLane).toEqual(performanceLane);
  expect(evaluateCommandEvidence(record, head, evidenceOptions(record))).toBe("PASS");
});

it.each(["pnpm test:e2e:gate", "pnpm test:recovery"])("does not let a planned performance skip conceal a failure in %s", async command => {
  const { now } = fixture();
  const record = createGateRun({ sourceRevision: head, sourceDirty: "false", f19Files, now, performanceLane: { runs: false, reason: "no changed path matches a performance-lane trigger" } });
  record.concurrency = gateConcurrency(6);
  expect(await runGateLanes(record, { now, run: async (_lane, argv) => argv.join(" ") === command ? 5 : 0 })).toBe(1);
  expect(record.commands.find(row => row.command === "pnpm test")).toMatchObject({ status: "NOT_RUN", exitCode: null });
  expect(record.commands.filter(row => row.status === "FAIL").map(row => row.command)).toEqual([command]);
});

it("does not launch browsers or F-19 after the standalone build fails", async () => {
  const { record, now } = fixture();
  record.concurrency = gateConcurrency(4);
  expect(await runGateLanes(record, { now, run: async (_lane, argv) => argv.join(" ") === "pnpm build" ? 7 : 0 })).toBe(1);
  expect(record.commands.find(row => row.command === "pnpm build")).toMatchObject({ status: "FAIL", exitCode: 7 });
  expect(record.commands.find(row => row.command === "pnpm test:e2e:gate")).toMatchObject({ status: "NOT_RUN", startedAt: null });
  expect(record.commands.find(row => row.command === "pnpm test")?.steps?.[1]).toMatchObject({ status: "NOT_RUN", startedAt: null });
});

it("refuses to start any lane without a concurrency decision", async () => {
  const { record, now } = fixture();
  delete record.concurrency;
  const calls: string[] = [];
  await expect(runGateLanes(record, { now, run: async lane => { calls.push(lane); return 0; } }))
    .rejects.toThrow("Missing gate concurrency decision");
  expect(calls).toEqual([]);
});

it("refuses to count a planned skip when the recorded step reason disagrees", async () => {
  const { record, now } = fixture();
  record.performanceLane = { runs: false, reason: "no trigger" };
  const test = record.commands.find(row => row.command === "pnpm test")!;
  test.steps![1]!.reason = "different decision";
  expect(await runGateLanes(record, { now, run: async () => 0 })).toBe(1);
  expect(test.status).toBe("NOT_RUN");
});

const changeCommands = {
  static: [[{ argv: ["lint"] }, { argv: ["typecheck"] }], [{ argv: ["database check"] }]],
  unit: [[{ argv: ["unit tests"] }]],
  build: [[{ argv: ["build"] }]],
  browser: [[{ argv: ["browser tests"] }]],
};

it.each(["static", "unit", "build", "browser"] as const)("cancels unfinished work when %s fails first", async failedLane => {
  const record = createChangeLaneRun(changeCommands);
  const failure = deferred();
  const build = deferred();
  const started: string[] = [];
  const cancelled: string[] = [];
  const running = runGateLanes(record, { nowMs: () => 1000, run: async (lane, { argv }, signal) => {
    const command = argv[0]!;
    started.push(command);
    if (lane === failedLane && command !== "typecheck") return { code: await failure.promise };
    if (lane === "build" && failedLane === "browser") return { code: await build.promise };
    return new Promise(resolve => signal.addEventListener("abort", () => {
      cancelled.push(command);
      resolve({ code: 137 });
    }, { once: true }));
  } });

  expect(started).toEqual(["lint", "typecheck", "unit tests", "build"]);
  if (failedLane === "browser") {
    build.resolve(0);
    await flush();
  }
  failure.resolve(7);
  expect(await running).toBe(7);
  expect(cancelled).toContain("typecheck");
  const completed: ChangeLane[] = failedLane === "browser" ? ["build"] : [];
  expect(record.lanes.filter(row => row.status === "PASS").map(row => row.lane)).toEqual(completed);
  const unfinished = record.lanes.filter(row => row.lane !== failedLane && !completed.includes(row.lane));
  expect(unfinished.every(row => row.status === "NOT_RUN" && row.reason === `cancelled after ${failedLane} failed`)).toBe(true);
  expect(record.lanes.find(row => row.lane === failedLane)).toMatchObject({ status: "FAIL", exitCode: 7 });
  expect(started).not.toContain("database check");
  expect(started.slice(4)).toEqual(failedLane === "browser" ? ["browser tests"] : []);
});

it("runs dependent stages only after their prerequisites pass and counts the work", async () => {
  const record = createChangeLaneRun(changeCommands);
  const lint = deferred();
  const build = deferred();
  const started: string[] = [];
  let nowMs = 0;
  const running = runGateLanes(record, { nowMs: () => nowMs, run: async (_lane, { argv }) => {
    started.push(argv[0]!);
    if (argv[0] === "lint") return { code: await lint.promise };
    if (argv[0] === "build") return { code: await build.promise };
    if (argv[0] === "browser tests") return { code: 0, tests: 6, files: 2 };
    return { code: 0 };
  } });

  expect(started).toEqual(["lint", "typecheck", "unit tests", "build"]);
  nowMs = 1000;
  build.resolve(0);
  await flush();
  expect(started.at(-1)).toBe("browser tests");
  expect(started).not.toContain("database check");
  nowMs = 2000;
  lint.resolve(0);
  expect(await running).toBe(0);
  expect(started.at(-1)).toBe("database check");
  expect(record.lanes).toEqual([
    expect.objectContaining({ lane: "static", seconds: 2, status: "PASS" }),
    expect.objectContaining({ lane: "unit", seconds: 1, status: "PASS" }),
    expect.objectContaining({ lane: "build", seconds: 1, status: "PASS" }),
    expect.objectContaining({ lane: "browser", seconds: 0, status: "PASS", tests: 6, files: 2 }),
  ]);
});
