import { FILE_UPLOAD_LIMIT } from "./request-body-limits";
import { PERT_MAX_LINES, pertInputsSchema } from "../domain/calculators/versions/261124-v1/pert";
import { serviceInputsSchema } from "../domain/calculators/versions/261202-v1/service";
import { adminDurationInputsSchema } from "../domain/calculators/versions/261202-v1/admin-duration";
import { actualEffortSchema } from "./actual-effort";
import { completionPercentSchema } from "./completion-percent";
import { PHASE_MILESTONE_LABEL_LIMIT } from "@/contracts/phase-milestone";
import { z } from "zod";
import { boundedTransferIssues } from "./bounded-transfer-validation";
import { transferReasonCodes, contractTypes, type ContractType } from "../shared/enumerations";

/**
 * ScopeSigma project transfer format (D-104 / ADR-050).
 *
 * One JSON document describes the current working state of one project: vocabulary,
 * phases, the active scope tree, estimate inputs, phase allocations and resource
 * assignments. Project export writes it; project import reads it into a NEW project.
 * Files drafted by AI models with docs/templates/ai-project-intake use the same contract.
 *
 * This schema mirrors what the application stores and accepts, so every exported
 * project parses again: text has the API's limits (often none) and no character rules,
 * calculator inputs keep their stored precision, and empty lists are allowed. Stricter
 * authoring guidance lives in the AI spec. The import rule table in ADR-050 (errors E*,
 * warnings W*) covers cross-references, arithmetic and calculator checks.
 */

export const PROJECT_TRANSFER_FORMAT = "scopesigma.project-transfer" as const;
export const PROJECT_TRANSFER_VERSION = "1.8" as const;
/** Read-only compatibility with AI drafts written against the first intake spec. */
const LEGACY_INTAKE_FORMAT = "scopesigma.project-intake" as const;
const LEGACY_INTAKE_VERSION = "1.0" as const;

/**
 * Import size limit (ADR-050 rule E13, set by ADR-052). One import commits in a single
 * transaction, so a file is rejected when it exceeds any of these. `maxScopeItems` counts
 * every scope item including the root group; `maxPhases` counts every phase at any depth;
 * `maxBytes` is the UTF-8 size of the uploaded file; `maxDepth` is the deepest nesting level
 * of the scope tree (root group = 1) and of the phase tree (top-level phases = 1). Export warns
 * when a project exceeds them. Generic JSON complexity is checked before recursive
 * validation; the tag-array bound also rejects compact invalid-element floods.
 */
export const PROJECT_TRANSFER_LIMITS = {
  maxBytes: FILE_UPLOAD_LIMIT,
  maxScopeItems: 5_000,
  maxPhases: 1_000,
  maxDepth: 64,
  // Dense maximum fixture: 409,206 values, widest array 4,937 (json-budget.test).
  // Scope children <= 4,999 and phases <= 1,000; an estimate can allocate to
  // <= 1,000 distinct phases. Tags, dimension values, resources and note lists
  // have no smaller schema cap, so allow 50,000 entries in *every* array.
  // These explicit complexity limits allow 2.44x the dense value count and
  // >10x its widest array. The 1.5m candidate left near-limit valid previews
  // above ~1s in the dev app; use 1m to bound that work as well as invalid floods.
  maxValueNodes: 1_000_000,
  maxArrayLength: 50_000,
  // Applies to all `tags` arrays: root definitions and item references alike.
  maxTagReferences: 50_000,
  // 64 hierarchy levels consume two JSON levels each; allow estimate subtrees.
  maxJsonDepth: 160,
} as const;

/** Non-blank text without leading or trailing whitespace (the API trims on input). */
const trimmedPattern = /^\S(?:[\s\S]*\S)?$/;
const text = (max?: number) => {
  const base = z.string().regex(trimmedPattern, "Use non-blank text without leading or trailing spaces.");
  return max === undefined ? base : base.max(max);
};

const transferRefSchema = z.string().regex(/^[a-z0-9][a-z0-9-]{0,79}$/, "Use a lowercase slug: a-z, 0-9 and -, at most 80 characters.");
/** Stored NUMERIC(18,6) values: allocations, totals, phase durations. */
const transferDecimalSchema = z.string().regex(/^\d{1,12}(?:\.\d{1,6})?$/, "Use a non-negative decimal string with a dot separator, at most 12 integer and 6 decimal places.");
/**
 * Calculator input decimals keep their stored precision (260722-v1 accepted any). The
 * current calculator rejects more than 12 integer or 6 decimal places at import (E10).
 */
