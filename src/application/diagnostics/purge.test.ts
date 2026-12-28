import { Pool } from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { afterAll, expect, it } from "vitest";
import * as schema from "@/db/schema";
import { ProjectService } from "@/application/project-service";
import { callDatabasePurge, readAdminDirectory } from "@/application/admin-purge-service";
import { purgeRoleConnection } from "../../../scripts/ops/application-role";
import { newUuidV7 } from "@/shared/uuid";
import { describeWithDatabase } from "../../../tests/helpers/database-test";
const db = describeWithDatabase({ requires: ["TEST_DATABASE_URL", "APP_TEST_DATABASE_URL"], sequential: false });
db("diagnostic project purge retention", () => {
  const owner = new Pool({ connectionString: process.env.TEST_DATABASE_URL });
  const app = new Pool({ connectionString: process.env.APP_TEST_DATABASE_URL });
  const purge = new Pool({ connectionString: process.env.TEST_DATABASE_URL ? purgeRoleConnection(process.env.TEST_DATABASE_URL) : undefined });
  afterAll(async () => { await owner.end(); await app.end(); await purge.end(); });
  it("purges a project while retaining diagnostic rows naming it byte-identically", async () => {
    const service = new ProjectService(drizzle({ client: app, schema }));
    const actor = { ...await service.ensureLocalUser({ externalKey: newUuidV7(), name: "Diagnostic purge actor" }), assurance: "LOCAL_UNVERIFIED" as const };
    const { projectId } = await service.createProject({ requestId: newUuidV7(), actor, code: `DIAG-${newUuidV7()}`, name: "Diagnostic purge fixture", hidden: true });
    const event = newUuidV7();
    await app.query(`insert into diagnostic_events(id,time,level,source,action,subject_project_id,message,server_instance)
      values($1,now(),'info','server','http.request',$2,'API request completed.',$1)`, [event, projectId]);
    const before = (await owner.query("select * from diagnostic_events where id=$1", [event])).rows;
    const target = (await readAdminDirectory(app)).projects.find(p => p.id === projectId)!;
    expect(await callDatabasePurge(purge, [newUuidV7(), projectId, target.code, target.changeSequence, target.rowCounts,
      `scopesigma-2026-11-14T00-00-00-000Z-${newUuidV7()}.dump`, 100, "a".repeat(64), actor.userId, "SYNTHETIC"])).toEqual(target.rowCounts);
    expect((await owner.query("select id from projects where id=$1", [projectId])).rows).toEqual([]);
    expect((await owner.query("select * from diagnostic_events where id=$1", [event])).rows).toEqual(before);
  });
});
