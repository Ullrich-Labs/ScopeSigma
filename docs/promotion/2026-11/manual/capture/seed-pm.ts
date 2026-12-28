import assert from "node:assert/strict";
import { and, eq } from "drizzle-orm";
import { ProjectService } from "@/application/project-service";
import { PlanningService } from "@/application/planning-service";
import { BaselineService } from "@/application/baseline-service";
import { HierarchyQueries } from "@/application/hierarchy-queries";
import { createApprovedLegacyDefinitions } from "@/application/legacy-definitions";
import { ensureDepartment } from "@/application/department-fixture";
import { reviseSyntheticRoot } from "@/application/synthetic-root";
import { getDatabase, getDatabasePool, type ScopeSigmaDatabase, type ScopeSigmaTransaction } from "@/db/client";
import { baselines, phases, phaseRevisions, projects } from "@/db/schema";
import { decimal, fixedDecimal } from "@/domain/decimal";
import { newUuidV7 } from "@/shared/uuid";

// Second synthetic project for the project manager manual (#1009): dated phases, Department/Expertise,
// Contract type, a machine dimension, resource assignments, one dated plan baseline and recorded
// progress. Application services and an explicit synthetic actor only; an existing project is
// checked and reused, never reset or repaired. All names and figures are invented.
if (!process.argv.includes("--synthetic")) throw new Error("Pass --synthetic; this creates invented manual data only.");
const CODE = "DEMO-PLAN";
const PLAN_BASELINE = { name: "Plan at kick-off", label: "Plan 1", date: "2026-10-02", count: 10, expected: "568.000000" } as const;
const db = getDatabase();
const service = new ProjectService(db), planning = new PlanningService(db), baseline = new BaselineService(db);

// Same dated-insert wrapper as seed.ts: the normal service locks, validates and seals the snapshot.
function baselineDated(date: string) {
  const datedDatabase = new Proxy(db, {
    get(database, key, receiver) {
      if (key !== "transaction") return Reflect.get(database, key, receiver);
      return (run: (tx: ScopeSigmaTransaction) => Promise<unknown>, config: Parameters<ScopeSigmaDatabase["transaction"]>[1]) =>
        database.transaction(tx => run(new Proxy(tx, {
          get(transaction, member, txReceiver) {
            if (member !== "insert") return Reflect.get(transaction, member, txReceiver);
            return (table: typeof baselines) => {
              const insert = transaction.insert(table);
              if (table !== baselines) return insert;
              return { values: (row: typeof baselines.$inferInsert) => insert.values({ ...row, createdAt: new Date(`${date}T09:00:00Z`) }) };
            };
          },
        })), config);
    },
  });
  return new BaselineService(datedDatabase);
}

type Split = [phase: number, hours: number][];
const PHASES = [
  { name: "Design", code: "DESIGN", start: "2026-10-05", finish: "2026-11-13" },
  { name: "Build", code: "BUILD", start: "2026-11-16", finish: "2027-01-29" },
  { name: "Commissioning", code: "COMM", start: "2027-02-01", finish: "2027-03-12", milestone: "Acceptance" },
] as const;
// group, department, [title, contract, machine, split by phase, actual h, completion %]
const GROUPS: [string, string, [string, "FIXED_PRICE" | "EFFORT_BASED", 0 | 1, Split, string | null, string | null][]][] = [
  ["Mechanical design", "Engineering", [
    ["Cell frame", "FIXED_PRICE", 0, [[0, 40], [1, 20]], "58", "100"],
    ["Label applicator", "FIXED_PRICE", 0, [[0, 24], [1, 24]], "30", "70"],
    ["Guarding", "FIXED_PRICE", 1, [[1, 32]], null, null],
  ]],
  ["Controls software", "Software", [
    ["PLC sequence", "FIXED_PRICE", 0, [[0, 20], [1, 80], [2, 20]], "70", "45"],
    ["HMI screens", "FIXED_PRICE", 1, [[1, 40], [2, 16]], "12", "15"],
    ["Printer interface", "EFFORT_BASED", 1, [[1, 40]], null, "0"],
  ]],
  ["Testing", "Testing", [
    ["Factory acceptance test", "FIXED_PRICE", 0, [[1, 16], [2, 32]], null, null],
    ["Site acceptance test", "FIXED_PRICE", 1, [[2, 40]], null, null],
  ]],
  ["Service and handover", "Service", [
    ["On-site support", "EFFORT_BASED", 1, [[2, 64]], null, null],
  ]],
  ["Project management", "Project Management", [
    ["Coordination", "EFFORT_BASED", 0, [[0, 15], [1, 30], [2, 15]], "26", "40"],
  ]],
];