const transferInputDecimalSchema = z.string().regex(/^\d+(?:\.\d+)?$/, "Use a non-negative decimal string with a dot separator.");
/** Resource demand percent: 20 = 0.2 FTE; stored as FTE with 4 decimal places. */
const transferPercentSchema = z.string()
  .regex(/^(?!0+(?:\.0+)?$)\d{1,7}(?:\.\d{1,2})?$/, "Use a percentage above 0 with at most 2 decimal places, without a % sign.");
const isoDate = z.iso.date().nullable().optional();
const optionalText = (max?: number) => text(max).nullable().optional();
/**
 * Vocabulary and scope text written by the legacy workbook import (D-029) has no length
 * cap in the database, so the contract sets none either and every stored project exports.
 * Authoring limits for AI drafts live in the spec.
 */
const legacyText = () => text();

export { transferReasonCodes };

const sourceSchema = z.strictObject({
  kind: z.enum(["EXPORT", "DRAFT"]),
  // v0.4.0 accepts only the renamed application identifier (#255).
  application: z.literal("ScopeSigma", { error: "Expected source.application ScopeSigma; earlier product exports are unsupported." }).optional(),
  applicationRevision: optionalText(),
  exportedAt: z.iso.datetime({ offset: true }).optional(),
  projectCode: optionalText(100),
  changeSequence: z.number().int().nonnegative().optional(),
});

const changeSetSchema = z.strictObject({
  reasonCode: z.enum(transferReasonCodes),
  internalReason: text(2_000),
  customerExplanation: optionalText(),
});

const reviewNotesSchema = z.strictObject({
  assumptions: z.array(text()).optional(),
  openQuestions: z.array(text()).optional(),
  sources: z.array(text()).optional(),
});

const resourceTypeSchema = z.strictObject({ key: text(100), name: text(200), retired: z.literal(true).optional() });
/** D-208 (1.6): the project's Department/Expertise list; a work package's `discipline` names one entry exactly. */
const departmentSchema = z.strictObject({ name: text(200), retired: z.literal(true).optional() });
const tagReferenceSchema = z.strictObject({ category: legacyText(), name: legacyText() });
const tagSchema = tagReferenceSchema.extend({ retired: z.literal(true).optional() });
const dimensionSchema = z.strictObject({
  key: legacyText(), name: legacyText(), isMultiValue: z.boolean(),
  values: z.array(z.strictObject({ key: legacyText(), label: legacyText(), retired: z.literal(true).optional() })),
});

export interface TransferPhase {
  ref: string; name: string;
  phaseCode?: string | null; externalSource?: string | null; externalId?: string | null;
  startDate?: string | null; finishDate?: string | null;
  workingDurationMinutes?: string | null; calendarName?: string | null; notes?: string | null;
  endsWithMilestone?: boolean; milestoneLabel?: string | null;
  children?: TransferPhase[];
}
export const transferPhaseSchema: z.ZodType<TransferPhase> = z.lazy(() => z.strictObject({
  ref: transferRefSchema,
  name: text(300),
  phaseCode: optionalText(),
  externalSource: optionalText(),
  externalId: optionalText(),
  startDate: isoDate,
  finishDate: isoDate,
  workingDurationMinutes: transferDecimalSchema.nullable().optional(),
  calendarName: optionalText(),
  notes: optionalText(),
  endsWithMilestone: z.boolean().optional(),
  milestoneLabel: optionalText(PHASE_MILESTONE_LABEL_LIMIT),
  children: z.array(transferPhaseSchema).optional(),
}).refine(phase => (phase.externalSource == null) === (phase.externalId == null),
  "externalSource and externalId must be given together."));

