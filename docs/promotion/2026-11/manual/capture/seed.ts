import assert from "node:assert/strict";
import { and, eq } from "drizzle-orm";
import { ProjectService } from "@/application/project-service";
import { PlanningService } from "@/application/planning-service";
import { BaselineService } from "@/application/baseline-service";
import { HierarchyQueries } from "@/application/hierarchy-queries";
import { createApprovedLegacyDefinitions } from "@/application/legacy-definitions";
import { getDatabase, getDatabasePool, type ScopeSigmaDatabase, type ScopeSigmaTransaction } from "@/db/client";
import { baselines, estimates, estimateRevisions, phases, phaseRevisions, projects } from "@/db/schema";
import { decimal, fixedDecimal } from "@/domain/decimal";
import { newUuidV7 } from "@/shared/uuid";
import { ensureDepartment } from "@/application/department-fixture";
import { reviseSyntheticRoot } from "@/application/synthetic-root";

// All mutations use application services and an explicit synthetic actor. Existing
// projects are checked and reused, never reset or silently repaired.
if (!process.argv.includes("--synthetic")) throw new Error("Pass --synthetic; this creates invented manual data only.");
const db = getDatabase();
const service = new ProjectService(db), planning = new PlanningService(db), baseline = new BaselineService(db);
const snapshots = [
  { name: "Early estimate", label: "Early", date: "2026-10-05", count: 21, expected: "920.000000", quoted: "1058.000000" },
  { name: "Offer estimate", label: "A · offer", date: "2026-10-12", count: 35, expected: "1480.000000", quoted: "1702.000000" },
  { name: "Revised after design review", label: "B · revised", date: "2026-10-26", count: 36, expected: "1552.000000", quoted: "1784.800000" },
] as const;

// Supply the demo clock at insertion time. The normal service locks, validates,
// inserts and seals each snapshot. Nothing rewrites an existing baseline.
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

