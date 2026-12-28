import { z } from "zod";
import { gateConcurrencySchema } from "./gate-concurrency";
import contract from "./gate-evidence.json" with { type: "json" };

export type GateStatus = keyof typeof contract.status;
export const gateStatus = contract.status as { readonly [Status in GateStatus]: Status };
// The contract allows optional fractional seconds up to Date's millisecond precision.
export const gateTimestampSchema = z.iso.datetime().regex(new RegExp(`^(?:${contract.utcTimestampPattern})$`));
export const gateTimingSchema = z.object({
  status: z.enum(gateStatus),
  exitCode: z.number().int().nullable(),
  startedAt: gateTimestampSchema.nullable(),
  finishedAt: gateTimestampSchema.nullable(),
});

export type GateLane = keyof typeof contract.lanes;
export const gateLanes = Object.keys(contract.lanes) as GateLane[];
export const gateLaneSchema = z.enum(gateLanes);
if (new Set(Object.values(contract.lanes)).size !== gateLanes.length) throw new Error("Duplicate lane role in evidence contract");
export const laneIds = z.object({
  failFast: gateLaneSchema,
  unit: gateLaneSchema,
  e2e: gateLaneSchema,
  f19: gateLaneSchema,
}).parse(Object.fromEntries(gateLanes.map(lane => [contract.lanes[lane], lane])));

export type VerificationCommand = keyof typeof contract.commandLanes;
export const verificationCommands = Object.keys(contract.commandLanes) as VerificationCommand[];
export const verificationCommandSchema = z.enum(verificationCommands);
export const commandLanes = z.record(verificationCommandSchema, gateLaneSchema).parse(contract.commandLanes);
export const testCommand = verificationCommandSchema.parse(contract.testCommand);
export const recoveryCommand = verificationCommandSchema.parse(contract.recoveryCommand);
export const browserCommands = contract.browser;
const stepIdentitySchema = z.object({ name: z.string(), lane: gateLaneSchema });
export const testSteps = z.object({ unit: stepIdentitySchema, f19: stepIdentitySchema }).parse(contract.testSteps);
export const gateStepSchema = gateTimingSchema.extend({ name: z.string(), lane: gateLaneSchema, reason: z.string().optional() });
export const performanceLaneDecisionSchema = z.object({ runs: z.boolean(), reason: z.string().min(1) });
/** Historical fast records remain readable after the gate moved to change. */
export const gateRunTierSchema = z.enum(["none", "fast", "change", "full"]);
export const sourceRevisionSchema = z.string().regex(/^[0-9a-f]{40}$/);

type ConcurrencyField = keyof typeof contract.concurrencyEvidence;
const concurrencyFields = Object.keys(contract.concurrencyEvidence) as ConcurrencyField[];
export const concurrencyEvidenceSchema = z.object({
  concurrency: gateConcurrencySchema.optional(),
  // Zod strips __proto__ from record keys. Refuse it before comparing the worker set.
  shardConcurrency: z.preprocess(
    value => typeof value === "object" && value !== null && Object.hasOwn(value, "__proto__") ? null : value,
    z.record(z.string().min(1), gateConcurrencySchema).refine(decisions => Object.keys(decisions).length > 0),
  ).optional(),
} satisfies Record<ConcurrencyField, z.ZodType>);

/** Current manifests carry exactly one of the decision fields in the shared contract. */
export function hasConcurrencyDecision(record: z.infer<typeof concurrencyEvidenceSchema>, expected?: ConcurrencyField): boolean {
  const fields = concurrencyFields.filter(field => record[field] !== undefined);
  return fields.length === 1 && (expected === undefined || fields[0] === expected);
}

export function notBefore(later: string | null | undefined, earlier: string | null | undefined): boolean {
  const start = gateTimestampSchema.safeParse(earlier);
  const end = gateTimestampSchema.safeParse(later);
  return start.success && end.success && Date.parse(end.data) >= Date.parse(start.data);
}

export function passed(row: z.infer<typeof gateTimingSchema>, status: GateStatus = gateStatus.PASS): boolean {
  return row.status === status && row.exitCode === 0 && notBefore(row.finishedAt, row.startedAt);
}

export function isPlannedSkip(step: z.infer<typeof gateStepSchema>, decision: z.infer<typeof performanceLaneDecisionSchema>): boolean {
  return step.lane === testSteps.f19.lane && !decision.runs && step.status === gateStatus.NOT_RUN
    && step.exitCode === null && step.startedAt === null && step.finishedAt === null && step.reason === decision.reason;
}

export function withPlannedSkip(status: GateStatus, performanceRuns: boolean): GateStatus {
  return status === gateStatus.PASS && !performanceRuns ? gateStatus.PASS_WITH_SKIPS : status;
}
