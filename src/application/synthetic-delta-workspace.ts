import { and, eq } from "drizzle-orm";

import { ensureDepartment } from "@/application/department-fixture";
import { BaselineService } from "@/application/baseline-service";
import { HierarchyQueries } from "@/application/hierarchy-queries";
import { createApprovedLegacyDefinitions } from "@/application/legacy-definitions";
import { seedSyntheticProject } from "@/application/synthetic-project";
import { PlanningService } from "@/application/planning-service";
import { ProjectService } from "@/application/project-service";
import type { ScopeSigmaDatabase } from "@/db/client";
import { baselines, estimateRevisions, estimates, phaseRevisions, phases, projects } from "@/db/schema";
import { decimal, fixedDecimal } from "@/domain/decimal";
import { createSyntheticDataset } from "@/domain/fixtures/synthetic-project";
import { newUuidV7 } from "@/shared/uuid";

export const SYNTHETIC_DELTA_EXPECTATIONS = {
  expectedEffort: { a: "321.500000", b: "419.000000", delta: "97.500000" },
  contingency: { a: "0.000000", b: "0.000000", delta: "0.000000" },
  commercialBuffer: { a: "19.031250", b: "36.000000", delta: "16.968750" },
  quotedEffort: { a: "340.531250", b: "455.000000", delta: "114.468750" },
  changedWorkPackages: [
    { title: "Synthetic added safety verification", expectedDelta: "20.000000", case: "added" },
    { title: "Sanitized robot configuration", expectedDelta: "-15.000000", case: "removed" },
    { title: "Synthetic robot task moved and renamed", expectedDelta: "0.000000", case: "pure move / renamed / renumbered" },
    { title: "Sanitized direct formula M1", expectedDelta: "62.500000", case: "move plus input change" },
    { title: "Sanitized direct formula M2", expectedDelta: "31.250000", case: "model plus inputs plus override" },
    { title: "Sanitized manual override", expectedDelta: "-1.250000", case: "override change" },
    { title: "Sanitized integration glue", expectedDelta: "0.000000", case: "phase allocation only" },
    { title: "Sanitized programming fixed", expectedDelta: "0.000000", case: "marker / machine / resource phase version change" },
  ],
  resourceDemand: { assignmentUnitsA: "0.2000", assignmentUnitsB: "0.3000", hoursA: "20.000000", hoursB: "36.000000" },
} as const;

