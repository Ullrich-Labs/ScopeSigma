import { ScopeWorkspaceQueries } from "@/application/scope-workspace-queries";
import { addStoredImportProvenance, STORED_IMPORT_SOURCE_REFERENCE } from "../../tests/fixtures/stored-import";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";

import { BaselineService } from "@/application/baseline-service";
import { createApprovedLegacyDefinitions } from "@/application/legacy-definitions";
import { seedSyntheticProject } from "@/application/synthetic-project";
import { ProjectService } from "@/application/project-service";
import type { ScopeSigmaDatabase } from "@/db/client";
import * as schema from "@/db/schema";
import { createSyntheticDataset } from "@/domain/fixtures/synthetic-project";
import { newUuidV7 } from "@/shared/uuid";
import { describeWithDatabase } from "../../tests/helpers/database-test";

const databaseDescribe = describeWithDatabase();

databaseDescribe("Committed revision collections and whole-project baseline seals", () => {
  let pool: Pool;
  let database: ScopeSigmaDatabase;
  beforeAll(() => {
    pool = new Pool({ connectionString: process.env.TEST_DATABASE_URL });
    database = drizzle({ client: pool, schema });
  });
  beforeEach(async () => {
    await pool.query("truncate users, calculation_model_families, lookup_sets restart identity cascade");
  });
  afterAll(async () => { await pool.end(); });

  async function fixture() {
    const projectService = new ProjectService(database);
    const { userId } = await projectService.ensureLocalUser({ externalKey: "integrity-test", name: "Synthetic actor" });
    const actor = { userId, assurance: "LOCAL_UNVERIFIED" as const };
    const definitions = await createApprovedLegacyDefinitions(database, actor);
    const project = await projectService.createProject({ requestId: newUuidV7(), code: "INTEGRITY", name: "Synthetic integrity project", actor });
    await seedSyntheticProject(database, {
      projectId: project.projectId, requestId: newUuidV7(), actor,
      dataset: createSyntheticDataset(),
    });
    const imported = await addStoredImportProvenance(database, project.projectId, actor);
    const baselines = new BaselineService(database);
    const baseline = await baselines.createBaseline({ projectId: project.projectId, actor, name: "A" });
    const state = await baselines.reconstruct(baseline.baselineId);
    const changeSet = await projectService.createChangeSet({
      projectId: project.projectId, requestId: newUuidV7(), actor, reasonCode: "OTHER",
      internalReason: "Synthetic corrective regression", sourceType: "SYSTEM",
    });
    return { projectService, actor, definitions, project, baselines, baseline, state, changeSet, imported };
  }

  it("opens stored workbook provenance through application reads after importer retirement", async () => {
    const f=await fixture();
    const appPool=new Pool({connectionString:process.env.APP_TEST_DATABASE_URL});
    try {
      const queries=new ScopeWorkspaceQueries(drizzle({client:appPool,schema}));
      const workspace=await queries.snapshot(f.project.projectId);
      expect(workspace.items).toHaveLength(16);
      expect(workspace.items.filter(row=>row.estimate)).toHaveLength(12);
      const carried=workspace.items.find(row=>row.revisionId===f.imported.revisionId)!;
      expect(carried.lastChange).toMatchObject({sourceType:"LEGACY_IMPORT",sourceReference:STORED_IMPORT_SOURCE_REFERENCE,actorName:"Synthetic actor"});
      expect((await queries.detail(f.project.projectId,carried.id,workspace.sequence)).item.lastChange.sourceReference).toBe(STORED_IMPORT_SOURCE_REFERENCE);
      expect((await appPool.query("select source_filename,adapter_version from legacy_imports where id=$1",[f.imported.importId])).rows).toEqual([{source_filename:"synthetic-historical.xlsx",adapter_version:"psp-xlsm/260722-v3"}]);
      expect((await appPool.query("select count(*)::int as n from legacy_import_rows where import_id=$1",[f.imported.importId])).rows).toEqual([{n:1}]);
    } finally {await appPool.end();}
  });

  it("rejects later inserts into every revision-owned collection and keeps baseline reconstruction unchanged", async () => {
    const f = await fixture();
    const tag = await f.projectService.createTag({
      projectId: f.project.projectId, requestId: newUuidV7(), actor: f.actor,
      changeSetId: f.changeSet.entityId, category: "test", name: "Later tag",
    });
    const scope = f.state.scopes.find(row => row.nodeType === "WORK_PACKAGE")!;
    const direct = f.state.estimates.find(row => row.components.some(c => c.componentKey === "direct_hours/direct_effort"))!;
    const phase = f.state.phases[0]!;
    const attempted = [
      ["insert into scope_item_revision_tags(project_id,scope_item_revision_id,tag_id) values($1,$2,$3)", [f.project.projectId, scope.revisionId, tag.entityId]],
      ["insert into scope_item_revision_dimension_values(project_id,scope_item_revision_id,dimension_id,value_id) values($1,$2,$3,$4)", [f.project.projectId, scope.revisionId, newUuidV7(), newUuidV7()]],
      ["insert into scope_item_revision_resource_assignments(id,project_id,scope_item_revision_id,resource_type_id,sort_order) values($1,$2,$3,$4,0)", [newUuidV7(), f.project.projectId, scope.revisionId, newUuidV7()]],
      ["insert into estimate_revision_lookup_versions(project_id,estimate_revision_id,lookup_set_version_id) values($1,$2,$3)", [f.project.projectId, direct.revisionId, f.definitions.lookupVersionIds.baseHours]],
      ["insert into estimate_components(id,project_id,estimate_revision_id,component_key,label,metric_category,hours,source_kind,is_overridden,sort_order) values($1,$2,$3,'direct_hours/late','Late','EXPECTED',0,'CALCULATED',false,9)", [newUuidV7(), f.project.projectId, direct.revisionId]],
      ["insert into phase_allocations(id,project_id,estimate_revision_id,allocation_target_key,phase_id,phase_revision_id,basis_type,basis_value,resolved_hours,sort_order) values($1,$2,$3,'direct_hours/direct_effort',$4,$5,'HOURS',0,0,9)", [newUuidV7(), f.project.projectId, direct.revisionId, phase.phaseId, phase.revisionId]],
      ["insert into legacy_source_mappings(id,project_id,source_version,source_sheet,source_table,source_row_key,mapping_version,scope_item_id,created_import_id) values($1,$2,'260722','PSP IS-SW','WPs','LATE','work-package-map/260722-v2',$3,$4)", [newUuidV7(), f.project.projectId, scope.scopeItemId, f.imported.importId]],
      ["insert into legacy_import_rows(id,project_id,import_id,source_row_key,source_row_number,mapping_id,scope_item_id,scope_item_revision_id) values($1,$2,$3,'LATE',999,$4,$5,$6)", [newUuidV7(), f.project.projectId, f.imported.importId, newUuidV7(), scope.scopeItemId, scope.revisionId]],
    ] as const;
    for (const [query, values] of attempted) {
      await expect(pool.query(query, [...values])).rejects.toMatchObject({ code: "55000" });
    }
    expect(await f.baselines.reconstruct(f.baseline.baselineId)).toEqual(f.state);
  });

  it("rejects retired or superseded membership and all membership writes after sealing", async () => {
    const f = await fixture();
    const group = f.state.scopes.find(row => row.nodeType === "GROUP" && row.parentScopeItemId !== null && !f.state.scopes.some(child => child.parentScopeItemId === row.scopeItemId))!;
    await f.projectService.retireScopeSubtree({
      projectId: f.project.projectId, requestId: newUuidV7(), actor: f.actor,
      changeSetId: f.changeSet.entityId, rootScopeItemId: group.scopeItemId,
      baseRevisionIds: { [group.scopeItemId]: group.revisionId }, retiredReason: "SCOPE_REMOVED",
    });
    const b = await f.baselines.createBaseline({ projectId: f.project.projectId, actor: f.actor, name: "B" });
    const estimate = f.state.estimates[0]!;
    await expect(pool.query(
      "insert into baseline_estimate_revisions(project_id,baseline_id,estimate_id,estimate_revision_id) values($1,$2,$3,$4)",
      [f.project.projectId, b.baselineId, estimate.estimateId, estimate.revisionId],
    )).rejects.toMatchObject({ code: "55000" });
    await expect(pool.query(
      "insert into baseline_scope_item_revisions(project_id,baseline_id,scope_item_id,scope_item_revision_id) values($1,$2,$3,$4)",
      [f.project.projectId, b.baselineId, group.scopeItemId, group.revisionId],
    )).rejects.toMatchObject({ code: "23514" });
    const phase = f.state.phases[0]!;
    await expect(pool.query(
      "insert into baseline_phase_revisions(project_id,baseline_id,phase_id,phase_revision_id) values($1,$2,$3,$4)",
      [f.project.projectId, b.baselineId, phase.phaseId, phase.revisionId],
    )).rejects.toMatchObject({ code: "55000" });
    const seal = await pool.query("select baseline_id from baseline_membership_seals where baseline_id=$1", [b.baselineId]);
    expect(seal.rowCount).toBe(1);
  });

  it("rejects incomplete baseline creation at commit and rolls it back", async () => {
    const f = await fixture();
    const baselineId = newUuidV7();
    const client = await pool.connect();
    try {
      await client.query("begin");
      const sequence = await client.query("select change_sequence from projects where id=$1 for update", [f.project.projectId]);
      await client.query(
        "insert into baselines(id,project_id,name,snapshot_sequence,created_by,actor_assurance,phase_resolution_mode) values($1,$2,'Incomplete',$3,$4,'LOCAL_UNVERIFIED','CAPTURED_PHASE')",
        [baselineId, f.project.projectId, sequence.rows[0].change_sequence, f.actor.userId],
      );
      // Keep everything except the first estimate's owner. A totally empty
      // baseline can also be rejected by a later check for missing estimates.
      await client.query(`insert into baseline_scope_item_revisions(project_id,baseline_id,scope_item_id,scope_item_revision_id)
        select project_id,$1,scope_item_id,scope_item_revision_id from baseline_scope_item_revisions
        where baseline_id=$2 and scope_item_id<>$3`, [baselineId, f.baseline.baselineId, f.state.estimates[0]!.scopeItemId]);
      await client.query(`insert into baseline_estimate_revisions(project_id,baseline_id,estimate_id,estimate_revision_id)
        select project_id,$1,estimate_id,estimate_revision_id from baseline_estimate_revisions where baseline_id=$2`, [baselineId, f.baseline.baselineId]);
      await client.query(`insert into baseline_phase_revisions(project_id,baseline_id,phase_id,phase_revision_id)
        select project_id,$1,phase_id,phase_revision_id from baseline_phase_revisions where baseline_id=$2`, [baselineId, f.baseline.baselineId]);
      await expect(client.query("commit")).rejects.toMatchObject({
        code: "23514", message: "baseline scope membership must exactly equal whole-project state at its snapshot",
      });
    } finally {
      await client.query("rollback");
      client.release();
    }
    expect((await pool.query("select id from baselines where id=$1", [baselineId])).rowCount).toBe(0);
  });
});
