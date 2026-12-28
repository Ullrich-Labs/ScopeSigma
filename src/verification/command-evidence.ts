import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { canOverlapF19WithBrowser } from "./gate-concurrency";
import {
  browserCommands, commandLanes, concurrencyEvidenceSchema, gateLaneSchema, gateRunTierSchema, gateStatus, gateStepSchema, gateTimingSchema, gateTimestampSchema, hasConcurrencyDecision,
  isPlannedSkip, notBefore, passed, performanceLaneDecisionSchema, recoveryCommand, sourceRevisionSchema, testCommand,
  testSteps, verificationCommands, verificationCommandSchema, withPlannedSkip,
} from "./gate-evidence";

export { verificationCommands } from "./gate-evidence";

const { PASS, FAIL, NOT_RUN } = gateStatus;
const f19FileEvidenceSchema = z.object({ files: z.array(z.object({ file: z.string() })).min(1) });
// Validate the shape while retaining every original key for comparison with the manifest.
const recordedPerformanceLaneSchema = z.custom<z.infer<typeof performanceLaneDecisionSchema>>(
  value => performanceLaneDecisionSchema.safeParse(value).success,
);
const gateMetadataSchema = z.object({
  // Older complete records may omit the tier. An explicit tier must be full.
  tier: gateRunTierSchema.optional(),
  head: sourceRevisionSchema, sourceRevision: sourceRevisionSchema, performanceLane: recordedPerformanceLaneSchema,
  forced: z.unknown().optional(), shards: z.array(z.object({ name: z.string().min(1) })).min(1).optional(),
});
const manifestSchema = concurrencyEvidenceSchema.extend({
  startedAt: gateTimestampSchema, generatedAt: gateTimestampSchema, sourceRevision: sourceRevisionSchema, sourceDirty: z.literal("false"),
  performanceLane: recordedPerformanceLaneSchema.optional(),
  commands: z.array(gateTimingSchema.extend({
    command: verificationCommandSchema, lane: gateLaneSchema,
    steps: z.array(gateStepSchema.extend({ performance: z.unknown().optional() })).optional(),
  })),
});

function hasRequiredF19Files(value: unknown, f19Files: readonly string[]): boolean {
  const parsed = f19FileEvidenceSchema.safeParse(value);
  if (!parsed.success) return false;
  const configuredFiles = new Set(f19Files);
  const files = new Set(parsed.data.files.map(row => row.file));
  return parsed.data.files.length === configuredFiles.size && files.size === configuredFiles.size
    && [...files].every(file => configuredFiles.has(file));
}

export function evaluateCommandEvidence(
  value: unknown,
  expectedSourceRevision: string,
  { gateRecord, f19Files }: { gateRecord: unknown; f19Files: readonly string[] },
): typeof PASS | typeof FAIL | typeof NOT_RUN {
  if (value === null) return NOT_RUN;
  const parsed = manifestSchema.safeParse(value);
  if (!parsed.success) return FAIL;
  const { commands, sourceRevision, performanceLane, concurrency, shardConcurrency } = parsed.data;
  if (sourceRevision !== expectedSourceRevision || commands.length !== verificationCommands.length
      || new Set(commands.map(row => row.command)).size !== verificationCommands.length) return FAIL;

  if (commands.some(row => row.lane !== commandLanes[row.command])) return FAIL;
  if (commands.every(row => row.status === NOT_RUN)) return concurrency && shardConcurrency ? FAIL : NOT_RUN;
  if (!hasConcurrencyDecision(parsed.data)) return FAIL;
  const gate = gateMetadataSchema.safeParse(gateRecord);
  if (!gate.success || (gate.data.tier !== undefined && gate.data.tier !== "full") || gate.data.head !== sourceRevision || gate.data.sourceRevision !== sourceRevision
      || !performanceLane || !isDeepStrictEqual(gate.data.performanceLane, performanceLane)) return FAIL;
  const { forced, shards } = gate.data;
  if (shardConcurrency) {
    if (!shards) return FAIL;
    const workers = new Set(shards.map(shard => shard.name));
    const decisionNames = Object.keys(shardConcurrency);
    if (workers.size !== shards.length || workers.size !== decisionNames.length
        || !decisionNames.every(name => workers.has(name))) return FAIL;
  } else if (shards) return FAIL;

  const build = commands.find(row => row.command === browserCommands.build);
  const browser = commands.find(row => row.command === browserCommands.test);
  if (!notBefore(browser?.startedAt, build?.finishedAt)) return FAIL;
  const recovery = commands.find(row => row.command === recoveryCommand)!;
  // Shards may run on separate hosts, so only unsharded records share a browser/F-19 clock.
  const requiresBrowserCompletion = concurrency !== undefined && !canOverlapF19WithBrowser(concurrency);
  return commands.every(row => {
    if (row.command !== testCommand) return row.steps === undefined && passed(row);
    if (row.steps?.length !== 2) return false;
    const [unit, f19] = row.steps;
    if (!unit || unit.name !== testSteps.unit.name || unit.lane !== testSteps.unit.lane || !passed(unit)
        || !f19 || f19.name !== testSteps.f19.name || f19.lane !== testSteps.f19.lane) return false;
    return passed(row, withPlannedSkip(PASS, performanceLane.runs))
      && (performanceLane.runs
        ? passed(f19) && passed(recovery) && hasRequiredF19Files(f19.performance, f19Files)
          && notBefore(f19.startedAt, unit.finishedAt) && notBefore(f19.startedAt, recovery.finishedAt)
          && (!requiresBrowserCompletion || notBefore(f19.startedAt, browser?.finishedAt))
        : forced !== true && isPlannedSkip(f19, performanceLane));
  }) ? PASS : FAIL;
}
