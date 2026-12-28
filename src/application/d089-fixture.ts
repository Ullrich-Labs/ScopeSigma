import { reviseSyntheticRoot } from "@/application/synthetic-root";
import { and, eq } from "drizzle-orm";
import type { ScopeSigmaDatabase } from "@/db/client";
import { phaseRevisions, phases } from "@/db/schema";
import { ProjectService } from "./project-service";
import { PlanningService } from "./planning-service";
import { createApprovedLegacyDefinitions } from "./legacy-definitions";
import { newUuidV7 } from "@/shared/uuid";

/** Synthetic acceptance fixture; no imported or live project data. */
export async function d089Fixture(database: ScopeSigmaDatabase) {
  const projects = new ProjectService(database), planning = new PlanningService(database);
  const actor = { ...await projects.ensureLocalUser({ externalKey: `d089-${newUuidV7()}`, name: "D089 synthetic actor" }), assurance: "LOCAL_UNVERIFIED" as const };
  const definitions = await createApprovedLegacyDefinitions(database, actor);
  const project = await projects.createProject({ requestId: newUuidV7(), actor, code: `D089-${newUuidV7()}`, name: "Phase context acceptance" });
  const projectId = project.projectId;
  const change = await projects.createChangeSet({ projectId, requestId: newUuidV7(), actor, code: "D089-DURATION", reasonCode: "OTHER",
    internalReason: "Extend recorded working duration to reflect revised staffing period", sourceType: "SYSTEM" });
  const command = () => ({ projectId, requestId: newUuidV7(), actor, changeSetId: change.entityId });
  const root = await reviseSyntheticRoot(projects, { ...command(), patch: { title: "Root" } });
  const phase = await planning.createPhase({ ...command(), name: "Implementation", parentPhaseId: null, phaseCode: "IMP", sortOrder: 0, workingDurationMinutes: "9600", startDate: "2026-10-01", finishDate: "2026-10-31" });
  const currentPhase = async () => (await database.select({ revision: phaseRevisions }).from(phases).innerJoin(phaseRevisions,
    and(eq(phases.projectId, phaseRevisions.projectId), eq(phases.currentRevisionId, phaseRevisions.id))).where(eq(phases.id, phase.entityId)))[0]!.revision;
  const r1 = await currentPhase();
  const resource = await planning.createResourceType({ ...command(), key: "SW", name: "Software", sortOrder: 0 });
  const assignment = { resourceTypeId: resource.entityId, phaseId: phase.entityId, phaseRevisionId: r1.id, assignmentUnits: "0.2", sortOrder: 0 };
  const item = await projects.createWorkPackage({ ...command(), title: "Control logic", parentScopeItemId: root.entityId, sortOrder: 0, contractType: "EFFORT_BASED", resourceAssignments: [assignment] });
  const allocation = { allocationTargetKey: "direct_hours/direct_effort", phaseId: phase.entityId, phaseRevisionId: r1.id,
    basisType: "HOURS" as const, basisValue: "10", resolvedHours: "10", sortOrder: 0 };
  const estimate = await planning.createCalculatedEstimate({ ...command(), scopeItemId: item.entityId, modelVersionId: definitions.modelVersionIds.directHours,
    inputsJson: { directEffortHours: "10", commercialMode: "FIXED", commercialBufferRate: "0", sourceFormula: null, sourceKind: "DIRECT" }, lookupSetVersionIds: [], allocations: [allocation] });
  return { database, projects, planning, projectId, actor, command, phaseId: phase.entityId, currentPhase, r1, assignment, allocation, itemId: item.entityId, estimateId: estimate.entityId, rootId: root.entityId };
}
