import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFile } from "node:fs/promises";
import { eq } from "drizzle-orm";
import { BaselineService } from "./baseline-service";
import { checkRecalculationParity } from "./recalculation-parity";
import { ProjectExportService } from "./project-export-service";
import { Pool } from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import * as schema from "@/db/schema";
import { ConfiguredCalculatorService } from "./configured-calculator-service";
import { createApprovedLegacyDefinitions } from "./legacy-definitions";
import { seedEditingWorkspace } from "./synthetic-editing-workspace";
import { CalculatorCatalogueQueries } from "./calculator-catalogue-queries";
import { EditingQueries } from "./editing-queries";
import { PlanningService } from "./planning-service";
import { calculateMaintainedEstimate } from "./managed-calculation";
import { ProjectService } from "./project-service";
import { plcCustomerRequest } from "@/domain/calculators/plc-customer-request";
import { newUuidV7 } from "@/shared/uuid";
import { requireDatabase } from "../../tests/helpers/database-test";
requireDatabase(["TEST_DATABASE_URL", "APP_TEST_DATABASE_URL"]);

describe.sequential("global configured calculator lifecycle with application privileges", () => {
  let pool: Pool, service: ConfiguredCalculatorService, actor: { userId: string; assurance: "LOCAL_UNVERIFIED" };
  beforeAll(async () => {
    pool = new Pool({ connectionString: process.env.APP_TEST_DATABASE_URL });
    const database = drizzle({ client: pool, schema }); service = new ConfiguredCalculatorService(database);
    actor = { ...await new ProjectService(database).ensureLocalUser({ externalKey: `configured-${newUuidV7()}`, name: "Configured calculator author" }), assurance: "LOCAL_UNVERIFIED" };
  });
  afterAll(async () => { await pool.end(); });
  it("saves an attributed global draft, validates then self-publishes the exact saved definition", async () => {
    const draft = await service.execute({ action: "create", requestId: newUuidV7(), version: "1", definition: plcCustomerRequest }, actor);
    expect(draft).toMatchObject({ status: "DRAFT", draftRevision: 1, definition: plcCustomerRequest, lastActorName: "Configured calculator author" });
    expect((await service.read(draft.id)).definition).toEqual(plcCustomerRequest);
    const validation = await service.execute({ action: "validate", requestId: newUuidV7(), id: draft.id, expectedRevision: 1 }, actor);
    expect(validation.validation).toMatchObject({ valid: true, examplesChecked: 3 });
    expect(validation.status).toBe("DRAFT");
    const published = await service.execute({ action: "publish", requestId: newUuidV7(), id: draft.id, expectedRevision: 1 }, actor);
    expect(published).toMatchObject({ status: "PUBLISHED", publishedBy: actor.userId, definition: plcCustomerRequest });
    expect(published.publishedAt).toBeTruthy();
  });
  it("offers the same publication to two projects and derives a stored individual estimate", async () => {
    const database = drizzle({ client: pool, schema });
    const draft = await service.execute({ action: "create", requestId: newUuidV7(), version: "1", definition: plcCustomerRequest }, actor);
    const projects = await Promise.all(["A", "B"].map(name => seedEditingWorkspace(database, `CFG-${name}-${newUuidV7()}`, { actor })));
    expect((await new CalculatorCatalogueQueries(database).snapshot(projects[0]!.projectId)).models.find(m => m.id === draft.id)?.offeredForNewEstimates).toBe(false);
    await service.execute({ action: "publish", requestId: newUuidV7(), id: draft.id, expectedRevision: 1 }, actor);
    for (const project of projects) {
      const catalogue = await new CalculatorCatalogueQueries(database).snapshot(project.projectId);
      expect(catalogue.models.find(m => m.id === draft.id)?.offeredForNewEstimates).toBe(true);
      const snapshot = await new EditingQueries(database).snapshot(project.projectId);
      expect(snapshot.models.find(m => m.id === draft.id)?.editable).toBe(true);
      const item = snapshot.items.find(i => i.estimate)!;
      const result = await calculateMaintainedEstimate(database, { modelVersionId: draft.id, inputsJson: plcCustomerRequest.examples[0]!.inputs, lookupSetVersionIds: [] });
      expect(result.quotedEffortHours).toBe("30.800000");
      await new PlanningService(database).reviseEstimate({ projectId: project.projectId, actor, requestId: newUuidV7(), changeSetId: snapshot.changeSets[0]!.id,
        estimateId: item.estimate!.id, baseRevisionId: item.estimate!.revisionId, patch: { modelVersionId: draft.id, inputsJson: plcCustomerRequest.examples[0]!.inputs, lookupSetVersionIds: [], allocations: [] } });
      expect((await new EditingQueries(database).snapshot(project.projectId)).items.find(i => i.id === item.id)?.estimate?.quotedEffortHours).toBe("30.800000");
    }
  });

  it("keeps v1 estimates/baselines reproducible after v2 publication and refuses configured transfer", async () => {
    const database = drizzle({ client: pool, schema });
    const draft = await service.execute({ action: "create", requestId: newUuidV7(), version: "1", definition: plcCustomerRequest }, actor);
    await service.execute({ action: "publish", requestId: newUuidV7(), id: draft.id, expectedRevision: 1 }, actor);
    const { projectId } = await seedEditingWorkspace(database, `CFG-HISTORY-${newUuidV7()}`, { actor });
    const before = await new EditingQueries(database).snapshot(projectId), item = before.items.find(i => i.estimate)!;
    await new PlanningService(database).reviseEstimate({ projectId, actor, requestId: newUuidV7(), changeSetId: before.changeSets[0]!.id,
      estimateId: item.estimate!.id, baseRevisionId: item.estimate!.revisionId, patch: { modelVersionId: draft.id, inputsJson: plcCustomerRequest.examples[0]!.inputs, lookupSetVersionIds: [], allocations: [] } });
    const baselines = new BaselineService(database), baseline = await baselines.createBaseline({ projectId, actor, name: "Configured v1" });
    const snapshot = await baselines.reconstruct(baseline.baselineId), old = await new EditingQueries(database).snapshot(projectId);
    const nextDefinition = structuredClone(plcCustomerRequest); nextDefinition.name = "PLC second publication"; nextDefinition.description += " Changed example assumptions.";
    nextDefinition.components[0]!.referenceHours = "10";
    for (const [index, plc, expected, contingency] of [[0, "10", "30", "3"], [1, "12.5", "36", "7.2"], [2, "10", "26", "2.6"]] as const) {
      Object.assign(nextDefinition.examples[index]!.expected, { expectedEffortHours: expected, contingencyHours: contingency });
      nextDefinition.examples[index]!.expected.components.plc_sequence = plc;
    }
    const next = await service.execute({ action: "create", requestId: newUuidV7(), familyId: draft.familyId, version: "2", definition: nextDefinition }, actor);
    await service.execute({ action: "publish", requestId: newUuidV7(), id: next.id, expectedRevision: 1 }, actor);
    expect(await baselines.reconstruct(baseline.baselineId)).toEqual(snapshot);
    expect(await new EditingQueries(database).snapshot(projectId).then(s => s.items)).toEqual(old.items);
    const current = old.items.find(i => i.id === item.id)!.estimate!;
    await new PlanningService(database).reviseEstimate({ projectId, actor, requestId: newUuidV7(), changeSetId: old.changeSets[0]!.id,
      estimateId: current.id, baseRevisionId: current.revisionId, patch: { modelVersionId: next.id, inputsJson: nextDefinition.examples[0]!.inputs, lookupSetVersionIds: [], allocations: [] } });
    const revised = (await new EditingQueries(database).snapshot(projectId)).items.find(i => i.id === item.id)!.estimate!;
    expect(revised.revisionId).not.toBe(current.revisionId); expect(revised.values.modelVersionId).toBe(next.id); expect(revised.quotedEffortHours).toBe("33.000000");
    expect(await baselines.reconstruct(baseline.baselineId)).toEqual(snapshot);
    expect((await checkRecalculationParity(database)).mismatches).toEqual([]);
    await expect(new ProjectExportService(database).export(projectId)).rejects.toThrow(/configured|unsupported/i);
    await expect(database.update(schema.calculationModelVersions).set({ configuredDefinitionJson: nextDefinition }).where(eq(schema.calculationModelVersions.id, draft.id))).rejects.toThrow();
  });
  it("serializes draft saves, rejects stale publication and replays committed requests safely", async () => {
    const command = { action: "create", requestId: newUuidV7(), version: "1", definition: plcCustomerRequest };
    const [first, retry] = await Promise.all([service.execute(command, actor), service.execute(command, actor)]);
    expect(first.id).toBe(retry.id); expect([first.replayed, retry.replayed].sort()).toEqual([false, true]);
    await expect(service.execute({ ...command, version: "2" }, actor)).rejects.toMatchObject({ httpStatus: 409 });
    const changed = structuredClone(plcCustomerRequest); changed.examples[0]!.expected.expectedEffortHours = "29";
    await service.execute({ action: "validate", requestId: newUuidV7(), id: first.id, expectedRevision: 1 }, actor);
    const saves = await Promise.allSettled([1, 2].map(() => service.execute({ action: "save", requestId: newUuidV7(), id: first.id, expectedRevision: 1, definition: changed }, actor)));
    expect(saves.filter(r => r.status === "fulfilled")).toHaveLength(1);
    expect(saves.find(r => r.status === "rejected")).toMatchObject({ reason: { httpStatus: 409 } });
    expect((await service.read(first.id)).validation).toBeNull();
    await expect(service.execute({ action: "publish", requestId: newUuidV7(), id: first.id, expectedRevision: 1 }, actor)).rejects.toMatchObject({ httpStatus: 409 });
    const invalid = await service.execute({ action: "validate", requestId: newUuidV7(), id: first.id, expectedRevision: 2 }, actor);
    expect(invalid.validation?.valid).toBe(false);
    await expect(service.execute({ action: "publish", requestId: newUuidV7(), id: first.id, expectedRevision: 2 }, actor)).rejects.toMatchObject({ httpStatus: 422 });
    expect((await service.read(first.id)).status).toBe("DRAFT");
  });

  it("reloads the current revision's validation and actor when an earlier-started save commits after validation", async () => {
    const database = drizzle({ client: pool, schema });
    const validator = { ...await new ProjectService(database).ensureLocalUser({ externalKey: `validator-${newUuidV7()}`, name: "Later validator" }), assurance: "LOCAL_UNVERIFIED" as const };
    const draft = await service.execute({ action: "create", requestId: newUuidV7(), version: "1", definition: plcCustomerRequest }, actor);
    const requestId = newUuidV7(), changed = structuredClone(plcCustomerRequest); changed.examples[0]!.expected.expectedEffortHours = "99";
    const admin = new Pool({ connectionString: process.env.TEST_DATABASE_URL }), blocker = await admin.connect();
    await blocker.query("begin");
    await blocker.query("select pg_advisory_xact_lock(hashtextextended($1,0))", ["scopesigma/configured-request/" + requestId]);
    const saving = service.execute({ action: "save", requestId, id: draft.id, expectedRevision: 1, definition: changed }, actor);
    void saving.catch(() => {});
    try {
      let waiting = false;
      for (let attempt = 0; attempt < 100 && !waiting; attempt++) {
        waiting = (await admin.query("select 1 from pg_locks l join pg_stat_activity a on a.pid=l.pid where l.locktype='advisory' and not l.granted and a.datname=current_database()")).rowCount! > 0;
        if (!waiting) await new Promise(resolve => setTimeout(resolve, 5));
      }
      expect(waiting).toBe(true);
      await service.execute({ action: "validate", requestId: newUuidV7(), id: draft.id, expectedRevision: 1 }, validator);
      await blocker.query("rollback"); await saving;
      expect(await service.read(draft.id)).toMatchObject({ draftRevision: 2, validation: null, lastActorName: "Configured calculator author" });
    } finally { await blocker.query("rollback"); blocker.release(); await saving.catch(() => {}); await admin.end(); }
  });

  it("prevents a configured draft from reverting to a built-in model even with database-owner privileges", async () => {
    const draft = await service.execute({ action: "create", requestId: newUuidV7(), version: "1", definition: plcCustomerRequest }, actor);
    const admin = new Pool({ connectionString: process.env.TEST_DATABASE_URL });
    try {
      const before = await admin.query("select * from calculation_model_versions where id=$1", [draft.id]);
      expect(before.rows[0]).toMatchObject({ status: "DRAFT", configured_definition_json: plcCustomerRequest, draft_revision: 1 });
      await expect(admin.query("update calculation_model_versions set configured_definition_json=null, draft_revision=0 where id=$1", [draft.id])).rejects.toMatchObject({ code: "55000" });
      const after = await admin.query("select * from calculation_model_versions where id=$1", [draft.id]);
      expect(after.rows).toEqual(before.rows);
    } finally { await admin.end(); }
  });

  it("rejects a non-object configured definition even with database-owner privileges (#198)", async () => {
    // The valid built-in copy below is part of this test's fixture, independent
    // of whether another case has already seeded an editing workspace.
    await createApprovedLegacyDefinitions(drizzle({ client: pool, schema }), actor);
    const draft = await service.execute({ action: "create", requestId: newUuidV7(), version: "1", definition: plcCustomerRequest }, actor);
    const admin = new Pool({ connectionString: process.env.TEST_DATABASE_URL });
    const client = await admin.connect();
    const columns = "id, family_id, version, configured_definition_json, draft_revision, status, input_schema_json, component_manifest_json, rounding_manifest_json, implementation_reference";
    const copy = (definition: string | null, draftRevision: number, source = "id=$1") => client.query(`insert into calculation_model_versions (${columns})
      select $2, family_id, $3, $4::jsonb, $5, 'DRAFT', input_schema_json, component_manifest_json, rounding_manifest_json, implementation_reference
      from calculation_model_versions where ${source} order by id limit 1`, [draft.id, newUuidV7(), `198-${newUuidV7()}`, definition, draftRevision]);
    const rejected = async (attempt: () => Promise<unknown>) => {
      await client.query("savepoint attempt");
      await expect(attempt()).rejects.toMatchObject({ code: "23514", constraint: "calculation_model_versions_configured_revision" });
      await client.query("rollback to savepoint attempt");
    };
    try {
      const before = await client.query("select * from calculation_model_versions where id=$1", [draft.id]);
      // Every probe runs in one transaction that is rolled back, so no synthetic row outlives the test.
      await client.query("begin");
      for (const malformed of [JSON.stringify("component-build-up-v1"), JSON.stringify([{ engine: "component-build-up-v1" }]), "null", "42", JSON.stringify({ name: "no engine" })]) {
        await rejected(() => client.query("update calculation_model_versions set configured_definition_json=$2::jsonb where id=$1", [draft.id, malformed]));
        await rejected(() => copy(malformed, 1));
      }
      // A valid configured draft and a built-in row still pass the tightened rule.
      expect((await client.query("update calculation_model_versions set draft_revision=draft_revision+1 where id=$1 returning draft_revision", [draft.id])).rows).toEqual([{ draft_revision: 2 }]);
      expect((await copy(JSON.stringify(plcCustomerRequest), 1)).rowCount).toBe(1);
      expect((await copy(null, 0, "configured_definition_json is null and $1::uuid is not null")).rowCount).toBe(1);
      await client.query("rollback");
      expect((await client.query("select * from calculation_model_versions where id=$1", [draft.id])).rows).toEqual(before.rows);
    } finally { await client.query("rollback").catch(() => {}); client.release(); await admin.end(); }
  });

  it("refuses migration 0023 loudly, without rewriting data, when a stored row violates the tightened rule (#198)", async () => {
    const draft = await service.execute({ action: "create", requestId: newUuidV7(), version: "1", definition: plcCustomerRequest }, actor);
    const migration = await readFile("drizzle/0023_configured_calculator_definition_object.sql", "utf8");
    const admin = new Pool({ connectionString: process.env.TEST_DATABASE_URL });
    const client = await admin.connect();
    try {
      await client.query("begin");
      // Recreate the pre-0023 window inside a rolled-back transaction: drop the
      // tightened CHECK, store a malformed definition, then replay 0023.
      await client.query("alter table calculation_model_versions drop constraint calculation_model_versions_configured_revision");
      await client.query("update calculation_model_versions set configured_definition_json='\"malformed\"'::jsonb where id=$1", [draft.id]);
      await client.query("savepoint replay");
      await expect(client.query(migration.replaceAll("--> statement-breakpoint", ""))).rejects.toMatchObject({ code: "23514", message: expect.stringContaining(`0023 refused: 1 calculation_model_versions row(s)`) });
      await client.query("rollback to savepoint replay");
      expect((await client.query("select configured_definition_json from calculation_model_versions where id=$1", [draft.id])).rows).toEqual([{ configured_definition_json: "malformed" }]);
      await client.query("rollback");
      expect((await client.query("select configured_definition_json from calculation_model_versions where id=$1", [draft.id])).rows).toEqual([{ configured_definition_json: plcCustomerRequest }]);
      expect((await client.query("select count(*)::int as count from pg_constraint where conname='calculation_model_versions_configured_revision'")).rows).toEqual([{ count: 1 }]);
    } finally { await client.query("rollback").catch(() => {}); client.release(); await admin.end(); }
  });

  it("protects complete publication content and audit events even with database-owner privileges", async () => {
    const draft = await service.execute({ action: "create", requestId: newUuidV7(), version: "1", definition: plcCustomerRequest }, actor);
    await service.execute({ action: "publish", requestId: newUuidV7(), id: draft.id, expectedRevision: 1 }, actor);
    const admin = new Pool({ connectionString: process.env.TEST_DATABASE_URL });
    try {
      await expect(admin.query("update calculation_model_versions set draft_revision=draft_revision+1 where id=$1", [draft.id])).rejects.toMatchObject({ code: "55000" });
      await expect(admin.query("update calculation_model_versions set configured_definition_json=jsonb_set(configured_definition_json,'{name}',to_jsonb('Changed'::text)) where id=$1", [draft.id])).rejects.toMatchObject({ code: "55000" });
      await expect(admin.query("delete from calculation_model_versions where id=$1", [draft.id])).rejects.toMatchObject({ code: "55000" });
      await expect(admin.query("update calculator_definition_events set actor_name='Changed' where model_version_id=$1", [draft.id])).rejects.toMatchObject({ code: "55000" });
      await expect(admin.query("delete from calculator_definition_events where model_version_id=$1", [draft.id])).rejects.toMatchObject({ code: "55000" });
    } finally { await admin.end(); }
  });
  it("returns a bounded retryable response while another transaction holds the draft lock", async () => {
    const database = drizzle({ client: pool, schema });
    const shortTimeoutService = new ConfiguredCalculatorService(database, { lockTimeoutMs: 100 });
    const draft = await service.execute({ action: "create", requestId: newUuidV7(), version: "1", definition: plcCustomerRequest }, actor);
    let ready!: () => void, release!: () => void;
    const locked = new Promise<void>(resolve => { ready = resolve; }), held = new Promise<void>(resolve => { release = resolve; });
    const transaction = database.transaction(async tx => { await tx.select().from(schema.calculationModelVersions).where(eq(schema.calculationModelVersions.id, draft.id)).for("update"); ready(); await held; });
    await locked;
    try { await expect(shortTimeoutService.execute({ action: "save", requestId: newUuidV7(), id: draft.id, expectedRevision: 1, definition: plcCustomerRequest }, actor)).rejects.toMatchObject({ httpStatus: 503, retryable: true, code: "CALCULATOR_BUSY" }); }
    finally { release(); await transaction; }
    expect((await service.read(draft.id)).draftRevision).toBe(1);
  });

});
