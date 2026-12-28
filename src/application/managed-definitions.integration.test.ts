import { reviseSyntheticRoot } from "@/application/synthetic-root";
import originalSchemas from "@/domain/calculators/versions/260722-v2/published-input-schemas.json" with { type: "json" };
import alternateSchemas from "@/domain/calculators/versions/260722-v2/published-input-schemas.zod-4.6.6.json" with { type: "json" };
import { PlanningService } from "./planning-service";
import { calculateVersionedModel, type ManagedModelKey } from "@/domain/calculators/registry";
import { newUuidV7 } from "@/shared/uuid";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { DefinitionService } from "@/application/definition-service";
import { createApprovedLegacyDefinitions, requireManagedModel } from "@/application/legacy-definitions";
import { ProjectService } from "@/application/project-service";
import * as schema from "@/db/schema";
import { managedModels } from "@/domain/calculators/registry";
import { requireDatabase } from "../../tests/helpers/database-test";
requireDatabase(["TEST_DATABASE_URL"]);

describe.sequential("Executed definition provenance", () => {
  let pool: Pool;
  beforeAll(() => { pool = new Pool({ connectionString: process.env.TEST_DATABASE_URL }); });
  beforeEach(async () => { await pool.query("truncate users, calculation_model_families, lookup_sets restart identity cascade"); });
  afterAll(async () => { await pool.end(); });
  async function fixture() {
    const database = drizzle({ client: pool, schema });
    const { userId } = await new ProjectService(database).ensureLocalUser({ externalKey: "managed-definition-test", name: "Synthetic reviewer" });
    return { database, actor: { userId, assurance: "LOCAL_UNVERIFIED" as const }, definitions: new DefinitionService(database) };
  }
  it("rejects published same-version lookup contents that differ from the executed artifact without overwriting them", async () => {
    const f = await fixture();
    const set = await f.definitions.createLookupSet({ key: "base-hours", name: "Wrong contents test" });
    const version = await f.definitions.createLookupVersionDraft({ lookupSetId: set.lookupSetId, version: "260722-v1", entries: [{ key: "wrong", inputJson: {}, outputJson: { hours: "999" }, sortOrder: 0 }] });
    await f.definitions.publishLookupVersion({ versionId: version.lookupSetVersionId, actor: f.actor });
    await expect(createApprovedLegacyDefinitions(f.database, f.actor)).rejects.toThrow(/lookup contents/);
    expect((await pool.query("select output_json from lookup_entries")).rows).toEqual([{ output_json: { hours: "999" } }]);
    expect((await pool.query("select id from calculation_model_versions")).rowCount).toBe(0);
  });
  it("does not execute an unknown published family even with a copied component manifest", async () => {
    const f = await fixture();
    const family = await f.definitions.createModelFamily({ key: "unmanaged", name: "Unmanaged test" });
    const model = managedModels.direct_hours;
    const version = await f.definitions.createModelVersionDraft({ familyId: family.familyId, version: model.version, inputSchemaJson: model.inputSchemaJson as Record<string, unknown>, componentManifestJson: { components: model.componentManifestJson.components.map(row => ({ ...row })), allocationTargets: model.componentManifestJson.allocationTargets.map(row => ({ ...row })) }, roundingManifestJson: model.roundingManifestJson, implementationReference: model.implementationReference });
    await f.definitions.publishModelVersion({ versionId: version.modelVersionId, actor: f.actor });
    await expect(requireManagedModel(f.database, version.modelVersionId)).rejects.toThrow(/maintained calculator/);
  });
  it("refuses invalid manifests, duplicate lookup keys, unknown and repeated publications without writing", async () => {
    const f = await fixture(), family = await f.definitions.createModelFamily({ key: "refusals", name: "Refusal test" });
    const component = { key: "direct_hours/direct_effort", label: "Effort", metricCategory: "EXPECTED" as const };
    const target = { key: "direct_hours/direct_effort", label: "Effort", metricCategory: "EXPECTED" as const, policy: "OPTIONAL" as const };
    const draft = (componentManifestJson: { components: typeof component[]; allocationTargets: { key: string; label: string; metricCategory: "EXPECTED" | "COMMERCIAL_BUFFER"; policy: "NONE" | "OPTIONAL" | "REQUIRED" }[] }) =>
      f.definitions.createModelVersionDraft({ familyId: family.familyId, version: "refusal-v1", inputSchemaJson: {}, componentManifestJson, roundingManifestJson: {}, implementationReference: "test" });
    await expect(draft({ components: [component, component], allocationTargets: [] })).rejects.toMatchObject({ httpStatus: 422, details: { componentKey: component.key } });
    await expect(draft({ components: [component], allocationTargets: [target, target] })).rejects.toMatchObject({ httpStatus: 422, details: { allocationTargetKey: target.key } });
    await expect(draft({ components: [component], allocationTargets: [{ ...target, metricCategory: "COMMERCIAL_BUFFER" }] })).rejects.toMatchObject({ httpStatus: 422, message: expect.stringContaining("Commercial-buffer") });
    expect((await pool.query("select id from calculation_model_versions")).rowCount).toBe(0);
    const set = await f.definitions.createLookupSet({ key: "refusal-lookup", name: "Refusal lookup" });
    const entry = { key: "a", inputJson: {}, outputJson: {}, sortOrder: 0 };
    await expect(f.definitions.createLookupVersionDraft({ lookupSetId: set.lookupSetId, version: "v1", entries: [entry, { ...entry, sortOrder: 1 }, entry] }))
      .rejects.toMatchObject({ httpStatus: 422, details: { duplicateKeys: ["a"] } });
    expect((await pool.query("select id from lookup_set_versions")).rowCount).toBe(0);
    const unknown = newUuidV7();
    await expect(f.definitions.publishModelVersion({ versionId: unknown, actor: f.actor })).rejects.toMatchObject({ httpStatus: 404, code: "NOT_FOUND" });
    await expect(f.definitions.publishLookupVersion({ versionId: unknown, actor: f.actor })).rejects.toMatchObject({ httpStatus: 404, code: "NOT_FOUND" });
    const model = await draft({ components: [component], allocationTargets: [target] });
    const lookup = await f.definitions.createLookupVersionDraft({ lookupSetId: set.lookupSetId, version: "v1", entries: [entry] });
    await f.definitions.publishModelVersion({ versionId: model.modelVersionId, actor: f.actor });
    await f.definitions.publishLookupVersion({ versionId: lookup.lookupSetVersionId, actor: f.actor });
    const published = async () => (await pool.query("select id, status, published_at from calculation_model_versions union all select id, status, published_at from lookup_set_versions order by id")).rows;
    const before = await published();
    await expect(f.definitions.publishModelVersion({ versionId: model.modelVersionId, actor: f.actor })).rejects.toMatchObject({ httpStatus: 409, message: "Only a draft calculation model can be published." });
    await expect(f.definitions.publishLookupVersion({ versionId: lookup.lookupSetVersionId, actor: f.actor })).rejects.toMatchObject({ httpStatus: 409, message: "Only a draft lookup version can be published." });
    expect(await published()).toEqual(before);
  });
  async function publish(f: Awaited<ReturnType<typeof fixture>>, key: ManagedModelKey, inputSchemaJson: Record<string, unknown>) {
    const family = await f.definitions.createModelFamily({ key, name: managedModels[key].name });
    const model = managedModels[key];
    const version = await f.definitions.createModelVersionDraft({ familyId: family.familyId, version: model.version, inputSchemaJson,
      componentManifestJson: { components: model.componentManifestJson.components.map(row => ({ ...row })), allocationTargets: model.componentManifestJson.allocationTargets.map(row => ({ ...row })) },
      roundingManifestJson: model.roundingManifestJson, implementationReference: model.implementationReference });
    await f.definitions.publishModelVersion({ versionId: version.modelVersionId, actor: f.actor });
    return version.modelVersionId;
  }
  it("the fixed alternate differs only at the two nullable sourceFormula nodes", () => {
    const expected = structuredClone(originalSchemas);
    Reflect.set(expected.direct_hours.properties, "sourceFormula", { type: ["string", "null"] });
    Reflect.set(expected.legacy_psp.properties.selectedEffortOverride.anyOf[0]!.properties!, "sourceFormula", { type: ["string", "null"] });
    expect(originalSchemas).not.toEqual(alternateSchemas);
    expect(alternateSchemas).toEqual(expected);
  });
  it("fresh publications always store the original artifact exactly", async () => {
    const f = await fixture(); await createApprovedLegacyDefinitions(f.database, f.actor);
    const result = await pool.query("select f.key, v.input_schema_json from calculation_model_versions v join calculation_model_families f on f.id=v.family_id order by f.key");
    expect(result.rows).toEqual(["admin_duration", "direct_hours", "legacy_psp", "pert", "service"].map(key => ({ key, input_schema_json: managedModels[key as ManagedModelKey].inputSchemaJson })));
  });
  for (const key of ["legacy_psp", "direct_hours"] as const) {
    it.each(["tampered", "cross-family"])(`rejects a %s ${key} schema`, async variant => {
      const f = await fixture();
      const schema = variant === "cross-family" ? alternateSchemas[key === "legacy_psp" ? "direct_hours" : "legacy_psp"]
        : { ...alternateSchemas[key], description: "Third representation" };
      const id = await publish(f, key, schema);
      await expect(requireManagedModel(f.database, id, key)).rejects.toThrow(/maintained calculator artifact/);
      await expect(createApprovedLegacyDefinitions(f.database, f.actor)).rejects.toThrow(/maintained calculator artifact/);
    });
  }
  it("alternate-published databases persist identical Legacy and Direct calculations, components, trace and warnings", async () => {
    async function run(alternate: boolean) {
      await pool.query("truncate users, calculation_model_families, lookup_sets restart identity cascade");
      const f = await fixture();
      if (alternate) for (const key of ["legacy_psp", "direct_hours"] as const) await publish(f, key, alternateSchemas[key]);
      const definitions = await createApprovedLegacyDefinitions(f.database, f.actor), projects = new ProjectService(f.database), planning = new PlanningService(f.database);
      const project = await projects.createProject({ actor: f.actor, requestId: newUuidV7(), code: `COMPAT-${newUuidV7()}`, name: "Publication compatibility" });
      const change = await projects.createChangeSet({ projectId: project.projectId, actor: f.actor, requestId: newUuidV7(), reasonCode: "OTHER", internalReason: "Compatibility evidence", sourceType: "SYSTEM" });
      const base = () => ({ projectId: project.projectId, actor: f.actor, requestId: newUuidV7(), changeSetId: change.entityId });
      const root = await reviseSyntheticRoot(projects, { ...base(), patch: { title: "Root" } });
      const phase = await planning.createPhase({ ...base(), name: "Implementation", sortOrder: 0, parentPhaseId: null, startDate: null, finishDate: null, workingDurationMinutes: null });
      const phaseRevisionId = (await pool.query("select current_revision_id from phases where id=$1", [phase.entityId])).rows[0].current_revision_id;
      // Help H-03/H-15 exercise PERT, buffer and override; H-18 exercises Direct buffer.
      const examples: [ManagedModelKey, Record<string, unknown>][] = [
        ["legacy_psp", { workPackageType: "Programming logic (per module/sequence)", sizeOrDirectHours: "10", riskLikelihood: "2.5", riskImpact: "7.5", commercialMode: "FIXED", commercialBufferRate: "0.2" }],
        ["legacy_psp", { workPackageType: "Programming logic (per module/sequence)", sizeOrDirectHours: "S", commercialMode: "FIXED", commercialBufferRate: "0.2", selectedEffortOverride: { hours: "20", reason: "Approved synthetic example", sourceFormula: null } }],
        ["direct_hours", { directEffortHours: "12.5", commercialMode: "FIXED", commercialBufferRate: "0.2", sourceKind: "DIRECT", sourceFormula: null }],
      ];
      const stored = [];
      for (const [i, [key, inputsJson]] of examples.entries()) {
        const item = await projects.createWorkPackage({ ...base(), parentScopeItemId: root.entityId, title: `Example ${i}`, sortOrder: i });
        const calculated = calculateVersionedModel(key, "260722-v2", inputsJson), modelVersionId = key === "legacy_psp" ? definitions.modelVersionIds.legacyPsp : definitions.modelVersionIds.directHours;
        const result = await planning.createCalculatedEstimate({ ...base(), scopeItemId: item.entityId, modelVersionId, inputsJson,
          lookupSetVersionIds: key === "legacy_psp" ? Object.values(definitions.lookupVersionIds) : [],
          allocations: [{ allocationTargetKey: key === "legacy_psp" ? "legacy_psp/selected_expected_effort" : "direct_hours/direct_effort", phaseId: phase.entityId, phaseRevisionId,
            basisType: "HOURS", basisValue: calculated.expectedEffortHours!, resolvedHours: calculated.expectedEffortHours!, sortOrder: 0 }] });
        const revision = (await pool.query(`select inputs_json, expected_effort_hours, contingency_hours, commercial_buffer_hours, quoted_effort_hours, calculation_trace_json, warnings_json, override_summary
          from estimate_revisions where estimate_id=$1`, [result.entityId])).rows[0];
        const components = (await pool.query(`select component_key, label, metric_category, hours, source_kind, is_overridden, override_reason, trace_json, sort_order
          from estimate_components c join estimate_revisions r on r.id=c.estimate_revision_id where r.estimate_id=$1 order by c.sort_order`, [result.entityId])).rows;
        stored.push({ revision, components });
      }
      const schemas = (await pool.query("select f.key, v.input_schema_json from calculation_model_versions v join calculation_model_families f on f.id=v.family_id")).rows;
      for (const row of schemas) expect(row.input_schema_json).toEqual(row.key !== "legacy_psp" && row.key !== "direct_hours" ? managedModels[row.key as ManagedModelKey].inputSchemaJson : (alternate ? alternateSchemas : originalSchemas)[row.key as keyof typeof originalSchemas]);
      return stored;
    }
    expect(await run(true)).toEqual(await run(false));
  });

});
