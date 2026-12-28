import ts from "typescript";
import { canOverlapF19WithBrowser, type GateConcurrency } from "./gate-concurrency";
import type { PerformanceLaneDecision, PerformanceLaneExecution } from "./performance-lane";
import type { HostOnlySkipRecord } from "./powershell-test-support";
import { commandLanes, gateStatus, isPlannedSkip, laneIds, passed, testCommand, testSteps, verificationCommands, withPlannedSkip, type GateLane, type GateStatus, type VerificationCommand } from "./gate-evidence";

export type { GateLane, GateStatus } from "./gate-evidence";

const { PASS, PASS_WITH_SKIPS, FAIL, NOT_RUN } = gateStatus;
export interface CommandTiming {
  status: GateStatus;
  exitCode: number | null;
  startedAt: string | null;
  finishedAt: string | null;
  error?: string;
}
export interface GateStep extends CommandTiming {
  name: string;
  lane: GateLane;
  argv: string[];
  reason?: string;
  performance?: PerformanceLaneExecution;
}
export interface GateCommandRow extends CommandTiming {
  command: VerificationCommand;
  lane: GateLane;
  steps?: GateStep[];
  browserProjects?: string[];
}
export interface GateRun {
  startedAt: string;
  generatedAt: string;
  sourceRevision: string;
  sourceDirty: string;
  commands: GateCommandRow[];
  performanceLane: PerformanceLaneDecision;
  concurrency?: GateConcurrency;
  hostOnlySkips?: HostOnlySkipRecord[];
}
export interface GateDependencies {
  now: () => string;
  run: (lane: GateLane, argv: readonly string[]) => Promise<number>;
}

const commandsInLane = (lane: GateLane) => verificationCommands.filter(command => commandLanes[command] === lane);
// Stage order is independent of manifest order. F-19 remains part of pnpm test.
const gateStages = {
  first: commandsInLane(laneIds.failFast),
  middle: [
    { lane: laneIds.unit, commands: commandsInLane(laneIds.unit) },
    // Run the recorded build first; the browser-only script uses its standalone output.
    { lane: laneIds.e2e, commands: commandsInLane(laneIds.e2e) },
  ],
} as const;
const notRun = (): CommandTiming => ({ status: NOT_RUN, exitCode: null, startedAt: null, finishedAt: null });

export const f19VitestConfigs = { serial: "config/vitest.config.ts", concurrent: "config/vitest-f19.config.ts" };

export function createGateRun(options: {
  sourceRevision: string;
  sourceDirty: string;
  f19Files: readonly string[];
  unitExcludes?: readonly string[];
  performanceLane?: PerformanceLaneDecision;
  f19Execution?: PerformanceLaneExecution;
  f19Report?: string;
  now: () => string;
}): GateRun {
  const files = [...new Set(options.f19Files)].sort();
  const excluded = [...new Set([...files, ...(options.unitExcludes ?? [])])];
  const performanceLane = options.performanceLane ?? { runs: true, reason: "standalone full verification" };
  const mode = options.f19Execution?.mode ?? "serial";
  const f19Arguments = ["pnpm", "exec", "vitest", "run", "--config", f19VitestConfigs[mode]];
  if (mode === "serial") f19Arguments.push("--project", "serial");
  f19Arguments.push(...files);
  if (options.f19Report) f19Arguments.push("--reporter=default", "--reporter=json", "--outputFile=" + options.f19Report);
  return {
    startedAt: options.now(), generatedAt: "", sourceRevision: options.sourceRevision, sourceDirty: options.sourceDirty,
    performanceLane,
    commands: verificationCommands.map(command => ({
      command, lane: commandLanes[command],
      ...notRun(),
      ...(command === testCommand ? { steps: [
        { ...testSteps.unit, argv: ["pnpm", "test", ...excluded.flatMap(file => ["--exclude", file])], ...notRun() },
        { ...testSteps.f19, argv: f19Arguments, ...notRun(), ...(options.f19Execution ? { performance: options.f19Execution } : {}), ...(!performanceLane.runs ? { reason: performanceLane.reason } : {}) },
      ] } : {}),
    })),
  };
}

