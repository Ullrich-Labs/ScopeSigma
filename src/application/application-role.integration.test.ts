import { verifyApplicationRecoveryRole } from "../../scripts/ops/database-recovery";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { BaselineService } from "@/application/baseline-service";
import { seedSyntheticProject } from "@/application/synthetic-project";
import { ProjectService } from "@/application/project-service";
import * as schema from "@/db/schema";
import { createSyntheticDataset } from "@/domain/fixtures/synthetic-project";
import { newUuidV7 } from "@/shared/uuid";
import { verifyCurrentSchema } from "../../scripts/ops/database-support";
import { requireDatabase } from "../../tests/helpers/database-test";
requireDatabase(["TEST_DATABASE_URL", "APP_TEST_DATABASE_URL"]);

describe.sequential("Non-owner application role", () => {
  let admin: Pool;
  let application: Pool;
  beforeAll(() => {
    admin = new Pool({ connectionString: process.env.TEST_DATABASE_URL });
    application = new Pool({ connectionString: process.env.APP_TEST_DATABASE_URL });
  });
  beforeEach(async () => { await admin.query("truncate users, calculation_model_families, lookup_sets restart identity cascade"); });
  afterAll(async () => { await application.end(); await admin.end(); });

  it("grants only vocabulary mirrors and append-only definition revisions", async () => {
    await expect(verifyApplicationRecoveryRole(process.env.APP_TEST_DATABASE_URL!)).resolves.toBeDefined();
    for (const [table, allowed, denied] of [
      ["tags", ["name", "normalized_name", "lifecycle_state", "current_revision_id"], ["category", "original_name", "project_id"]],
      ["project_dimension_values", ["label", "lifecycle_state", "current_revision_id"], ["key", "dimension_id", "sort_order", "original_label"]],
      ["resource_types", ["name", "lifecycle_state", "current_revision_id"], ["key", "sort_order", "original_name"]],
    ] as const) {
      for (const column of allowed) expect((await application.query("select has_column_privilege(current_user,$1,$2,'UPDATE') as allowed", [table, column])).rows[0].allowed).toBe(true);
      for (const column of denied) expect((await application.query("select has_column_privilege(current_user,$1,$2,'UPDATE') as allowed", [table, column])).rows[0].allowed).toBe(false);
    }
    for (const table of ["tag_revisions", "project_dimension_value_revisions", "resource_type_revisions"]) {
      for (const permission of ["SELECT", "INSERT", "UPDATE", "DELETE"]) expect((await application.query("select has_table_privilege(current_user,$1,$2) as allowed", [table, permission])).rows[0].allowed).toBe(["SELECT", "INSERT"].includes(permission));
    }
  });
  it("can read complete backup bookkeeping without migration or sequence write privileges", async () => {
    await expect(verifyCurrentSchema(process.env.APP_TEST_DATABASE_URL!)).resolves.toBeUndefined();
    expect((await application.query("select id from drizzle.__drizzle_migrations")).rowCount).toBeGreaterThan(0);
    await expect(application.query("select * from public.scaffold_migration_smoke")).resolves.toBeDefined();
    const sequenceBefore = (await application.query("select last_value::text,is_called from drizzle.__drizzle_migrations_id_seq")).rows;
    const grants = (await application.query(`select
      has_sequence_privilege(current_user,'drizzle.__drizzle_migrations_id_seq','SELECT') as can_read,
      has_sequence_privilege(current_user,'drizzle.__drizzle_migrations_id_seq','USAGE') as can_advance,
      has_sequence_privilege(current_user,'drizzle.__drizzle_migrations_id_seq','UPDATE') as can_set`)).rows[0];
    expect(grants).toEqual({ can_read: true, can_advance: false, can_set: false });
    for (const query of [
      "update drizzle.__drizzle_migrations set hash=hash where false",
      "delete from drizzle.__drizzle_migrations where false",
      "insert into drizzle.__drizzle_migrations select * from drizzle.__drizzle_migrations where false",
      "update public.scaffold_migration_smoke set key=key where false",
      "select nextval('drizzle.__drizzle_migrations_id_seq')",
      "select setval('drizzle.__drizzle_migrations_id_seq',1)",
      "create table drizzle.app_cannot_create(id int)",
    ]) await expect(application.query(query)).rejects.toMatchObject({ code: "42501" });
    expect((await application.query("select last_value::text,is_called from drizzle.__drizzle_migrations_id_seq")).rows).toEqual(sequenceBefore);
  });

  it("creates, imports, and seals a baseline while denying administrative and historical rewrite privileges", async () => {
    const database = drizzle({ client: application, schema });
    const service = new ProjectService(database);
    const { userId } = await service.ensureLocalUser({ externalKey: "app-role-test", name: "Synthetic operator" });
    const actor = { userId, assurance: "LOCAL_UNVERIFIED" as const };
    const project = await service.createProject({ requestId: newUuidV7(), actor, code: "APP-ROLE", name: "Privilege test" });
    await seedSyntheticProject(database, { projectId: project.projectId, requestId: newUuidV7(), actor, dataset: createSyntheticDataset() });
    const baseline = await new BaselineService(database).createBaseline({ projectId: project.projectId, actor, name: "A" });
    expect(baseline).toMatchObject({ scopeCount: 16, estimateCount: 12, phaseCount: 20 });
    const role = await application.query("select rolsuper,rolcreatedb,rolcreaterole,rolbypassrls from pg_roles where rolname=current_user");
    expect(role.rows[0]).toEqual({ rolsuper: false, rolcreatedb: false, rolcreaterole: false, rolbypassrls: false });
    for (const query of [
      "create table public.app_cannot_create(id int)", "create temporary table app_cannot_temp(id int)",
      "create database scopesigma_app_cannot_create", "truncate scope_item_revisions cascade",
      "alter table scope_item_revisions disable trigger user", "delete from scope_item_revisions",
      "update estimate_revisions set inputs_json='{}'", "insert into baseline_membership_seals select * from baseline_membership_seals",
    ]) await expect(application.query(query)).rejects.toMatchObject({ code: "42501" });
    expect((await new BaselineService(database).reconstruct(baseline.baselineId)).scopes).toHaveLength(16);
  });
});
