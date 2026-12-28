import { z } from "zod";

import { setupText } from "@/domain/project-creation-schema";
export { setupText } from "@/domain/project-creation-schema";
const key = setupText(100), name = setupText(200);
export const projectSetupValuesSchema = z.strictObject({
  tags: z.array(z.strictObject({ category: key, name })).max(200),
  dimensions: z.array(z.strictObject({ key, name, isMultiValue: z.boolean() })).max(200),
  dimensionValues: z.array(z.strictObject({ dimensionId: z.uuid().optional(), newDimensionIndex: z.number().int().nonnegative().optional(), key, label: name })
    .refine(row => (row.dimensionId !== undefined) !== (row.newDimensionIndex !== undefined), { message: "Choose exactly one existing or new dimension.", path: ["dimensionId"] })).max(200),
  resourceTypes: z.array(z.strictObject({ key, name })).max(200),
  departments: z.array(z.strictObject({ name })).max(200).default([]),
}).superRefine((values, ctx) => {
  const count = Object.values(values).reduce((sum, list) => sum + list.length, 0);
  if (count < 1 || count > 200) ctx.addIssue({ code: "custom", message: "Add between 1 and 200 entries per save.", path: [] });
});
export const projectSetupCommandSchema = z.strictObject({
  action: z.literal("projectSetup.add"), requestId: z.uuid(), changeSetId: z.uuid(),
  values: projectSetupValuesSchema, returnCreatedChoice: z.literal(true).optional(),
});