const commercialMode = z.enum(["EFFORT_DRIVEN", "FIXED"]);
const bufferRate = transferInputDecimalSchema.nullable().optional();
function bufferRule(inputs: { commercialMode: "EFFORT_DRIVEN" | "FIXED"; commercialBufferRate?: string | null }, ctx: z.RefinementCtx) {
  if (inputs.commercialMode === "FIXED" && inputs.commercialBufferRate == null) {
    ctx.addIssue({ code: "custom", path: ["commercialBufferRate"], message: "FIXED commercial mode requires commercialBufferRate." });
  }
  if (inputs.commercialMode === "EFFORT_DRIVEN" && inputs.commercialBufferRate != null) {
    ctx.addIssue({ code: "custom", path: ["commercialBufferRate"], message: "EFFORT_DRIVEN takes no commercialBufferRate; use null or omit it." });
  }
}

const directHoursInputsSchema = z.strictObject({
  directEffortHours: transferInputDecimalSchema,
  commercialMode,
  commercialBufferRate: bufferRate,
  sourceKind: z.enum(["DIRECT", "DIRECT_FORMULA"]).optional(),
  sourceFormula: z.string().nullable().optional(),
}).superRefine(bufferRule);

/**
 * Mirrors the legacy calculator: type, size and override hours are validated by running it
 * (E10), not by enum or pattern. 260722-v1 stored them, and the override, exactly as entered.
 */
const legacyPspInputsSchema = z.strictObject({
  workPackageType: z.string(),
  sizeOrDirectHours: z.string(),
  novelty: transferInputDecimalSchema.optional(),
  integration: transferInputDecimalSchema.optional(),
  safety: transferInputDecimalSchema.optional(),
  reusePercent: transferInputDecimalSchema.optional(),
  overheadHours: transferInputDecimalSchema.optional(),
  documentationHours: transferInputDecimalSchema.optional(),
  officeTestingHours: transferInputDecimalSchema.optional(),
  machineTestingHours: transferInputDecimalSchema.optional(),
  riskLikelihood: transferInputDecimalSchema.nullable().optional(),
  riskImpact: transferInputDecimalSchema.nullable().optional(),
  commercialMode,
  commercialBufferRate: bufferRate,
  selectedEffortOverride: z.strictObject({
    hours: z.string(),
    reason: z.string(),
    sourceFormula: z.string().nullable(),
  }).nullable().optional(),
}).superRefine(bufferRule);

const transferPhaseAllocationSchema = z.strictObject({
  mode: z.enum(["PERCENT", "HOURS"]),
  /** Empty only when the expected effort is 0 (E8). */
  rows: z.array(z.strictObject({ phase: transferRefSchema, value: transferDecimalSchema })),
});

/** Exported results. Import recalculates and compares; it never stores these values directly. */
const transferCalculatedSchema = z.strictObject({
  expectedEffortHours: transferDecimalSchema,
  contingencyHours: transferDecimalSchema,
  commercialBufferHours: transferDecimalSchema,
  quotedEffortHours: transferDecimalSchema,
});

const estimateCommon = {
  /** Import: omitted means current. Refresh: omitted with unchanged inputs/allocations keeps the stored estimate and version. */
  calculatorVersion: text(100).optional(),
  phaseAllocation: transferPhaseAllocationSchema,
  calculated: transferCalculatedSchema.optional(),
  /** Reviewer context from drafts; shown in the import preview, not stored. */
  rationale: optionalText(),
};
const transferEstimateSchema = z.discriminatedUnion("model", [
  z.strictObject({ model: z.literal("direct_hours"), inputs: directHoursInputsSchema, ...estimateCommon }),
  z.strictObject({ model: z.literal("legacy_psp"), inputs: legacyPspInputsSchema, ...estimateCommon }),
  z.strictObject({ model: z.literal("pert"), inputs: pertInputsSchema, ...estimateCommon }),
  // Transfer files must not carry a rate the calculator would drop (refresh would report it as a change on every run).
  z.strictObject({ model: z.literal("service"), inputs: serviceInputsSchema.superRefine(bufferRule), ...estimateCommon }),
  z.strictObject({ model: z.literal("admin_duration"), inputs: adminDurationInputsSchema.superRefine(bufferRule), ...estimateCommon }),
]);

const resourceSchema = z.strictObject({
  resourceType: text(100),
  phase: transferRefSchema.nullable().optional(),
  percent: transferPercentSchema.nullable().optional(),
}).refine(row => row.percent == null || row.phase != null, "A resource percentage requires a phase.");

