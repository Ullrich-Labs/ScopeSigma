import { actualEffortSchema } from "@/contracts/actual-effort";
import { completionPercentSchema } from "@/contracts/completion-percent";
import { z } from "zod";

import { actorAssurances, changeReasonCodes, changeSourceTypes, retiredReasons, scopeNodeTypes, contractTypes } from "@/shared/enumerations";
import { resourceAssignmentInputSchema } from "@/application/resource-assignment-schema";

const uuid = z.string().uuid();
const optionalTrimmedText = z.string().trim().min(1).max(16_000).nullable().optional();

export const actorSchema = z.object({
  userId: uuid,
  assurance: z.enum(actorAssurances),
});

export const ensureLocalUserSchema = z.object({
  externalKey: z.string().trim().min(1).max(200),
  name: z.string().trim().min(1).max(300),
});

export const createProjectSchema = z.object({
  templateProjectId: uuid.optional(),
  hidden: z.boolean().optional(),
  requestId: uuid,
  code: z.string().trim().min(1).max(100),
  name: z.string().trim().min(1).max(300),
  actor: actorSchema,
});

export const createChangeSetSchema = z.object({
  projectId: uuid,
  requestId: uuid,
  actor: actorSchema,
  code: optionalTrimmedText,
  reasonCode: z.enum(changeReasonCodes),
  internalReason: z.string().trim().min(1).max(2_000),
  customerExplanation: optionalTrimmedText,
  sourceType: z.enum(changeSourceTypes),
  sourceReference: optionalTrimmedText,
});

const mutationBaseSchema = z.object({
  projectId: uuid,
  requestId: uuid,
  changeSetId: uuid,
  actor: actorSchema,
});

export const createTagSchema = mutationBaseSchema.extend({
  category: z.string().trim().min(1).max(100),
  name: z.string().trim().min(1).max(200),
});

export const createDimensionSchema = mutationBaseSchema.extend({
  key: z.string().trim().min(1).max(100),
  name: z.string().trim().min(1).max(200),
  isMultiValue: z.boolean(),
});

export const createDimensionValueSchema = mutationBaseSchema.extend({
  dimensionId: uuid,
  key: z.string().trim().min(1).max(100),
  label: z.string().trim().min(1).max(200),
  sortOrder: z.number().int().nonnegative(),
});

export const createDepartmentSchema = mutationBaseSchema.extend({
  name: z.string().trim().min(1).max(200),
});

export const createScopeItemSchema = mutationBaseSchema.extend({
  nodeType: z.enum(scopeNodeTypes),
  parentScopeItemId: uuid.nullable(),
  sortOrder: z.number().int().nonnegative(),
  outlineCode: optionalTrimmedText,
  title: z.string().trim().min(1).max(500),
  description: optionalTrimmedText,
  departmentId: uuid.nullable().optional(),
  billingPackageId: uuid.nullable().optional(),
  statusCode: optionalTrimmedText,
  actualEffortHours: actualEffortSchema.optional(),
  completionPercent: completionPercentSchema.optional(),
  contractType: z.enum(contractTypes).nullish(),
  tagIds: z.array(uuid).max(5000).default([]),
  dimensionValueIds: z.array(uuid).max(5000).default([]),
  resourceAssignments: z.array(resourceAssignmentInputSchema).max(5000).default([]),
});

export const reviseScopeItemSchema = mutationBaseSchema.extend({
  scopeItemId: uuid,
  baseRevisionId: uuid,
  patch: z
    .object({
      nodeType: z.enum(scopeNodeTypes).optional(),
      parentScopeItemId: uuid.nullable().optional(),
      sortOrder: z.number().int().nonnegative().optional(),
      outlineCode: optionalTrimmedText,
      title: z.string().trim().min(1).max(500).optional(),
      description: optionalTrimmedText,
      departmentId: uuid.nullable().optional(),
      billingPackageId: uuid.nullable().optional(),
      statusCode: optionalTrimmedText,
      actualEffortHours: actualEffortSchema.optional(),
      completionPercent: completionPercentSchema.optional(),
      contractType: z.enum(contractTypes).nullish(),
      tagIds: z.array(uuid).max(5000).optional(),
      dimensionValueIds: z.array(uuid).max(5000).optional(),
      resourceAssignments: z.array(resourceAssignmentInputSchema).max(5000).optional(),
    })
    .refine((patch) => Object.keys(patch).length > 0, "At least one change is required."),
});

export const retireScopeSubtreeSchema = mutationBaseSchema.extend({
  rootScopeItemId: uuid,
  baseRevisionIds: z.record(uuid, uuid),
  baseEstimateRevisionIds: z.record(uuid, uuid).default({}),
  retiredReason: z.enum(retiredReasons),
});

export type Actor = z.infer<typeof actorSchema>;
export type EnsureLocalUserInput = z.input<typeof ensureLocalUserSchema>;
export type CreateProjectInput = z.input<typeof createProjectSchema>;
export type CreateChangeSetInput = z.input<typeof createChangeSetSchema>;
export type CreateTagInput = z.input<typeof createTagSchema>;
export type CreateDimensionInput = z.input<typeof createDimensionSchema>;
export type CreateDimensionValueInput = z.input<typeof createDimensionValueSchema>;
export type CreateDepartmentInput = z.input<typeof createDepartmentSchema>;
export type CreateScopeItemInput = z.input<typeof createScopeItemSchema>;
export type ReviseScopeItemInput = z.input<typeof reviseScopeItemSchema>;
export type RetireScopeSubtreeInput = z.input<typeof retireScopeSubtreeSchema>;
