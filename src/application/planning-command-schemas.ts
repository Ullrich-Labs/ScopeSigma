import { phaseMilestoneLabelSchema } from "@/contracts/phase-milestone";
import { z } from "zod";
import { componentSourceKinds, metricCategories, retiredReasons } from "@/shared/enumerations";

import { actorSchema } from "@/application/project-command-schemas";

const uuid = z.string().uuid();
const optionalText = z.string().trim().min(1).nullable().optional();
const unsignedHours = z
  .string()
  .regex(/^\d{1,12}(?:\.\d{1,6})?$/, "Use an exact non-negative decimal with at most 6 places.");
const signedHours = z
  .string()
  .regex(/^-?\d{1,12}(?:\.\d{1,6})?$/, "Use an exact decimal with at most 6 places.");
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable();
const jsonObject = z.record(z.string(), z.unknown());

const projectMutationBaseSchema = z.object({
  projectId: uuid,
  requestId: uuid,
  changeSetId: uuid,
  actor: actorSchema,
});

export const createResourceTypeSchema = projectMutationBaseSchema.extend({
  key: z.string().trim().min(1).max(100),
  name: z.string().trim().min(1).max(200),
  sortOrder: z.number().int().nonnegative(),
});

const phaseFields = {
  parentPhaseId: uuid.nullable(),
  externalSource: optionalText,
  externalId: optionalText,
  phaseCode: optionalText,
  name: z.string().trim().min(1).max(300),
  sortOrder: z.number().int().nonnegative(),
  startDate: isoDate,
  finishDate: isoDate,
  workingDurationMinutes: unsignedHours.nullable(),
  endsWithMilestone: z.boolean().optional(),
  milestoneLabel: phaseMilestoneLabelSchema.optional(),
  calendarName: optionalText,
  notes: optionalText,
};

export const createPhaseSchema = projectMutationBaseSchema
  .extend(phaseFields)
  .superRefine((phase, context) => {
    if ((phase.externalSource == null) !== (phase.externalId == null)) {
      context.addIssue({
        code: "custom",
        message: "External source and external ID must either both be set or both be null.",
      });
    }
    if (phase.startDate && phase.finishDate && phase.finishDate < phase.startDate) {
      context.addIssue({ code: "custom", message: "Phase finish date cannot precede start date." });
    }
  });

export const revisePhaseSchema = projectMutationBaseSchema.extend({
  phaseId: uuid,
  baseRevisionId: uuid,
  patch: z
    .object({
      parentPhaseId: uuid.nullable().optional(),
      externalSource: optionalText,
      externalId: optionalText,
      phaseCode: optionalText,
      name: z.string().trim().min(1).max(300).optional(),
      sortOrder: z.number().int().nonnegative().optional(),
      startDate: isoDate.optional(),
      finishDate: isoDate.optional(),
      workingDurationMinutes: unsignedHours.nullable().optional(),
      endsWithMilestone: phaseFields.endsWithMilestone,
      milestoneLabel: phaseFields.milestoneLabel,
      calendarName: optionalText,
      notes: optionalText,
    })
    .refine((patch) => Object.keys(patch).length > 0, "At least one phase change is required."),
});

export const retirePhaseSchema = projectMutationBaseSchema.extend({
  phaseId: uuid,
  baseRevisionId: uuid,
  childBaseRevisionIds: z.record(uuid, uuid),
});

const estimateComponentInputSchema = z.object({
  componentKey: z.string().regex(/^[a-z0-9_]+\/[a-z0-9_]+$/),
  label: z.string().trim().min(1).max(300),
  metricCategory: z.enum(metricCategories),
  hours: signedHours,
  sourceKind: z.enum(componentSourceKinds),
  isOverridden: z.boolean(),
  overrideReason: z.string().trim().min(1).nullable(),
  traceJson: jsonObject.nullable(),
  sortOrder: z.number().int().nonnegative(),
});

const phaseAllocationInputSchema = z.object({
  allocationTargetKey: z.string().trim().min(1).max(200),
  phaseId: uuid,
  phaseRevisionId: uuid,
  basisType: z.literal("HOURS"),
  basisValue: unsignedHours,
  resolvedHours: unsignedHours,
  sortOrder: z.number().int().nonnegative(),
});

const estimateValueSchema = z.object({
  modelVersionId: uuid,
  inputsJson: jsonObject,
  expectedEffortHours: unsignedHours,
  contingencyHours: unsignedHours,
  commercialBufferHours: unsignedHours,
  quotedEffortHours: unsignedHours,
  calculationTraceJson: jsonObject,
  warningsJson: z.array(z.unknown()),
  overrideSummary: optionalText,
  lookupSetVersionIds: z.array(uuid),
  components: z.array(estimateComponentInputSchema),
  allocations: z.array(phaseAllocationInputSchema),
});

export const createEstimateSchema = projectMutationBaseSchema
  .extend({ scopeItemId: uuid })
  .extend(estimateValueSchema.shape);

export const reviseEstimateSchema = projectMutationBaseSchema.extend({
  estimateId: uuid,
  baseRevisionId: uuid,
  patch: estimateValueSchema.partial().refine(
    (patch) => Object.keys(patch).length > 0,
    "At least one estimate change is required.",
  ),
});

export const retireEstimateSchema = projectMutationBaseSchema.extend({
  estimateId: uuid,
  baseRevisionId: uuid,
  retiredReason: z.enum(retiredReasons),
});

export type CreateResourceTypeInput = z.input<typeof createResourceTypeSchema>;
export type CreatePhaseInput = z.input<typeof createPhaseSchema>;
export type RetirePhaseInput = z.input<typeof retirePhaseSchema>;
export type RevisePhaseInput = z.input<typeof revisePhaseSchema>;
export type CreateEstimateInput = z.input<typeof createEstimateSchema>;
export type ReviseEstimateInput = z.input<typeof reviseEstimateSchema>;
export type RetireEstimateInput = z.input<typeof retireEstimateSchema>;
