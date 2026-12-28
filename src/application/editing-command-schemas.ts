import { boundedInputRecord } from "./bounded-json";
import { ValidationError } from "@/application/errors";
import { vocabularyRenameSchema, vocabularyRetireSchema } from "@/application/vocabulary-command-schemas";
import { phaseMilestoneLabelSchema } from "@/contracts/phase-milestone";
import { z } from "zod";
import { createScopeItemSchema, reviseScopeItemSchema } from "@/application/project-command-schemas";
import { resourceAssignmentInputSchema } from "@/application/resource-assignment-schema";
import { changeReasonCodes, retiredReasons } from "@/shared/enumerations";

import { projectSetupCommandSchema } from "@/application/project-setup-schemas";
import { staffingSettingCommandSchema } from "@/application/staffing-setting-service";
import { weeklyHoursCloseCommandSchema, weeklyHoursSettingCommandSchema } from "@/application/weekly-hours-service";
import { billingPackageCreateCommandSchema, billingPackageReviseCommandSchema, billingPackageRetireCommandSchema } from "@/application/billing-package-schemas";

const uuid = z.string().uuid();
const optionalText = z.string().trim().min(1).max(16_000).nullable();
const decimal6 = z.string().regex(/^\d{1,12}(?:\.\d{1,6})?$/, "Use a non-negative decimal with at most 6 places.");
const date = z.iso.date().nullable();
const mutation = { requestId: uuid, changeSetId: uuid };
const scopeValues = createScopeItemSchema.omit({ projectId: true, requestId: true, actor: true, changeSetId: true })
  .extend({ resourceAssignments: z.array(resourceAssignmentInputSchema.strict()).max(5000) }).strict();
const scopePatch = reviseScopeItemSchema.shape.patch.safeExtend({ resourceAssignments: z.array(resourceAssignmentInputSchema.strict()).max(5000).optional() }).strict();
const phaseValues = z.strictObject({
  parentPhaseId: uuid.nullable(), phaseCode: optionalText, name: z.string().trim().min(1).max(300),
  sortOrder: z.number().int().nonnegative(), startDate: date, finishDate: date,
  endsWithMilestone: z.boolean().optional(), milestoneLabel: phaseMilestoneLabelSchema.optional(),
  workingDurationMinutes: decimal6.nullable(), calendarName: optionalText, notes: optionalText,
});
const allocation = z.strictObject({ allocationTargetKey: z.string().trim().min(1).max(200), phaseId: uuid, phaseRevisionId: uuid, savedPhaseRevisionId: uuid.optional(),
  hours: decimal6, sortOrder: z.number().int().nonnegative() });
const estimateValues = z.strictObject({ modelVersionId: uuid, inputsJson: boundedInputRecord,
  lookupSetVersionIds: z.array(uuid).max(5000), allocations: z.array(allocation).max(5000) });
const nonempty = <T extends object>(value: T) => Object.keys(value).length > 0;

export const editingCommandSchema = z.discriminatedUnion("action", [
  projectSetupCommandSchema, vocabularyRenameSchema, vocabularyRetireSchema, staffingSettingCommandSchema, weeklyHoursSettingCommandSchema, weeklyHoursCloseCommandSchema,
  billingPackageCreateCommandSchema, billingPackageReviseCommandSchema, billingPackageRetireCommandSchema,
  z.strictObject({ action: z.literal("calculators.ensureBuiltIns") }),
  z.strictObject({ action: z.literal("changeSet.create"), requestId: uuid, code: optionalText,
    reasonCode: z.enum(changeReasonCodes), internalReason: z.string().trim().min(1).max(2_000), customerExplanation: optionalText }),
  z.strictObject({ action: z.literal("scope.create"), ...mutation, values: scopeValues }),
  z.strictObject({ action: z.literal("scope.revise"), ...mutation, scopeItemId: uuid, baseRevisionId: uuid,
    patch: scopePatch.refine(nonempty, "At least one scope change is required.") }),
  z.strictObject({ action: z.literal("phase.create"), ...mutation, values: phaseValues }),
  z.strictObject({ action: z.literal("phase.revise"), ...mutation, phaseId: uuid, baseRevisionId: uuid,
    patch: phaseValues.partial().refine(nonempty, "At least one phase change is required.") }),
  z.strictObject({ action: z.literal("phase.retire"), ...mutation, phaseId: uuid, baseRevisionId: uuid, childBaseRevisionIds: z.record(uuid, uuid) }),
  z.strictObject({ action: z.literal("estimate.preview"), scopeItemId: uuid, estimateId: uuid.optional(), baseRevisionId: uuid.optional(),
    values: estimateValues.extend({ allocations: z.array(allocation).max(5000).optional() }) }),
  z.strictObject({ action: z.literal("estimate.create"), ...mutation, scopeItemId: uuid, values: estimateValues }),
  z.strictObject({ action: z.literal("estimate.revise"), ...mutation, estimateId: uuid, baseRevisionId: uuid,
    patch: estimateValues.partial().refine(nonempty, "At least one estimate change is required.") }),
  z.strictObject({ action: z.literal("retirement.preview"), rootScopeItemId: uuid }),
  z.strictObject({ action: z.literal("scope.retire"), ...mutation, rootScopeItemId: uuid,
    baseRevisionIds: z.record(uuid, uuid), baseEstimateRevisionIds: z.record(uuid, uuid),
    retiredReason: z.enum(retiredReasons) }),
]);

export type ParsedEditingCommand = z.output<typeof editingCommandSchema>;

/** A well-formed rename with an invalid field is a 422, like duplicate names. */
export function parseEditingCommand(input: unknown): ParsedEditingCommand {
  const result = editingCommandSchema.safeParse(input);
  if (result.success) return result.data;
  if (input && typeof input === "object" && "action" in input && input.action === "vocabulary.rename"
    && result.error.issues.every(issue => issue.path[0] === "name")) {
    throw new ValidationError("Check the new name. Nothing was saved.", { issues: result.error.issues.map(issue => ({ path: issue.path, message: issue.message })) });
  }
  throw result.error;
}
