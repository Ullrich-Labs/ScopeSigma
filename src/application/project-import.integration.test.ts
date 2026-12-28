import { TEST_FIXTURE_POOL_MAX } from "@/db/pool-limits";
import { readFileSync } from "node:fs";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import type { ScopeSigmaDatabase, ScopeSigmaTransaction } from "@/db/client";
import * as schema from "@/db/schema";
import { ProjectExportService } from "@/application/project-export-service";
import { ProjectService } from "@/application/project-service";
import { ProjectImportService, type ImportCommitInput } from "@/application/project-import-service";
import { createApprovedLegacyDefinitions } from "@/application/legacy-definitions";
import { BaselineService } from "@/application/baseline-service";
import { createProjectFromRequest } from "@/application/project-create-http";
import { handleProjectImport } from "@/application/project-import-http";
import * as transferAnalysis from "@/domain/project-transfer/analyze";
import * as creationLocks from "@/application/project-creation-lock";
import { transferFixture, transferWorkPackage } from "@/domain/project-transfer/fixtures";
import type { ProjectTransferDocument, TransferGroup, TransferPhase, TransferWorkPackage } from "@/contracts/project-transfer";
import { newUuidV7 } from "@/shared/uuid";
import { requireDatabase } from "../../tests/helpers/database-test";
requireDatabase(["TEST_DATABASE_URL"]);

