import { retireSyntheticRoot, reviseSyntheticRoot } from "./synthetic-root";
import { PRODUCT_NAME } from "@/shared/product-name";
import { and, eq } from "drizzle-orm";
import type { ScopeSigmaDatabase } from "@/db/client";
import { projects, phaseRevisions } from "@/db/schema";
import { ProjectService, type MutationResult } from "@/application/project-service";
import { PlanningService } from "@/application/planning-service";
import { BaselineService } from "@/application/baseline-service";
import { HierarchyQueries } from "@/application/hierarchy-queries";
import { createApprovedLegacyDefinitions } from "@/application/legacy-definitions";
import { newUuidV7 } from "@/shared/uuid";
import { ensureDepartment } from "@/application/department-fixture";

// Explicit invocation only. No startup seeding or real source import. All writes
// use validated application services and retain their Change Sets and revisions.
export async function seedExampleWorkspace(database: ScopeSigmaDatabase) {
  const scopes = new ProjectService(database);
  const planning = new PlanningService(database);
  const actor = { ...(await scopes.ensureLocalUser({ externalKey: "synthetic-workspace-author", name: "Example author (synthetic)" })), assurance: "LOCAL_UNVERIFIED" as const };
  const existing = await database.select().from(projects).where(eq(projects.code, "DEMO-LINE"));
  if (existing.length) return { projectId: existing[0]!.id, reused: true };
  const definitions = await createApprovedLegacyDefinitions(database, actor);
  const project = await scopes.createProject({ requestId: newUuidV7(), actor, code: "DEMO-LINE", name: "Packaging line · synthetic example" });
  const projectId = project.projectId;
  const setup = await scopes.createChangeSet({ projectId, requestId: newUuidV7(), actor, code: "EXAMPLE-SETUP", reasonCode: "OTHER",
    internalReason: "Create a labelled engineering example for workspace evaluation.", sourceType: "SYSTEM", sourceReference: "SYNTHETIC / ADR-024" });
  const command = () => ({ projectId, requestId: newUuidV7(), actor, changeSetId: setup.entityId });
  const machine = await scopes.createDimension({ ...command(), key: "MACHINE", name: "Machine", isMultiValue: false });
  const machines = [];
  for (const [index, label] of ["Assembly cell", "Packing cell"].entries()) machines.push(await scopes.createDimensionValue({ ...command(), dimensionId: machine.entityId, key: `CELL-${index}`, label, sortOrder: index }));
  const mvp = await scopes.createTag({ ...command(), category: "FEATURE", name: "MVP" });
  const option = await scopes.createTag({ ...command(), category: "FEATURE", name: "Vision option" });
  const resources: MutationResult[] = [];
  for (const [index, name] of ["PLC", "Software", "Admin", "Service"].entries()) resources.push(await planning.createResourceType({ ...command(), key: name.toUpperCase(), name, sortOrder: index }));
  const departmentIds = { PLC: await ensureDepartment(database, scopes, { ...command(), name: "PLC" }), Software: await ensureDepartment(database, scopes, { ...command(), name: "Software" }) };
  const phaseRows = [];
  for (const [index, name] of ["Implementation", "Commissioning"].entries()) {
    const phase = await planning.createPhase({ ...command(), parentPhaseId: null, phaseCode: `P0${index + 2}`, name, sortOrder: index,
      startDate: index === 0 ? "2026-10-01" : "2026-11-02", finishDate: index === 0 ? "2026-10-28" : "2026-11-13",
      workingDurationMinutes: index === 0 ? "9600" : null, calendarName: index === 0 ? "Example 20 working days × 8 hours" : null,
      notes: "Authoritative duration, where set, is for this synthetic example only." });
    phaseRows.push((await database.select().from(phaseRevisions).where(and(eq(phaseRevisions.projectId, projectId), eq(phaseRevisions.phaseId, phase.entityId))))[0]!);
  }
  const root = await reviseSyntheticRoot(scopes, { ...command(), patch: { outlineCode: "1", title: "Packaging line", description: `Synthetic scope for evaluating ${PRODUCT_NAME}.` } });
  const groups = [];
  for (const [index, title] of ["Assembly cell", "Packing cell", "Shared engineering"].entries()) groups.push(await scopes.createGroup({ ...command(), parentScopeItemId: root.entityId, sortOrder: index, outlineCode: `1.${index + 1}`, title }));
  const names = ["PLC hardware configuration", "Sequence control", "Safety & interlocks", "Robot pick-and-place", "Operator HMI", "Vision inspection", "OPC UA interface", "Office integration test", "Commissioning support", "Engineering documentation", "Acceptance test", "Material flow simulation"];
  let firstItem = "";
  for (let index = 0; index < 24; index++) {
    const title = index === 23 ? "Coordination of the extended material handling interface with upstream equipment, interlocks, diagnostics, commissioning, and the final customer acceptance procedure" : names[index % names.length]!;
    const phase = phaseRows[index % 4 === 0 ? 1 : 0]!;
    const assignment = (resource: number, units: string | null, order: number) => ({ resourceTypeId: resources[resource]!.entityId,
      phaseId: units === null ? null : phase.phaseId, phaseRevisionId: units === null ? null : phase.id, assignmentUnits: units, sortOrder: order });
    const resourceAssignments = index % 6 === 5 ? [] : index % 4 === 0 ? [assignment(3, "2", 0)] : index % 3 === 0 ? [assignment(1, null, 0)] : [assignment(0, "0.2", 0), assignment(2, "0.1", 1)];
    const workPackage = await scopes.createWorkPackage({ ...command(), parentScopeItemId: groups[Math.floor(index / 8)]!.entityId,
      sortOrder: index % 8, outlineCode: index === 23 ? "1.3.8.VERY-LONG-CUSTOMER-REFERENCE-2026" : `1.${Math.floor(index / 8) + 1}.${index % 8 + 1}`,
      title, description: `Define, implement, and verify ${title.toLowerCase()}. Illustrative scope, not a customer commitment.`,
      departmentId: index % 5 === 0 ? null : index % 2 === 0 ? departmentIds.PLC : departmentIds.Software, statusCode: index % 4 === 0 ? "Needs review" : "Planned",
      tagIds: index % 5 === 0 ? [] : index % 3 === 0 ? [mvp.entityId, option.entityId] : [mvp.entityId],
      dimensionValueIds: index % 5 === 0 ? [] : [machines[index < 8 ? 0 : 1]!.entityId], resourceAssignments });
    if (index === 0) firstItem = workPackage.entityId;
    const hours = String(8 + index * 2);
    await planning.createCalculatedEstimate({ ...command(), scopeItemId: workPackage.entityId, modelVersionId: definitions.modelVersionIds.directHours,
      inputsJson: { directEffortHours: hours, commercialMode: "FIXED", commercialBufferRate: "0.15", sourceKind: "DIRECT", sourceFormula: null },
      lookupSetVersionIds: [], allocations: [{ allocationTargetKey: "direct_hours/direct_effort", phaseId: phase.phaseId, phaseRevisionId: phase.id, basisType: "HOURS", basisValue: hours, resolvedHours: hours, sortOrder: 0 }] });
  }
  await new BaselineService(database).createBaseline({ projectId, actor, name: "Example planning baseline", versionLabel: "SYNTHETIC-A" });
  const revision = (await new HierarchyQueries(database).current(projectId)).items.find(item => item.scopeItemId === firstItem)!;
  const clarification = await scopes.createChangeSet({ projectId, requestId: newUuidV7(), actor, code: "EXAMPLE-CLARIFICATION", reasonCode: "CLARIFIED_SCOPE",
    internalReason: "Clarify the hardware configuration scope before implementation.", sourceType: "SYSTEM", sourceReference: "SYNTHETIC / no customer data" });
  await scopes.reviseScopeItem({ ...command(), changeSetId: clarification.entityId, scopeItemId: firstItem, baseRevisionId: revision.revisionId,
    patch: { title: "PLC hardware & network configuration", description: "Configure PLC hardware, network addresses, and diagnostics. Synthetic scope clarification." } });
  await scopes.createWorkPackage({ ...command(), changeSetId: clarification.entityId, parentScopeItemId: groups[2]!.entityId, sortOrder: 9,
    outlineCode: "1.3.9", title: "Customer interface clarification", description: "Estimate pending clarification; intentionally incomplete synthetic scope.", statusCode: "Needs review" });
  const empty = await scopes.createProject({ requestId: newUuidV7(), actor, code: "DEMO-NEW", name: "New machine · empty synthetic project" });
  await retireSyntheticRoot(scopes, { projectId: empty.projectId, requestId: newUuidV7(), actor, changeSetId: empty.bootstrapChangeSetId });
  return { projectId, firstItem, implementationPhaseId: phaseRows[0]!.phaseId, commissioningPhaseId: phaseRows[1]!.phaseId, reused: false };
}