async function main() {
  const [existing] = await db.select().from(projects).where(eq(projects.code, "DEMO-MANUAL"));
  if (!existing && process.argv.includes("--check")) throw new Error("DEMO-MANUAL has not been seeded.");
  if (!existing) {
    const actor = { ...await service.ensureLocalUser({ externalKey: "synthetic-manual-rene", name: "René U." }), assurance: "LOCAL_UNVERIFIED" as const };
    const example = { ...await service.ensureLocalUser({ externalKey: "synthetic-manual-example", name: "Kim Example" }), assurance: "LOCAL_UNVERIFIED" as const };
    const definitions = await createApprovedLegacyDefinitions(db, actor);
    const { projectId } = await service.createProject({ requestId: newUuidV7(), actor, code: "DEMO-MANUAL", name: "Packaging line 2 · synthetic example" });
    const saveSnapshot = ({ date, name, label }: typeof snapshots[number]) =>
      baselineDated(date).createBaseline({ projectId, actor, name, versionLabel: label });
    const offer = await service.createChangeSet({ projectId, actor, requestId: newUuidV7(), code: "OFFER-01", reasonCode: "OTHER", internalReason: "First offer estimate for packaging line 2 (synthetic example).", sourceType: "MANUAL" });
    const command = (changeSetId = offer.entityId, author = actor) => ({ projectId, actor: author, requestId: newUuidV7(), changeSetId });
    // New projects start with a root group named after the project (#926); rename it for the demo.
    const root = await reviseSyntheticRoot(service, { ...command(), patch: { title: "Packaging line 2", outlineCode: "PL2" } });
    const phase = await planning.createPhase({ ...command(), name: "Build and software", phaseCode: "BUILD", parentPhaseId: null, sortOrder: 1, startDate: null, finishDate: null, workingDurationMinutes: "4800", calendarName: "Synthetic example" });
    for (const [sortOrder,name,phaseCode] of [[0,"Design","DESIGN"],[2,"Verification","VERIFY"]] as const) {
      await planning.createPhase({ ...command(), name, phaseCode, parentPhaseId: null, sortOrder, startDate: null, finishDate: null, workingDurationMinutes: "4800", calendarName: "Synthetic example" });
    }
    const visionTag = await service.createTag({ ...command(), category: "FEATURE", name: "Vision option" });
    const [phaseRef] = await db.select({ phaseId: phases.id, phaseRevisionId: phaseRevisions.id }).from(phases).innerJoin(phaseRevisions, and(eq(phases.projectId, phaseRevisions.projectId), eq(phases.currentRevisionId, phaseRevisions.id))).where(eq(phases.id, phase.entityId));
    const allocations = (hours: number) => [{ ...phaseRef!, allocationTargetKey: "direct_hours/direct_effort", basisType: "HOURS" as const, basisValue: String(hours), resolvedHours: String(hours), sortOrder: 0 }];
    const inputs = (hours: number) => ({ directEffortHours: String(hours), commercialMode: "FIXED", commercialBufferRate: "0.15", sourceFormula: null, sourceKind: "DIRECT" });
    const groups: [string, [string, number][]][] = [
      ["Mechanical design", [["Frame and guarding",64],["Infeed conveyor",48],["Robot cell layout",72],["Gripper design",40],["Outfeed conveyor",44],["Pneumatics",24]]],
      ["Electrical design", [["Main control cabinet",56],["Field wiring plan",40],["Safety circuit",32],["Drives and motors",36]]],
      ["PLC software", [["Machine sequence",120],["Conveyor control",48],["Robot interface",56],["Alarm handling",32],["Recipe management",40],["Safety PLC logic",44],["Sensor and IO list",16]]],
      ["HMI", [["Screen layout",32],["Operator controls",28],["Diagnostics",24],["User messages",24]]],
      ["Vision inspection", [["Camera integration",64],["Inspection sequence",56],["Lighting setup",40],["Vision recipe creation",32]]],
      ["Commissioning", [["Factory acceptance test",64],["Site acceptance test",56],["Line integration",40],["Performance test",24]]],
      ["Documentation", [["Operating instructions",40],["Maintenance instructions",32],["Training material",32]]],
      ["Project management", [["Planning and coordination",32],["Design reviews",24],["Handover",24]]],
    ];
    const groupIds: string[] = [], items = new Map<string, { id: string; estimateId: string }>();
    const add = async (group: number, title: string, hours: number, sortOrder: number, outlineCode: string | null, changeSetId = offer.entityId, author = actor) => {
      const departmentId = await ensureDepartment(db, service, { ...command(changeSetId, author), name: group === 0 ? "Engineering" : "Software" });
      const item = await service.createWorkPackage({ ...command(changeSetId, author), title, parentScopeItemId: groupIds[group]!, outlineCode, sortOrder, departmentId, contractType: "FIXED_PRICE" });
      const estimate = await planning.createCalculatedEstimate({ ...command(changeSetId, author), scopeItemId: item.entityId, modelVersionId: definitions.modelVersionIds.directHours, inputsJson: inputs(hours), lookupSetVersionIds: [], allocations: allocations(hours) });
      items.set(title, { id: item.entityId, estimateId: estimate.entityId });
    };
    for (const [index, [title, rows]] of groups.entries()) {
      const code = `PL2.${(index + 1) * 10}`;
      groupIds.push((await service.createGroup({ ...command(), title, parentScopeItemId: root.entityId, outlineCode: code, sortOrder: index })).entityId);
      for (const [row, [name, hours]] of rows.entries()) await add(index, name, hours, row * 10, name === "Sensor and IO list" ? "PL2.20.50" : `${code}.${(row + 1) * 10}`);
      if (index === 3) await saveSnapshot(snapshots[0]);
    }
    await saveSnapshot(snapshots[1]);
    const request = await service.createChangeSet({ projectId, actor: example, requestId: newUuidV7(), code: "CUST-REQ-07", reasonCode: "NEW_CUSTOMER_REQUIREMENT", internalReason: "Customer asked for a second infeed lane.", customerExplanation: "Customer asked for a second infeed lane.", sourceType: "MANUAL" });
    await add(0, "Second infeed lane", 52, 100, null, request.entityId, example);
    await add(2, "Second lane control", 36, 55, null, request.entityId, example);
    const clarify = await service.createChangeSet({ projectId, actor, requestId: newUuidV7(), code: "CLARIFY-03", reasonCode: "CLARIFIED_SCOPE", internalReason: "Design review: sequence needs a restart mode; vision recipes come from the customer.", customerExplanation: "Design review: sequence needs a restart mode; vision recipes come from the customer.", sourceType: "MANUAL" });
    const currentEstimate = async (id: string) => (await db.select().from(estimateRevisions).innerJoin(estimates, and(eq(estimates.projectId, estimateRevisions.projectId),eq(estimates.currentRevisionId, estimateRevisions.id))).where(eq(estimates.id, id)))[0]!.estimate_revisions;
    const sequence = items.get("Machine sequence")!;
    await planning.reviseEstimate({ ...command(clarify.entityId), estimateId: sequence.estimateId, baseRevisionId: (await currentEstimate(sequence.estimateId)).id, patch: { inputsJson: inputs(136), allocations: allocations(136) } });
    const removed = items.get("Vision recipe creation")!;
    await planning.retireEstimate({ ...command(clarify.entityId), estimateId: removed.estimateId, baseRevisionId: (await currentEstimate(removed.estimateId)).id, retiredReason: "SCOPE_REMOVED" });
    const scope = (await new HierarchyQueries(db).current(projectId)).items.find(row => row.scopeItemId === removed.id)!;
    await service.retireScopeSubtree({ ...command(clarify.entityId), rootScopeItemId: removed.id, baseRevisionIds: { [removed.id]: scope.revisionId }, retiredReason: "SCOPE_REMOVED" });
    for (const title of ["Camera integration", "Inspection sequence"]) {
      const item = (await new HierarchyQueries(db).current(projectId)).items.find(row => row.title === title)!;
      await service.reviseScopeItem({ ...command(clarify.entityId), scopeItemId: item.scopeItemId, baseRevisionId: item.revisionId, patch: { tagIds: [visionTag.entityId] } });
    }
    await saveSnapshot(snapshots[2]);
  }
  const [project] = await db.select().from(projects).where(eq(projects.code, "DEMO-MANUAL"));
  const saved = await db.select().from(baselines).where(eq(baselines.projectId, project!.id));
  const results = [];
  assert.equal(saved.length, snapshots.length, "Expected three demo baselines in an isolated installation.");
  for (const { label, date, count, expected, quoted } of snapshots) {
    const savedBaseline = saved.find(row => row.versionLabel === label);
    assert.ok(savedBaseline, "DEMO-MANUAL is incomplete. Preserve it for diagnosis and use a fresh isolated environment; this seed never resets it.");
    assert.equal(savedBaseline.createdAt.toISOString().slice(0, 10), date);
    const snapshot = await baseline.reconstruct(savedBaseline.id);
    const total = (field: "expectedEffortHours" | "quotedEffortHours") => fixedDecimal(snapshot.estimates.reduce((sum, row) => sum.add(row[field]), decimal("0")),6);
    assert.equal(snapshot.estimates.length, count);
    assert.equal(total("expectedEffortHours"), expected);
    assert.equal(total("quotedEffortHours"), quoted);
    results.push({ label, date, count, expected, quoted });
  }
  console.log(JSON.stringify({ projectId: project!.id, reused: Boolean(existing), synthetic: true, baselines: results },null,2));
}
try { await main(); } finally { await getDatabasePool().end(); }
