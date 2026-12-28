import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import * as schema from "@/db/schema";
import type { ScopeSigmaDatabase } from "@/db/client";
import { ProjectPlanQueries } from "@/application/project-plan-queries";
import { ProjectService } from "@/application/project-service";
import { PlanningService } from "@/application/planning-service";
import { newUuidV7 } from "@/shared/uuid";
import { requireDatabase } from "../../tests/helpers/database-test";
requireDatabase(["APP_TEST_DATABASE_URL"]);

// Database integration coverage: run by the orchestrator in the quality container.
describe.sequential("project plan pinned phase revisions and isolation", () => {
  let pool: Pool; let database: ScopeSigmaDatabase; let projectId: string; let otherId: string;
  let parentId: string; let childId: string; let changeSetId: string;
  let actor: { userId: string; assurance: "LOCAL_UNVERIFIED" };
  beforeAll(async () => {
    pool = new Pool({ connectionString: process.env.APP_TEST_DATABASE_URL });
    database = drizzle({ client: pool, schema });
  });
  beforeEach(async () => {
    const service = new ProjectService(database); const planning = new PlanningService(database);
    actor = { ...(await service.ensureLocalUser({ externalKey: "plan-query-author", name: "Plan query test author" })), assurance: "LOCAL_UNVERIFIED" };
    projectId = (await service.createProject({ requestId: newUuidV7(), actor, code: `PLAN-QUERY-${newUuidV7()}`, name: "Synthetic phase plan" })).projectId;
    otherId = (await service.createProject({ requestId: newUuidV7(), actor, code: `PLAN-QUERY-OTHER-${newUuidV7()}`, name: "Other synthetic plan" })).projectId;
    changeSetId = (await service.createChangeSet({ projectId, requestId: newUuidV7(), actor, reasonCode: "OTHER",
      internalReason: "Synthetic plan query coverage", sourceType: "SYSTEM" })).entityId;
    const command = () => ({ projectId, requestId: newUuidV7(), actor, changeSetId });
    parentId = (await planning.createPhase({ ...command(), name: "Recorded parent", phaseCode: "P", parentPhaseId: null,
      sortOrder: 2, startDate: "2026-10-01", finishDate: "2026-10-05", workingDurationMinutes: "480", calendarName: "Recorded test calendar" })).entityId;
    childId = (await planning.createPhase({ ...command(), name: "Undated child", phaseCode: "P.1", parentPhaseId: parentId,
      sortOrder: 1, startDate: null, finishDate: null, workingDurationMinutes: null, calendarName: null })).entityId;
  });
  afterAll(async () => { await pool.end(); });

  it("returns the exact current revision, hierarchy fields and recorded values without advancing sequence", async () => {
    const query = new ProjectPlanQueries(database); const plan = await query.snapshot(projectId);
    expect(plan.phases).toHaveLength(2);
    expect(plan.phases.find(phase => phase.id === parentId)).toMatchObject({ revisionNumber: 1, parentPhaseId: null, code: "P",
      name: "Recorded parent", sortOrder: 2, startDate: "2026-10-01", finishDate: "2026-10-05", workingDurationMinutes: "480.000000", calendarName: "Recorded test calendar" });
    expect(plan.phases.find(phase => phase.id === childId)).toMatchObject({ parentPhaseId: parentId, startDate: null, finishDate: null });
    const pointers = await database.select().from(schema.phases).where(eq(schema.phases.projectId, projectId));
    for (const phase of plan.phases) expect(phase.revisionId).toBe(pointers.find(pointer => pointer.id === phase.id)!.currentRevisionId);
    expect((await query.snapshot(projectId)).sequence).toBe(plan.sequence);
  });

  it("pins phase revisions across a concurrent commit and supports historical sequences", async () => {
    const query = new ProjectPlanQueries(database); const before = await query.snapshot(projectId);
    const pinned = await new ProjectPlanQueries(database, async () => {
      await new PlanningService(database).revisePhase({ projectId, requestId: newUuidV7(), actor, changeSetId, phaseId: parentId,
        baseRevisionId: before.phases.find(phase => phase.id === parentId)!.revisionId,
        patch: { name: "Revised recorded parent", startDate: "2026-10-02", workingDurationMinutes: "960" } });
    }).snapshot(projectId);
    expect(pinned).toEqual(before);
    const latest = await query.snapshot(projectId);
    expect(latest.sequence).toBeGreaterThan(before.sequence);
    expect(latest.phases.find(phase => phase.id === parentId)).toMatchObject({ name: "Revised recorded parent", revisionNumber: 2, startDate: "2026-10-02", workingDurationMinutes: "960.000000" });
    expect((await query.snapshot(projectId, before.sequence)).phases).toEqual(before.phases);
    const [project] = await database.select().from(schema.projects).where(and(eq(schema.projects.id, projectId), eq(schema.projects.changeSequence, latest.sequence)));
    expect(project).toBeDefined();
  });

  it("isolates an empty second project and rejects missing projects and future sequences", async () => {
    const query = new ProjectPlanQueries(database);
    expect((await query.snapshot(otherId)).phases).toEqual([]);
    expect((await query.snapshot(projectId, 0)).phases).toEqual([]);
    await expect(query.snapshot(newUuidV7())).rejects.toMatchObject({ httpStatus: 404 });
    await expect(query.snapshot(projectId, Number.MAX_SAFE_INTEGER)).rejects.toMatchObject({ httpStatus: 422 });
  });
});
