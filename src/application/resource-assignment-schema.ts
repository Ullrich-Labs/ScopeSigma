import { z } from "zod";

const uuid = z.string().uuid();
const assignmentUnits = z
  .string()
  .regex(/^\d{1,5}(?:\.\d{1,4})?$/, "Use a positive percentage with at most 2 decimal places (up to 9999999.99%); the API stores FTE units with at most 4 decimal places (20% = 0.2 FTE).")
  .refine((value) => Number(value) > 0, "Assignment percentage must be positive (20% = 0.2 FTE).");

export const resourceAssignmentInputSchema = z
  .object({
    resourceTypeId: uuid,
    phaseId: uuid.nullable(),
    phaseRevisionId: uuid.nullable(),
    // Response evidence may round-trip through forms; never used to select a saved pin.
    savedPhaseRevisionId: uuid.nullable().optional(),
    assignmentUnits: assignmentUnits.nullable(),
    sortOrder: z.number().int().nonnegative(),
  })
  .superRefine((assignment, context) => {
    if ((assignment.phaseId === null) !== (assignment.phaseRevisionId === null)) {
      context.addIssue({
        code: "custom",
        message: "Phase ID and phase revision ID must either both be set or both be null.",
      });
    }
    if (assignment.assignmentUnits !== null && assignment.phaseRevisionId === null) {
      context.addIssue({
        code: "custom",
        message: "A quantitative FTE assignment must pin a phase revision.",
      });
    }
  });
