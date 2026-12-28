import { reviseSyntheticRoot } from "../../src/application/synthetic-root";
import type { ScopeSigmaDatabase } from "../../src/db/client";
import { ProjectService } from "../../src/application/project-service";
import { createApprovedLegacyDefinitions } from "../../src/application/legacy-definitions";
import { seedLegacyBypass } from "./legacy-bypass";
import { newUuidV7 } from "../../src/shared/uuid";

export async function seedLegacyBypassWorkspace(database: ScopeSigmaDatabase) {
  const projects = new ProjectService(database);
  const actor = { ...await projects.ensureLocalUser({ externalKey: "synthetic-d119", name: "D-119 fixture author" }), assurance: "LOCAL_UNVERIFIED" as const };
  const project = await projects.createProject({ actor, requestId: newUuidV7(), code: "DEMO-LEGACY-GUARD", name: "Historical Legacy input · synthetic example" });
  const change = await projects.createChangeSet({ projectId: project.projectId, actor, requestId: newUuidV7(), code: "GUARD", reasonCode: "OTHER", internalReason: "Synthetic historical guard example", sourceType: "SYSTEM" });
  const command = () => ({ projectId: project.projectId, actor, requestId: newUuidV7(), changeSetId: change.entityId });
  const root = await reviseSyntheticRoot(projects, { ...command(), patch: { title: "Legacy guard example" } });
  const item = await projects.createWorkPackage({ ...command(), title: "Historical unknown size", parentScopeItemId: root.entityId, sortOrder: 0 });
  const definitions = await createApprovedLegacyDefinitions(database, actor);
  await seedLegacyBypass(database, { ...command(), scopeItemId: item.entityId, modelVersionId: definitions.modelVersionIds.legacyPsp, lookupSetVersionIds: Object.values(definitions.lookupVersionIds) });
  return project;
}
