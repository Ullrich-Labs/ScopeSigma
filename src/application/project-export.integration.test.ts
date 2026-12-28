import { reviseSyntheticRoot } from "@/application/synthetic-root";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as schema from "@/db/schema";
import type { ScopeSigmaDatabase } from "@/db/client";
import { ProjectExportService, exportApplicationRevision } from "@/application/project-export-service";
import { ProjectService } from "@/application/project-service";
import { PlanningService } from "@/application/planning-service";
import { HierarchyQueries } from "@/application/hierarchy-queries";
import { seedSyntheticProject } from "@/application/synthetic-project";
import { createApprovedLegacyDefinitions } from "@/application/legacy-definitions";
import { seedExampleWorkspace } from "@/application/synthetic-workspace";
import { seedCalculationReviewWorkspace } from "@/application/synthetic-review-workspace";
import { seedEditingWorkspace } from "@/application/synthetic-editing-workspace";
import { seedBaselineDeltaWorkspace } from "@/application/synthetic-delta-workspace";
import { setProjectHidden } from "@/application/project-visibility-service";
import { createSyntheticDataset } from "@/domain/fixtures/synthetic-project";
import { managedModels } from "@/domain/calculators/registry";
import { legacyPspComponentManifest as legacyManifest } from "@/domain/calculators/versions/260722-v1/legacy-psp";
import { newUuidV7 } from "@/shared/uuid";
import { projectTransferDocumentSchema, type TransferScopeItem, type TransferWorkPackage } from "@/contracts/project-transfer";
import { requireDatabase } from "../../tests/helpers/database-test";
requireDatabase(["TEST_DATABASE_URL", "APP_TEST_DATABASE_URL"]);

function flatten(item?: TransferScopeItem): TransferScopeItem[] {
  return item ? [item, ...(item.type === "GROUP" ? (item.children ?? []).flatMap(flatten) : [])] : [];
}
const timestamp = new Date("2026-10-31T12:00:00Z");

// #374: fixture seeding took 1.27 s of 1.36 s on the 10-CPU gate VM with
// synthetic CPU load. Two full gates hit the 5 s default on that VM.
// Allow three times that cutoff, leaving 30% headroom for runs up to 10.5 s.
const SYNTHETIC_WORKSPACE_EXPORT_TIMEOUT_MS = 15_000;

