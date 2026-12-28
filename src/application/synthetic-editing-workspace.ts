import { reviseSyntheticRoot } from "@/application/synthetic-root";
import type { Access } from "./project-access";
import { ensureDepartment } from "@/application/department-fixture";
import type { Actor } from "@/application/project-command-schemas";
import { and, eq } from "drizzle-orm";
import type { ScopeSigmaDatabase } from "@/db/client";
import { phaseRevisions, phases, projects } from "@/db/schema";
import { ProjectService } from "@/application/project-service";
import { PlanningService } from "@/application/planning-service";
import { BaselineService } from "@/application/baseline-service";
import { createApprovedLegacyDefinitions } from "@/application/legacy-definitions";
import { calculateMaintainedEstimate } from "@/application/managed-calculation";
import { newUuidV7 } from "@/shared/uuid";

/** Explicit synthetic M6 practice data. No workbook access; existing projects are never reset. */
export async function seedEditingWorkspace(database: ScopeSigmaDatabase, code = "DEMO-EDIT", options: { access?: Access; hidden?: boolean; actor?: Actor; name?: string; baseline?: { name: string; versionLabel?: string } } = {}) {
  const [existing] = await database.select().from(projects).where(eq(projects.code, code));
  if (existing) return { projectId: existing.id, reused: true };
  const service = new ProjectService(database, { access: options.access });
  const planning = new PlanningService(database, { access: options.access });
  const actor = options.actor ?? { ...(await service.ensureLocalUser({ externalKey: "synthetic-editing-author", name: "Editing example author (synthetic)" })), assurance: "LOCAL_UNVERIFIED" as const };
  const project = await service.createProject({ requestId: newUuidV7(), actor, code, hidden: options.hidden, name: options.name ?? "Editing practice · synthetic example" });
  const projectId = project.projectId;
  const change = await service.createChangeSet({ projectId, requestId: newUuidV7(), actor, code: "EDITING-SETUP", reasonCode: "OTHER",
    internalReason: "Synthetic M6 editing practice only; no source workbook or customer scope.", sourceType: "SYSTEM" });
  const command = () => ({ projectId, requestId: newUuidV7(), changeSetId: change.entityId, actor });
  const definitions = await createApprovedLegacyDefinitions(database, actor);
  const root = await reviseSyntheticRoot(service, { ...command(), patch: { title: "Editing practice" } });
  const engineering = await service.createGroup({ ...command(), title: "Engineering", parentScopeItemId: root.entityId, sortOrder: 0, outlineCode: "1" });
  const practice = await service.createGroup({ ...command(), title: "Retirement practice", parentScopeItemId: root.entityId, sortOrder: 1, outlineCode: "2" });
  const phaseRefs = [];
  for (const [index, name] of ["Design", "Implementation", "Verification"].entries()) {
    const phase = await planning.createPhase({ ...command(), name, phaseCode: `P${index + 1}`, parentPhaseId: null,
      sortOrder: index, startDate: null, finishDate: null, workingDurationMinutes: "4800", calendarName: "Synthetic 80-hour period" });
    const [revision] = await database.select({ revisionId: phaseRevisions.id }).from(phases)
      .innerJoin(phaseRevisions, and(eq(phaseRevisions.projectId, phases.projectId), eq(phaseRevisions.id, phases.currentRevisionId)))
      .where(and(eq(phases.projectId, projectId), eq(phases.id, phase.entityId)));
    phaseRefs.push({ phaseId: phase.entityId, phaseRevisionId: revision!.revisionId });
  }
  const resources = [];
  for (const [index, name] of ["PLC", "Admin", "Service"].entries()) resources.push(await planning.createResourceType({ ...command(), key: name.toUpperCase(), name, sortOrder: index }));
  const tag = await service.createTag({ ...command(), category: "REVIEW", name: "Pilot scope" });
  const softwareDepartment = await ensureDepartment(database, service, { ...command(), name: "Software" });
  const dimension = await service.createDimension({ ...command(), key: "machine", name: "Machine", isMultiValue: false });
  const machine = await service.createDimensionValue({ ...command(), dimensionId: dimension.entityId, key: "CELL_A", label: "Cell A", sortOrder: 0 });
  await service.createDimensionValue({ ...command(), dimensionId: dimension.entityId, key: "CELL_B", label: "Cell B", sortOrder: 1 });
  for (const [index, title] of ["Control logic", "Interface integration", "Practice work package"].entries()) {
    const item = await service.createWorkPackage({ ...command(), title, parentScopeItemId: index === 2 ? practice.entityId : engineering.entityId,
      sortOrder: index, outlineCode: index === 2 ? "2.1" : `1.${index + 1}`, departmentId: softwareDepartment, contractType: "EFFORT_BASED", statusCode: "PLANNED",
      description: "Synthetic editing example. Safe to change during the M6 user test.", tagIds: [tag.entityId], dimensionValueIds: [machine.entityId],
      resourceAssignments: index === 0 ? [{ resourceTypeId: resources[0]!.entityId, ...phaseRefs[1]!, assignmentUnits: "0.2", sortOrder: 0 }] : [] });
    const legacy = index === 1;
    const calculationInput = {
      modelVersionId: legacy ? definitions.modelVersionIds.legacyPsp : definitions.modelVersionIds.directHours,
      inputsJson: legacy ? { workPackageType: "Programming logic (per module/sequence)", sizeOrDirectHours: "S", commercialMode: "EFFORT_DRIVEN" }
        : { directEffortHours: index === 0 ? "40" : "10", commercialMode: "FIXED", commercialBufferRate: "0.1", sourceFormula: null, sourceKind: "DIRECT" },
      lookupSetVersionIds: legacy ? Object.values(definitions.lookupVersionIds) : [],
    };
    const calculation = await calculateMaintainedEstimate(database, calculationInput);
    await planning.createCalculatedEstimate({ ...command(), scopeItemId: item.entityId, ...calculationInput,
      allocations: [{ allocationTargetKey: legacy ? "legacy_psp/selected_expected_effort" : "direct_hours/direct_effort", ...phaseRefs[1]!,
        basisType: "HOURS", basisValue: calculation.expectedEffortHours!, resolvedHours: calculation.expectedEffortHours!, sortOrder: 0 }] });
  }
  await new BaselineService(database).createBaseline({ projectId, actor, name: options.baseline?.name ?? "Before editing practice", versionLabel: options.baseline ? options.baseline.versionLabel : "EDIT-START" }, options.access);
  return { projectId, reused: false };
}
