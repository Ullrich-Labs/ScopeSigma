import { reviseSyntheticRoot } from "@/application/synthetic-root";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool, type PoolClient } from "pg";
import { BaselineService } from "@/application/baseline-service";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ProjectService } from "@/application/project-service";
import * as schema from "@/db/schema";
import { newUuidV7 } from "@/shared/uuid";
import { requireDatabase } from "../../tests/helpers/database-test";
requireDatabase(["TEST_DATABASE_URL"]);

describe.sequential("Exact captured baseline root and parent closure", () => {
  let pool: Pool;
  beforeAll(() => { pool = new Pool({ connectionString: process.env.TEST_DATABASE_URL }); });
  afterAll(async () => { await pool.end(); });

  async function fixture() {
    const service = new ProjectService(drizzle({ client: pool, schema }));
    const actor = { ...(await service.ensureLocalUser({ externalKey: `closure-${newUuidV7()}`, name: "Synthetic closure test" })), assurance: "LOCAL_UNVERIFIED" as const };
    const project = await service.createProject({ requestId: newUuidV7(), actor, code: `CLOSURE-${newUuidV7()}`, name: "Synthetic captured hierarchy" });
    const command = () => ({ projectId: project.projectId, actor, requestId: newUuidV7(), changeSetId: project.bootstrapChangeSetId });
    const root = await reviseSyntheticRoot(service, { ...command(), patch: { title: "Root" } });
    const parent = await service.createGroup({ ...command(), parentScopeItemId: root.entityId, title: "Parent", sortOrder: 0 });
    const child = await service.createGroup({ ...command(), parentScopeItemId: parent.entityId, title: "Child", sortOrder: 0 });
    return { project, actor, rootId: root.entityId, parentId: parent.entityId, childId: child.entityId };
  }

  async function reviseScope(client: PoolClient, id: string, sequence: number, patch: Record<string, string | null | undefined>) {
    const revision = newUuidV7();
    await client.query(`insert into scope_item_revisions select (jsonb_populate_record(null::scope_item_revisions,
      to_jsonb(r)||$4::jsonb||jsonb_build_object('id',$2::text,'revision_number',r.revision_number+1,'project_sequence',$3::bigint))).*
      from scope_items item join scope_item_revisions r on r.project_id=item.project_id and r.id=item.current_revision_id
      where item.id=$1`, [id, revision, sequence, JSON.stringify(patch)]);
    await client.query(`update scope_items set current_revision_id=$2,lifecycle_state=coalesce(($3::jsonb->>'lifecycle_state')::lifecycle_state,lifecycle_state) where id=$1`, [id, revision, JSON.stringify(patch)]);
  }

  it("reports an active child's retired parent during baseline preflight", async () => {
    const f = await fixture(), client = await pool.connect();
    try {
      await client.query("begin");
      const locked = await client.query("select change_sequence from projects where id=$1 for update", [f.project.projectId]);
      const sequence = Number(locked.rows[0].change_sequence) + 1;
      // Let the service read a malformed hierarchy in this file’s disposable database.
      await client.query("alter table scope_items disable trigger scope_current_state_valid");
      await reviseScope(client, f.parentId, sequence, { lifecycle_state: "RETIRED", retired_reason: "SCOPE_REMOVED" });
      await client.query("update projects set change_sequence=$2 where id=$1", [f.project.projectId, sequence]);
      await client.query("set constraints all immediate");
      await client.query("alter table scope_items enable trigger scope_current_state_valid");
      await client.query("commit");
    } catch (error) {
      await client.query("rollback");
      throw error;
    } finally {
      client.release();
    }
    const baselines = new BaselineService(drizzle({ client: pool, schema }));
    expect(await baselines.preflight(f.project.projectId)).toMatchObject({
      valid: false,
      issues: [{ code: "HIERARCHY_NOT_CLOSED", subjectId: f.childId }],
    });
  });

  it.each(["missing-parent", "non-group-parent", "two-roots", "root-error-priority"] as const)("rejects %s with complete exact latest membership", async invalid => {
    const f = await fixture(), client = await pool.connect(), baselineId = newUuidV7();
    try {
      await client.query("begin");
      const locked = await client.query("select change_sequence from projects where id=$1 for update", [f.project.projectId]);
      const sequence = Number(locked.rows[0].change_sequence) + 1;
      const changes = invalid === "root-error-priority" ? [
        { id: f.rootId, patch: { parent_scope_item_id: f.childId } },
        { id: f.childId, patch: { node_type: "WORK_PACKAGE" } },
      ] : [{ id: invalid === "two-roots" ? f.childId : f.parentId,
        patch: invalid === "two-roots" ? { parent_scope_item_id: null } : invalid === "missing-parent"
          ? { lifecycle_state: "RETIRED", retired_reason: "SCOPE_REMOVED" } : { node_type: "WORK_PACKAGE" } }];
      for (const change of changes) {
        await reviseScope(client, change.id, sequence, change.patch);
      }
      await client.query("update projects set change_sequence=$2 where id=$1", [f.project.projectId, sequence]);
      await client.query("insert into baselines(id,project_id,name,snapshot_sequence,created_by,actor_assurance,phase_resolution_mode) values($1,$2,'Malformed closure candidate',$3,$4,'LOCAL_UNVERIFIED','CAPTURED_PHASE')",
        [baselineId, f.project.projectId, sequence, f.actor.userId]);
      await client.query(`insert into baseline_scope_item_revisions(project_id,baseline_id,scope_item_id,scope_item_revision_id)
        select project_id,$2,id,current_revision_id from scope_items where project_id=$1 and lifecycle_state='ACTIVE'`, [f.project.projectId, baselineId]);
      // No estimates or phases exist. Scope membership is still the exact whole-project
      // active state; this reaches closure, rather than failing an earlier omission check.
      await expect(client.query("select assert_complete_baseline_membership($1,$2,$3)", [f.project.projectId, baselineId, sequence]))
        .rejects.toMatchObject({ code: "23514", message: invalid === "two-roots" || invalid === "root-error-priority"
          ? "baseline requires exactly one active group root" : "baseline scope hierarchy is not closed through groups" });
    } finally { await client.query("rollback"); client.release(); }
    expect((await pool.query("select id from baselines where id=$1", [baselineId])).rowCount).toBe(0);
    expect((await pool.query("select baseline_id from baseline_membership_seals where baseline_id=$1", [baselineId])).rowCount).toBe(0);
  });
});