describe.sequential("coherent project exports with application-role reads", () => {
  let pool: Pool, database: ScopeSigmaDatabase;
  beforeAll(async () => {
    // Only the disposable quality database. Fixture writes below use application services.
    const admin = new Pool({ connectionString: process.env.TEST_DATABASE_URL });
    try { await admin.query("truncate users, calculation_model_families, lookup_sets cascade"); } finally { await admin.end(); }
    pool = new Pool({ connectionString: process.env.APP_TEST_DATABASE_URL });
    database = drizzle({ client: pool, schema });
  });
  afterAll(async () => { await pool.end(); });
  const exporter = () => new ProjectExportService(database, { clock: () => timestamp, applicationRevision: "9f624c9" });
  async function setup(code: string) {
    const projects = new ProjectService(database), planning = new PlanningService(database);
    const actor = { ...await projects.ensureLocalUser({ externalKey: `export-${newUuidV7()}`, name: "Export fixture author" }), assurance: "LOCAL_UNVERIFIED" as const };
    const project = await projects.createProject({ code, name: "Synthetic export fixture", requestId: newUuidV7(), actor });
    const projectId = project.projectId;
    const change = await projects.createChangeSet({ projectId, requestId: newUuidV7(), actor, reasonCode: "OTHER", internalReason: "Synthetic export acceptance", sourceType: "SYSTEM" });
    const command = () => ({ projectId, actor, changeSetId: change.entityId, requestId: newUuidV7() });
    return { projects, planning, actor, projectId, command };
  }
  it("exports every synthetic workspace deterministically, excluding history and retired scope; hidden projects work", { timeout: SYNTHETIC_WORKSPACE_EXPORT_TIMEOUT_MS }, async () => {
    const seeds = [await seedExampleWorkspace(database), await seedCalculationReviewWorkspace(database),
      await seedEditingWorkspace(database, "EXPORT-HIDDEN", { hidden: true }), await seedBaselineDeltaWorkspace(database)];
    for (const seed of seeds) {
      const a = await exporter().export(seed.projectId), b = await exporter().export(seed.projectId);
      expect(projectTransferDocumentSchema.safeParse(a.document).success).toBe(true);
      expect(JSON.stringify(a.document)).toBe(JSON.stringify(b.document)); expect(a.warnings).toEqual([]);
      expect(a.document).not.toHaveProperty("hidden"); expect(a.document).not.toHaveProperty("changeSet"); expect(a.document).not.toHaveProperty("baselines");
      const hierarchy = await new HierarchyQueries(database).current(seed.projectId, { includeRetired: true });
      expect(flatten(a.document.scope)).toHaveLength(hierarchy.items.filter(row => row.lifecycleState === "ACTIVE").length);
      for (const retired of hierarchy.items.filter(row => row.lifecycleState === "RETIRED")) expect(flatten(a.document.scope).some(row => row.ref === `s-${retired.scopeItemId}`)).toBe(false);
      const later = await new ProjectExportService(database, { clock: () => new Date("2026-10-31T13:00:00Z"), applicationRevision: "9f624c9" }).export(seed.projectId);
      later.document.source!.exportedAt = a.document.source!.exportedAt;
      expect(JSON.stringify(later.document)).toBe(JSON.stringify(a.document));
    }
    const [empty] = await database.select().from(schema.projects).where(eq(schema.projects.code, "DEMO-NEW"));
    expect((await exporter().export(empty!.id)).document).not.toHaveProperty("scope");
    expect((await exporter().export(seeds[2]!.projectId)).document.project.code).toBe("EXPORT-HIDDEN");
  });
  it("exports invented synthetic fixtures with overrides, direct formula provenance and multiline legacy vocabulary verbatim", async () => {
    const f = await setup("EXPORT-LEGACY");
    const payload = createSyntheticDataset();
    payload.rows[0]!.description = "Synthetic legacy description\nwith a second line";
    payload.rows.filter(row => row.nodeType === "WORK_PACKAGE")[0]!.dimensions.machine = "Legacy machine\nSecond line";
    const row = payload.rows.filter(row => row.nodeType === "WORK_PACKAGE")[1]!;
    const title = "Synthetic long legacy title ".repeat(25).trim(), machine = "Synthetic long machine ".repeat(8).trim();
    const tag = "Synthetic long legacy feature ".repeat(10).trim(), outlineCode = "  legacy-outline  ";
    row.title = title; row.outlineCode = outlineCode; row.dimensions.machine = machine;
    row.tags = [{ category: "legacy_mvp", name: tag }];
    await seedSyntheticProject(database, { projectId: f.projectId, requestId: newUuidV7(), actor: f.actor, dataset: payload });
    const { document } = await exporter().export(f.projectId);
    expect(projectTransferDocumentSchema.safeParse(document).success).toBe(true);
    expect(JSON.stringify(document)).toContain("Legacy machine\\nSecond line");
    expect(JSON.stringify(document)).toContain("Synthetic legacy description\\nwith a second line");
    const packages = flatten(document.scope).filter(row => row.type === "WORK_PACKAGE");
    const exported = packages.find(item => item.title === title)!;
    expect(title.length).toBeGreaterThan(500); expect(machine.length).toBeGreaterThan(100); expect(tag.length).toBeGreaterThan(200);
    expect(exported.outlineCode).toBe(outlineCode);
    expect(exported.tags).toContainEqual({ category: "legacy_mvp", name: tag });
    expect(exported.dimensionValues).toContainEqual({ dimension: "machine", value: machine });
    expect(document.tags).toContainEqual({ category: "legacy_mvp", name: tag });
    expect(document.dimensions!.find(dimension => dimension.key === "machine")!.values).toContainEqual({ key: machine, label: machine });
    const override = packages.find(row => row.title === "Sanitized manual override")!;
    expect(override.estimate).toMatchObject({ model: "legacy_psp", calculatorVersion: "260722-v2", inputs: { selectedEffortOverride: { hours: "73.250000", reason: "Invented synthetic override", sourceFormula: null } } });
    expect(packages.some(row => row.estimate?.model === "direct_hours" && row.estimate.inputs.sourceKind === "DIRECT_FORMULA" && typeof row.estimate.inputs.sourceFormula === "string")).toBe(true);
  });
  it("preserves real v1 calculation inputs and results from a historical-publication fixture", async () => {
    const f = await setup("EXPORT-V1");
    // Simulate the former publication in this test process only. All definitions and
    // estimate writes still pass the existing services, calculator and write protocol.
    // Restore the current publication before exercising export (which never calculates).
    const current = { ...managedModels.legacy_psp };
    try {
      Object.assign(managedModels.legacy_psp, { version: "260722-v1", componentManifestJson: legacyManifest,
        implementationReference: "src/domain/calculators/versions/260722-v1/legacy-psp.ts" });
      const definitions = await createApprovedLegacyDefinitions(database, f.actor);
      const root = await reviseSyntheticRoot(f.projects, { ...f.command(), patch: { title: "Legacy root" } });
      const phase = await f.planning.createPhase({ ...f.command(), name: "Legacy phase", parentPhaseId: null, sortOrder: 0, startDate: null, finishDate: null, workingDurationMinutes: null });
      const [phaseRow] = await database.select().from(schema.phaseRevisions).where(eq(schema.phaseRevisions.phaseId, phase.entityId));
      const wp = await f.projects.createWorkPackage({ ...f.command(), title: "Historical estimate", parentScopeItemId: root.entityId, sortOrder: 0 });
      await f.planning.createCalculatedEstimate({ ...f.command(), scopeItemId: wp.entityId, modelVersionId: definitions.modelVersionIds.legacyPsp,
        inputsJson: { workPackageType: "", sizeOrDirectHours: "0.123456789", commercialMode: "EFFORT_DRIVEN", selectedEffortOverride: { hours: "3.12500000", reason: "Historic override", sourceFormula: "=A1/8" } },
        lookupSetVersionIds: Object.values(definitions.lookupVersionIds), allocations: [{ phaseId: phase.entityId, phaseRevisionId: phaseRow!.id, allocationTargetKey: "legacy_psp/selected_expected_effort", basisType: "HOURS", basisValue: "3.125", resolvedHours: "3.125", sortOrder: 0 }] });
    } finally { Object.assign(managedModels.legacy_psp, current); }
    const { document } = await exporter().export(f.projectId);
    expect(projectTransferDocumentSchema.safeParse(document).success).toBe(true);
    const estimate = (flatten(document.scope).find(row => row.title === "Historical estimate") as TransferWorkPackage).estimate!;
    expect(estimate).toMatchObject({ calculatorVersion: "260722-v1", inputs: { sizeOrDirectHours: "0.123456789", selectedEffortOverride: { hours: "3.12500000", sourceFormula: "=A1/8" } }, calculated: { expectedEffortHours: "3.125" } });
  });
  it("includes multi-value and empty dimensions, parent phases, qualitative and exact quantitative resources, and zero effort without rows", async () => {
    const f = await setup("EXPORT-DETAILS");
    const definitions = await createApprovedLegacyDefinitions(database, f.actor);
    const root = await reviseSyntheticRoot(f.projects, { ...f.command(), patch: { title: "Root" } });
    await f.projects.createDimension({ ...f.command(), key: "empty", name: "Empty", isMultiValue: false });
    const dimension = await f.projects.createDimension({ ...f.command(), key: "machines", name: "Machines", isMultiValue: true });
    const values = [];
    for (const [sortOrder, key] of ["A", "B"].entries()) values.push(await f.projects.createDimensionValue({ ...f.command(), dimensionId: dimension.entityId, key, label: `Machine ${key}`, sortOrder }));
    const parent = await f.planning.createPhase({ ...f.command(), name: "Engineering", parentPhaseId: null, sortOrder: 0, startDate: null, finishDate: null, workingDurationMinutes: "9600" });
    await f.planning.createPhase({ ...f.command(), name: "Design", parentPhaseId: parent.entityId, sortOrder: 0, startDate: null, finishDate: null, workingDurationMinutes: "120.5" });
    const [phase] = await database.select().from(schema.phaseRevisions).where(eq(schema.phaseRevisions.phaseId, parent.entityId));
    const resource = await f.planning.createResourceType({ ...f.command(), key: "PLC", name: "PLC", sortOrder: 0 });
    const wp = await f.projects.createWorkPackage({ ...f.command(), title: "Parent allocation", parentScopeItemId: root.entityId, sortOrder: 0, dimensionValueIds: values.map(value => value.entityId), resourceAssignments: [
      { resourceTypeId: resource.entityId, phaseId: parent.entityId, phaseRevisionId: phase!.id, assignmentUnits: "0.1250", sortOrder: 0 },
      { resourceTypeId: resource.entityId, phaseId: null, phaseRevisionId: null, assignmentUnits: null, sortOrder: 1 },
    ] });
    await f.planning.createCalculatedEstimate({ ...f.command(), scopeItemId: wp.entityId, modelVersionId: definitions.modelVersionIds.directHours,
      inputsJson: { directEffortHours: "12.5", commercialMode: "EFFORT_DRIVEN", sourceKind: "DIRECT", sourceFormula: null }, lookupSetVersionIds: [],
      allocations: [{ phaseId: parent.entityId, phaseRevisionId: phase!.id, allocationTargetKey: "direct_hours/direct_effort", basisType: "HOURS", basisValue: "12.5", resolvedHours: "12.5", sortOrder: 0 }] });
    const zero = await f.projects.createWorkPackage({ ...f.command(), title: "Zero effort", parentScopeItemId: root.entityId, sortOrder: 1 });
    await f.planning.createCalculatedEstimate({ ...f.command(), scopeItemId: zero.entityId, modelVersionId: definitions.modelVersionIds.directHours,
      inputsJson: { directEffortHours: "0", commercialMode: "EFFORT_DRIVEN", sourceKind: "DIRECT", sourceFormula: null }, lookupSetVersionIds: [], allocations: [] });
    const retired = await f.projects.createWorkPackage({ ...f.command(), title: "Retire me", parentScopeItemId: root.entityId, sortOrder: 2 });
    const retiredRevision = (await new HierarchyQueries(database).current(f.projectId)).items.find(row => row.scopeItemId === retired.entityId)!;
    await f.projects.retireScopeSubtree({ ...f.command(), rootScopeItemId: retired.entityId, baseRevisionIds: { [retired.entityId]: retiredRevision.revisionId }, retiredReason: "SCOPE_REMOVED" });
    await setProjectHidden(database, { projectId: f.projectId, actor: f.actor, requestId: newUuidV7(), expectedHidden: false, hidden: true });
    const { document } = await exporter().export(f.projectId);
    expect(projectTransferDocumentSchema.safeParse(document).success).toBe(true);
    expect(document.dimensions).toEqual([{ key: "empty", name: "Empty", isMultiValue: false, values: [] }, { key: "machines", name: "Machines", isMultiValue: true, values: [{ key: "A", label: "Machine A" }, { key: "B", label: "Machine B" }] }]);
    const packages = flatten(document.scope).filter(row => row.type === "WORK_PACKAGE"); expect(packages).toHaveLength(2);
    expect(packages[0]!.dimensionValues).toHaveLength(2);
    expect(packages[0]!.resources).toEqual([{ resourceType: "PLC", phase: `p-${parent.entityId}`, percent: "12.5" }, { resourceType: "PLC" }]);
    expect(packages[0]!.estimate!.phaseAllocation.rows).toEqual([{ phase: `p-${parent.entityId}`, value: "12.5" }]);
    expect(packages[1]!.estimate!.phaseAllocation.rows).toEqual([]);

  });
  it("keeps project, vocabulary and revisions in one read-only REPEATABLE READ snapshot across concurrent writes", async () => {
    const f = await setup("EXPORT-SNAPSHOT");
    let release!: () => void, pinned!: () => void;
    const resumed = new Promise<void>(resolve => { release = resolve; }), ready = new Promise<void>(resolve => { pinned = resolve; });
    const readerPool = new Pool({ connectionString: process.env.APP_TEST_DATABASE_URL });
    let intercepted = false;
    readerPool.on("connect", client => {
      const query = client.query.bind(client) as (...args: unknown[]) => Promise<unknown>;
      client.query = ((...args: unknown[]) => {
        const statement = typeof args[0] === "string" ? args[0] : (args[0] as { text?: string })?.text;
        const result = query(...args);
        if (!intercepted && statement?.startsWith('select "code", "name", "change_sequence" from "projects"')) {
          intercepted = true;
          return result.then(async rows => { pinned(); await resumed; return rows; });
        }
        return result;
      }) as typeof client.query;
    });
    try {
      const before = await exporter().export(f.projectId);
      const pending = new ProjectExportService(drizzle({ client: readerPool, schema }), { clock: () => timestamp, applicationRevision: "9f624c9" }).export(f.projectId);
      await ready;
      await f.projects.createTag({ ...f.command(), category: "FEATURE", name: "Concurrent tag" });
      await reviseSyntheticRoot(f.projects, { ...f.command(), patch: { title: "Concurrent scope" } });
      release();
      expect(await pending).toEqual(before);
      const after = await exporter().export(f.projectId);
      expect(after.document.tags).toEqual([{ category: "FEATURE", name: "Concurrent tag" }]);
      expect(after.document.scope!.title).toBe("Concurrent scope");
    } finally { release(); await readerPool.end(); }
  });
  it("omits unknown SOURCE_REVISION labels using the About mechanism", () => {
    for (const value of [undefined, "", "  ", "UNKNOWN", "UNRECORDED"]) expect(exportApplicationRevision({ SOURCE_REVISION: value })).toBeUndefined();
    expect(exportApplicationRevision({ SOURCE_REVISION: " 9f624c9 " })).toBe("9f624c9");
  });
});