export type TransferEstimate = z.infer<typeof transferEstimateSchema>;
export type TransferResource = z.infer<typeof resourceSchema>;
interface TransferScopeBase {
  ref: string; title: string;
  outlineCode?: string | null; description?: string | null;
  discipline?: string | null; statusCode?: string | null;
  tags?: { category: string; name: string }[];
  dimensionValues?: { dimension: string; value: string }[];
}
export interface TransferGroup extends TransferScopeBase { type: "GROUP"; children?: TransferScopeItem[] }
export interface TransferWorkPackage extends TransferScopeBase {
  type: "WORK_PACKAGE"; actualEffortHours?: string | null; completionPercent?: string | null; contractType?: ContractType | null; resources?: TransferResource[]; estimate?: TransferEstimate;
}
export type TransferScopeItem = TransferGroup | TransferWorkPackage;

const scopeBase = {
  ref: transferRefSchema,
  title: legacyText(),
  /** Legacy outline codes are stored exactly as the workbook cell held them, spaces included. */
  outlineCode: z.string().min(1).nullable().optional(),
  description: optionalText(),
  discipline: optionalText(),
  statusCode: optionalText(),
  tags: z.array(tagReferenceSchema).optional(),
  dimensionValues: z.array(z.strictObject({ dimension: legacyText(), value: legacyText() })).optional(),
};
const groupFields = () => ({ ...scopeBase, type: z.literal("GROUP"), children: z.array(transferScopeItemSchema).optional() });
export const transferGroupSchema: z.ZodType<TransferGroup> = z.lazy(() => z.strictObject(groupFields()));
export const transferScopeItemSchema: z.ZodType<TransferScopeItem> = z.lazy(() => z.discriminatedUnion("type", [
  z.strictObject(groupFields()),
  z.strictObject({ ...scopeBase, type: z.literal("WORK_PACKAGE"), actualEffortHours: actualEffortSchema.optional(), completionPercent: completionPercentSchema.optional(), contractType: z.enum(contractTypes).nullish(), resources: z.array(resourceSchema).optional(), estimate: transferEstimateSchema.optional() }),
]));

const documentFields = {
  source: sourceSchema.optional(),
  project: z.strictObject({ code: text(100), name: text(300) }),
  /** Required for drafts; an export omits it and the importing user supplies it. */
  changeSet: changeSetSchema.optional(),
  reviewNotes: reviewNotesSchema.optional(),
  resourceTypes: z.array(resourceTypeSchema).optional(),
  departments: z.array(departmentSchema).optional(),
  tags: z.array(tagSchema).optional(),
  dimensions: z.array(dimensionSchema).optional(),
  phases: z.array(transferPhaseSchema).optional(),
};

export const projectTransferDocumentSchema = z.strictObject({
  format: z.literal(PROJECT_TRANSFER_FORMAT, { error: "Expected scopesigma.project-transfer; earlier product exports are unsupported. Export a new ScopeSigma file." }),
  formatVersion: z.literal(PROJECT_TRANSFER_VERSION),
  ...documentFields,
  /** The single active root GROUP and its tree (validate-hierarchy.ts); omitted for a project without scope. */
  scope: transferGroupSchema.optional(),
});
export type ProjectTransferDocument = z.infer<typeof projectTransferDocumentSchema>;

const legacyIntakeDocumentSchema = z.strictObject({
  format: z.literal(LEGACY_INTAKE_FORMAT, { error: "Expected scopesigma.project-intake; earlier product intake files are unsupported." }),
  formatVersion: z.literal(LEGACY_INTAKE_VERSION),
  ...documentFields,
  resourceTypes: z.array(resourceTypeSchema.omit({ retired: true })).optional(),
  departments: z.undefined().optional(),
  tags: z.array(tagReferenceSchema).optional(),
  dimensions: z.array(dimensionSchema.extend({ values: z.array(z.strictObject({ key: legacyText(), label: legacyText() })) })).optional(),
  changeSet: changeSetSchema,
  scope: transferGroupSchema,
});

export type ProjectTransferSourceVersion = "1.0" | "1.1" | "1.2" | "1.3" | "1.4" | "1.5" | "1.6" | "1.7" | typeof PROJECT_TRANSFER_VERSION;
export type ProjectTransferParseResult =
  | { success: true; document: ProjectTransferDocument; sourceFormatVersion: ProjectTransferSourceVersion }
  | { success: false; issues: z.core.$ZodIssue[]; truncated?: boolean };

