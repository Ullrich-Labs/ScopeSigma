import { readSyntheticRoot } from "@/application/synthetic-root";
import { HTTP_ROUTE_TEST_POOL_MAX } from "@/db/pool-limits";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { GET as health } from "@/app/api/health/route";
import { GET as listProjects, POST as createProject } from "@/app/api/projects/route";
import { GET as scopeSnapshot } from "@/app/api/projects/[projectId]/scope/route";
import { GET as scopeDetail } from "@/app/api/projects/[projectId]/scope/[scopeItemId]/route";
import { GET as editingSnapshot, POST as edit } from "@/app/api/projects/[projectId]/editing/route";
import { GET as visibilityHistory, POST as setVisibility } from "@/app/api/projects/[projectId]/visibility/route";
import { GET as listBaselines, POST as createBaseline } from "@/app/api/projects/[projectId]/baselines/route";
import { GET as baselineSnapshot } from "@/app/api/projects/[projectId]/baselines/[baselineId]/route";
import { GET as compareBaselines } from "@/app/api/projects/[projectId]/baselines/compare/route";
import { POST as preflight } from "@/app/api/projects/[projectId]/baselines/preflight/route";
import { GET as reportXlsx } from "@/app/api/projects/[projectId]/baselines/report/xlsx/route";
import { projectCreateResponse } from "@/application/project-create-http";
import { ProjectService } from "@/application/project-service";
import * as environment from "@/config/environment";
import * as client from "@/db/client";
import * as schema from "@/db/schema";
import { newUuidV7 } from "@/shared/uuid";
import { describeWithDatabase } from "../../tests/helpers/database-test";

// Route-handler wiring: the exported handlers run against the official test database
// through a mocked `getDatabase`, so status mapping, refusals and rollbacks are observed
// exactly as a browser request would see them.
const actorHeaders = (key = newUuidV7()) => ({ "X-ScopeSigma-Actor-Key": key, "X-ScopeSigma-Actor-Name": "Route%20coverage%20author" });
const post = (path: string, body: unknown, headers: Record<string, string> = {}) => new Request(`http://localhost${path}`, {
  method: "POST", headers: { "Content-Type": "application/json", ...actorHeaders(), ...headers }, body: typeof body === "string" ? body : JSON.stringify(body) });
const get = (path: string) => new Request(`http://localhost${path}`);
const params = <T extends Record<string, string>>(value: T) => ({ params: Promise.resolve(value) });
const errorOf = async (response: Response) => ((await response.json()) as { error: { code: string; message: string; retryable: boolean; details?: Record<string, unknown> } }).error;
const unknownId = "01900000-0000-7000-8000-000000000000";

