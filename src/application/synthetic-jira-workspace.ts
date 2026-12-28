import { reviseSyntheticRoot } from "@/application/synthetic-root";
import { eq } from "drizzle-orm";
import { ensureDepartment } from "@/application/department-fixture";
import * as schema from "@/db/schema";
import type { ScopeSigmaDatabase } from "@/db/client";
import { createApprovedLegacyDefinitions } from "@/application/legacy-definitions";
import { PlanningService } from "@/application/planning-service";
import { ProjectService } from "@/application/project-service";
import { newUuidV7 } from "@/shared/uuid";

/** Seeds a project with nested groups, two- and three-phase splits, decimal hours and special characters (#744). */
export async function seedJiraExportWorkspace(database: ScopeSigmaDatabase, code = "DEMO-JIRA") {
  const projects = new ProjectService(database), planning = new PlanningService(database);
  const actor = { ...await projects.ensureLocalUser({ externalKey: `jira-${newUuidV7()}`, name: "Jira export fixture author" }), assurance: "LOCAL_UNVERIFIED" as const };
  const definitions = await createApprovedLegacyDefinitions(database, actor);
  const { projectId } = await projects.createProject({ code, name: "Jira export · synthetic example", requestId: newUuidV7(), actor });
  const change = await projects.createChangeSet({ projectId, requestId: newUuidV7(), actor, reasonCode: "OTHER", internalReason: "Jira export fixture", sourceType: "SYSTEM" });
  const command = () => ({ projectId, actor, changeSetId: change.entityId, requestId: newUuidV7() });
  const phase = async (name: string, sortOrder: number) => {
    const created = await planning.createPhase({ ...command(), name, parentPhaseId: null, sortOrder, startDate: null, finishDate: null, workingDurationMinutes: null });
    const [revision] = await database.select().from(schema.phaseRevisions).where(eq(schema.phaseRevisions.phaseId, created.entityId));
    return { id: created.entityId, revisionId: revision!.id };
  };
  const design = await phase("Design", 0), build = await phase("Build", 1), commissioning = await phase("Site commissioning", 2);
  const motion = await projects.createTag({ ...command(), category: "feature", name: "Motion Control" });
  const safety = await projects.createTag({ ...command(), category: "feature", name: "Safety / SIL" });
  const ids = new Map<string, string>();
  const group = async (title: string, parent: string, sortOrder: number) => {
    const created = await projects.createGroup({ ...command(), title, parentScopeItemId: parent, sortOrder }); ids.set(created.entityId, title); return created.entityId;
  };
  const department = async (name: string) => ensureDepartment(database, projects, { ...command(), name });
  const workPackage = async (title: string, parent: string, sortOrder: number, { discipline, ...extra }: { description?: string; discipline?: string; tagIds?: string[] } = {},
    estimate?: { hours: string; allocations: Array<[{ id: string; revisionId: string }, string]> }) => {
    const created = await projects.createWorkPackage({ ...command(), title, parentScopeItemId: parent, sortOrder, ...extra, ...(discipline ? { departmentId: await department(discipline) } : {}) });
    ids.set(created.entityId, title);
    if (estimate) await planning.createCalculatedEstimate({ ...command(), scopeItemId: created.entityId, modelVersionId: definitions.modelVersionIds.directHours,
      inputsJson: { directEffortHours: estimate.hours, commercialMode: "FIXED", commercialBufferRate: "0.2", sourceKind: "DIRECT", sourceFormula: null }, lookupSetVersionIds: [],
      allocations: estimate.allocations.map(([target, hours], index) => ({ phaseId: target.id, phaseRevisionId: target.revisionId, allocationTargetKey: "direct_hours/direct_effort",
        basisType: "HOURS" as const, basisValue: hours, resolvedHours: hours, sortOrder: index })) });
    return created.entityId;
  };
  const root = (await reviseSyntheticRoot(projects, { ...command(), patch: { title: "Line 4 retrofit" } })).entityId;
  const packaging = await group("Packaging", root, 0);
  await workPackage('Carton feeder, "type A" – Größe 2', packaging, 0, { description: "Design the feeder.\nInclude the guarding.", discipline: "Mechanical", tagIds: [safety.entityId] },
    { hours: "12.25", allocations: [[design, "12.25"]] });
  const sealing = await group("Sealing", packaging, 1);
  const glueGroup = await group("Glue unit", sealing, 0);
  await workPackage("Glue unit", glueGroup, 0, { description: "Select and integrate the hot-melt glue unit.", discipline: "Mechanical", tagIds: [motion.entityId] },
    { hours: "24", allocations: [[design, "6"], [build, "18"]] });
  await workPackage("+Label printer =integration", packaging, 2, { discipline: "Controls & Software", tagIds: [motion.entityId, safety.entityId] },
    { hours: "10", allocations: [[design, "3.333334"], [build, "3.333333"], [commissioning, "3.333333"]] });
  await workPackage("No estimate yet", packaging, 3);
  await workPackage("Zero effort", packaging, 4, {}, { hours: "0", allocations: [] });
  const retired = await workPackage("Retired feeder", packaging, 5);
  const palletising = await group("Palletising", root, 1);
  await workPackage("Pallet wrapper", palletising, 0, { discipline: "Mechanical" }, { hours: "7.5", allocations: [[build, "7.5"]] });
  const spares = await group("Spare parts", root, 2);
  // Only configured calculators allow unallocated effort (their allocation target is optional); the domain tests
  // cover that refusal. Here the long title refuses the export.
  await workPackage(`Spares list ${"x".repeat(250)}`, spares, 0, {}, { hours: "4", allocations: [[design, "4"]] });
  await workPackage("Project management", root, 3, {}, { hours: "5", allocations: [[design, "5"]] });
  const [retiredRevision] = await database.select().from(schema.scopeItemRevisions).where(eq(schema.scopeItemRevisions.scopeItemId, retired));
  await projects.retireScopeSubtree({ ...command(), rootScopeItemId: retired, baseRevisionIds: { [retired]: retiredRevision!.id }, retiredReason: "SCOPE_REMOVED" });
  return { projectId, root, packaging, sealing, palletising, spares, ids };
}
