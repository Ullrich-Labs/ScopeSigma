import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { EditingQueries } from "@/application/editing-queries";
import { EditingService } from "@/application/editing-service";
import { createApprovedLegacyDefinitions } from "@/application/legacy-definitions";
import { PlanningService } from "@/application/planning-service";
import { ProjectService } from "@/application/project-service";
import type { ScopeSigmaDatabase } from "@/db/client";
import * as schema from "@/db/schema";
import { calculateVersionedModel, managedLookups, managedModels } from "@/domain/calculators/registry";
import { newUuidV7 } from "@/shared/uuid";
import { requireDatabase } from "../../tests/helpers/database-test";
requireDatabase(["TEST_DATABASE_URL", "APP_TEST_DATABASE_URL"]);

describe.sequential("Fresh-server project calculators", () => {
  let owner: Pool;
  let app: Pool;
  let database: ScopeSigmaDatabase;
  let projects: ProjectService;
  beforeAll(() => {
    owner = new Pool({ connectionString: process.env.TEST_DATABASE_URL });
    app = new Pool({ connectionString: process.env.APP_TEST_DATABASE_URL });
    database = drizzle({ client: app, schema });
    projects = new ProjectService(database);
  });
  beforeEach(async () => {
    // Vitest disables file parallelism. Match the managed-definitions suite's
    // reset, then exercise all services through the restricted application role.
    await owner.query("truncate users, calculation_model_families, lookup_sets restart identity cascade");
    expect(await definitions()).toEqual({ models: [], lookups: [], entries: [] });
  });
  afterAll(async () => { await app.end(); await owner.end(); });

  async function actor(name: string) {
    return { ...await projects.ensureLocalUser({ externalKey: newUuidV7(), name }), assurance: "LOCAL_UNVERIFIED" as const };
  }
  async function definitions() {
    return {
      models: (await app.query(`select f.id as family_id, f.key, v.* from calculation_model_versions v
        join calculation_model_families f on f.id=v.family_id order by f.key`)).rows,
      lookups: (await app.query(`select s.id as set_id, s.key, v.* from lookup_set_versions v
        join lookup_sets s on s.id=v.lookup_set_id order by s.key`)).rows,
      entries: (await app.query("select * from lookup_entries order by id")).rows,
    };
  }

  it("publishes the built-in calculators for the first project, saves each through editing, and reuses definitions on creation/replay", async () => {
    const creator = await actor("First project author");
    const input = { requestId: newUuidV7(), actor: creator, code: "FIRST", name: "First project" };
    const project = await projects.createProject(input);
    const published = await definitions();
    expect(published.models).toHaveLength(5);
    expect(published.lookups).toHaveLength(2);
    for (const [key, model] of Object.entries(managedModels)) {
      expect(published.models).toContainEqual(expect.objectContaining({ key, version: model.version, status: "PUBLISHED", published_by: creator.userId }));
    }
    for (const [key, lookup] of Object.entries(managedLookups)) {
      expect(published.lookups).toContainEqual(expect.objectContaining({ key, version: lookup.version, status: "PUBLISHED", published_by: creator.userId }));
    }
    const queries = new EditingQueries(database);
    const snapshot = await queries.snapshot(project.projectId);
    expect(snapshot.items).toEqual([expect.objectContaining({
      revisionNumber: 1, values: expect.objectContaining({ title: input.name, nodeType: "GROUP", parentScopeItemId: null }),
    })]);
    expect(snapshot.sequence).toBe(1);
    expect(snapshot.models).toHaveLength(5);
    expect(snapshot.models.every(model => model.editable)).toBe(true);
    expect((await app.query(`select
      (select count(*)::int from change_sets) as changes,
      (select count(*)::int from audit_events) as audits,
      (select count(*)::int from project_mutation_requests) as receipts`)).rows[0]).toEqual({ changes: 1, audits: 7, receipts: 1 }); // project creation, its root group and five starter departments (D-208)

    const command = () => ({ projectId: project.projectId, changeSetId: project.bootstrapChangeSetId, actor: creator, requestId: newUuidV7() });
    const root = snapshot.items[0]!;
    const phase = await new PlanningService(database).createPhase({ ...command(), name: "Implementation", parentPhaseId: null,
      sortOrder: 0, startDate: null, finishDate: null, workingDurationMinutes: null });
    const phaseRevisionId = (await queries.snapshot(project.projectId)).phases.find(row => row.id === phase.entityId)!.revisionId;
    const editing = new EditingService(database);
    for (const model of snapshot.models) {
      const item = await projects.createWorkPackage({ ...command(), parentScopeItemId: root.id, title: model.name, sortOrder: 0 });
      const legacy = model.familyKey === "legacy_psp";
      const inputsJson = legacy
        ? { workPackageType: "Robot task", sizeOrDirectHours: "XS", commercialMode: "FIXED", commercialBufferRate: "0" }
        : model.familyKey === "pert"
          ? { lines: [{ label: "Wiring", optimisticHours: "8", mostLikelyHours: "10", pessimisticHours: "18" }] }
          : model.familyKey === "service"
            ? { baseHours: "12", complexity: "LOW", experienced: true, fteCount: "2", machineTimeNeeded: true, commercialMode: "FIXED", commercialBufferRate: "0.2" }
            : model.familyKey === "admin_duration"
              ? { hoursPerWeek: "2", durationWorkingDays: "90", fteCount: "1", shareRatio: "0.65", commercialMode: "EFFORT_DRIVEN", commercialBufferRate: null }
              : { directEffortHours: "10", commercialMode: "FIXED", commercialBufferRate: "0", sourceFormula: null, sourceKind: "DIRECT" };
      const expected = calculateVersionedModel(model.familyKey, model.version, inputsJson).expectedEffortHours!;
      const result = await editing.execute(project.projectId, {
        action: "estimate.create", requestId: newUuidV7(), changeSetId: project.bootstrapChangeSetId, scopeItemId: item.entityId,
        values: { modelVersionId: model.id, lookupSetVersionIds: model.lookupSetVersionIds, inputsJson,
          allocations: [{ allocationTargetKey: model.allocationTargets[0]!.key,
            phaseId: phase.entityId, phaseRevisionId, hours: expected, sortOrder: 0 }] },
      }, creator);
      expect(result).toMatchObject({ entityType: "ESTIMATE", replayed: false });
      expect((await queries.snapshot(project.projectId)).items.find(row => row.id === item.entityId)!.estimate)
        .toMatchObject({ expectedEffortHours: expected, values: { modelVersionId: model.id } });
    }
    await projects.createProject({ ...input, actor: await actor("Second author"), requestId: newUuidV7(), code: "SECOND" });
    expect(await projects.createProject(input)).toEqual({ ...project, replayed: true });
    expect(await definitions()).toEqual(published);
  });

  it("provisions the lookup-free built-ins idempotently from the explicit Edit-mode request for an existing project", async () => {
    const creator = await actor("Original project author");
    const { projectId } = await projects.createProject({ requestId: newUuidV7(), actor: creator, code: "EXISTING", name: "Existing project" });
    // Reset definition rows in this empty fixture to model a pre-bootstrap project.
    await owner.query("truncate calculation_model_families cascade");
    const queries = new EditingQueries(database);
    const snapshot = await queries.snapshot(projectId);
    expect(snapshot.models).toEqual([]);
    const editor = await actor("Existing project editor");
    const service = new EditingService(database);
    const command = { action: "calculators.ensureBuiltIns" };
    const [first, second] = await Promise.all([service.execute(projectId, command, editor), service.execute(projectId, command, editor)]);
    expect(first).toEqual(second);
    for (const familyKey of ["pert", "service", "admin_duration"]) {
      expect(first).toMatchObject({ sequence: snapshot.sequence, models: expect.arrayContaining([expect.objectContaining({ familyKey, editable: true })]) });
      expect((await definitions()).models.filter(row => row.key === familyKey)).toEqual([
        expect.objectContaining({ published_by: editor.userId, status: "PUBLISHED" }),
      ]);
    }
  });

  it("preserves every ID, artifact and original publisher when definitions already exist", async () => {
    await createApprovedLegacyDefinitions(database, await actor("Earlier importer"));
    const before = await definitions();
    await projects.createProject({ requestId: newUuidV7(), actor: await actor("Later project author"), code: "LATER", name: "Live-like project" });
    expect(await definitions()).toEqual(before);
  });

  it("replays the receipt without provisioning absent definitions", async () => {
    const input = { requestId: newUuidV7(), actor: await actor("Replay author"), code: "REPLAY", name: "Replay" };
    const created = await projects.createProject(input);
    // Simulate a pre-fix empty project. Owner-only fixture reset preserves its
    // project, bootstrap, audit and receipt; no estimates reference definitions.
    await owner.query("truncate calculation_model_families, lookup_sets cascade");
    expect(await projects.createProject(input)).toEqual({ ...created, replayed: true });
    expect(await definitions()).toEqual({ models: [], lookups: [], entries: [] });
  });

  it("refuses creation with a plain message when a stored built-in definition does not match", async () => {
    const creator = await actor("Drift author");
    // A same-version DRAFT row cannot be reused as the published artifact; nothing is coerced.
    const familyId = newUuidV7();
    await owner.query("insert into calculation_model_families (id, key, name) values ($1, 'direct_hours', 'Direct Hours')", [familyId]);
    await owner.query(`insert into calculation_model_versions (id, family_id, version, status, input_schema_json, component_manifest_json,
      rounding_manifest_json, implementation_reference) values ($1, $2, $3, 'DRAFT', '{}', '{"components":[],"allocationTargets":[]}', '{}', 'drifted')`,
    [newUuidV7(), familyId, managedModels.direct_hours.version]);
    await expect(projects.createProject({ requestId: newUuidV7(), actor: creator, code: "DRIFT", name: "Drift" }))
      .rejects.toMatchObject({ code: "VALIDATION_FAILED", httpStatus: 422,
        message: expect.stringContaining("stored built-in calculator definitions do not match"),
        details: expect.objectContaining({ cause: "BUILT_IN_CALCULATOR_MISMATCH" }) });
    expect((await app.query("select id from projects")).rows).toEqual([]);
  });

  it("maps the global bootstrap lock timeout to the existing retryable project-create error", async () => {
    const creator = await actor("Busy author");
    const shortTimeoutService = new ProjectService(database, { lockTimeoutMs: 100 });
    const locker = await owner.connect();
    try {
      await locker.query("begin");
      await locker.query("select pg_advisory_xact_lock(hashtext('scopesigma/managed-calculators'))");
      await expect(shortTimeoutService.createProject({ requestId: newUuidV7(), actor: creator, code: "BUSY", name: "Busy" }))
        .rejects.toMatchObject({ code: "PROJECT_CREATE_BUSY", httpStatus: 503, retryable: true });
    } finally { await locker.query("rollback"); locker.release(); }
    expect((await app.query("select id from projects")).rows).toEqual([]);
    expect(await definitions()).toEqual({ models: [], lookups: [], entries: [] });
  });
});
