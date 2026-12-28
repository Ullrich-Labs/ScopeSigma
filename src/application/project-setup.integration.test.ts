import { TEST_FIXTURE_POOL_MAX } from "@/db/pool-limits";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { EditingService } from "./editing-service";
import { ProjectService } from "./project-service";
import { PlanningService } from "./planning-service";
import { createProjectFromRequest } from "./project-create-http";
import { POST as createRoute } from "@/app/api/projects/route";
import { POST as editingRoute } from "@/app/api/projects/[projectId]/editing/route";
import * as client from "@/db/client";
import * as schema from "@/db/schema";
import type { ProjectSetupValues } from "@/contracts/editing";
import { newUuidV7 } from "@/shared/uuid";
import { describeWithDatabase } from "../../tests/helpers/database-test";
const databaseDescribe = describeWithDatabase();
const empty = (): ProjectSetupValues => ({ tags: [], dimensions: [], dimensionValues: [], resourceTypes: [], departments: [] });
const batch = (): ProjectSetupValues => ({ tags: [{ category: "FEATURE", name: "Pilot" }], dimensions: [{ key: "machine", name: "Machine", isMultiValue: false }, { key: "area", name: "Area", isMultiValue: true }], dimensionValues: [{ newDimensionIndex: 0, key: "Line A", label: "Line A" }, { newDimensionIndex: 0, key: "Line B", label: "Line B" }], resourceTypes: [{ key: "plc", name: "PLC" }, { key: "sw", name: "Software" }], departments: [{ name: "Commissioning" }] });
databaseDescribe("D-098 project setup and HTTP creation", () => {
  let pool: Pool; let database: client.ScopeSigmaDatabase;
  beforeAll(() => { pool = new Pool({ connectionString: process.env.TEST_DATABASE_URL, max: TEST_FIXTURE_POOL_MAX }); database = drizzle({ client: pool, schema }); });
  afterAll(async () => pool.end());
  async function fixture() {
    const projects = new ProjectService(database), editing = new EditingService(database);
    const actor = { ...await projects.ensureLocalUser({ externalKey: newUuidV7(), name: "Setup test author" }), assurance: "LOCAL_UNVERIFIED" as const };
    const project = await projects.createProject({ actor, requestId: newUuidV7(), code: newUuidV7(), name: "Setup test" });
    const { projectId, bootstrapChangeSetId: changeSetId } = project;
    const execute = (values: ProjectSetupValues, requestId = newUuidV7()) => editing.execute(projectId, { action: "projectSetup.add", requestId, changeSetId, values }, actor);
    const state = async () => {
      const rows = await pool.query(`select (select change_sequence::int from projects where id=$1) as sequence,
        (select count(*)::int from project_mutation_requests where project_id=$1) as receipts,
        (select count(*)::int from audit_events where project_id=$1) as audits,
        (select count(*)::int from tags where project_id=$1) as tags,
        (select count(*)::int from project_dimensions where project_id=$1) as dimensions,
        (select count(*)::int from project_dimension_values where project_id=$1) as values,
        (select count(*)::int from resource_types where project_id=$1) as resources`, [projectId]);
      return rows.rows[0];
    };
    return { projects, editing, actor, projectId, changeSetId, execute, state };
  }
  it("writes one sequence, receipt and audit per entity with project IDs, ordered values and identical replay", async () => {
    const f = await fixture(), values = batch(), requestId = newUuidV7();
    const queries: string[] = [];
    const logged = drizzle({ client: pool, schema, logger: { logQuery: query => queries.push(query) } });
    const command = { action: "projectSetup.add", changeSetId: f.changeSetId, requestId, values };
    const result = await new EditingService(logged).execute(f.projectId, command, f.actor);
    const scopedQueries = queries.filter(query => /\b(from|into|update) "(projects|change_sets|tags|project_dimensions|project_dimension_values|resource_types|project_mutation_requests)"/.test(query));
    expect(scopedQueries[0]).toMatch(/from "projects".*for update/i);
    expect(await f.state()).toEqual({ sequence: 2, receipts: 2, audits: 15, tags: 1, dimensions: 2, values: 2, resources: 2 });
    expect(result).toMatchObject({ entityType: "PROJECT", entityId: f.projectId, committedSequence: 2, replayed: false });
    expect(await f.execute(values, requestId)).toEqual({ ...result, replayed: true });
    expect(await f.state()).toEqual({ sequence: 2, receipts: 2, audits: 15, tags: 1, dimensions: 2, values: 2, resources: 2 });
    const saved = await database.select().from(schema.projectDimensionValues).where(eq(schema.projectDimensionValues.projectId, f.projectId));
    expect(saved.map(row => row.sortOrder).sort()).toEqual([0, 1]);
    const resources = await database.select().from(schema.resourceTypes).where(eq(schema.resourceTypes.projectId, f.projectId));
    expect(resources.map(row => row.sortOrder).sort()).toEqual([0, 1]);
    const dimensionId = saved[0]!.dimensionId;
    await f.execute({ ...empty(), dimensionValues: [{ dimensionId, key: "Line C", label: "Line C" }], resourceTypes: [{ key: "admin", name: "Admin" }] });
    expect((await database.select().from(schema.projectDimensionValues).where(eq(schema.projectDimensionValues.projectId, f.projectId))).find(row => row.key === "Line C")?.sortOrder).toBe(2);
    expect((await database.select().from(schema.resourceTypes).where(eq(schema.resourceTypes.projectId, f.projectId))).find(row => row.key === "admin")?.sortOrder).toBe(2);
    const events = await database.select().from(schema.auditEvents).where(eq(schema.auditEvents.projectId, f.projectId));
    expect(events.filter(row => row.projectSequence === 2).map(row => row.eventType).sort()).toEqual(["TAG_CREATED", "DIMENSION_CREATED", "DIMENSION_CREATED", "DIMENSION_VALUE_CREATED", "DIMENSION_VALUE_CREATED", "RESOURCE_TYPE_CREATED", "RESOURCE_TYPE_CREATED", "DEPARTMENT_CREATED"].sort());
  });
  it("returns the created choice and records it under the chosen Change Set on an inline save", async () => {
    const f = await fixture();
    for (const [entityType, values] of [
      ["TAG", { ...empty(), tags: [{ category: "FEATURE", name: "New tag" }] }],
      ["RESOURCE_TYPE", { ...empty(), resourceTypes: [{ key: "new-resource", name: "New resource" }] }],
    ] as const) {
      const command = { action: "projectSetup.add", changeSetId: f.changeSetId, requestId: newUuidV7(), values, returnCreatedChoice: true };
      const result = await f.editing.execute(f.projectId, command, f.actor);
      if (!("entityId" in result)) throw new Error("Expected a vocabulary mutation receipt.");
      expect(result).toMatchObject({ entityType, replayed: false });
      expect(await f.editing.execute(f.projectId, command, f.actor)).toEqual({ ...result, replayed: true });
      const events = await database.select().from(schema.auditEvents).where(and(
        eq(schema.auditEvents.projectId, f.projectId), eq(schema.auditEvents.projectSequence, result.committedSequence),
      ));
      expect(events).toMatchObject([{ subjectType: entityType, subjectId: result.entityId, changeSetId: f.changeSetId }]);
    }
    expect(await f.state()).toMatchObject({ sequence: 3, receipts: 3, tags: 1, resources: 1 });
  });
  it("rejects request reuse with changed payload, command or project", async () => {
    const f = await fixture(), requestId = newUuidV7(), values = batch(); await f.execute(values, requestId);
    await expect(f.execute({ ...values, tags: [{ category: "FEATURE", name: "Changed" }] }, requestId)).rejects.toMatchObject({ httpStatus: 409 });
    await expect(f.projects.createTag({ projectId: f.projectId, changeSetId: f.changeSetId, actor: f.actor, requestId, category: "FEATURE", name: "Other" })).rejects.toMatchObject({ httpStatus: 409 });
    const other = await fixture(); await expect(other.execute(values, requestId)).rejects.toMatchObject({ httpStatus: 409 });
    const otherActor = { ...await f.projects.ensureLocalUser({ externalKey: newUuidV7(), name: "Other author" }), assurance: "LOCAL_UNVERIFIED" as const };
    await expect(f.editing.execute(f.projectId, { action: "projectSetup.add", requestId, changeSetId: f.changeSetId, values }, otherActor)).rejects.toMatchObject({ httpStatus: 409 });
  });
  it("rolls back every row when a late write fails after earlier inserts", async () => {
    const f = await fixture(), before = await f.state();
    let calls = 0;
    const original = ProjectService.prototype.recordAuditEvent;
    const spy = vi.spyOn(ProjectService.prototype, "recordAuditEvent").mockImplementation(function (this: ProjectService, ...args: Parameters<ProjectService["recordAuditEvent"]>) {
      if (++calls === 4) throw new Error("Injected late failure");
      return original.apply(this, args);
    });
    try { await expect(f.execute(batch())).rejects.toThrow("Injected late failure"); }
    finally { spy.mockRestore(); }
    expect(calls).toBe(4);
    expect(await f.state()).toEqual(before);
  });
  it("keeps the historical tags.normalized_name form so single-entry createTag still hits the unique constraint", async () => {
    const f = await fixture(), base = { projectId: f.projectId, changeSetId: f.changeSetId, actor: f.actor, category: "FEATURE", name: "Pilot  Line" };
    await f.projects.createTag({ ...base, requestId: newUuidV7() });
    const [stored] = await database.select().from(schema.tags).where(eq(schema.tags.projectId, f.projectId));
    expect(stored!.normalizedName).toBe("pilot  line");
    await expect(f.projects.createTag({ ...base, requestId: newUuidV7() })).rejects.toBeTruthy();
    expect((await f.state()).tags).toBe(1);
  });
  for (const [list, field] of [["tags", "name"], ["dimensions", "key"], ["dimensions", "name"], ["dimensionValues", "key"], ["dimensionValues", "label"], ["resourceTypes", "key"], ["resourceTypes", "name"]] as const) {
    it(`atomically rejects normalized ${list}.${field} duplicates in a batch and against existing entries`, async () => {
      const f = await fixture(); const initial = await f.state();
      const values = batch();
      // Make every tested comparison include case, whitespace and compatibility forms.
      if (list === "tags") values.tags = [{ category: "Feature", name: "Pilot Line" }, { category: "  ＦＥＡＴＵＲＥ ", name: " ＰＩＬＯＴ   LINE " }];
      else {
        const rows = values[list] as Array<Record<string, unknown>>;
        rows[0]![field] = "Pilot Line";
        rows[1]![field] = " ＰＩＬＯＴ   LINE ";
      }
      await expect(f.execute(values)).rejects.toMatchObject({ httpStatus: 422, details: { issues: expect.arrayContaining([expect.objectContaining({ path: ["values", list, 1, field] })]) } });
      expect(await f.state()).toEqual(initial);
      const good = batch();
      if (list === "tags") good.tags[0]!.name = "Pilot Line";
      else (good[list] as Array<Record<string, unknown>>)[0]![field] = "Pilot Line";
      await f.execute(good);
      const saved = await f.state();
      const duplicate = empty();
      if (list === "tags") duplicate.tags = [{ category: " feature ", name: " ＰＩＬＯＴ   LINE " }];
      if (list === "dimensions") duplicate.dimensions = [{ key: "other", name: "Other", isMultiValue: false, [field]: " ＰＩＬＯＴ   LINE " }];
      if (list === "resourceTypes") duplicate.resourceTypes = [{ key: "other", name: "Other", [field]: " ＰＩＬＯＴ   LINE " }];
      if (list === "dimensionValues") {
        const [dimension] = await database.select().from(schema.projectDimensions).where(and(eq(schema.projectDimensions.projectId, f.projectId), eq(schema.projectDimensions.key, "machine")));
        duplicate.dimensionValues = [{ dimensionId: dimension!.id, key: "Other", label: "Other", [field]: " ＰＩＬＯＴ   LINE " }];
      }
      await expect(f.execute(duplicate)).rejects.toMatchObject({ httpStatus: 422, details: { issues: expect.arrayContaining([expect.objectContaining({ path: ["values", list, 0, field] })]) } });
      expect(await f.state()).toEqual(saved);
    });
  }
  it("rejects foreign/unknown dimension, bad index, empty/201 entries, and closed Change Sets without writes", async () => {
    const f = await fixture(), other = await fixture();
    const foreign = await other.projects.createDimension({ projectId: other.projectId, changeSetId: other.changeSetId, requestId: newUuidV7(), actor: other.actor, key: "foreign", name: "Foreign", isMultiValue: false });
    const before = await f.state();
    for (const reference of [{ dimensionId: foreign.entityId }, { dimensionId: newUuidV7() }, { newDimensionIndex: 2 }]) {
      await expect(f.execute({ ...batch(), dimensionValues: [{ ...reference, key: "late", label: "Late" }] })).rejects.toMatchObject({ httpStatus: 422, details: { issues: expect.arrayContaining([expect.objectContaining({ path: ["values", "dimensionValues", 0, "dimensionId" in reference ? "dimensionId" : "newDimensionIndex"] })]) } });
      expect(await f.state()).toEqual(before);
    }
    for (const values of [empty(), { ...empty(), tags: Array.from({ length: 201 }, (_, i) => ({ category: "FEATURE", name: String(i) })) }]) {
      await expect(f.execute(values)).rejects.toHaveProperty("name", "ZodError"); expect(await f.state()).toEqual(before);
    }
    await pool.query("update change_sets set closed_at=now() where id=$1", [f.changeSetId]);
    await expect(f.execute(batch())).rejects.toMatchObject({ httpStatus: 422 }); expect(await f.state()).toEqual(before);
  });
  it("serializes concurrent duplicate batches and waits at the project lock before reading vocabulary", async () => {
    const f = await fixture();
    const outcomes = await Promise.allSettled([f.execute(batch()), f.execute(batch())]);
    expect(outcomes.filter(row => row.status === "fulfilled")).toHaveLength(1);
    expect(outcomes.find(row => row.status === "rejected")).toMatchObject({ reason: { httpStatus: 422 } });
    expect((await f.state()).sequence).toBe(2);
  });
  it("shares insertion and audit behavior with single-entry seed services", async () => {
    const f = await fixture(), base = { projectId: f.projectId, changeSetId: f.changeSetId, actor: f.actor };
    const dim = await f.projects.createDimension({ ...base, requestId: newUuidV7(), key: "machine", name: "Machine", isMultiValue: false });
    await f.projects.createDimensionValue({ ...base, requestId: newUuidV7(), dimensionId: dim.entityId, key: "A", label: "A", sortOrder: 5 });
    await new PlanningService(database).createResourceType({ ...base, requestId: newUuidV7(), key: "plc", name: "PLC", sortOrder: 7 });
    await f.execute({ ...empty(), dimensionValues: [{ dimensionId: dim.entityId, key: "B", label: "B" }], resourceTypes: [{ key: "sw", name: "Software" }] });
    expect((await database.select().from(schema.projectDimensionValues).where(eq(schema.projectDimensionValues.projectId, f.projectId))).find(row => row.key === "B")?.sortOrder).toBe(6);
    expect((await database.select().from(schema.resourceTypes).where(eq(schema.resourceTypes.projectId, f.projectId))).find(row => row.key === "sw")?.sortOrder).toBe(8);
  });
  function request(body: unknown, headers: Record<string, string> = {}) {
    return new Request("http://localhost/api/projects", { method: "POST", headers: { "Content-Type": "application/json", "X-ScopeSigma-Actor-Key": newUuidV7(), "X-ScopeSigma-Actor-Name": "Setup%20author", ...headers }, body: JSON.stringify(body) });
  }
  it("creates/replays over HTTP and maps normalized and concurrent code collisions to 409", async () => {
    const input = { requestId: newUuidV7(), code: `HTTP-${newUuidV7()}`, name: "HTTP test" };
    const actorKey = newUuidV7();
    const call = () => createProjectFromRequest(database, request(input, { "X-ScopeSigma-Actor-Key": actorKey }), input);
    const [created, concurrentReplay] = await Promise.all([call(), call()]);
    expect([created.replayed, concurrentReplay.replayed].sort()).toEqual([false, true]);
    expect(concurrentReplay).toEqual({ ...created, replayed: !created.replayed });
    expect(await call()).toEqual({ ...created, replayed: true });

    const projectId = created.projectId;
    const [project] = await database.select().from(schema.projects).where(eq(schema.projects.id, projectId));
    expect(project?.changeSequence).toBe(1);
    expect(created.committedSequence).toBe(1);
    const roots = await database.select().from(schema.scopeItems).where(eq(schema.scopeItems.projectId, projectId));
    const revisions = await database.select().from(schema.scopeItemRevisions).where(eq(schema.scopeItemRevisions.projectId, projectId));
    expect(roots).toEqual([expect.objectContaining({ currentRevisionId: revisions[0]?.id, lifecycleState: "ACTIVE" })]);
    expect(revisions).toEqual([expect.objectContaining({
      scopeItemId: roots[0]?.id, title: input.name, parentScopeItemId: null, nodeType: "GROUP", lifecycleState: "ACTIVE",
      revisionNumber: 1, projectSequence: 1, changeSetId: created.bootstrapChangeSetId,
    })]);
    const receipts = await database.select().from(schema.projectMutationRequests).where(eq(schema.projectMutationRequests.projectId, projectId));
    expect(receipts).toEqual([expect.objectContaining({ requestId: input.requestId, committedSequence: 1 })]);

    const audits = await database.select().from(schema.auditEvents).where(eq(schema.auditEvents.projectId, projectId));
    expect(audits).toEqual(expect.arrayContaining([expect.objectContaining({
      eventType: "SCOPE_ITEM_CREATED", subjectId: roots[0]?.id, subjectRevisionId: revisions[0]?.id,
      projectSequence: 1, changeSetId: created.bootstrapChangeSetId,
    })]));
    await expect(createProjectFromRequest(database, request(input, { "X-ScopeSigma-Actor-Key": actorKey }), { ...input, name: "Changed" })).rejects.toMatchObject({ httpStatus: 409, message: "This form already created a project. Reload ScopeΣ." });
    await expect(createProjectFromRequest(database, request(input), { ...input, name: "HTTP test" })).rejects.toMatchObject({ httpStatus: 409, message: "This form already created a project. Reload ScopeΣ." });
    const users = (await pool.query("select count(*) from users")).rows[0];
    await expect(createProjectFromRequest(database, request(input), { ...input, requestId: newUuidV7(), code: `  ${input.code.toLowerCase()}  ` })).rejects.toMatchObject({ code: "PROJECT_CODE_EXISTS", httpStatus: 409 });
    expect((await pool.query("select count(*) from users")).rows[0]).toEqual(users);
    const code = newUuidV7();
    const outcomes = await Promise.allSettled([1, 2].map(() => { const next = { ...input, requestId: newUuidV7(), code }; return createProjectFromRequest(database, request(next), next); }));
    expect(outcomes.filter(row => row.status === "fulfilled")).toHaveLength(1);
    expect(outcomes.find(row => row.status === "rejected")).toMatchObject({ reason: { code: "PROJECT_CODE_EXISTS", httpStatus: 409 } });
  });
  it("both routes reject missing/blank/invalid actors, non-JSON and cross-origin; invalid creates insert no users", async () => {
    const f = await fixture(), connect = vi.spyOn(client, "getDatabase").mockReturnValue(database);
    const before = (await pool.query("select count(*) from users")).rows[0];
    try {
      for (const route of [createRoute, editingRoute]) {
        const body = route === createRoute ? { requestId: newUuidV7(), code: newUuidV7(), name: "HTTP" } : { action: "projectSetup.add", requestId: newUuidV7(), changeSetId: f.changeSetId, values: batch() };
        for (const [headers, status] of [[{ "X-ScopeSigma-Actor-Key": "", "X-ScopeSigma-Actor-Name": "" }, 400], [{ "X-ScopeSigma-Actor-Name": "%20" }, 400], [{ "X-ScopeSigma-Actor-Key": "invalid" }, 400], [{ "X-ScopeSigma-Actor-Name": "%E0" }, 400], [{ "Content-Type": "text/plain" }, 415], [{ origin: "http://foreign.test" }, 403]] as const) {
          const response = await route(request(body, headers), { params: Promise.resolve({ projectId: f.projectId }) });
          expect(response.status).toBe(status);
        }
      }
      for (const body of [{}, { requestId: newUuidV7(), code: "x\u200b", name: "Name" }, { requestId: newUuidV7(), code: "Code", name: " ", extra: "x" }]) expect((await createRoute(request(body))).status).toBe(400);
      expect((await pool.query("select count(*) from users")).rows[0]).toEqual(before);
      const input = { requestId: newUuidV7(), code: newUuidV7(), name: "Route bootstrap" };
      expect(await (await createRoute(request(input))).json()).toMatchObject({ projectId: expect.any(String), committedSequence: 1, replayed: false });
    } finally { connect.mockRestore(); }
  });
});