const changeLaneIds = ["static", "unit", "build", "browser"] as const;
export type ChangeLane = typeof changeLaneIds[number];
export interface ChangeLaneRow {
  lane: ChangeLane;
  status: typeof PASS | typeof FAIL | typeof NOT_RUN;
  exitCode: number | null;
  reason?: string;
  error?: string;
  seconds: number;
  tests: number;
  files: number;
}
type ChangeStages<Command> = Readonly<Record<ChangeLane, readonly (readonly Command[])[]>>;
interface ChangeLaneRun<Command> {
  mode: "change";
  commands: ChangeStages<Command>;
  lanes: ChangeLaneRow[];
}
interface ChangeLaneDependencies<Command> {
  nowMs: () => number;
  sequential?: boolean;
  run: (lane: ChangeLane, command: Command, signal: AbortSignal) => Promise<{ code: number; tests?: number; files?: number }>;
}

export function createChangeLaneRun<Command>(commands: ChangeStages<Command>): ChangeLaneRun<Command> {
  return {
    mode: "change", commands,
    lanes: changeLaneIds.map(lane => ({ lane, status: NOT_RUN, exitCode: null, seconds: 0, tests: 0, files: 0 })),
  };
}

async function runChangeLanes<Command>(record: ChangeLaneRun<Command>, { run, nowMs, sequential }: ChangeLaneDependencies<Command>): Promise<number> {
  const controller = new AbortController();
  const { signal } = controller;
  let failed: ChangeLaneRow | undefined;
  function fail(row: ChangeLaneRow, exitCode: number | null, error?: string) {
    if (signal.aborted) return;
    failed = row;
    Object.assign(row, { status: FAIL, exitCode, ...(error === undefined ? {} : { error }) });
    controller.abort(`cancelled after ${row.lane} failed`);
  }
  async function execute(row: ChangeLaneRow, prerequisite?: Promise<void>) {
    if (prerequisite) await prerequisite;
    if (!signal.aborted) {
      const started = nowMs();
      for (const stage of record.commands[row.lane]) {
        if (signal.aborted) break;
        await Promise.all(stage.map(async command => {
          try {
            const { code, tests = 0, files = 0 } = await run(row.lane, command, signal);
            row.tests += tests;
            row.files += files;
            if (code !== 0) fail(row, code);
          } catch (error) {
            fail(row, null, error instanceof Error ? error.message : String(error));
          }
        }));
      }
      row.seconds = Math.round(nowMs() - started) / 1000;
      if (!signal.aborted) Object.assign(row, { status: PASS, exitCode: 0 });
    }
    if (signal.aborted && row !== failed) row.reason = signal.reason;
  }
  const [staticChecks, unit, build, browser] = record.lanes as [ChangeLaneRow, ChangeLaneRow, ChangeLaneRow, ChangeLaneRow];
  if (sequential) {
    for (const lane of [staticChecks, unit, build, browser]) await execute(lane);
  } else {
    const staticRun = execute(staticChecks), unitRun = execute(unit), buildRun = execute(build);
    await Promise.all([staticRun, unitRun, buildRun, execute(browser, buildRun)]);
  }
  return failed ? failed.exitCode ?? 1 : 0;
}

export function runGateLanes<Command>(record: ChangeLaneRun<Command>, dependencies: ChangeLaneDependencies<Command>): Promise<number>;
export function runGateLanes(record: GateRun, dependencies: GateDependencies, selected?: readonly GateLane[]): Promise<number>;
export function runGateLanes<Command>(
  record: GateRun | ChangeLaneRun<Command>, dependencies: GateDependencies | ChangeLaneDependencies<Command>, selected?: readonly GateLane[],
): Promise<number> {
  return "mode" in record
    ? runChangeLanes(record, dependencies as ChangeLaneDependencies<Command>)
    : runCompleteLanes(record, dependencies as GateDependencies, selected);
}