async function main() {
  const [existing] = await db.select().from(projects).where(eq(projects.code, CODE));
  if (!existing && process.argv.includes("--check")) throw new Error(`${CODE} has not been seeded.`);
  if (!existing) {
    const actor = { ...await service.ensureLocalUser({ externalKey: "synthetic-manual-rene", name: "René U." }), assurance: "LOCAL_UNVERIFIED" as const };
    const definitions = await createApprovedLegacyDefinitions(db, actor);
    const { projectId } = await service.createProject({ requestId: newUuidV7(), actor, code: CODE, name: "Labelling cell 4 · synthetic example" });
    const plan = await service.createChangeSet({ projectId, actor, requestId: newUuidV7(), code: "PLAN-01", reasonCode: "OTHER", internalReason: "Kick-off plan for labelling cell 4 (synthetic example).", sourceType: "MANUAL" });
    const command = (changeSetId = plan.entityId) => ({ projectId, actor, requestId: newUuidV7(), changeSetId });
    const root = await reviseSyntheticRoot(service, { ...command(), patch: { title: "Labelling cell 4", outlineCode: "LC4" } });
    const phaseRefs: { phaseId: string; phaseRevisionId: string }[] = [];
    for (const [sortOrder, phase] of PHASES.entries()) {
      const created = await planning.createPhase({ ...command(), name: phase.name, phaseCode: phase.code, parentPhaseId: null, sortOrder,
        startDate: phase.start, finishDate: phase.finish, workingDurationMinutes: null, calendarName: null,
        ...("milestone" in phase ? { endsWithMilestone: true, milestoneLabel: phase.milestone } : {}) });
      const [ref] = await db.select({ phaseId: phases.id, phaseRevisionId: phaseRevisions.id }).from(phases)
        .innerJoin(phaseRevisions, and(eq(phases.projectId, phaseRevisions.projectId), eq(phases.currentRevisionId, phaseRevisions.id)))
        .where(eq(phases.id, created.entityId));
      phaseRefs.push(ref!);
    }
    const resources: string[] = [];
    for (const [sortOrder, name] of ["PLC programmer", "Mechanical designer", "Service technician"].entries()) {
      resources.push((await planning.createResourceType({ ...command(), key: name.toUpperCase().replace(/ /g, "_"), name, sortOrder })).entityId);
    }
    const dimension = await service.createDimension({ ...command(), key: "machine", name: "Machine", isMultiValue: false });
    const machines: string[] = [];
    for (const [sortOrder, label] of ["Labeller A", "Labeller B"].entries()) {
      machines.push((await service.createDimensionValue({ ...command(), dimensionId: dimension.entityId, key: `LABELLER_${"AB"[sortOrder]}`, label, sortOrder })).entityId);
    }
    const assignments: Record<string, { resource: number; phase: number; units: string | null }[]> = {
      "Label applicator": [{ resource: 1, phase: 0, units: "1" }],
      "PLC sequence": [{ resource: 0, phase: 1, units: "0.5" }],
      "On-site support": [{ resource: 2, phase: 2, units: "2" }],
    };
    const items = new Map<string, string>();
    for (const [groupIndex, [groupTitle, department, rows]] of GROUPS.entries()) {
      const code = `LC4.${(groupIndex + 1) * 10}`;
      const group = await service.createGroup({ ...command(), title: groupTitle, parentScopeItemId: root.entityId, outlineCode: code, sortOrder: groupIndex });
      const departmentId = await ensureDepartment(db, service, { ...command(), name: department });
      for (const [row, [title, contractType, machine, split]] of rows.entries()) {
        const resourceAssignments = (assignments[title] ?? []).map((a, sortOrder) => ({ resourceTypeId: resources[a.resource]!, ...phaseRefs[a.phase]!, assignmentUnits: a.units, sortOrder }));
        const item = await service.createWorkPackage({ ...command(), title, parentScopeItemId: group.entityId, outlineCode: `${code}.${(row + 1) * 10}`,
          sortOrder: row, departmentId, contractType, dimensionValueIds: [machines[machine]!], resourceAssignments });
        const hours = split.reduce((sum, [, h]) => sum + h, 0);
        await planning.createCalculatedEstimate({ ...command(), scopeItemId: item.entityId, modelVersionId: definitions.modelVersionIds.directHours,
          inputsJson: { directEffortHours: String(hours), commercialMode: "FIXED", commercialBufferRate: "0.15", sourceFormula: null, sourceKind: "DIRECT" },
          lookupSetVersionIds: [],
          allocations: split.map(([phase, h], sortOrder) => ({ ...phaseRefs[phase]!, allocationTargetKey: "direct_hours/direct_effort", basisType: "HOURS" as const, basisValue: String(h), resolvedHours: String(h), sortOrder })) });
        items.set(title, item.entityId);
      }
    }
    await baselineDated(PLAN_BASELINE.date).createBaseline({ projectId, actor, name: PLAN_BASELINE.name, versionLabel: PLAN_BASELINE.label });
    // Progress recorded after the plan was frozen.
    const progress = await service.createChangeSet({ projectId, actor, requestId: newUuidV7(), code: "PROGRESS-W48", reasonCode: "OTHER", internalReason: "Weekly progress entry (synthetic example).", sourceType: "MANUAL" });
    for (const [, , rows] of GROUPS) for (const [title, , , , actual, completion] of rows) {
      if (actual === null && completion === null) continue;
      const current = (await new HierarchyQueries(db).current(projectId)).items.find(row => row.scopeItemId === items.get(title))!;
      await service.reviseScopeItem({ ...command(progress.entityId), scopeItemId: current.scopeItemId, baseRevisionId: current.revisionId,
        patch: { ...(actual === null ? {} : { actualEffortHours: actual }), ...(completion === null ? {} : { completionPercent: completion }) } });
    }
  }
  const [project] = await db.select().from(projects).where(eq(projects.code, CODE));
  const saved = await db.select().from(baselines).where(eq(baselines.projectId, project!.id));
  assert.equal(saved.length, 1, `${CODE} is incomplete. Preserve it for diagnosis and use a fresh isolated environment; this seed never resets it.`);
  assert.equal(saved[0]!.createdAt.toISOString().slice(0, 10), PLAN_BASELINE.date);
  const snapshot = await baseline.reconstruct(saved[0]!.id);
  assert.equal(snapshot.estimates.length, PLAN_BASELINE.count);
  assert.equal(fixedDecimal(snapshot.estimates.reduce((sum, row) => sum.add(row.expectedEffortHours), decimal("0")), 6), PLAN_BASELINE.expected);
  console.log(JSON.stringify({ projectId: project!.id, reused: Boolean(existing), synthetic: true, baseline: PLAN_BASELINE }, null, 2));
}
try { await main(); } finally { await getDatabasePool().end(); }
