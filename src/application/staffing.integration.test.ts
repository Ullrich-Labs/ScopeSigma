import { and, count, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as schema from "@/db/schema";
import type { ScopeSigmaDatabase } from "@/db/client";
import { ConflictError } from "@/application/errors";
import { PlanningService } from "@/application/planning-service";
import { ProjectService } from "@/application/project-service";
import { readStaffing } from "@/application/staffing-service";
import { productiveHoursPerDay } from "@/application/staffing-setting-service";
import { seedJiraExportWorkspace } from "@/application/synthetic-jira-workspace";
import { NO_DEPARTMENT_LABEL, NOT_ALLOCATED_COLUMN_ID } from "@/domain/staffing/staffing-matrix";
import { newUuidV7 } from "@/shared/uuid";
import { requireDatabase } from "../../tests/helpers/database-test";
requireDatabase(["TEST_DATABASE_URL", "APP_TEST_DATABASE_URL"]);

describe.sequential("calculated Staffing and its productive-hours setting (D-209, #929)", () => {
  let pool: Pool, database: ScopeSigmaDatabase;
  beforeAll(async () => {
    pool = new Pool({ connectionString: process.env.APP_TEST_DATABASE_URL });
    database = drizzle({ client: pool, schema });
  });
  afterAll(async () => { await pool.end(); });

  const state = async (projectId: string) => ({
    sequence: (await database.select({ value: schema.projects.changeSequence }).from(schema.projects).where(eq(schema.projects.id, projectId)))[0]!.value,
    audit: (await database.select({ value: count() }).from(schema.auditEvents).where(eq(schema.auditEvents.projectId, projectId)))[0]!.value,
  });

  it("calculates the matrix from the current working state and writes nothing", async () => {
    const seed = await seedJiraExportWorkspace(database, `STAFF-${newUuidV7().slice(-6)}`);
    const before = await state(seed.projectId);
    const { matrix, settingRevisionId, sequence } = await readStaffing(database, seed.projectId);
    expect(await state(seed.projectId)).toEqual(before);
    expect(sequence).toBe(before.sequence);
    expect(settingRevisionId).toBeNull();
    expect(matrix.productiveHoursPerDay).toBe("7.1");
    expect(matrix.columns.map(column => column.name)).toEqual(["Design", "Build", "Site commissioning", "Not allocated to a phase"]);
    // Rows follow the project's Department/Expertise list order (D-208 / ADR-109), unused active entries included.
    expect(matrix.rows.map(row => row.name)).toEqual(["Project Management", "Engineering", "Software", "Testing", "Service", "Mechanical",
      "Controls & Software", NO_DEPARTMENT_LABEL]);
    const mechanical = matrix.rows.find(row => row.name === "Mechanical")!;
    expect(mechanical.cells.map(cell => cell.hours)).toEqual(["18.25", "25.5", "0", "0"]);
    expect(mechanical.totalHours).toBe("43.75");
    // The seeded phases have no dates: FTE is not calculable and says why.
    expect(mechanical.cells[0]).toMatchObject({ fte: null, fteUnavailableReason: "The phase has no start or end date." });
    const none = matrix.rows.find(row => row.departmentId === null)!;
    expect(none.cells[0]!.workPackages.map(wp => wp.title).sort()).toEqual(["Project management", expect.stringMatching(/^Spares list/)]);
    expect(none.cells.find(cell => cell.columnId === NOT_ALLOCATED_COLUMN_ID)!.workPackages.map(wp => [wp.title, wp.hours])).toEqual([["Zero effort", "0"]]);
    // "No estimate yet" and the retired work package never appear.
    const titles = matrix.rows.flatMap(row => row.cells.flatMap(cell => cell.workPackages.map(wp => wp.title)));
    expect(titles).not.toContain("No estimate yet");
    expect(titles).not.toContain("Retired feeder");
    expect(matrix.grandTotalHours).toBe("62.75");
  });

  it("revisions the setting under the write protocol and uses it for FTE", async () => {
    const seed = await seedJiraExportWorkspace(database, `STAFF-${newUuidV7().slice(-6)}`);
    const projects = new ProjectService(database), planning = new PlanningService(database);
    const actor = { ...await projects.ensureLocalUser({ externalKey: `staffing-${newUuidV7()}`, name: "Staffing setting author" }), assurance: "LOCAL_UNVERIFIED" as const };
    const change = await projects.createChangeSet({ projectId: seed.projectId, requestId: newUuidV7(), actor, reasonCode: "OTHER", internalReason: "Staffing setting", sourceType: "MANUAL" });
    const command = () => ({ projectId: seed.projectId, actor, changeSetId: change.entityId, requestId: newUuidV7() });
    const [designPhase] = await database.select({ id: schema.phases.id, revisionId: schema.phases.currentRevisionId }).from(schema.phases)
      .innerJoin(schema.phaseRevisions, eq(schema.phaseRevisions.id, schema.phases.currentRevisionId))
      .where(and(eq(schema.phases.projectId, seed.projectId), eq(schema.phaseRevisions.name, "Design")));
    // 2026-01-05 (Monday) to 2026-01-16: 10 working days.
    await planning.revisePhase({ ...command(), phaseId: designPhase!.id, baseRevisionId: designPhase!.revisionId, patch: { startDate: "2026-01-05", finishDate: "2026-01-16" } });

    const first = await projects.setProductiveHours({ ...command(), baseRevisionId: null, productiveHoursPerDay: "7.3" });
    expect(first).toMatchObject({ entityType: "PROJECT", entityId: seed.projectId });
    const { sequence } = await state(seed.projectId);
    const [revision] = await database.select().from(schema.projectStaffingSettingRevisions).where(eq(schema.projectStaffingSettingRevisions.projectId, seed.projectId));
    expect(revision).toMatchObject({ productiveHoursPerDay: "7.30", changeSetId: change.entityId, projectSequence: sequence });
    const [event] = await database.select().from(schema.auditEvents).where(and(eq(schema.auditEvents.projectId, seed.projectId),
      eq(schema.auditEvents.eventType, "PROJECT_STAFFING_SETTING_CHANGED")));
    expect(event).toMatchObject({ subjectRevisionId: revision!.id, projectSequence: sequence, summaryJson: { from: "7.1", to: "7.3" } });

    const { matrix, settingRevisionId } = await readStaffing(database, seed.projectId);
    expect(settingRevisionId).toBe(revision!.id);
    expect(matrix.productiveHoursPerDay).toBe("7.3");
    const mechanical = matrix.rows.find(row => row.name === "Mechanical")!;
    expect(mechanical.cells[0]).toMatchObject({ hours: "18.25", fteUnavailableReason: null });
    expect(mechanical.cells[0]!.fte).toMatch(/^0\.25$/); // 18.25 / (10 × 7.3)
    expect(mechanical.peakFte).toEqual({ fte: "0.25", phaseId: designPhase!.id });

    const before = await state(seed.projectId);
    await expect(new ProjectService(database).setProductiveHours({ ...command(), baseRevisionId: null, productiveHoursPerDay: "8" })).rejects.toBeInstanceOf(ConflictError);
    await expect(new ProjectService(database).setProductiveHours({ ...command(), baseRevisionId: revision!.id, productiveHoursPerDay: "7.30" })).rejects.toBeInstanceOf(ConflictError);
    expect(await state(seed.projectId)).toEqual(before);
    await expect(database.update(schema.projectStaffingSettingRevisions).set({ productiveHoursPerDay: "8.00" })
      .where(eq(schema.projectStaffingSettingRevisions.id, revision!.id))).rejects.toThrow();
  });

  it("accepts only more than 0 and at most 24 hours with at most two decimals", () => {
    for (const value of ["7.1", "8", "0.5", "24", "7.25"]) expect(productiveHoursPerDay.safeParse(value).success).toBe(true);
    for (const value of ["0", "24.01", "7.125", "-1", "", "abc", "100"]) expect(productiveHoursPerDay.safeParse(value).success).toBe(false);
  });
});
