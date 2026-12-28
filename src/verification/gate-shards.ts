import { z } from "zod";
import type { GateConcurrency } from "./gate-concurrency";
import { createGateRun, type GateLane, type GateRun } from "./gate-lanes";
import { evaluateCommandEvidence } from "./command-evidence";
import {
  concurrencyEvidenceSchema, gateLanes, gateLaneSchema as lane, gateStatus, gateStepSchema, gateTimingSchema, gateTimestampSchema,
  hasConcurrencyDecision, isPlannedSkip, passed, performanceLaneDecisionSchema, sourceRevisionSchema,
  testSteps, verificationCommandSchema, withPlannedSkip,
} from "./gate-evidence";
import { performanceLaneExecutionSchema } from "./performance-lane";
import { hostOnlySkipRecordSchema } from "./powershell-test-support";

const { PASS, PASS_WITH_SKIPS, FAIL, NOT_RUN } = gateStatus;
const step = gateStepSchema.extend({ argv: z.array(z.string()), performance: performanceLaneExecutionSchema.optional() });
const schema = z.object({
  gateRun: z.object({ schema: z.literal("scopesigma-gate-run/1"), tier: z.literal("full"), head: z.string(), sourceRevision: z.string(), sourceDirty: z.literal("false"), result: z.literal(PASS), forced: z.boolean().optional(), commands: z.array(gateTimingSchema.extend({ command: z.literal("pnpm verify"), status: z.literal(PASS), exitCode: z.literal(0) })).length(1) }),
  schema: z.literal("scopesigma-gate-shard/1"), sourceTree: z.string(), lanes: z.array(lane), exitCode: z.literal(0),
  record: concurrencyEvidenceSchema.extend({
    startedAt: gateTimestampSchema, generatedAt: gateTimestampSchema, sourceRevision: sourceRevisionSchema, sourceDirty: z.literal("false"),
    performanceLane: performanceLaneDecisionSchema,
    hostOnlySkips: z.array(hostOnlySkipRecordSchema).optional(),
    commands: z.array(gateTimingSchema.extend({ command: verificationCommandSchema, lane, steps: z.array(step).optional(), browserProjects: z.array(z.string()).optional() })),
  }),
});
const byTime = (a: string, b: string) => Date.parse(a) - Date.parse(b);

export interface ShardOutcome { result: typeof PASS | typeof FAIL; reasons: string[] }
type CombinedGateRun = Omit<GateRun, "concurrency"> & { shardConcurrency?: Record<string, GateConcurrency> };