const example = readFileSync("docs/templates/ai-project-intake/example-project-intake-1.0.json", "utf8");
describe.sequential("project transfer atomic import", () => {
  let pool: Pool, database: ScopeSigmaDatabase, service: ProjectImportService, actor: { userId: string; assurance: "LOCAL_UNVERIFIED" };
  beforeAll(() => { pool = new Pool({ connectionString: process.env.TEST_DATABASE_URL, max: TEST_FIXTURE_POOL_MAX }); database = drizzle({ client: pool, schema }); service = new ProjectImportService(database); });
  beforeEach(async () => {
    await pool.query("truncate projects, users, calculation_model_families, lookup_sets restart identity cascade");
    const user = await new ProjectService(database).ensureLocalUser({ externalKey: "import-test", name: "Import tester" }); actor = { ...user, assurance: "LOCAL_UNVERIFIED" };
  });
  afterAll(async () => { await pool.end(); });
  async function command(content = JSON.stringify(transferFixture()), code?: string): Promise<ImportCommitInput> {
    const p = await service.preview({ content, ...(code ? { code } : {}) });
    expect(p.errors).toEqual([]);
    return { content, requestId: newUuidV7(), actor, sha256: p.sha256, fingerprint: p.fingerprint, acknowledgedWarningIds: p.warnings.map(w => w.id), code: p.project!.code, name: p.project!.name, changeSet: p.changeSet ?? { reasonCode: "OTHER", internalReason: "Test import" } };
  }
  async function allCounts() {
    const { rows } = await pool.query<{ tablename: string }>("select tablename from pg_tables where schemaname = 'public' order by tablename");
    return Promise.all(rows.map(async r => [r.tablename, (await pool.query(`select count(*)::int as n from "${r.tablename.replaceAll('"', '""')}"`)).rows[0].n]));
  }
  it("round trips exact actual hours in format 1.2", async () => {
    const fixture = transferFixture(); (fixture.scope!.children![0] as TransferWorkPackage).actualEffortHours = "12.500001";
    const first = await service.commit(await command(JSON.stringify(fixture)));
    const exported = (await new ProjectExportService(database).export(first.projectId)).document;
    expect((exported.scope!.children![0] as TransferWorkPackage).actualEffortHours).toBe("12.500001");
    const second = await service.commit(await command(JSON.stringify(exported), "ROUNDTRIP"));
    const again = (await new ProjectExportService(database).export(second.projectId)).document;
    expect((again.scope!.children![0] as TransferWorkPackage).actualEffortHours).toBe("12.500001");
  });
  it("round trips completion in format 1.4 and keeps it absent from a 1.3 file (ADR-104)", async () => {
    const fixture = transferFixture(); Object.assign(fixture.scope!.children![0]!, { completionPercent: "40.5", contractType: "FIXED_PRICE" });
    const first = await service.commit(await command(JSON.stringify(fixture), "COMPLETE-1"));
    const exported = (await new ProjectExportService(database).export(first.projectId)).document;
    expect(exported.scope!.children![0]).toMatchObject({ completionPercent: "40.5", contractType: "FIXED_PRICE" });
    const second = await service.commit(await command(JSON.stringify(exported), "COMPLETE-2"));
    expect((await new ProjectExportService(database).export(second.projectId)).document.scope!.children![0]).toMatchObject({ completionPercent: "40.5", contractType: "FIXED_PRICE" });
    const older = transferFixture() as unknown as Record<string, unknown>; older.formatVersion = "1.3";
    const third = await service.commit(await command(JSON.stringify(older), "COMPLETE-3"));
    expect(((await new ProjectExportService(database).export(third.projectId)).document.scope!.children![0] as TransferWorkPackage).completionPercent).toBeNull();
  });
  it("loads the 1.0 example with W6, provenance, one sequence and no BOOTSTRAP", async () => {
    const p = await service.preview({ content: example }); expect(p.warnings.map(w => w.id)).toContain("W6:/formatVersion");
    const input = await command(example), r = await service.commit(input);
    expect(r.committedSequence).toBe(1);
    const [fileChange] = await database.select().from(schema.changeSets);
    expect(fileChange!.closedAt).toBeInstanceOf(Date); expect(fileChange!.closedAt).toEqual(fileChange!.createdAt);
    expect((await database.select().from(schema.changeSets)).map(c => [c.code, c.sourceType, c.sourceReference])).toEqual([["IMPORT", "MANUAL", `project-transfer:sha256:${input.sha256}`]]);
    const events = await database.select().from(schema.auditEvents);
    expect(events.filter(row => row.eventType === "PROJECT_IMPORTED")).toHaveLength(1);
    expect(events.every(row => ["PROJECT_IMPORTED", "TAG_CREATED", "DIMENSION_VALUE_CREATED", "RESOURCE_TYPE_CREATED", "DEPARTMENT_CREATED"].includes(row.eventType))).toBe(true);
    expect(events.filter(row => row.eventType !== "PROJECT_IMPORTED")).toHaveLength((await database.select().from(schema.tags)).length + (await database.select().from(schema.projectDimensionValues)).length + (await database.select().from(schema.resourceTypes)).length + (await database.select().from(schema.departments)).length);
    expect((await database.select().from(schema.projects))[0]!.changeSequence).toBe(1);
    const [receipt] = await database.select().from(schema.projectMutationRequests); expect(receipt!.requestPayloadJson).not.toHaveProperty("content");
  });
  it("loads the 1.1 transfer example acknowledging exactly W5 for remote diagnostics", async () => {
    const content = readFileSync("docs/templates/ai-project-intake/example-project-transfer.json", "utf8").replace('"formatVersion": "1.5"', '"formatVersion": "1.1"');
    const preview = await service.preview({ content });
    expect(preview.errors).toEqual([]);
    expect(preview.warnings.map(warning => warning.id)).toEqual(["W5:scope:remote-diagnostics"]);
    const input = await command(content);
    expect(input.acknowledgedWarningIds).toEqual(["W5:scope:remote-diagnostics"]);
    const result = await service.commit(input);
    const preflight = await new BaselineService(database).preflight(result.projectId);
    expect(preflight.valid).toBe(false);
    expect(preflight.issues).toEqual([expect.objectContaining({ code: "WORK_PACKAGE_ESTIMATE_MISSING", message: expect.stringContaining("Remote diagnostics") })]);
  });
  it("preview writes no table rows including users, with a new header-only actor", async () => {
    const before = await allCounts();
    const response = await handleProjectImport(() => database, new Request("http://localhost/api/projects/import/preview", { method: "POST", headers: { "content-type": "application/json", "X-ScopeSigma-Actor-Key": newUuidV7(), "X-ScopeSigma-Actor-Name": "Preview%20only", "content-length": String(Buffer.byteLength(JSON.stringify({ content: example }))) }, body: JSON.stringify({ content: example }) }), "preview");
    expect(response.status).toBe(200); expect(await allCounts()).toEqual(before);
  });
  it("binds bytes, fingerprint and exact warning ids", async () => {
    const input = await command(example);
    const analyze = vi.spyOn(transferAnalysis, "analyzeProjectTransfer").mockImplementation(() => {
      throw new Error("SHA must precede analysis");
    });
    try {
      await expect(service.commit({ ...input, sha256: "0".repeat(64) })).rejects.toMatchObject({ code: "IMPORT_PREVIEW_STALE", httpStatus: 409 });
      expect(analyze).not.toHaveBeenCalled();
    } finally { analyze.mockRestore(); }
    await expect(service.commit({ ...input, fingerprint: "0".repeat(64) })).rejects.toMatchObject({ code: "IMPORT_PREVIEW_STALE" });
    await expect(service.commit({ ...input, acknowledgedWarningIds: [] })).rejects.toMatchObject({ code: "IMPORT_WARNINGS_CHANGED" });
    await expect(service.commit({ ...input, acknowledgedWarningIds: [...input.acknowledgedWarningIds, "W3:extra"] })).rejects.toMatchObject({ code: "IMPORT_WARNINGS_CHANGED" });
    expect(await database.select().from(schema.projects)).toHaveLength(0);
  });
  it.each(["code", "name"] as const)("preview and commit reject invalid effective %s with E2", async field => {
    for (const override of [false, true]) {
      const doc = transferFixture(); if (!override) doc.project[field] = "invisible\u200btext";
      const content = JSON.stringify(doc), identity = { ...doc.project, ...(override ? { [field]: "bad\nvalue" } : {}) };
      const preview = await service.preview({ content, ...(override ? identity : {}) });
      expect(preview.errors).toEqual(expect.arrayContaining([expect.objectContaining({ rule: "E2", path: `/project/${field}` })]));
      await expect(service.commit({ content, ...identity, actor, requestId: newUuidV7(), sha256: preview.sha256, fingerprint: preview.fingerprint, acknowledgedWarningIds: [], changeSet: { reasonCode: "OTHER", internalReason: "Test" } })).rejects.toMatchObject({ code: "VALIDATION_FAILED", details: { issues: expect.arrayContaining([expect.objectContaining({ path: [field] })]) } });
      expect(await database.select().from(schema.projects)).toHaveLength(0);
    }
  });
  it("keeps commit diagnostic messages and paths capped per ID", async () => {
    const doc = transferFixture(); (doc.scope!.children![0] as TransferWorkPackage).estimate!.phaseAllocation.rows = Array.from({ length: 2000 }, (_, i) => ({ phase: `missing-${i}`, value: "0" }));
    const content = JSON.stringify(doc), preview = await service.preview({ content });
    const error = await service.commit({ content, ...doc.project, actor, requestId: newUuidV7(), sha256: preview.sha256, fingerprint: preview.fingerprint, acknowledgedWarningIds: [], changeSet: { reasonCode: "OTHER", internalReason: "Test" } }).catch(error => error);
    expect(error.code).toBe("VALIDATION_FAILED"); expect(error.details.issues).toHaveLength(preview.errors.length);
    expect(error.details.issues.find((issue: { rule: string }) => issue.rule === "E4").paths).toHaveLength(20);
  });
  it("truncated warning previews cannot commit even when every visible warning is acknowledged", async () => {
    const doc = transferFixture(); doc.scope!.children = Array.from({ length: 600 }, (_, i) => ({ ref: `s-${i}`, type: "WORK_PACKAGE", title: "Missing estimate" }));
    const content = JSON.stringify(doc), preview = await service.preview({ content });
    expect(preview.truncatedIssueCount).toBeGreaterThan(0);
    await expect(service.commit({ content, ...doc.project, actor, requestId: newUuidV7(), sha256: preview.sha256, fingerprint: preview.fingerprint, acknowledgedWarningIds: preview.warnings.map(w => w.id), changeSet: { reasonCode: "OTHER", internalReason: "Test" } })).rejects.toMatchObject({ code: "VALIDATION_FAILED" });
    expect(await database.select().from(schema.projects)).toHaveLength(0);
  });
  it("shows a duplicate project code alongside capped warnings without a 501st issue", async () => {
    const d = transferFixture();
    await new ProjectService(database).createProject({ requestId: newUuidV7(), actor, code: d.project.code, name: d.project.name });
    d.scope!.children = Array.from({ length: 600 }, (_, i) => ({ ref: `w-${i}`, type: "WORK_PACKAGE", title: "Missing estimate" }));
    const preview = await service.preview({ content: JSON.stringify(d) });
    expect(preview.errors.map(e => e.id)).toContain("E2:/project/code");
    expect(preview.errors.map(e => e.id)).toContain("E13:/issues");
    expect(preview.errors.length + preview.warnings.length).toBe(500);
    expect(preview.truncatedIssueCount).toBe(102);
  });
  it("keeps a duplicate project code visible when exactly 499 issues already fill the list", async () => {
    const d = transferFixture(), children = (length: number) => Array.from({ length }, (_, i) => ({ ref: `b-${i}`, type: "WORK_PACKAGE" as const, title: "Missing estimate" }));
    d.scope!.children = children(400);
    const before = await service.preview({ content: JSON.stringify(d) });
    d.scope!.children = children(400 + 499 - (before.errors.length + before.warnings.length));
    const filled = await service.preview({ content: JSON.stringify(d) });
    expect(filled.errors.length + filled.warnings.length).toBe(499);
    expect(filled.errors.map(e => e.id)).not.toContain("E13:/issues");
    await new ProjectService(database).createProject({ requestId: newUuidV7(), actor, code: d.project.code, name: d.project.name });
    const preview = await service.preview({ content: JSON.stringify(d) });
    expect(preview.errors.map(e => e.id)).toContain("E2:/project/code");
    expect(preview.errors.length + preview.warnings.length).toBeLessThanOrEqual(500);
  });
  it("replays a lost response before analysis even though the code now exists", async () => {
    const input = await command(), first = await service.commit(input);
    const previewSpy = vi.spyOn(transferAnalysis, "analyzeProjectTransfer").mockImplementation(() => { throw new Error("Replay must precede analysis"); });
    expect(await service.commit(input)).toEqual({ ...first, replayed: true }); expect(previewSpy).not.toHaveBeenCalled(); previewSpy.mockRestore();
    await expect(service.commit({ ...input, name: "Changed payload" })).rejects.toMatchObject({ code: "IDEMPOTENCY_KEY_REUSED" });
    await expect(service.commit({ ...input, content: input.content + " " })).rejects.toMatchObject({ code: "IDEMPOTENCY_KEY_REUSED" });
    await expect(new ProjectService(database).createProject({ requestId: input.requestId, actor, code: input.code, name: input.name })).rejects.toMatchObject({ code: "IDEMPOTENCY_KEY_REUSED" });
    const other = await new ProjectService(database).createProject({ requestId: newUuidV7(), actor, code: "OTHER", name: "Other" });
    const [receipt] = await database.select().from(schema.projectMutationRequests).where(eq(schema.projectMutationRequests.projectId, other.projectId));
    await expect(service.commit({ ...input, requestId: receipt!.requestId })).rejects.toMatchObject({ code: "IDEMPOTENCY_KEY_REUSED" });
  });
  it("replays a concurrent same-request commit when the advisory code check sees its new project", async () => {
    const input = await command(), check = creationLocks.requireUnusedProjectCode;
    let first: Awaited<ReturnType<ProjectImportService["commit"]>> | undefined;
    let committedCounts: Awaited<ReturnType<typeof allCounts>> | undefined;
    const spy = vi.spyOn(creationLocks, "requireUnusedProjectCode").mockImplementationOnce(async (...args) => {
      first = await new ProjectImportService(database).commit(input);
      committedCounts = await allCounts();
      return check(...args);
    });
    try {
      const result = await service.commit(input);
      expect(first).toBeDefined();
      expect(result).toEqual({ ...first, replayed: true });
      expect(await allCounts()).toEqual(committedCounts);
    } finally { spy.mockRestore(); }
  });
  it("rolls back every project row after an injected failure following inserts", async () => {
    const input = await command(); await createApprovedLegacyDefinitions(database, actor); const before = await allCounts();
    let inserts = 0;
    const broken = new Proxy(database, { get(target, property, receiver) {
      if (property !== "transaction") return Reflect.get(target, property, receiver);
      return (action: (tx: ScopeSigmaTransaction) => Promise<unknown>, options: Parameters<ScopeSigmaDatabase["transaction"]>[1]) => target.transaction(tx => action(new Proxy(tx, { get(t, p, r) {
        if (p === "insert") return (table: unknown) => { inserts++; if (table === schema.estimateComponents) throw new Error("Injected after estimate revisions"); return t.insert(table as typeof schema.projects); };
        return Reflect.get(t, p, r);
      } })), options);
    } });
    await expect(new ProjectImportService(broken).commit(input)).rejects.toThrow("Injected"); expect(inserts).toBeGreaterThan(8); expect(await allCounts()).toEqual(before);
  });
  it("HTTP duplicate-code refusal does not bootstrap definitions or write any rows", async () => {
    const input = await command();
    const projects = new ProjectService(database);
    await projects.createProject({ actor, requestId: newUuidV7(), code: "ｉｍｐｏｒｔ-ＴＥＳＴ", name: "Existing" });
    const preview = await service.preview({ content: input.content });
    expect(preview.errors).toContainEqual(expect.objectContaining({ id: "E2:/project/code" }));
    // Actor resolution stays as established by ADR-044; provision this fresh
    // browser actor before measuring the service's side effects.
    const actorKey = newUuidV7();
    await projects.ensureLocalUser({ externalKey: `browser:${actorKey}`, name: "Refused importer" });
    const { actor: attribution, ...body } = input; void attribution;
    const json = JSON.stringify(body), before = await allCounts();
    const response = await handleProjectImport(() => database, new Request("http://localhost/api/projects/import/commit", { method: "POST", headers: {
      "content-type": "application/json", "content-length": String(Buffer.byteLength(json)),
      "X-ScopeSigma-Actor-Key": actorKey, "X-ScopeSigma-Actor-Name": "Refused%20importer",
    }, body: json }), "commit");
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error: { code: "PROJECT_CODE_EXISTS" } });
    const creator = new Request("http://localhost/api/projects", { headers: {
      "X-ScopeSigma-Actor-Key": actorKey, "X-ScopeSigma-Actor-Name": "Refused%20importer",
    } });
    await expect(createProjectFromRequest(database, creator, { requestId: newUuidV7(), code: input.code, name: "Another" }))
      .rejects.toMatchObject({ code: "PROJECT_CODE_EXISTS", httpStatus: 409 });
    await expect(projects.createProject({ actor, requestId: newUuidV7(), code: input.code, name: "Another" }))
      .rejects.toMatchObject({ code: "PROJECT_CODE_EXISTS", httpStatus: 409 });
    expect(await allCounts()).toEqual(before);
  });
  it("returns a retryable busy response on the code lock for create and import", async () => {
    const input = await command(); const client = await pool.connect();
    await client.query("begin"); await client.query("select pg_advisory_xact_lock(hashtext('scopesigma/project-code:import-test'))");
    try {
      await expect(new ProjectImportService(database, { lockTimeoutMs: 20 }).commit(input)).rejects.toMatchObject({ code: "PROJECT_CREATE_BUSY", httpStatus: 503, retryable: true });
      await expect(new ProjectService(database, { lockTimeoutMs: 20 }).createProject({ actor, requestId: newUuidV7(), code: "ｉｍｐｏｒｔ-ＴＥＳＴ", name: "Busy" })).rejects.toMatchObject({ code: "PROJECT_CREATE_BUSY" });
    } finally { await client.query("rollback"); client.release(); }
  });
  it("requires W3 for a legacy v1 mismatch then redistributes and passes baseline preflight", async () => {
    const d = transferFixture(), wp = d.scope!.children![0] as TransferWorkPackage;
    wp.estimate = { model: "legacy_psp", calculatorVersion: "260722-v1", inputs: { workPackageType: "PLC SW/HW Configuration", sizeOrDirectHours: "M", commercialMode: "EFFORT_DRIVEN" }, calculated: { expectedEffortHours: "3", contingencyHours: "0", commercialBufferHours: "0", quotedEffortHours: "3" }, phaseAllocation: { mode: "HOURS", rows: [{ phase: "design", value: "1" }, { phase: "test", value: "2" }] } };
    const preview = await service.preview({ content: JSON.stringify(d) });
    const input = await command(JSON.stringify(d)); expect(input.acknowledgedWarningIds).toContain("W3:scope:work");
    await expect(service.commit({ ...input, acknowledgedWarningIds: [] })).rejects.toMatchObject({ code: "IMPORT_WARNINGS_CHANGED" });
    const r = await service.commit(input); const preflight = await new BaselineService(database).preflight(r.projectId); expect(preflight.issues).toEqual([]);
    const rows = await database.select({ phase: schema.phaseRevisions.name, hours: schema.phaseAllocations.resolvedHours, basis: schema.phaseAllocations.basisValue }).from(schema.phaseAllocations)
      .innerJoin(schema.phaseRevisions, eq(schema.phaseRevisions.id, schema.phaseAllocations.phaseRevisionId));
    expect(rows).toHaveLength(preview.calculationDifferences[0]!.allocations.length);
    for (const allocation of preview.calculationDifferences[0]!.allocations) {
      const phase = d.phases!.find(p => p.ref === allocation.phase)!;
      expect(rows.find(row => row.phase === phase.name)).toEqual({ phase: phase.name, hours: allocation.afterHours, basis: allocation.afterHours });
    }
    const sums = await database.execute(sql`select (select sum(resolved_hours) from phase_allocations) = (select expected_effort_hours from estimate_revisions) as exact`); expect(sums.rows[0]!.exact).toBe(true);
    expect(await database.select().from(schema.estimateRevisionLookupVersions)).toHaveLength(2);
  });
  it("preserves vocabulary UUID order and handles an association-heavy complete file", async () => {
    const d = transferFixture(); d.tags = Array.from({ length: 300 }, (_, i) => ({ category: "FEATURE", name: `Tag ${i}` })); d.dimensions = Array.from({ length: 20 }, (_, i) => ({ key: `d-${i}`, name: `Dimension ${i}`, isMultiValue: true, values: [{ key: "v", label: "Value" }] }));
    d.scope!.children = Array.from({ length: 100 }, (_, i) => ({ ...transferWorkPackage(`s-${i}`), tags: d.tags, dimensionValues: d.dimensions!.map(d => ({ dimension: d.key, value: "v" })), resources: [{ resourceType: "PLC", phase: "design", percent: "125" }] }));
    const r = await service.commit(await command(JSON.stringify(d)));
    expect((await database.select().from(schema.tags).orderBy(schema.tags.id)).map(t => t.name)).toEqual(d.tags.map(t => t.name));
    expect((await database.select().from(schema.projectDimensions).orderBy(schema.projectDimensions.id)).map(t => t.key)).toEqual(d.dimensions.map(t => t.key));
    expect(await database.select().from(schema.scopeItemRevisionTags)).toHaveLength(30000); expect((await new BaselineService(database).preflight(r.projectId)).valid).toBe(true);
  }, 15000);
  it("preserves the externally broadened legacy text contract without setup-screen limits", async () => {
    const d = transferFixture(), wp = d.scope!.children![0] as TransferWorkPackage;
    wp.title = "Title".repeat(121); wp.outlineCode = "  1.2  ";
    d.tags = [{ category: "Category".repeat(15), name: "Tag".repeat(75) }]; wp.tags = d.tags;
    d.dimensions = [{ key: "dimension".repeat(15), name: "Dimension".repeat(30), isMultiValue: false, values: [{ key: "value".repeat(25), label: "Label".repeat(50) }] }];
    wp.dimensionValues = [{ dimension: d.dimensions[0]!.key, value: d.dimensions[0]!.values[0]!.key }];
    const r = await service.commit(await command(JSON.stringify(d)));
    const revisions = await database.select().from(schema.scopeItemRevisions).where(eq(schema.scopeItemRevisions.projectId, r.projectId));
    expect(revisions.find(x => x.nodeType === "WORK_PACKAGE")).toMatchObject({ title: wp.title, outlineCode: wp.outlineCode });
    expect((await database.select().from(schema.tags))[0]).toMatchObject(d.tags[0]!);
    expect((await database.select().from(schema.projectDimensions))[0]).toMatchObject({ key: d.dimensions[0]!.key, name: d.dimensions[0]!.name });
    expect((await database.select().from(schema.projectDimensionValues))[0]).toMatchObject(d.dimensions[0]!.values[0]!);
    expect((await new BaselineService(database).preflight(r.projectId)).valid).toBe(true);
  });
  it("commits depth 64 and rejects depth 65 without a recursive parser overflow", async () => {
    const d: ProjectTransferDocument = transferFixture(); let group = d.scope!, phase = d.phases![0]!;
    for (let i = 1; i < 64; i++) { const next: TransferGroup = { ref: `g-${i}`, type: "GROUP", title: "Group" }; group.children = [next]; group = next; const nextPhase: TransferPhase = { ref: `p-${i}`, name: "Phase" }; phase.children = [nextPhase]; phase = nextPhase; }
    group.children = []; await service.commit(await command(JSON.stringify(d))); group.children = [{ ref: "overflow", type: "GROUP", title: "Group" }]; expect((await service.preview({ content: JSON.stringify(d), code: "OVERFLOW" })).errors[0]!.rule).toBe("E13");
  });
});