async function runCompleteLanes(record: GateRun, { run, now }: GateDependencies, selected?: readonly GateLane[]): Promise<number> {
  const owns = (lane: GateLane) => !selected || selected.includes(lane);
  const rowFor = (command: VerificationCommand) => record.commands.find(row => row.command === command)!;
  const execute = async (timing: CommandTiming, lane: GateLane, argv: readonly string[]) => {
    timing.startedAt = now();
    try { timing.exitCode = await run(lane, argv); }
    catch (error) { timing.error = error instanceof Error ? error.message : String(error); }
    finally {
      timing.finishedAt = now();
      timing.status = timing.exitCode === 0 ? PASS : FAIL;
    }
    return passed(timing);
  };
  const executeCommand = async (command: VerificationCommand) => {
    const row = rowFor(command);
    if (!row.steps) return execute(row, row.lane, command.split(" "));
    const step = row.steps[0]!;
    const succeeded = await execute(step, step.lane, step.argv);
    row.startedAt = step.startedAt;
    if (!succeeded) Object.assign(row, { status: FAIL, exitCode: step.exitCode, finishedAt: step.finishedAt, ...(step.error ? { error: step.error } : {}) });
    return succeeded;
  };
  try {
    const { concurrency } = record;
    if (!concurrency) throw new Error("Missing gate concurrency decision.");
    for (const command of gateStages.first) if (owns(laneIds.failFast) && !await executeCommand(command)) return 1;
    const unit = rowFor(testCommand);
    const f19 = unit.steps!.find(step => step.name === testSteps.f19.name)!;
    const runPerformance = async () => {
      if (owns(f19.lane) && record.performanceLane.runs) await execute(f19, f19.lane, f19.argv);
    };
    const runsLocalLanesConcurrently = concurrency.laneMode === "concurrent" && owns(laneIds.unit) && owns(laneIds.e2e);
    const overlapPerformance = runsLocalLanesConcurrently && canOverlapF19WithBrowser(concurrency);
    const executeLane = async (stage: typeof gateStages.middle[number]) => {
      if (!owns(stage.lane)) return true;
      if (stage.lane === laneIds.unit && concurrency.overlapUnitWork) {
        // Both recovery clusters are dedicated. Wait for both command verdicts.
        if (!(await Promise.all(stage.commands.map(executeCommand))).every(Boolean)) return false;
      } else {
        for (const command of stage.commands) if (!await executeCommand(command)) return false;
      }
      if (stage.lane === laneIds.unit && overlapPerformance) await runPerformance();
      return true;
    };
    const results: boolean[] = [];
    if (concurrency.laneMode === "sequential") {
      for (const stage of gateStages.middle) results.push(await executeLane(stage));
    } else {
      results.push(...await Promise.all(gateStages.middle.map(executeLane)));
    }
    const [unitPassed, browserPassed] = results;
    // Concurrent middle lanes still collect F-19 evidence after a browser failure.
    if (!overlapPerformance && unitPassed && (browserPassed || runsLocalLanesConcurrently)) await runPerformance();
    // A failed step fails pnpm test. If recovery fails after the unit step passes,
    // F-19 stays NOT_RUN. An e2e failure blocks F-19 in sequential mode only.
    // In those cases pnpm test stays NOT_RUN, and only the failed command records FAIL.
    // A planned skip counts as complete only after both prerequisite lanes passed.
    const plannedSkip = results.every(Boolean) && isPlannedSkip(f19, record.performanceLane);
    const failed = unit.steps!.find(step => step.status === FAIL);
    unit.status = failed ? FAIL : unit.steps!.every(step => passed(step) || (step === f19 && plannedSkip)) ? PASS : NOT_RUN;
    unit.status = withPlannedSkip(unit.status, record.performanceLane.runs);
    unit.exitCode = (unit.status === PASS || unit.status === PASS_WITH_SKIPS) ? 0 : failed ? failed.exitCode ?? 1 : null;
    unit.finishedAt = f19.finishedAt ?? unit.steps![0]!.finishedAt;
    if (selected) return record.commands.every(row => row.steps
      ? row.steps.every(step => !owns(step.lane) || passed(step) || (step === f19 && plannedSkip))
      : !owns(row.lane) || passed(row)) ? 0 : 1;
    return record.commands.every(row => passed(row, row.command === testCommand ? withPlannedSkip(PASS, record.performanceLane.runs) : PASS)) ? 0 : 1;
  } finally { record.generatedAt = now(); }
}

/** Same test-file scope as config/vitest.config.ts; source contents come from src/, never Git. */
export function findF19BudgetFiles(sources: readonly { path: string; source: string }[]): string[] {
  return sources.filter(({ path, source }) => path.startsWith("src/") && path.endsWith(".test.ts")
    && ts.preProcessFile(source, true).importedFiles.some(({ fileName }) => /(?:^|\/)tests\/f19-budgets(?:\.[cm]?[jt]s)?$/.test(fileName)))
    .map(({ path }) => path).sort();
}
