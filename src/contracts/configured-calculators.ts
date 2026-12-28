import { z } from "zod";
import { configuredDefinitionSchema, type ConfiguredDefinition } from "@/domain/calculators/configured-definition";
import type { ConfiguredValidation } from "@/domain/calculators/component-build-up-v1";
const request = { requestId: z.string().uuid() };
const revision = { ...request, id: z.string().uuid(), expectedRevision: z.number().int().positive() };
export const configuredCommandSchema = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("create"), ...request, familyId: z.string().uuid().optional(), version: z.string().trim().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,39}$/), definition: configuredDefinitionSchema }),
  z.strictObject({ action: z.literal("save"), ...revision, definition: configuredDefinitionSchema }),
  z.strictObject({ action: z.literal("validate"), ...revision }),
  z.strictObject({ action: z.literal("publish"), ...revision }),
]);
export type ConfiguredCommand = z.infer<typeof configuredCommandSchema>;
export interface ConfiguredCalculatorRecord {
  id: string; familyId: string; familyKey: string; version: string; status: "DRAFT" | "PUBLISHED" | "RETIRED";
  draftRevision: number; definition: ConfiguredDefinition; lastActorName: string;
  publishedBy: string | null; publishedAt: string | null; validation: ConfiguredValidation | null; replayed: boolean;
}
