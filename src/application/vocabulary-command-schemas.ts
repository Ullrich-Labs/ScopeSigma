import { z } from "zod";
import { setupText } from "@/application/project-setup-schemas";
const common = { requestId: z.uuid(), changeSetId: z.uuid(), kind: z.enum(["TAG", "DIMENSION_VALUE", "RESOURCE_TYPE", "DEPARTMENT"]), id: z.uuid(), baseRevisionId: z.uuid().nullable() };
export const vocabularyRenameSchema = z.strictObject({ action: z.literal("vocabulary.rename"), ...common, name: setupText(200) });
export const vocabularyRetireSchema = z.strictObject({ action: z.literal("vocabulary.retire"), ...common });