const databaseDescribe = describeWithDatabase();
databaseDescribe("route handlers against the test database", () => {
  let pool: Pool; let database: client.ScopeSigmaDatabase;
  beforeAll(() => {
    pool = new Pool({ connectionString: process.env.TEST_DATABASE_URL, max: HTTP_ROUTE_TEST_POOL_MAX });
    database = drizzle({ client: pool, schema });
    vi.spyOn(client, "getDatabase").mockImplementation(() => database);
  });
  afterAll(async () => { vi.restoreAllMocks(); await pool.end(); });

  async function project() {
    const service = new ProjectService(database);
    const actor = { ...await service.ensureLocalUser({ externalKey: `routes-${newUuidV7()}`, name: "Route coverage author" }), assurance: "LOCAL_UNVERIFIED" as const };
    const created = await service.createProject({ requestId: newUuidV7(), actor, code: `ROUTES-${newUuidV7()}`, name: "Route coverage" });
    const state = async () => (await pool.query(`select (select change_sequence::int from projects where id=$1) as sequence,
      (select count(*)::int from scope_items where project_id=$1) as items,
      (select count(*)::int from scope_item_revisions where project_id=$1) as revisions,
      (select count(*)::int from change_sets where project_id=$1) as "changeSets",
      (select count(*)::int from baselines where project_id=$1) as baselines,
      (select count(*)::int from project_mutation_requests where project_id=$1) as receipts,
      (select count(*)::int from audit_events where project_id=$1) as audits`, [created.projectId])).rows[0] as { sequence: number; items: number; revisions: number; changeSets: number; baselines: number; receipts: number; audits: number };
    return { ...created, service, actor, state };
  }

  it("workspace reads refuse malformed identifiers and sequences, and map unknown items to 404", async () => {
    const f = await project(), path = `/api/projects/${f.projectId}/scope`;
    const list = await listProjects(new Request("http://localhost/api/projects"));
    expect(list.status).toBe(200);
    expect((await list.json() as { id: string }[]).some(row => row.id === f.projectId)).toBe(true);
    const snapshot = await scopeSnapshot(get(path), params({ projectId: f.projectId }));
    expect([snapshot.status, snapshot.headers.get("cache-control")]).toEqual([200, "no-store"]);
    expect(await snapshot.json()).toMatchObject({ sequence: 1 });
    for (const [request, projectId] of [[get(path), "not-a-uuid"], [get(`${path}?sequence=1&sequence=1`), f.projectId], [get(`${path}?sequence=-1`), f.projectId], [get(`${path}?sequence=01`), f.projectId]] as const) {
      const response = await scopeSnapshot(request, params({ projectId }));
      expect([response.status, (await errorOf(response)).code]).toEqual([400, "INVALID_REQUEST"]);
    }
    const missingSequence = await scopeDetail(get(`${path}/${unknownId}`), params({ projectId: f.projectId, scopeItemId: unknownId }));
    expect([missingSequence.status, (await errorOf(missingSequence)).message]).toEqual([400, "Provide one committed sequence."]);
    const missingItem = await scopeDetail(get(`${path}/${unknownId}?sequence=1`), params({ projectId: f.projectId, scopeItemId: unknownId }));
    expect([missingItem.status, (await errorOf(missingItem)).code]).toEqual([404, "NOT_FOUND"]);
  });

  it("visibility route replays one request id and refuses stale expectations without writing", async () => {
    const f = await project(), path = `/api/projects/${f.projectId}/visibility`, context = params({ projectId: f.projectId }), key = newUuidV7();
    const body = { requestId: newUuidV7(), hidden: true, expectedHidden: false };
    const hidden = await setVisibility(post(path, body, actorHeaders(key)), context);
    expect([hidden.status, await hidden.json()]).toEqual([200, expect.objectContaining({ committedSequence: 2, replayed: false })]);
    const state = await f.state();
    expect(await (await setVisibility(post(path, body, actorHeaders(key)), context)).json()).toMatchObject({ committedSequence: 2, replayed: true });
    const stale = await setVisibility(post(path, { ...body, requestId: newUuidV7() }), context);
    expect(stale.status).toBe(409);
    const foreign = await setVisibility(post(path, { ...body, requestId: newUuidV7(), hidden: false, expectedHidden: true }, { Origin: "http://foreign.test" }), context);
    expect([foreign.status, (await errorOf(foreign)).code]).toEqual([403, "EDITING_ORIGIN_REJECTED"]);
    expect(await f.state()).toEqual(state);
    expect(await (await visibilityHistory(get(path), context)).json()).toEqual([expect.objectContaining({ sequence: 2, hidden: true, name: "Route coverage author" })]);
  });

  it("project creation keeps a same-request-id race with other codes to one project and one idempotency 409", async () => {
    // Characterizes the service's existing receipt-key recovery (project-service createProject):
    // whichever interleaving happens, the loser is refused and only one project exists.
    const requestId = newUuidV7(), key = newUuidV7();
    const responses = await Promise.all(["A", "B"].map(suffix => createProject(post("/api/projects", { requestId, code: `RACE-${suffix}-${requestId}`, name: "Race" }, actorHeaders(key)))));
    const outcomes = await Promise.all(responses.map(async response => response.status === 200 ? 200 : [response.status, (await errorOf(response)).code]));
    expect(outcomes).toEqual(expect.arrayContaining([200, [409, "IDEMPOTENCY_KEY_REUSED"]]));
    expect((await pool.query("select count(*)::int as n from projects where code like $1", [`RACE-_-${requestId}`])).rows[0].n).toBe(1);
  });

  it("editing route replays one request id, refuses reuse with another payload, and rolls back failing writes", async () => {
    const f = await project(), path = `/api/projects/${f.projectId}/editing`, context = params({ projectId: f.projectId }), key = newUuidV7();
    const changeSet = { action: "changeSet.create", requestId: newUuidV7(), code: "ROUTE", reasonCode: "OTHER", internalReason: "Route replay", customerExplanation: null };
    const first = await edit(post(path, changeSet, actorHeaders(key)), context);
    expect(first.status).toBe(200);
    const created = await first.json() as { entityId: string; committedSequence: number; replayed: boolean };
    expect(created).toMatchObject({ committedSequence: 2, replayed: false });
    const afterFirst = await f.state();
    const replay = await edit(post(path, changeSet, actorHeaders(key)), context);
    expect(await replay.json()).toEqual({ ...created, replayed: true });
    expect(await f.state()).toEqual(afterFirst);
    const reused = await edit(post(path, { ...changeSet, internalReason: "Different payload" }, actorHeaders(key)), context);
    expect([reused.status, (await errorOf(reused)).code]).toEqual([409, "IDEMPOTENCY_KEY_REUSED"]);
    expect(await f.state()).toEqual(afterFirst);

    const bootstrapRoot = await readSyntheticRoot(f.service.database, f.projectId);
    const values = { nodeType: "GROUP", parentScopeItemId: bootstrapRoot.scopeItemId, title: "Route root", outlineCode: null, description: null, departmentId: null,
      statusCode: null, sortOrder: 0, tagIds: [], dimensionValueIds: [], resourceAssignments: [] };
    const root = await edit(post(path, { action: "scope.create", requestId: newUuidV7(), changeSetId: created.entityId, values }), context);
    expect(root.status).toBe(200);
    const rootId = (await root.json() as { entityId: string }).entityId;
    const before = await f.state();
    const stale = await edit(post(path, { action: "scope.revise", requestId: newUuidV7(), changeSetId: created.entityId, scopeItemId: rootId, baseRevisionId: unknownId, patch: { title: "Stale" } }), context);
    expect([stale.status, (await errorOf(stale)).code]).toEqual([409, "STALE_REVISION"]);
    // PostgreSQL rejects NUL in text (SQLSTATE 22021) after the transaction has started: 422, nothing kept.
    const invalid = await edit(post(path, { action: "scope.create", requestId: newUuidV7(), changeSetId: created.entityId, values: { ...values, parentScopeItemId: rootId, title: "Bad\u0000title" } }), context);
    expect([invalid.status, await errorOf(invalid)]).toEqual([422, expect.objectContaining({ code: "VALIDATION_FAILED", retryable: false,
      message: expect.stringContaining("The proposed values conflict with the project rules") })]);
    for (const [headers, status, code] of [[{ Origin: "http://foreign.test" }, 403, "EDITING_ORIGIN_REJECTED"], [{ "Sec-Fetch-Site": "cross-site" }, 403, "EDITING_ORIGIN_REJECTED"], [{ "Content-Type": "text/plain" }, 415, "EDITING_JSON_REQUIRED"]] as const) {
      const refused = await edit(post(path, { ...changeSet, requestId: newUuidV7() }, headers), context);
      expect([refused.status, (await errorOf(refused)).code]).toEqual([status, code]);
    }
    const malformed = await edit(post(path, "{"), context);
    expect([malformed.status, (await errorOf(malformed)).code]).toEqual([400, "INVALID_REQUEST"]);
    expect(await f.state()).toEqual(before);
    const child = await edit(post(path, { action: "scope.create", requestId: newUuidV7(), changeSetId: created.entityId, values: { ...values, parentScopeItemId: rootId, title: "Route child" } }), context);
    const childId = (await child.json() as { entityId: string }).entityId;
    const afterChild = await f.state();
    const preview = await edit(post(path, { action: "retirement.preview", rootScopeItemId: rootId }), context);
    expect(await preview.json()).toMatchObject({ kind: "retirement.preview", rootScopeItemId: rootId, items: expect.arrayContaining([expect.objectContaining({ id: rootId }), expect.objectContaining({ id: childId, title: "Route child" })]) });
    const unknownRoot = await edit(post(path, { action: "retirement.preview", rootScopeItemId: unknownId }), context);
    expect([unknownRoot.status, (await errorOf(unknownRoot)).code]).toEqual([404, "NOT_FOUND"]);
    expect(await f.state()).toEqual(afterChild);
    const read = await editingSnapshot(get(path), context);
    expect(read.status).toBe(200);
    expect((await read.json() as { items: { id: string; values: { title: string } }[] }).items.find(item => item.id === rootId)?.values.title).toBe("Route root");
  });

  it("baseline routes refuse foreign or non-JSON writes, stale/duplicate sequences and invalid characters without writes", async () => {
    const f = await project(), base = `/api/projects/${f.projectId}/baselines`, context = params({ projectId: f.projectId });
    for (const [headers, status, code] of [[{ Origin: "https://evil.test" }, 403, "BASELINE_ORIGIN_REJECTED"], [{ "Sec-Fetch-Site": "same-site" }, 403, "BASELINE_ORIGIN_REJECTED"], [{ "Content-Type": "text/plain" }, 415, "BASELINE_JSON_REQUIRED"]] as const) {
      for (const handler of [preflight, createBaseline]) {
        const refused = await handler(post(`${base}/preflight`, { name: "Refused", observedSequence: 1 }, headers), context);
        expect([refused.status, (await errorOf(refused)).code]).toEqual([status, code]);
      }
    }
    const checked = await preflight(post(`${base}/preflight`, {}), context);
    expect([checked.status, (await checked.json() as { issues: unknown[] }).issues]).toEqual([200, []]);
    const before = await f.state();
    // PostgreSQL rejects NUL in text (SQLSTATE 22021) at the insert; this used to answer a retryable 503.
    const invalid = await createBaseline(post(base, { name: "Bad\u0000name", observedSequence: before.sequence }), context);
    expect([invalid.status, await errorOf(invalid)]).toEqual([422, { code: "VALIDATION_FAILED", retryable: false,
      message: "The submitted values conflict with the project rules. Check the name and version label, then retry." }]);
    const stale = await createBaseline(post(base, { name: "Stale", observedSequence: before.sequence + 1 }), context);
    expect([stale.status, (await errorOf(stale)).code]).toEqual([409, "STALE_REVISION"]);
    const extra = await createBaseline(post(base, { name: "Extra", observedSequence: before.sequence, unexpected: true }), context);
    expect([extra.status, (await errorOf(extra)).code]).toEqual([400, "INVALID_REQUEST"]);
    expect(await f.state()).toEqual(before);

    const created = await createBaseline(post(base, { name: "Route baseline", versionLabel: null, observedSequence: before.sequence }), context);
    expect(created.status).toBe(200);
    const baselineId = (await created.json() as { baselineId: string }).baselineId;
    expect(baselineId).toEqual(expect.any(String));
    const duplicate = await createBaseline(post(base, { name: "Again", observedSequence: before.sequence }), context);
    expect([duplicate.status, (await errorOf(duplicate)).code]).toEqual([409, "STALE_REVISION"]);
    expect(await f.state()).toEqual({ ...before, baselines: 1 });

    const listed = await listBaselines(get(base), context);
    expect((await listed.json() as { baselines: { id: string }[] }).baselines.map(row => row.id)).toEqual([baselineId]);
    const snapshot = await baselineSnapshot(get(`${base}/${baselineId}`), params({ projectId: f.projectId, baselineId }));
    expect(snapshot.status).toBe(200);
    const missing = await baselineSnapshot(get(`${base}/${unknownId}`), params({ projectId: f.projectId, baselineId: unknownId }));
    expect([missing.status, (await errorOf(missing)).code]).toEqual([404, "NOT_FOUND"]);
    const foreignProject = await baselineSnapshot(get(`${base}/${baselineId}`), params({ projectId: (await project()).projectId, baselineId }));
    expect(foreignProject.status).toBe(404);

    const compare = await compareBaselines(get(`${base}/compare?a=${baselineId}&b=${baselineId}`), context);
    expect(compare.status).toBe(200);
    for (const query of [`a=${baselineId}`, `a=${baselineId}&b=${baselineId}&metric=NOPE`]) {
      const refused = await compareBaselines(get(`${base}/compare?${query}`), context);
      expect([refused.status, (await errorOf(refused)).code]).toEqual([400, "INVALID_REQUEST"]);
    }
    const workbook = await reportXlsx(get(`${base}/report/xlsx?a=${baselineId}&b=${baselineId}&levels=all`), context);
    expect([workbook.status, workbook.headers.get("content-type"), workbook.headers.get("cache-control")])
      .toEqual([200, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "no-store"]);
    expect(Buffer.from(await workbook.arrayBuffer()).subarray(0, 2).toString()).toBe("PK");
    for (const [query, status] of [[`a=${baselineId}&b=${baselineId}&levels=9`, 400], [`a=${baselineId}&b=${unknownId}`, 404]] as const) {
      const refused = await reportXlsx(get(`${base}/report/xlsx?${query}`), context);
      expect(refused.status).toBe(status);
    }
  });

  it("project creation maps a real PostgreSQL data error object to a non-retryable 422", async () => {
    // A real driver error (SQLSTATE 22021) as it would surface from a failed insert.
    const realError = await pool.query("select $1::text", ["a\u0000b"]).then(() => undefined, (error: unknown) => error);
    expect(realError).toMatchObject({ code: "22021" });
    const mapped = await projectCreateResponse(async () => { throw realError; });
    expect([mapped.status, await errorOf(mapped)]).toEqual([422, expect.objectContaining({ code: "VALIDATION_FAILED", retryable: false })]);
  });

  it("health reports configured, unconfigured and unavailable databases", async () => {
    const env = vi.spyOn(environment, "readEnvironment");
    try {
      env.mockReturnValue({ DATABASE_URL: process.env.TEST_DATABASE_URL } as ReturnType<typeof environment.readEnvironment>);
      const pooled = vi.spyOn(client, "getDatabasePool").mockReturnValue(pool);
      expect(await (await health()).json()).toMatchObject({ status: "ok", database: { configured: true, status: "available" } });
      pooled.mockReturnValue({ query: () => Promise.reject(new Error("Connection terminated unexpectedly")) } as unknown as Pool);
      const down = await health();
      expect([down.status, down.headers.get("cache-control"), await down.json()]).toEqual([503, "no-store", expect.objectContaining({ status: "unavailable", database: { configured: true, status: "unavailable" } })]);
      pooled.mockRestore();
      env.mockReturnValue({} as ReturnType<typeof environment.readEnvironment>);
      expect(await (await health()).json()).toMatchObject({ status: "ok", database: { configured: false, status: "not_configured" } });
    } finally { env.mockRestore(); }
  });
});

