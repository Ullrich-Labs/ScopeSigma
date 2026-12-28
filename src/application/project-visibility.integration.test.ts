import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { afterAll, describe, expect, it, vi } from "vitest";
import { ProjectService } from "@/application/project-service";
import { setProjectHidden } from "@/application/project-visibility-service";
import { ScopeWorkspaceQueries } from "@/application/scope-workspace-queries";
import { EditingQueries } from "@/application/editing-queries";
import { GET as visibilityHistory } from "@/app/api/projects/[projectId]/visibility/route";
import * as databaseClient from "@/db/client";
import * as schema from "@/db/schema";
import { newUuidV7 } from "@/shared/uuid";
import { requireDatabase } from "../../tests/helpers/database-test";
requireDatabase(["APP_TEST_DATABASE_URL"]);
describe("project visibility write protocol", () => {
  const pool = new Pool({ connectionString: process.env.APP_TEST_DATABASE_URL }), database = drizzle({ client: pool, schema });
  afterAll(() => pool.end());
  it("bumps once with its own SYSTEM Change Set, audit and replay receipt; stale/no-op and invalid actors write nothing", async () => {
    const service = new ProjectService(database), actor = { ...await service.ensureLocalUser({ externalKey: `visibility-${newUuidV7()}`, name: "Visibility author" }), assurance: "LOCAL_UNVERIFIED" as const };
    const project = await service.createProject({ requestId: newUuidV7(), actor, code: `VIS-${newUuidV7()}`, name: "Visibility test" });
    const { projectId } = project;
    const input = { projectId, actor, requestId: newUuidV7(), hidden: true, expectedHidden: false };
    expect(await setProjectHidden(database, input)).toMatchObject({ committedSequence: 2, replayed: false });
    expect(await setProjectHidden(database, input)).toMatchObject({ committedSequence: 2, replayed: true });
    expect((await new EditingQueries(database).snapshot(projectId)).changeSets.map(change => change.id)).toEqual([project.bootstrapChangeSetId]);
    const audit = (await pool.query("select a.summary_json,c.source_type,c.reason_code,c.internal_reason,c.created_sequence,a.created_by from audit_events a join change_sets c on c.id=a.change_set_id where a.project_id=$1 and a.event_type='PROJECT_VISIBILITY_CHANGED'", [projectId])).rows;
    expect(audit).toEqual([{ summary_json: { from: false, to: true }, source_type: "SYSTEM", reason_code: "OTHER", internal_reason: "Project hidden from the project list", created_sequence: "2", created_by: actor.userId }]);
    const before = (await pool.query("select to_jsonb(p) as project,(select count(*) from change_sets where project_id=p.id) as changes,(select count(*) from project_mutation_requests where project_id=p.id) as receipts from projects p where id=$1", [projectId])).rows;
    for (const override of [{ expectedHidden: false, hidden: false }, { expectedHidden: true, hidden: true }]) await expect(setProjectHidden(database, { ...input, ...override, requestId: newUuidV7() })).rejects.toMatchObject({ httpStatus: 409 });
    await expect(setProjectHidden(database, { ...input, actor: undefined as never })).rejects.toThrow();
    expect((await pool.query("select to_jsonb(p) as project,(select count(*) from change_sets where project_id=p.id) as changes,(select count(*) from project_mutation_requests where project_id=p.id) as receipts from projects p where id=$1", [projectId])).rows).toEqual(before);
    expect((await new ScopeWorkspaceQueries(database).projects()).find(p => p.id === projectId)).toMatchObject({ hidden: true });
    expect(await setProjectHidden(database, { ...input, requestId: newUuidV7(), hidden: false, expectedHidden: true })).toMatchObject({ committedSequence: 3 });
    expect((await new ScopeWorkspaceQueries(database).projects()).find(p => p.id === projectId)).toMatchObject({ hidden: false });
    const changes = (await pool.query("select id,closed_at=created_at as closed_at_creation from change_sets where project_id=$1 and created_sequence in (2,3)", [projectId])).rows;
    expect(changes).toHaveLength(2);
    expect(changes.every(change => change.closed_at_creation)).toBe(true);
    expect((await new EditingQueries(database).snapshot(projectId)).changeSets.map(change => change.id)).toEqual([project.bootstrapChangeSetId]);
    const connect = vi.spyOn(databaseClient, "getDatabase").mockReturnValue(database);
    try {
      const response = await visibilityHistory(new Request("http://localhost"), { params: Promise.resolve({ projectId }) });
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual([
        expect.objectContaining({ sequence: 3, hidden: false, name: "Visibility author" }),
        expect.objectContaining({ sequence: 2, hidden: true, name: "Visibility author" }),
      ]);
    } finally { connect.mockRestore(); }
  });
});