/** Explicit synthetic demonstration. No real workbook is read and no project row is edited directly. */
export async function seedBaselineDeltaWorkspace(database: ScopeSigmaDatabase) {
  const baselineService = new BaselineService(database);

  const completedResult = async (projectId: string, reused: boolean) => {
    const saved = await database.select().from(baselines).where(eq(baselines.projectId, projectId));
    const a = saved.find(row => row.versionLabel === "SYNTHETIC-A");
    const b = saved.find(row => row.versionLabel === "SYNTHETIC-B");
    if (!a || !b) {
      throw new Error("DEMO-M5 exists but its A/B setup is incomplete. Preserve it for diagnosis; this command does not reset or overwrite it.");
    }
    const snapshots = await Promise.all([baselineService.reconstruct(a.id), baselineService.reconstruct(b.id)]);
    for (const [index, snapshot] of snapshots.entries()) {
      const side = index === 0 ? "a" : "b";
      for (const [field, expectation] of [
        ["expectedEffortHours", SYNTHETIC_DELTA_EXPECTATIONS.expectedEffort],
        ["contingencyHours", SYNTHETIC_DELTA_EXPECTATIONS.contingency],
        ["commercialBufferHours", SYNTHETIC_DELTA_EXPECTATIONS.commercialBuffer],
        ["quotedEffortHours", SYNTHETIC_DELTA_EXPECTATIONS.quotedEffort],
      ] as const) {
        const actual = fixedDecimal(snapshot.estimates.reduce((total, row) => total.add(row[field]), decimal("0")), 6);
        if (actual !== expectation[side]) throw new Error(`Synthetic baseline ${side.toUpperCase()} ${field}: expected ${expectation[side]}, found ${actual}.`);
      }
    }
    return {
      projectId, reused, evidenceKind: "SANITIZED_TEST_FIXTURE" as const,
      baselineAId: a.id, baselineBId: b.id, sequenceA: a.snapshotSequence, sequenceB: b.snapshotSequence,
      expectations: SYNTHETIC_DELTA_EXPECTATIONS,
      scopeItemIds: Object.fromEntries(snapshots.flatMap(snapshot => snapshot.scopes.map(row => [row.title, row.scopeItemId]))),
      notice: "Synthetic product verification only. This is not original-source validation or the real-data M5 acceptance report.",
    };
  };

  const [existing] = await database.select().from(projects).where(eq(projects.code, "DEMO-M5"));
  if (existing) return completedResult(existing.id, true);

  const scopeService = new ProjectService(database);
  const planning = new PlanningService(database);
  const actor = { ...(await scopeService.ensureLocalUser({ externalKey: "synthetic-delta-author", name: "Baseline example author (synthetic)" })), assurance: "LOCAL_UNVERIFIED" as const };
  const definitions = await createApprovedLegacyDefinitions(database, actor);
  const project = await scopeService.createProject({ requestId: newUuidV7(), actor, code: "DEMO-M5", name: "Baselines and delta · synthetic example" });
  const projectId = project.projectId;
  await seedSyntheticProject(database, { projectId, requestId: newUuidV7(), actor,
    dataset: createSyntheticDataset() });

  const setup = await scopeService.createChangeSet({ projectId, requestId: newUuidV7(), actor, code: "DELTA-EXAMPLE-SETUP", reasonCode: "OTHER",
    internalReason: "Add explicit overlapping markers and a phase-scoped staffing example to sanitized imported data before baseline A.",
    sourceType: "SYSTEM", sourceReference: "SYNTHETIC / M5 demonstration v1 / no customer data" });
  const command = (changeSetId = setup.entityId) => ({ projectId, requestId: newUuidV7(), actor, changeSetId });
  const hierarchy = new HierarchyQueries(database);
  const currentScope = async (title: string) => {
    const item = (await hierarchy.current(projectId)).items.find(row => row.title === title);
    if (!item) throw new Error(`Synthetic scope item is missing: ${title}`);
    return item;
  };
  const currentEstimate = async (scopeItemId: string) => {
    const [row] = await database.select({ estimate: estimates, revision: estimateRevisions }).from(estimates)
      .innerJoin(estimateRevisions, and(eq(estimateRevisions.projectId, estimates.projectId), eq(estimateRevisions.id, estimates.currentRevisionId)))
      .where(and(eq(estimates.projectId, projectId), eq(estimates.scopeItemId, scopeItemId), eq(estimates.lifecycleState, "ACTIVE")));
    if (!row) throw new Error(`Synthetic active estimate is missing: ${scopeItemId}`);
    return row;
  };
  const currentPhase = async (phaseCode: string) => {
    const [row] = await database.select({ phase: phases, revision: phaseRevisions }).from(phases)
      .innerJoin(phaseRevisions, and(eq(phaseRevisions.projectId, phases.projectId), eq(phaseRevisions.id, phases.currentRevisionId)))
      .where(and(eq(phases.projectId, projectId), eq(phaseRevisions.phaseCode, phaseCode)));
    if (!row) throw new Error(`Synthetic phase is missing: ${phaseCode}`);
    return row;
  };
  const allocation = async (phaseCode: string, allocationTargetKey: string, hours: string) => {
    const row = await currentPhase(phaseCode);
    return [{ allocationTargetKey, phaseId: row.phase.id, phaseRevisionId: row.revision.id,
      basisType: "HOURS" as const, basisValue: hours, resolvedHours: hours, sortOrder: 0 }];
  };
  const review = await scopeService.createTag({ ...command(), category: "DEMO_FEATURE", name: "Review scope" });
  const option = await scopeService.createTag({ ...command(), category: "DEMO_FEATURE", name: "Optional package" });
  const resource = await planning.createResourceType({ ...command(), key: "DEMO-PLC", name: "PLC example", sortOrder: 0 });
  await planning.createPhase({ ...command(), parentPhaseId: null, phaseCode: "DEMO-STAFFING", name: "Synthetic staffing period", sortOrder: 100,
    startDate: "2026-10-01", finishDate: "2026-10-16", workingDurationMinutes: "6000", calendarName: "Synthetic authoritative working duration",
    notes: "Example duration only; never used as engineering-effort allocation." });
  const staffingA = await currentPhase("DEMO-STAFFING");
  const markerItem = await currentScope("Sanitized programming fixed");
  await scopeService.reviseScopeItem({ ...command(), scopeItemId: markerItem.scopeItemId, baseRevisionId: markerItem.revisionId,
    patch: { tagIds: [...markerItem.tagIds, review.entityId, option.entityId], resourceAssignments: [{ resourceTypeId: resource.entityId,
      phaseId: staffingA.phase.id, phaseRevisionId: staffingA.revision.id, assignmentUnits: "0.2", sortOrder: 0 }] } });
  const moveValueA = await currentScope("Sanitized direct formula M1");
  await scopeService.reviseScopeItem({ ...command(), scopeItemId: moveValueA.scopeItemId, baseRevisionId: moveValueA.revisionId,
    patch: { tagIds: [...moveValueA.tagIds, review.entityId, option.entityId] } });
  await baselineService.createBaseline({ projectId, actor, name: "Synthetic example before changes", versionLabel: "SYNTHETIC-A" });

  const changes = await scopeService.createChangeSet({ projectId, requestId: newUuidV7(), actor, code: "DELTA-EXAMPLE-CHANGES", reasonCode: "CLARIFIED_SCOPE",
    internalReason: "Synthetic M5 cases: +20 added, -15 removed, +62.5 input change with move, +31.25 model/input/override change, -1.25 override; pure move, rename, renumber, overlapping markers, machine, phase-only allocation and staffing revision remain separately visible.",
    customerExplanation: "Synthetic verification scenario only: expected effort changes by +97.5 hours; commercial buffer changes by +16.96875 hours.",
    sourceType: "SYSTEM", sourceReference: "SYNTHETIC / M5 demonstration v1 / service commands with request and base revision IDs" });
  const bCommand = () => command(changes.entityId);
  const group1 = await currentScope("Sanitized group 1");
  const group2 = await currentScope("Sanitized group 2");

  const softwareDepartment = await ensureDepartment(database, scopeService, { ...bCommand(), name: "Software" });
  const added = await scopeService.createWorkPackage({ ...bCommand(), parentScopeItemId: group1.scopeItemId, sortOrder: 100, outlineCode: "S_ADDED_01",
    title: "Synthetic added safety verification", description: "Added effort for the labelled synthetic comparison.", departmentId: softwareDepartment,
    tagIds: [review.entityId, option.entityId] });
  await planning.createCalculatedEstimate({ ...bCommand(), scopeItemId: added.entityId, modelVersionId: definitions.modelVersionIds.directHours,
    inputsJson: { directEffortHours: "20", commercialMode: "FIXED", commercialBufferRate: "0.2", sourceFormula: null, sourceKind: "DIRECT" },
    lookupSetVersionIds: [], allocations: await allocation("M1-SW-PROG", "direct_hours/direct_effort", "20") });

  const removed = await currentScope("Sanitized robot configuration");
  const removedEstimate = await currentEstimate(removed.scopeItemId);
  await planning.retireEstimate({ ...bCommand(), estimateId: removedEstimate.estimate.id, baseRevisionId: removedEstimate.revision.id, retiredReason: "SCOPE_REMOVED" });
  await scopeService.retireScopeSubtree({ ...bCommand(), rootScopeItemId: removed.scopeItemId,
    baseRevisionIds: { [removed.scopeItemId]: removed.revisionId }, retiredReason: "SCOPE_REMOVED" });

  const pureMove = await currentScope("Sanitized robot task");
  await scopeService.reviseScopeItem({ ...bCommand(), scopeItemId: pureMove.scopeItemId, baseRevisionId: pureMove.revisionId,
    patch: { parentScopeItemId: group1.scopeItemId, sortOrder: 101, title: "Synthetic robot task moved and renamed", outlineCode: "S_MOVED_01" } });
  const moveValue = await currentScope("Sanitized direct formula M1");
  await scopeService.reviseScopeItem({ ...bCommand(), scopeItemId: moveValue.scopeItemId, baseRevisionId: moveValue.revisionId,
    patch: { parentScopeItemId: group2.scopeItemId, sortOrder: 101 } });
  const movedEstimate = await currentEstimate(moveValue.scopeItemId);
  await planning.reviseEstimate({ ...bCommand(), estimateId: movedEstimate.estimate.id, baseRevisionId: movedEstimate.revision.id,
    patch: { inputsJson: { directEffortHours: "100", commercialMode: "FIXED", commercialBufferRate: "0.2", sourceFormula: null, sourceKind: "DIRECT" },
      allocations: await allocation("M1-SW-COM", "direct_hours/direct_effort", "100") } });

  const combined = await currentEstimate((await currentScope("Sanitized direct formula M2")).scopeItemId);
  await planning.reviseEstimate({ ...bCommand(), estimateId: combined.estimate.id, baseRevisionId: combined.revision.id,
    patch: { modelVersionId: definitions.modelVersionIds.legacyPsp,
      inputsJson: { workPackageType: "Programming logic (per module/sequence)", sizeOrDirectHours: "M", commercialMode: "EFFORT_DRIVEN",
        selectedEffortOverride: { hours: "50", reason: "Synthetic estimate review: combined profile/input/override case", sourceFormula: null } },
      lookupSetVersionIds: [definitions.lookupVersionIds.baseHours, definitions.lookupVersionIds.planningHours],
      allocations: await allocation("M2-SW-COM", "legacy_psp/selected_expected_effort", "50") } });
  const override = await currentEstimate((await currentScope("Sanitized manual override")).scopeItemId);
  await planning.reviseEstimate({ ...bCommand(), estimateId: override.estimate.id, baseRevisionId: override.revision.id,
    patch: { inputsJson: { ...override.revision.inputsJson,
      selectedEffortOverride: { hours: "72", reason: "Synthetic revised manual override", sourceFormula: null } },
      allocations: await allocation("M1-SW-PROG", "legacy_psp/selected_expected_effort", "72") } });
  const rephased = await currentEstimate((await currentScope("Sanitized integration glue")).scopeItemId);
  await planning.reviseEstimate({ ...bCommand(), estimateId: rephased.estimate.id, baseRevisionId: rephased.revision.id,
    patch: { allocations: await allocation("M1-SW-COM", "legacy_psp/selected_expected_effort", "25") } });

  await planning.revisePhase({ ...bCommand(), phaseId: staffingA.phase.id, baseRevisionId: staffingA.revision.id,
    patch: { workingDurationMinutes: "7200", finishDate: "2026-10-20", notes: "Synthetic revised authoritative duration; assignments remain pinned until explicitly changed." } });
  const staffingB = await currentPhase("DEMO-STAFFING");
  const markerB = await currentScope("Sanitized programming fixed");
  const machine2 = (await currentScope("Sanitized direct formula M1")).dimensionValues.find(row => row.dimensionKey === "machine");
  if (!machine2) throw new Error("Synthetic Machine 2 dimension is missing.");
  await scopeService.reviseScopeItem({ ...bCommand(), scopeItemId: markerB.scopeItemId, baseRevisionId: markerB.revisionId,
    patch: { tagIds: markerB.tagIds.filter(id => id !== option.entityId),
      dimensionValueIds: [...markerB.dimensionValues.filter(row => row.dimensionKey !== "machine").map(row => row.valueId), machine2.valueId],
      resourceAssignments: [{ resourceTypeId: resource.entityId, phaseId: staffingB.phase.id, phaseRevisionId: staffingB.revision.id, assignmentUnits: "0.3", sortOrder: 0 }] } });
  await baselineService.createBaseline({ projectId, actor, name: "Synthetic example after recorded changes", versionLabel: "SYNTHETIC-B" });
  return completedResult(projectId, false);
}
