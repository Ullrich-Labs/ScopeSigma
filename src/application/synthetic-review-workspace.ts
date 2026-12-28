import { eq } from "drizzle-orm";
import type { ScopeSigmaDatabase } from "@/db/client";
import { projects } from "@/db/schema";
import { ProjectService } from "@/application/project-service";
import { seedSyntheticProject } from "@/application/synthetic-project";
import { createSyntheticDataset } from "@/domain/fixtures/synthetic-project";
import { newUuidV7 } from "@/shared/uuid";

// Explicitly invoked example, separate from the accepted Scope tab example.
// The fixture is generated in code; no workbook is read or imported.
export async function seedCalculationReviewWorkspace(database: ScopeSigmaDatabase) {
  const [existing] = await database.select().from(projects).where(eq(projects.code, "DEMO-REVIEW"));
  if (existing) return { projectId: existing.id, reused: true };
  const service = new ProjectService(database);
  const actor = { ...(await service.ensureLocalUser({ externalKey: "synthetic-review-author", name: "Calculation example author (synthetic)" })), assurance: "LOCAL_UNVERIFIED" as const };
  const project = await service.createProject({ requestId: newUuidV7(), actor, code: "DEMO-REVIEW", name: "Calculation review · synthetic example" });
  await seedSyntheticProject(database, { projectId: project.projectId, requestId: newUuidV7(), actor,
    dataset: createSyntheticDataset() });
  return { projectId: project.projectId, reused: false };
}
