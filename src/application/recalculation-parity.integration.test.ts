import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import * as schema from "@/db/schema";
import { createApprovedLegacyDefinitions } from "./legacy-definitions";
import { seedSyntheticProject } from "@/application/synthetic-project";
import { PlanningService } from "./planning-service";
import { ProjectService } from "./project-service";
import { checkRecalculationParity } from "./recalculation-parity";
import { createSyntheticDataset } from "@/domain/fixtures/synthetic-project";
import { newUuidV7 } from "@/shared/uuid";
import { requireDatabase } from "../../tests/helpers/database-test";
requireDatabase(["TEST_DATABASE_URL"]);

describe.sequential("Read-only historical recalculation parity", () => {
  let pool: Pool;
  beforeAll(() => { pool = new Pool({ connectionString: process.env.TEST_DATABASE_URL }); });
  const reset = () => pool.query("truncate users, calculation_model_families, lookup_sets restart identity cascade");
  beforeEach(async () => { await reset(); });
  // Tests tamper shared model/lookup definitions (DRAFT, relabelled versions);
  // later files reuse definitions by family+version, so never leave them behind.
  afterAll(async () => { await reset(); await pool.end(); });
  const database = () => drizzle({ client: pool, schema });
  async function fixture() {
    const db = database(), projects = new ProjectService(db), planning = new PlanningService(db);
    const actor = { ...(await projects.ensureLocalUser({ externalKey: "parity", name: "Synthetic parity operator" })), assurance: "LOCAL_UNVERIFIED" as const };
    const definitions = await createApprovedLegacyDefinitions(db, actor);
    const project = await projects.createProject({ actor, requestId: newUuidV7(), code: "PARITY", name: "Synthetic parity" });
    await seedSyntheticProject(db, { actor, projectId: project.projectId, requestId: newUuidV7(),
      dataset: createSyntheticDataset() });
    const change = await projects.createChangeSet({ actor, projectId: project.projectId, requestId: newUuidV7(), reasonCode: "OTHER", internalReason: "Synthetic parity edit", sourceType: "SYSTEM" });
    const base = () => ({ actor, projectId: project.projectId, changeSetId: change.entityId, requestId: newUuidV7() });
    const direct = (await pool.query("select r.* from estimate_revisions r join calculation_model_versions m on m.id=r.model_version_id join calculation_model_families f on f.id=m.family_id where f.key='direct_hours' order by r.id limit 1")).rows[0];
    await planning.reviseEstimate({ ...base(), estimateId: direct.estimate_id, baseRevisionId: direct.id,
      patch: { inputsJson: { ...direct.inputs_json, commercialMode: "FIXED", commercialBufferRate: "0.2" } } });
    const current = (await pool.query("select current_revision_id from estimates where id=$1", [direct.estimate_id])).rows[0].current_revision_id;
    await planning.retireEstimate({ ...base(), estimateId: direct.estimate_id, baseRevisionId: current, retiredReason: "REPLACED" });
    // Application write admission intentionally accepts only the current version.
    // Synthetic historical v1 evidence is created under the test superuser below.
    return { direct, definitions, project };
  }
  async function tamper(query: string, params: unknown[] = []) {
    const client = await pool.connect();
    try { await client.query("begin"); await client.query("set local session_replication_role = replica"); await client.query(query, params); await client.query("commit"); }
    catch (error) { await client.query("rollback"); throw error; }
    finally { client.release(); }
  }
  it("checks both families, overrides, superseded and retired revisions without writes", async () => {
    await fixture();
    const before = await pool.query("select count(*)::int n,sum(project_sequence)::text sequences from estimate_revisions");
    const statements: string[] = [];
    const observed = drizzle({ client: pool, schema, logger: { logQuery(query) { statements.push(query); } } });
    const report = await checkRecalculationParity(observed);
    expect(statements[0]).toMatch(/begin.*repeatable read.*read only/i);
    expect(statements.every(q => /^(begin|select|commit)/i.test(q))).toBe(true);
    expect(report.totals.checked).toBeGreaterThan(2); expect(report.mismatches).toEqual([]);
    expect(report.models.map(m => m.family).sort()).toEqual(["direct_hours", "legacy_psp"]);
    expect(report.models.every(m => m.metadata === "CHECKED")).toBe(true);
    expect((await pool.query("select count(*)::int n,sum(project_sequence)::text sequences from estimate_revisions")).rows).toEqual(before.rows);
    expect((await pool.query("select count(*)::int n from estimate_components where is_overridden")).rows[0].n).toBeGreaterThan(0);
    expect((await pool.query("select count(*)::int n from estimate_revisions where lifecycle_state='RETIRED'")).rows[0].n).toBe(1);
  });
  const cases = [
    ["expected_effort_hours", "update estimate_revisions set expected_effort_hours=expected_effort_hours+1 where id=$1"],
    ["estimate_components[direct_hours/direct_effort].hours", "update estimate_components set hours=hours+1 where estimate_revision_id=$1 and component_key='direct_hours/direct_effort'"],
    ["calculation_trace_json", "update estimate_revisions set calculation_trace_json=jsonb_set(calculation_trace_json,'{rounding}','\"PRIVATE TRACE\"') where id=$1"],
    ["warnings_json", "update estimate_revisions set warnings_json='[{\"message\":\"PRIVATE WARNING\"}]' where id=$1"],
    ["inputs_json", "update estimate_revisions set inputs_json=jsonb_set(inputs_json,'{directEffortHours}',to_jsonb(' ' || (inputs_json->>'directEffortHours'))) where id=$1"],
    ["override_summary", "update estimate_revisions set override_summary='PRIVATE OVERRIDE' where id=$1"],
  ];
  it.each(cases)("detects tampering of %s in a superseded revision", async (path, query) => {
    const f = await fixture(); await tamper(query!, [f.direct.id]);
    const report = await checkRecalculationParity(database());
    expect(report.totals.mismatches).toBe(1);
    expect(report.mismatches[0]).toMatchObject({ revisionId: f.direct.id, projectId: f.project.projectId });
    expect(report.mismatches[0]!.differences.map(d => d.path)).toContain(path);
    expect(JSON.stringify(report)).not.toContain("PRIVATE");
  });
  it("detects lookup table drift for every referencing historical revision", async () => {
    const f = await fixture(); const id = f.definitions.lookupVersionIds.baseHours;
    await tamper("update lookup_entries set output_json='{\"hours\":\"999\"}' where id=(select id from lookup_entries where lookup_set_version_id=$1 order by sort_order limit 1)", [id]);
    const report = await checkRecalculationParity(database());
    const legacy = report.models.find(m => m.family === "legacy_psp")!;
    expect(legacy.mismatches).toBe(legacy.checked);
    expect(report.mismatches.every(m => m.differences.some(d => d.path === `lookup_set_versions[${id}].lookup_entries`))).toBe(true);
  });
  it.each([
    ["status", "update lookup_set_versions set status='DRAFT',published_by=null,published_at=null where id=$1"],
    ["version", "update lookup_set_versions set version='260722-v9' where id=$1"],
  ])("detects a referenced lookup version whose %s changed", async (field, query) => {
    const f = await fixture(); const id = f.definitions.lookupVersionIds.baseHours;
    await tamper(query!, [id]);
    const report = await checkRecalculationParity(database());
    const legacy = report.models.find(m => m.family === "legacy_psp")!;
    expect(legacy.mismatches).toBe(legacy.checked);
    expect(report.mismatches.every(m => m.differences.some(d => d.path === `lookup_set_versions[${id}].${field}`))).toBe(true);
  });
  it("detects a wrong lookup association and model metadata independently", async () => {
    const f = await fixture();
    await tamper("insert into estimate_revision_lookup_versions(project_id,estimate_revision_id,lookup_set_version_id) values($1,$2,$3)", [f.project.projectId, f.direct.id, f.definitions.lookupVersionIds.baseHours]);
    await tamper("update calculation_model_versions set rounding_manifest_json='{}' where id=$1", [f.definitions.modelVersionIds.directHours]);
    const report = await checkRecalculationParity(database());
    expect(report.mismatches.find(m => m.revisionId === f.direct.id)!.differences.map(d => d.path)).toEqual(expect.arrayContaining(["estimate_revision_lookup_versions", "model_version.rounding_manifest_json"]));
  });
  it("replays historical v1 and retired models; reports unsupported versions and calculator errors without throwing", async () => {
    const f = await fixture();
    const { calculateVersionedModel } = await import("@/domain/calculators/registry");
    await tamper("update calculation_model_versions set version='260722-v1',status='RETIRED' where id=$1", [f.definitions.modelVersionIds.directHours]);
    // v1 Direct has the same outputs/components/inputs for this synthetic example;
    // its trace has the historical rounding policy NONE. Update all copied evidence.
    const historical = await pool.query("select id,inputs_json from estimate_revisions where model_version_id=$1", [f.definitions.modelVersionIds.directHours]);
    for (const row of historical.rows) {
      const result = calculateVersionedModel("direct_hours", "260722-v1", row.inputs_json);
      await tamper("update estimate_revisions set calculation_trace_json=$2 where id=$1", [row.id, JSON.stringify(result.trace)]);
    }
    expect((await checkRecalculationParity(database())).mismatches).toEqual([]);
    await tamper("update estimate_revisions set inputs_json='{}' where id=$1", [f.direct.id]);
    expect((await checkRecalculationParity(database())).mismatches[0]!.reasons).toContain("CALCULATOR_EXCEPTION");
    await tamper("update calculation_model_versions set version='unsupported' where id=$1", [f.definitions.modelVersionIds.directHours]);
    expect((await checkRecalculationParity(database())).mismatches.every(m => m.reasons.includes("UNSUPPORTED_MODEL"))).toBe(true);
    await tamper("update calculation_model_versions set version='PRIVATE MODEL TEXT' where id=$1", [f.definitions.modelVersionIds.directHours]);
    const report = await checkRecalculationParity(database());
    expect(report.models.find(m => m.modelVersionId === f.definitions.modelVersionIds.directHours)).toMatchObject({ version: "UNRECOGNISED" });
    expect(JSON.stringify(report)).not.toContain("PRIVATE");
  });
  it("replays v1 Legacy calculations using their own historical component and rounding evidence", async () => {
    const f = await fixture();
    const { calculateVersionedModel } = await import("@/domain/calculators/registry");
    const revisions = await pool.query("select id,inputs_json from estimate_revisions where model_version_id=$1", [f.definitions.modelVersionIds.legacyPsp]);
    await tamper("update calculation_model_versions set version='260722-v1',status='RETIRED' where id=$1", [f.definitions.modelVersionIds.legacyPsp]);
    for (const revision of revisions.rows) {
      const r = calculateVersionedModel("legacy_psp", "260722-v1", revision.inputs_json);
      await tamper("update estimate_revisions set inputs_json=$2,expected_effort_hours=$3,contingency_hours=$4,commercial_buffer_hours=$5,quoted_effort_hours=$6,calculation_trace_json=$7,warnings_json=$8,override_summary=$9 where id=$1",
        [revision.id, JSON.stringify(r.inputs), r.expectedEffortHours, r.contingencyHours, r.commercialBufferHours, r.quotedEffortHours, JSON.stringify(r.trace), JSON.stringify(r.warnings), r.overrideSummary]);
      for (const c of r.components) await tamper("update estimate_components set hours=$3,trace_json=$4 where estimate_revision_id=$1 and component_key=$2", [revision.id, c.componentKey, c.hours, JSON.stringify(c.traceJson)]);
    }
    const report = await checkRecalculationParity(database());
    expect(report.mismatches).toEqual([]);
    expect(report.models.find(m => m.version === "260722-v1")).toMatchObject({ family: "legacy_psp", metadata: "NO_MAINTAINED_DEFINITION" });
    expect(report.metadataUncheckedModelVersionIds).toEqual([f.definitions.modelVersionIds.legacyPsp]);
  });
  // Each CLI contract gets its own fixture and one process. The previous case
  // paid for five tsx/Node startups inside one 5 s budget (see delivery evidence).
  const runCli = (args: ["--invalid"] | ["--json", string] | ["--", "--json", string], databaseUrl = process.env.TEST_DATABASE_URL, failStartup = false) =>
    spawnSync(process.execPath, [
      "--import", "tsx",
      ...(failStartup ? ["--import", "./tests/fixtures/recalculation-parity-startup-error.mjs"] : []),
      "scripts/ops/recalculation-parity.ts", args[0],
      ...(args.length === 3 ? [args[1], args[2]] : args.length === 2 ? [args[1]] : []),
    ], {
      encoding: "utf8", env: { ...process.env, DATABASE_URL: databaseUrl }, timeout: 4000, killSignal: "SIGKILL",
    });
  it.each(["match", "mismatch", "unchecked metadata"] as const)("CLI writes a redacted report for %s", async state => {
    const f = await fixture(), directory = await mkdtemp(join(tmpdir(), "parity-cli-")), path = join(directory, "report.json");
    try {
      if (state === "mismatch") {
        const previous = await checkRecalculationParity(database());
        expect(previous.totals.mismatches).toBe(0);
        await writeFile(path, JSON.stringify(previous, null, 2) + "\n");
        await tamper("update estimate_revisions set expected_effort_hours=expected_effort_hours+1 where id=$1", [f.direct.id]);
      } else if (state === "unchecked metadata") {
        const { calculateVersionedModel } = await import("@/domain/calculators/registry");
        await tamper("update calculation_model_versions set version='260722-v1',status='RETIRED' where id=$1", [f.definitions.modelVersionIds.directHours]);
        for (const row of (await pool.query("select id,inputs_json from estimate_revisions where model_version_id=$1", [f.definitions.modelVersionIds.directHours])).rows) {
          await tamper("update estimate_revisions set calculation_trace_json=$2 where id=$1", [row.id, JSON.stringify(calculateVersionedModel("direct_hours", "260722-v1", row.inputs_json).trace)]);
        }
      }
      const result = runCli(state === "match" ? ["--", "--json", path] : ["--json", path]);
      expect(result.error).toBeUndefined();
      expect(result.status, result.stderr).toBe(state === "match" ? 0 : state === "mismatch" ? 1 : 3);
      const text = await readFile(path, "utf8"), report = JSON.parse(text);
      expect(report.totals.mismatches).toBe(state === "mismatch" ? 1 : 0);
      expect(text).not.toContain("Synthetic parity");
      if (state === "mismatch") expect(report.mismatches[0].differences[0].path).toBe("expected_effort_hours");
      if (state === "unchecked metadata") expect(report.metadataUncheckedModelVersionIds).toEqual([f.definitions.modelVersionIds.directHours]);
    } finally { await rm(directory, { recursive: true, force: true }); }
  });
  it("CLI rejects invalid arguments with exit 2", () => {
    const result = runCli(["--invalid"]);
    expect(result.error).toBeUndefined();
    expect(result.status, result.stderr).toBe(2);
  });
  it.each(["connection", "missing configuration", "startup import"] as const)("CLI removes an older report on %s failure and exits 2", async failure => {
    const directory = await mkdtemp(join(tmpdir(), "parity-cli-")), path = join(directory, "report.json");
    try {
      await writeFile(path, '{"stale":true}\n');
      const result = runCli(["--json", path], failure === "connection" ? "postgresql://invalid:invalid@127.0.0.1:1/none"
        : failure === "missing configuration" ? "" : process.env.TEST_DATABASE_URL, failure === "startup import");
      expect(result.error).toBeUndefined();
      expect(result.status, result.stderr).toBe(2);
      expect(result.stderr).toContain("Recalculation parity failed");
      await expect(readFile(path, "utf8")).rejects.toThrow();
    } finally { await rm(directory, { recursive: true, force: true }); }
  });
  it("reports DRAFT model references and accepts retired unchanged v2 metadata", async () => {
    const f = await fixture();
    await tamper("update calculation_model_versions set status='RETIRED' where id=$1", [f.definitions.modelVersionIds.directHours]);
    expect((await checkRecalculationParity(database())).mismatches).toEqual([]);
    await tamper("update calculation_model_versions set status='DRAFT',published_by=null,published_at=null where id=$1", [f.definitions.modelVersionIds.directHours]);
    expect((await checkRecalculationParity(database())).mismatches.every(m => m.reasons.includes("DRAFT_MODEL_REFERENCE"))).toBe(true);
  });
});
