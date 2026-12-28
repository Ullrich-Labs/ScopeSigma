import { isNull } from "drizzle-orm";
import * as eligibility from "./manual-change-set";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { ScopeSigmaDatabase } from "@/db/client";
import * as schema from "@/db/schema";
import { refreshFixture } from "@/domain/project-refresh/fixtures";
import { newUuidV7 } from "@/shared/uuid";
import { EditingQueries } from "./editing-queries";
import { EditingService } from "./editing-service";
import { ProjectService } from "./project-service";
import { ProjectImportService } from "./project-import-service";
import { requireDatabase } from "../../tests/helpers/database-test";
requireDatabase(["TEST_DATABASE_URL", "APP_TEST_DATABASE_URL"]);

const message = "Closed Change Sets cannot receive mutations. Select or create another Change Set.";
describe.sequential("ADR-062/ADR-063 manual Change Set eligibility", () => {
  let admin: Pool, pool: Pool, database: ScopeSigmaDatabase, projects: ProjectService;
  beforeAll(() => {
    admin = new Pool({ connectionString: process.env.TEST_DATABASE_URL });
    pool = new Pool({ connectionString: process.env.APP_TEST_DATABASE_URL });
    database = drizzle({ client: pool, schema }); projects = new ProjectService(database);
  });
  beforeEach(async () => { await admin.query("truncate users,calculation_model_families,lookup_sets restart identity cascade"); });
  afterAll(async () => { await pool.end(); await admin.end(); });
  async function fixture() {
    const actor = { ...await projects.ensureLocalUser({ externalKey: newUuidV7(), name: "Eligibility tester" }), assurance: "LOCAL_UNVERIFIED" as const };
    const importer = new ProjectImportService(database), content = JSON.stringify(refreshFixture()), preview = await importer.preview({ content });
    const imported = await importer.commit({ actor, content, requestId: newUuidV7(), code: preview.project!.code, name: preview.project!.name,
      sha256: preview.sha256, fingerprint: preview.fingerprint, acknowledgedWarningIds: preview.warnings.map(w => w.id), changeSet: { reasonCode: "OTHER", internalReason: "Fixture import" } });
    return { actor, projectId: imported.projectId, editing: new EditingService(database), snapshot: () => new EditingQueries(database).snapshot(imported.projectId) };
  }
  async function storedState() {
    const { rows } = await admin.query<{ tablename: string }>("select tablename from pg_tables where schemaname='public' order by tablename");
    // Compare rows as well as counts: rejected writes must not change project sequence or pointers.
    return Promise.all(rows.map(async ({ tablename }) => [tablename, (await admin.query(`select coalesce(jsonb_agg(to_jsonb(t) order by to_jsonb(t)::text),'[]'::jsonb) as data from "${tablename.replaceAll('"', '""')}" t`)).rows[0].data]));
  }
  async function seedOpenFileSet(f: Awaited<ReturnType<typeof fixture>>, code: string, eventType: string) {
    const changeSetId = newUuidV7(), legacy = eventType === "LEGACY_IMPORT_COMMITTED";
    // Reproduce the old insert shape through the DB mutation helpers, without
    // reopening or otherwise rewriting an immutable real import Change Set.
    // No legacy_imports row and a PROJECT subject on purpose: the rule reads only the audit event.
    await projects.runProjectMutation({ projectId: f.projectId, actor: f.actor, requestId: newUuidV7() }, "SEED_PRE_RELEASE_FILE_SET", async (tx, sequence) => {
      await tx.insert(schema.changeSets).values({ id: changeSetId, projectId: f.projectId, createdSequence: sequence, code,
        reasonCode: legacy ? "LEGACY_IMPORT" : "OTHER", internalReason: "Pre-release file provenance",
        sourceType: legacy ? "LEGACY_IMPORT" : "MANUAL", sourceReference: legacy ? "psp-xlsm/260722-v3:old" : "project-transfer:sha256:old",
        createdBy: f.actor.userId, actorAssurance: f.actor.assurance });
      await projects.recordAuditEvent(tx, { projectId: f.projectId, projectSequence: sequence, changeSetId, eventType, subjectType: "PROJECT", subjectId: f.projectId, subjectRevisionId: null, summaryJson: {}, actor: f.actor });
      return { entityType: "CHANGE_SET", entityId: changeSetId };
    });
    return changeSetId;
  }
  it.each([ ["IMPORT", "PROJECT_IMPORTED"], ["REFRESH", "PROJECT_REFRESHED"], ["LEGACY-260722", "LEGACY_IMPORT_COMMITTED"] ])("rejects a pre-release open %s set for every write family without changing any row", async (code, eventType) => {
    const f = await fixture(), changeSetId = await seedOpenFileSet(f, code, eventType);
    const snapshot = await f.snapshot(), item = snapshot.items.find(i => i.estimate)!, phase = snapshot.phases.find(p => p.isCurrent)!;
    expect(snapshot.changeSets.map(c => c.id)).not.toContain(changeSetId);
    const [stored] = await database.select().from(schema.changeSets).then(rows => rows.filter(c => c.id === changeSetId));
    expect(stored!.closedAt).toBeNull();
    const before = await storedState();
    const commands = [
      { action: "estimate.revise", estimateId: item.estimate!.id, baseRevisionId: item.estimate!.revisionId, patch: { inputsJson: { ...item.estimate!.values.inputsJson, commercialBufferRate: "0.1" } } },
      { action: "scope.revise", scopeItemId: item.id, baseRevisionId: item.revisionId, patch: { title: "Manual title" } },
      { action: "phase.revise", phaseId: phase.id, baseRevisionId: phase.revisionId, patch: { name: "Manual phase" } },
      { action: "projectSetup.add", values: { tags: [{ category: "FEATURE", name: "Manual tag" }], dimensions: [], dimensionValues: [], resourceTypes: [] } },
      { action: "vocabulary.rename", kind: "TAG", id: snapshot.tags[0]!.id, baseRevisionId: snapshot.tags[0]!.currentRevisionId ?? null, name: "Manual vocabulary" },
    ];
    for (const command of commands) {
      await expect(f.editing.execute(f.projectId, { ...command, changeSetId, requestId: newUuidV7() }, f.actor)).rejects.toMatchObject({ code: "VALIDATION_FAILED", httpStatus: 422, message });
      expect(await storedState()).toEqual(before);
    }
  });
  it.each(["IMPORT", "REFRESH", "LEGACY-X"])("keeps a manually created %s code eligible even with file-like source metadata", async code => {
    const f = await fixture();
    const change = await projects.createChangeSet({ projectId: f.projectId, actor: f.actor, requestId: newUuidV7(), code,
      reasonCode: code === "LEGACY-X" ? "LEGACY_IMPORT" : "OTHER", internalReason: "Manual reason",
      sourceType: code === "LEGACY-X" ? "LEGACY_IMPORT" : "MANUAL", sourceReference: "project-transfer:sha256:manual" });
    const snapshot = await f.snapshot(), item = snapshot.items.find(i => i.estimate)!;
    expect(snapshot.changeSets.map(c => c.id)).toContain(change.entityId);
    await f.editing.execute(f.projectId, { action: "scope.revise", scopeItemId: item.id, baseRevisionId: item.revisionId,
      patch: { title: "Manual save succeeds", contractType: "EFFORT_BASED" }, changeSetId: change.entityId, requestId: newUuidV7() }, f.actor);
    expect((await f.snapshot()).items.find(i => i.id === item.id)!.values.title).toBe("Manual save succeeds");
  });
  it("replays a historical manual Legacy-set edit without writes, rejects a new request and preserves revision provenance", async () => {
    const f = await fixture(), changeSetId = await seedOpenFileSet(f, "LEGACY-260722", "LEGACY_IMPORT_COMMITTED");
    const item = (await f.snapshot()).items.find(i => i.estimate)!;
    const command = { action: "scope.revise", scopeItemId: item.id, baseRevisionId: item.revisionId,
      patch: { title: "Manual edit saved before ADR-063", contractType: "EFFORT_BASED" }, changeSetId, requestId: newUuidV7() };
    // Run the real save under the pre-release Legacy eligibility rule. Restore
    // the current rule before replaying: the stored receipt must precede it.
    const oldRule = vi.spyOn(eligibility, "eligibleForManualEdits").mockImplementation(() => isNull(schema.changeSets.closedAt));
    let committed;
    try { committed = await f.editing.execute(f.projectId, command, f.actor); }
    finally { oldRule.mockRestore(); }
    const provenance = async () => (await admin.query("select id, change_set_id from scope_item_revisions where project_id=$1 and scope_item_id=$2 order by revision_number", [f.projectId, item.id])).rows;
    const revisions = await provenance();
    expect(revisions).toHaveLength(2);
    expect(revisions[1].change_set_id).toBe(changeSetId);
    expect((await f.snapshot()).changeSets.map(c => c.id)).not.toContain(changeSetId);
    const before = await storedState();
    expect(await f.editing.execute(f.projectId, command, f.actor)).toEqual({ ...committed, replayed: true });
    expect(await storedState()).toEqual(before);
    await expect(f.editing.execute(f.projectId, { ...command, requestId: newUuidV7() }, f.actor))
      .rejects.toMatchObject({ code: "VALIDATION_FAILED", httpStatus: 422, message });
    expect(await storedState()).toEqual(before);
    expect(await provenance()).toEqual(revisions);
  });
});
