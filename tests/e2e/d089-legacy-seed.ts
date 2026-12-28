import { readFile } from "node:fs/promises";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "../../src/db/schema";
import { d089Fixture } from "../../src/application/d089-fixture";
import { BaselineService } from "../../src/application/baseline-service";
import { newUuidV7 } from "../../src/shared/uuid";

/** Fresh disposable browser DB only: produce a real pre-upgrade stale-pin baseline. */
export async function seedLegacyPhaseWorkspace(connectionString: string) {
  if (!new URL(connectionString).pathname.endsWith("/scopesigma_m4a_e2e")) throw new Error("Legacy browser fixture requires the fresh E2E database.");
  const pool = new Pool({ connectionString });
  try {
    if (Number((await pool.query("select count(*) from baselines")).rows[0].count)) throw new Error("Legacy fixture must precede all baseline seeding.");
    const oldSql = await readFile("drizzle/0002_m2b_planning.sql", "utf8");
    const oldFunction = oldSql.slice(oldSql.indexOf('CREATE FUNCTION "validate_baseline_snapshot"'), oldSql.indexOf('CREATE FUNCTION "validate_baseline_scope_member"'))
      .replace('CREATE FUNCTION', 'CREATE OR REPLACE FUNCTION').replace('--> statement-breakpoint', '');
    await pool.query("alter table baselines drop column phase_resolution_mode");
    await pool.query(oldFunction);
    const db = drizzle({ client: pool, schema }), f = await d089Fixture(db);
    await f.planning.revisePhase({ ...f.command(), phaseId: f.phaseId, baseRevisionId: f.r1.id, patch: { workingDurationMinutes: "14400" } });
    const client = await pool.connect(), baseline = newUuidV7();
    try {
      await client.query("begin");
      const locked = await client.query("select change_sequence from projects where id=$1 for update", [f.projectId]);
      await client.query("insert into baselines(id,project_id,name,snapshot_sequence,created_by,actor_assurance) values($1,$2,'D089 legacy A',$3,$4,'LOCAL_UNVERIFIED')", [baseline,f.projectId,locked.rows[0].change_sequence,f.actor.userId]);
      await client.query("insert into baseline_scope_item_revisions select project_id,$2,id,current_revision_id from scope_items where project_id=$1", [f.projectId,baseline]);
      await client.query("insert into baseline_estimate_revisions select project_id,$2,id,current_revision_id from estimates where project_id=$1", [f.projectId,baseline]);
      await client.query("insert into baseline_phase_revisions select project_id,$2,id,current_revision_id from phases where project_id=$1", [f.projectId,baseline]);
      await client.query("commit");
    } finally { await client.query("rollback"); client.release(); }
    await pool.query(await readFile("drizzle/0012_d089_phase_resolution_mode.sql", "utf8"));
    await f.projects.createTag({ ...f.command(), category: "UNRELATED", name: "Capture current semantics" });
    await new BaselineService(db).createBaseline({ projectId: f.projectId, actor: f.actor, name: "D089 captured B" });
  } finally { await pool.end(); }
}
