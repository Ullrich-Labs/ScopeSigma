import { readFileSync } from "node:fs";
import { count, desc, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as schema from "@/db/schema";
import type { ScopeSigmaDatabase } from "@/db/client";
import { MS_PROJECT_REMOVED_STATUS, MsProjectExportService } from "@/application/msproject-export-service";
import { renderMsProjectXlsx } from "@/application/msproject-xlsx";
import { seedJiraExportWorkspace } from "@/application/synthetic-jira-workspace";
import { ValidationError } from "@/application/errors";
import { createApprovedLegacyDefinitions } from "@/application/legacy-definitions";
import { PlanningService } from "@/application/planning-service";
import { ProjectService } from "@/application/project-service";
import { reviseSyntheticRoot } from "@/application/synthetic-root";
import { newUuidV7 } from "@/shared/uuid";
import { readXlsxParts } from "@/application/xlsx-parts-fixture";
import { requireDatabase } from "../../tests/helpers/database-test";
requireDatabase(["TEST_DATABASE_URL", "APP_TEST_DATABASE_URL"]);

const exportedAt = new Date("2026-12-05T21:10:00.000Z");

describe.sequential("MS Project export from the current working state (D-215 / ADR-113)", () => {
  let pool: Pool, database: ScopeSigmaDatabase;
  beforeAll(async () => {
    pool = new Pool({ connectionString: process.env.APP_TEST_DATABASE_URL });
    database = drizzle({ client: pool, schema });
  });
  afterAll(async () => { await pool.end(); });

  it("exports the whole project in tree order with retired items, writes nothing and renders the workbook", async () => {
    const seed = await seedJiraExportWorkspace(database, `MSP-${newUuidV7().slice(-6)}`);
    const state = async () => ({
      sequence: (await database.select({ value: schema.projects.changeSequence }).from(schema.projects).where(eq(schema.projects.id, seed.projectId)))[0]!.value,
      audit: (await database.select({ value: count() }).from(schema.auditEvents).where(eq(schema.auditEvents.projectId, seed.projectId)))[0]!.value,
      changeSets: (await database.select({ value: count() }).from(schema.changeSets).where(eq(schema.changeSets.projectId, seed.projectId)))[0]!.value,
    });
    const before = await state();
    const { summary, rows } = await new MsProjectExportService(database, () => exportedAt).export(seed.projectId, []);
    expect(await state()).toEqual(before);

    expect(rows.map(row => [row.name.slice(0, 24), row.outlineLevel, row.status === MS_PROJECT_REMOVED_STATUS ? "removed" : "active"])).toEqual([
      ["Packaging", 1, "active"], ['Carton feeder, "type A" ', 2, "active"], ["Sealing", 2, "active"], ["Glue unit", 3, "active"], ["Glue unit", 4, "active"],
      ["+Label printer =integrat", 2, "active"], ["No estimate yet", 2, "active"], ["Zero effort", 2, "active"], ["Retired feeder", 2, "removed"],
      ["Palletising", 1, "active"], ["Pallet wrapper", 2, "active"], ["Spare parts", 1, "active"], ["Spares list xxxxxxxxxxxx", 2, "active"], ["Project management", 1, "active"],
    ]);
    const glue = rows.find(row => row.kind === "WORK_PACKAGE" && row.name === "Glue unit")!;
    expect(glue).toMatchObject({ department: "Mechanical", phase: "Design, Build", workHours: "24", start: null, finish: null });
    expect(rows.every(row => seed.ids.has(row.id))).toBe(true);
    expect(summary.totals).toEqual({ groups: 5, workPackages: 9, removed: 1, workHours: "62.75" });
    expect(summary.file).toMatch(/^ScopeSigma-msproject-MSP-[A-Za-z0-9-]+-20261205T211000Z\.xlsx$/);
    expect(summary.ungroupedWorkPackages).toBe(1);

    const sheet = readXlsxParts(renderMsProjectXlsx(rows)).get("xl/worksheets/sheet1.xml")!;
    expect(sheet).toContain(MS_PROJECT_REMOVED_STATUS);
    expect(sheet).toContain(glue.id);
  });

  it("exports ticked groups with their ancestors and refuses groups of other projects or the root", async () => {
    const seed = await seedJiraExportWorkspace(database, `MSP-${newUuidV7().slice(-6)}`);
    const other = await seedJiraExportWorkspace(database, `MSP-${newUuidV7().slice(-6)}`);
    const service = new MsProjectExportService(database, () => exportedAt);
    const { rows } = await service.export(seed.projectId, [seed.sealing]);
    expect(rows.map(row => [row.name, row.outlineLevel])).toEqual([["Packaging", 1], ["Sealing", 2], ["Glue unit", 3], ["Glue unit", 4]]);
    await expect(service.export(seed.projectId, [other.sealing])).rejects.toBeInstanceOf(ValidationError);
    await expect(service.export(seed.projectId, [seed.root])).rejects.toBeInstanceOf(ValidationError);
  });

  it("keeps a retired work package's phases, retired phases included, and never resurrects an estimate retired before it", async () => {
    const projects = new ProjectService(database), planning = new PlanningService(database);
    const actor = { ...await projects.ensureLocalUser({ externalKey: `msp-${newUuidV7()}`, name: "MS Project export fixture" }), assurance: "LOCAL_UNVERIFIED" as const };
    const definitions = await createApprovedLegacyDefinitions(database, actor);
    const { projectId } = await projects.createProject({ code: `MSP-${newUuidV7().slice(-6)}`, name: "MS Project retirement", requestId: newUuidV7(), actor });
    const change = await projects.createChangeSet({ projectId, requestId: newUuidV7(), actor, reasonCode: "OTHER", internalReason: "MS Project export fixture", sourceType: "SYSTEM" });
    const command = () => ({ projectId, actor, changeSetId: change.entityId, requestId: newUuidV7() });
    const phaseRevision = async (phaseId: string) => (await database.select().from(schema.phaseRevisions).where(eq(schema.phaseRevisions.phaseId, phaseId))
      .orderBy(desc(schema.phaseRevisions.projectSequence)))[0]!;
    const scopeRevision = async (id: string) => (await database.select().from(schema.scopeItemRevisions).where(eq(schema.scopeItemRevisions.scopeItemId, id))
      .orderBy(desc(schema.scopeItemRevisions.projectSequence)))[0]!.id;
    const dated = (await planning.createPhase({ ...command(), name: "Commissioning", parentPhaseId: null, sortOrder: 0, startDate: "2027-03-01", finishDate: "2027-04-30", workingDurationMinutes: null })).entityId;
    const datedRevision = (await phaseRevision(dated)).id;
    const root = (await reviseSyntheticRoot(projects, { ...command(), patch: { title: "Retirement root" } })).entityId;
    const group = (await projects.createGroup({ ...command(), title: "Site", parentScopeItemId: root, sortOrder: 0 })).entityId;
    const workPackage = async (title: string, sortOrder: number) => {
      const id = (await projects.createWorkPackage({ ...command(), title, parentScopeItemId: group, sortOrder })).entityId;
      const estimateId = (await planning.createCalculatedEstimate({ ...command(), scopeItemId: id, modelVersionId: definitions.modelVersionIds.directHours,
        inputsJson: { directEffortHours: "8", commercialMode: "FIXED", commercialBufferRate: "0.2", sourceKind: "DIRECT", sourceFormula: null }, lookupSetVersionIds: [],
        allocations: [{ phaseId: dated, phaseRevisionId: datedRevision, allocationTargetKey: "direct_hours/direct_effort", basisType: "HOURS" as const, basisValue: "8", resolvedHours: "8", sortOrder: 0 }] })).entityId;
      return { id, estimateId };
    };
    const estimateRevision = async (estimateId: string) => (await database.select().from(schema.estimateRevisions)
      .where(eq(schema.estimateRevisions.estimateId, estimateId)).orderBy(desc(schema.estimateRevisions.projectSequence)))[0]!;
    const retire = async (id: string, activeEstimateId?: string) => projects.retireScopeSubtree({ ...command(), rootScopeItemId: id, baseRevisionIds: { [id]: await scopeRevision(id) },
      baseEstimateRevisionIds: activeEstimateId ? { [activeEstimateId]: (await estimateRevision(activeEstimateId)).id } : {}, retiredReason: "SCOPE_REMOVED" });
    const withEstimate = await workPackage("Retired with estimate", 0);
    const earlier = await workPackage("Estimate retired earlier", 1);
    // Estimate retired while the package was still active, the package retired later.
    await planning.retireEstimate({ ...command(), estimateId: earlier.estimateId, baseRevisionId: (await estimateRevision(earlier.estimateId)).id, retiredReason: "SCOPE_REMOVED" });
    await retire(earlier.id);
    // Retired together with its estimate; its phase is retired afterwards (no active estimate references it any more).
    await retire(withEstimate.id, withEstimate.estimateId);
    await planning.retirePhase({ ...command(), phaseId: dated, baseRevisionId: (await phaseRevision(dated)).id, childBaseRevisionIds: {} });

    const { rows } = await new MsProjectExportService(database, () => exportedAt).export(projectId, []);
    expect(rows.find(row => row.name === "Retired with estimate")).toMatchObject({ status: MS_PROJECT_REMOVED_STATUS, workHours: "8", phase: "Commissioning", start: "2027-03-01", finish: "2027-04-30" });
    expect(rows.find(row => row.name === "Estimate retired earlier")).toMatchObject({ status: MS_PROJECT_REMOVED_STATUS, workHours: null, phase: null, start: null, finish: null });
  });

  it("chooses every exported estimate through msProjectEstimateFor (no second selection rule)", () => {
    const source = readFileSync("src/application/msproject-export-service.ts", "utf8");
    expect(source).toContain("msProjectEstimateFor(");
    expect(source).not.toMatch(/\.lifecycleState\s*[!=]==/);
  });
});