describe("route handlers when the database is unavailable", () => {
  afterEach(() => vi.restoreAllMocks());
  it("answers retryable 503s without leaking connection details", async () => {
    vi.spyOn(client, "getDatabase").mockImplementation(() => { throw Object.assign(new Error("connect ECONNREFUSED postgres://user:secret@db"), { code: "ECONNREFUSED" }); });
    const projectId = newUuidV7(), context = params({ projectId });
    const responses: [Response, string][] = [
      [await scopeSnapshot(get(`/api/projects/${projectId}/scope`), context), "WORKSPACE_UNAVAILABLE"],
      [await editingSnapshot(get(`/api/projects/${projectId}/editing`), context), "EDITING_UNAVAILABLE"],
      [await edit(post(`/api/projects/${projectId}/editing`, { action: "changeSet.create", requestId: newUuidV7(), code: null, reasonCode: "OTHER", internalReason: "Down", customerExplanation: null }), context), "EDITING_UNAVAILABLE"],
      [await listBaselines(get(`/api/projects/${projectId}/baselines`), context), "BASELINES_UNAVAILABLE"],
      [await reportXlsx(get(`/api/projects/${projectId}/baselines/report/xlsx?a=${projectId}&b=${projectId}`), context), "BASELINES_UNAVAILABLE"],
      [await createProject(post("/api/projects", { requestId: newUuidV7(), code: `DOWN-${newUuidV7()}`, name: "Down" })), "PROJECT_CREATE_UNAVAILABLE"],
    ];
    for (const [response, code] of responses) {
      const text = await response.text();
      expect([response.status, JSON.parse(text).error]).toEqual([503, expect.objectContaining({ code, retryable: true })]);
      expect(text).not.toContain("secret");
    }
  });
});