/** A partial row is never a pass: every leaf command/step has exactly one owner. */
export function combineShards(plan: Record<string, readonly GateLane[]>, values: Record<string, unknown>, head: string, tree: string, f19Files: readonly string[]): { result: typeof PASS | typeof FAIL; errors: string[]; record: CombinedGateRun; shards: Record<string, ShardOutcome> } {
  const errors: string[] = [];
  const outcomes: Record<string, ShardOutcome> = Object.fromEntries(Object.keys(plan).map(name => [name, { result: PASS, reasons: [] }]));
  const reject = (name: string, reason: string) => {
    outcomes[name]!.result = FAIL;
    outcomes[name]!.reasons.push(reason);
    errors.push(`${name}: ${reason}`);
  };
  const now = () => "1970-01-01T00:00:00.000Z";
  const record: CombinedGateRun = createGateRun({ sourceRevision: head, sourceDirty: "false", f19Files: [], now });
  const all = Object.values(plan).flat();
  if (all.length !== gateLanes.length || !gateLanes.every(laneId => all.includes(laneId))) {
    Object.keys(plan).forEach(name => reject(name, "Plan must cover every lane exactly once"));
  }
  if (!Object.values(plan).some(lanes => lanes.includes(testSteps.unit.lane) && lanes.includes(testSteps.f19.lane))) {
    Object.keys(plan).forEach(name => reject(name, "Plan must assign unit and F-19 to the same worker"));
  }
  const shards: z.infer<typeof schema>[] = [];
  const shardConcurrency: [string, GateConcurrency][] = [];
  for (const [name, lanes] of Object.entries(plan)) {
    const parsed = schema.safeParse(values[name]);
    if (!parsed.success) { reject(name, "missing, unreadable or invalid shard"); continue; }
    const shard = parsed.data;
    if (shard.sourceTree !== tree || shard.record.sourceRevision !== head || shard.gateRun.head !== head || shard.gateRun.sourceRevision !== head || JSON.stringify([...shard.lanes].sort()) !== JSON.stringify([...lanes].sort())) reject(name, "identity or plan mismatch");
    if (shard.record.commands.length !== record.commands.length || new Set(shard.record.commands.map(row => row.command)).size !== record.commands.length) reject(name, "command coverage mismatch");
    if (!passed(shard.gateRun.commands[0]!)) reject(name, "incomplete worker gate");
    for (const row of shard.record.commands) {
      if (row.status === FAIL) reject(name, "failed command row");
      const expected = record.commands.find(candidate => candidate.command === row.command)!;
      if (row.lane !== expected.lane || Boolean(row.steps) !== Boolean(expected.steps)) reject(name, "command layout mismatch");
      if (row.steps && (row.steps.length !== expected.steps?.length || row.steps.some((leaf, index) => leaf.name !== expected.steps?.[index]?.name || leaf.lane !== expected.steps?.[index]?.lane))) reject(name, "step layout mismatch");
      if (row.steps) {
        for (const leaf of row.steps) {
          if (lanes.includes(leaf.lane) && !passed(leaf) && !isPlannedSkip(leaf, shard.record.performanceLane)) reject(name, `incomplete step ${leaf.name}`);
        }
        if (row.steps.every(leaf => lanes.includes(leaf.lane)) && !passed(row, withPlannedSkip(PASS, shard.record.performanceLane.runs))) reject(name, `incomplete aggregate ${row.command}`);
        for (const leaf of row.steps) if (!lanes.includes(leaf.lane) && (leaf.status !== NOT_RUN || leaf.exitCode !== null || leaf.startedAt !== null || leaf.finishedAt !== null)) reject(name, "unassigned step executed");
      } else if (lanes.includes(row.lane) && !passed(row)) reject(name, `incomplete command ${row.command}`);
      else if (!lanes.includes(row.lane) && (row.status !== NOT_RUN || row.exitCode !== null || row.startedAt !== null || row.finishedAt !== null)) reject(name, "unassigned command executed");
    }
    shards.push(shard);
    if (shard.record.concurrency && hasConcurrencyDecision(shard.record, "concurrency")) shardConcurrency.push([name, shard.record.concurrency]);
    else reject(name, "missing concurrency decision");
  }
  if (shardConcurrency.length) record.shardConcurrency = Object.fromEntries(shardConcurrency);
  if (shards.length) {
    record.startedAt = shards.map(s => s.record.startedAt).sort(byTime)[0]!;
    record.performanceLane = shards[0]!.record.performanceLane;
    if (shards.some(s => JSON.stringify(s.record.performanceLane) !== JSON.stringify(record.performanceLane))) Object.keys(plan).forEach(name => reject(name, "Performance decision mismatch"));
    const unitShard = shards.find(s => s.lanes.includes(testSteps.unit.lane));
    if (unitShard?.record.hostOnlySkips) record.hostOnlySkips = unitShard.record.hostOnlySkips;
  }
  for (const row of record.commands) {
    if (row.steps) {
      for (const target of row.steps) {
        const owner = shards.find(s => s.lanes.includes(target.lane));
        const source = owner?.record.commands.find(r => r.command === row.command);
        const actual = source?.steps?.find(s => s.name === target.name);
        if (!actual || source?.steps?.length !== row.steps.length || actual.lane !== target.lane) { errors.push(`Missing step ${target.name}`); continue; }
        Object.assign(target, actual);
        if (!passed(target) && !isPlannedSkip(target, record.performanceLane)) errors.push(`Incomplete step ${target.name}`);
      }
      const timings = row.steps.filter(s => s.startedAt !== null);
      row.startedAt = timings.map(s => s.startedAt!).sort(byTime)[0] ?? null;
      row.finishedAt = timings.flatMap(s => s.finishedAt === null ? [] : [s.finishedAt]).sort(byTime).at(-1) ?? null;
      row.status = row.steps.every(s => passed(s) || isPlannedSkip(s, record.performanceLane)) ? PASS : FAIL;
      row.status = withPlannedSkip(row.status, record.performanceLane.runs);
      row.exitCode = row.status === PASS || row.status === PASS_WITH_SKIPS ? 0 : 1;
    } else {
      const owner = shards.find(s => s.lanes.includes(row.lane));
      const actual = owner?.record.commands.find(r => r.command === row.command);
      if (!actual || actual.lane !== row.lane || actual.steps || !passed(actual)) errors.push(`Incomplete command ${row.command}`);
      if (actual) Object.assign(row, actual);
    }
  }
  record.generatedAt = shards.map(s => s.record.generatedAt).sort(byTime).at(-1) ?? record.startedAt;
  const gateMetadata = {
    head, sourceRevision: record.sourceRevision, performanceLane: record.performanceLane,
    shards: Object.keys(plan).map(name => ({ name })), forced: shards.some(shard => shard.gateRun.forced === true),
  };
  const commandEvidence = evaluateCommandEvidence(record, head, { gateRecord: gateMetadata, f19Files });
  if (commandEvidence !== PASS) errors.push("Combined command evidence failed");
  // Consumers of the combined manifest must also see a failure when transport or
  // identity validation failed despite individually passing command timings.
  if (errors.length && commandEvidence === PASS) Object.assign(record.commands[0]!, { status: FAIL, exitCode: 1, error: errors.join("; ") });
  return { result: errors.length ? FAIL : PASS, errors, record, shards: outcomes };
}