const boundedArrays = new Map<z.ZodType, number>([[pertInputsSchema.shape.lines, PERT_MAX_LINES]]);

/** Read previous formats into the current contract while preserving absent fields. */
export function parseProjectTransferDocument(input: unknown): ProjectTransferParseResult {
  const version = typeof input === "object" && input !== null && "formatVersion" in input ? input.formatVersion : undefined;
  const previousTransfer = version === "1.1" || version === "1.2" || version === "1.3" || version === "1.4" || version === "1.5" || version === "1.6" || version === "1.7";
  if (previousTransfer) input = { ...(input as Record<string, unknown>), formatVersion: PROJECT_TRANSFER_VERSION };
  const schema = version === LEGACY_INTAKE_VERSION ? legacyIntakeDocumentSchema : projectTransferDocumentSchema;
  const preflight = boundedTransferIssues(schema, input, 500, boundedArrays);
  if (preflight.issues.length) return { success: false, ...preflight };
  const parsed = schema.safeParse(input);
  if (!parsed.success) return { success: false, issues: parsed.error.issues };
  if (version === LEGACY_INTAKE_VERSION || previousTransfer) {
    const minor = formatMinor(version as ProjectTransferSourceVersion);
    const issue = unsupportedScopeField(parsed.data.scope, ["scope"], minor)
      ?? unsupportedPhaseField(parsed.data.phases, ["phases"]);
    if (issue) return { success: false, issues: [issue] };
    if (minor < 6 && parsed.data.departments !== undefined) {
      return { success: false, issues: [{ code: "custom", path: ["departments"], message: "departments needs formatVersion 1.6.", input: undefined }] };
    }
  }
  return {
    success: true,
    sourceFormatVersion: version === LEGACY_INTAKE_VERSION || previousTransfer ? version : PROJECT_TRANSFER_VERSION,
    document: { ...parsed.data, format: PROJECT_TRANSFER_FORMAT, formatVersion: PROJECT_TRANSFER_VERSION },
  };
}

/** The minor number of a 1.x source format: fields newer than the file's version are rejected, never accepted silently. */
function formatMinor(version: ProjectTransferSourceVersion): number { return Number(version.split(".")[1]); }

function unsupportedPhaseField(phases: TransferPhase[] | undefined, path: (string | number)[]): z.core.$ZodIssue | undefined {
  for (const [index, phase] of (phases ?? []).entries()) {
    const field = phase.endsWithMilestone !== undefined ? "endsWithMilestone"
      : phase.milestoneLabel !== undefined ? "milestoneLabel" : undefined;
    if (field) return { code: "custom", path: [...path, index, field], message: `${field} needs formatVersion 1.8.`, input: undefined };
    const issue = unsupportedPhaseField(phase.children, [...path, index, "children"]);
    if (issue) return issue;
  }
}

function unsupportedScopeField(item: TransferScopeItem | undefined, path: (string | number)[], minor: number): z.core.$ZodIssue | undefined {
  if (item?.type === "WORK_PACKAGE") {
    if (minor < 2 && item.actualEffortHours !== undefined) {
      return { code: "custom", path: [...path, "actualEffortHours"], message: "actualEffortHours needs formatVersion 1.2.", input: undefined };
    }
    if (minor < 3 && item.estimate?.model === "pert") {
      return { code: "custom", path: [...path, "estimate", "model"], message: "PERT estimates need formatVersion 1.3.", input: undefined };
    }
    if (minor < 4 && item.completionPercent !== undefined) {
      return { code: "custom", path: [...path, "completionPercent"], message: "completionPercent needs formatVersion 1.4.", input: undefined };
    }
    if (minor < 7 && item.contractType !== undefined) {
      return { code: "custom", path: [...path, "contractType"], message: "contractType needs formatVersion 1.7.", input: undefined };
    }
    if (minor < 5 && (item.estimate?.model === "service" || item.estimate?.model === "admin_duration")) {
      return { code: "custom", path: [...path, "estimate", "model"], message: "Service and Admin duration estimates need formatVersion 1.5.", input: undefined };
    }
  }
  if (item?.type === "GROUP") {
    for (const [index, child] of (item.children ?? []).entries()) {
      const found = unsupportedScopeField(child, [...path, "children", index], minor);
      if (found) return found;
    }
  }
}
