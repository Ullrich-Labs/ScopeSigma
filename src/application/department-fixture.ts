import { eq } from "drizzle-orm";
import type { ScopeSigmaDatabase } from "@/db/client";
import { departments } from "@/db/schema";
import type { ProjectService } from "@/application/project-service";
import type { Actor } from "@/application/project-command-schemas";
import { normalizeControlledName } from "@/domain/project-vocabulary";
import { newUuidV7 } from "@/shared/uuid";

/**
 * Synthetic seeds and tests: the id of a department whose name matches after normalisation (so a
 * starter entry is reused), created in the open Change Set when missing.
 */
export async function ensureDepartment(database: ScopeSigmaDatabase, service: ProjectService,
  input: { projectId: string; changeSetId: string; actor: Actor; name: string }): Promise<string> {
  const rows = await database.select({ id: departments.id, name: departments.name }).from(departments).where(eq(departments.projectId, input.projectId));
  const existing = rows.find(row => normalizeControlledName(row.name) === normalizeControlledName(input.name));
  if (existing) return existing.id;
  return (await service.createDepartment({ ...input, requestId: newUuidV7() })).entityId;
}
