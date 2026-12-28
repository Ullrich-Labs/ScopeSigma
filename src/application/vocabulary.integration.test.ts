import { PlanningService } from "./planning-service";
import { readFile } from "node:fs/promises";
import { and, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { afterAll, describe, expect, it } from "vitest";
import * as schema from "@/db/schema";
import { ProjectService } from "./project-service";
import { EditingService } from "./editing-service";
import { EditingQueries } from "./editing-queries";
import { BaselineService } from "./baseline-service";
import { BaselineQueries } from "./baseline-queries";
import { ScopeWorkspaceQueries } from "./scope-workspace-queries";
import { seedSyntheticProject } from "@/application/synthetic-project";
import { ProjectExportService } from "./project-export-service";
import { ProjectImportService } from "./project-import-service";
import { recreateVerificationDatabase } from "../../scripts/ops/database-support";
import { buildCustomerReport } from "@/domain/delta/customer-report";
import { renderBaselineReport } from "@/domain/delta/baseline-report";
import { createSyntheticDataset } from "@/domain/fixtures/synthetic-project";
import { newUuidV7 } from "@/shared/uuid";
import type { VocabularyKind } from "@/contracts/editing";
import { requireDatabase } from "../../tests/helpers/database-test";
requireDatabase(["DATABASE_ADMIN_URL", "TEST_DATABASE_URL", "APP_TEST_DATABASE_URL"]);

const app = new Pool({ connectionString: process.env.APP_TEST_DATABASE_URL }), owner = new Pool({ connectionString: process.env.TEST_DATABASE_URL });
const database = drizzle({ client: app, schema }), projects = new ProjectService(database), editing = new EditingService(database);
afterAll(async () => { await app.end(); await owner.end(); });
async function fixture(legacy = false) {
  const actor = { ...await projects.ensureLocalUser({ externalKey: newUuidV7(), name: "Vocabulary author" }), assurance: "LOCAL_UNVERIFIED" as const };
  const project = await projects.createProject({ actor, requestId: newUuidV7(), code: newUuidV7(), name: "Vocabulary project" });
  const { projectId, bootstrapChangeSetId: changeSetId } = project;
  if (legacy) await seedSyntheticProject(database, { actor, projectId, requestId: newUuidV7(), dataset: createSyntheticDataset() });
  await editing.execute(projectId, { action: "projectSetup.add", requestId: newUuidV7(), changeSetId, values: {
    tags: [{ category: "FEATURE", name: "Robot" }, { category: "FEATURE", name: "Spare" }],
    dimensions: [{ key: "custom", name: "Custom", isMultiValue: false }], dimensionValues: [{ newDimensionIndex: 0, key: "fixed", label: "Cell" }], resourceTypes: [{ key: "fixed", name: "Software" }],
  } }, actor);
  const snapshot = await new EditingQueries(database).snapshot(projectId);
  const tag = snapshot.tags.find(row => row.name === "Robot")!, value = snapshot.dimensions.find(row => row.key === "custom")!.values[0]!, resource = snapshot.resourceTypes[0]!;
  const command = () => ({ actor, projectId, changeSetId, requestId: newUuidV7() });
  const execute = (action: "vocabulary.rename" | "vocabulary.retire", kind: VocabularyKind, id: string, baseRevisionId: string | null, name?: string, requestId = newUuidV7()) => editing.execute(projectId, { action, requestId, changeSetId, kind, id, baseRevisionId, ...(name === undefined ? {} : { name }) }, actor);
  return { actor, projectId, changeSetId, snapshot, tag, value, resource, execute, command };
}

describe.sequential("ADR-059 vocabulary writes under the restricted role", () => {
  it.each(["TAG", "DIMENSION_VALUE", "RESOURCE_TYPE"] as const)("revisions %s with lock-first writes, immutable originals, audit and replay", async kind => {
    const f = await fixture(), row = kind === "TAG" ? f.tag : kind === "DIMENSION_VALUE" ? f.value : f.resource, requestId = newUuidV7();
    const statements: string[] = [];
    const logged = drizzle({ client: app, schema, logger: { logQuery: query => statements.push(query) } });
    const input = { action: "vocabulary.rename", requestId, changeSetId: f.changeSetId, kind, id: row.id, baseRevisionId: null, name: "Corrected" };
    const result = await new EditingService(logged).execute(f.projectId, input, f.actor);
    if (!("committedSequence" in result)) throw new Error("Expected a mutation receipt");
    expect(statements.filter(query => /\b(from|into|update) "(projects|tags|project_dimension_values|resource_types|project_mutation_requests)"/.test(query))[0]).toMatch(/from "projects".*for update/i);
    expect(await editing.execute(f.projectId, input, f.actor)).toEqual({ ...result, replayed: true });
    const event = (await database.select().from(schema.auditEvents).where(and(eq(schema.auditEvents.projectId, f.projectId), eq(schema.auditEvents.eventType, "VOCABULARY_RENAMED"))))[0]!;
    expect(event).toMatchObject({ projectSequence: result.committedSequence, createdBy: f.actor.userId, summaryJson: { kind, id: row.id, newValue: "Corrected" } });
    expect(event.subjectRevisionId).toBeTruthy();
    await expect(f.execute("vocabulary.rename", kind, row.id, null, "Stale")).rejects.toMatchObject({ httpStatus: 409 });
    const table = kind === "TAG" ? "tags" : kind === "DIMENSION_VALUE" ? "project_dimension_values" : "resource_types";
    const stored = (await owner.query(`select * from ${table} where id=$1`, [row.id])).rows[0];
    expect(stored.current_revision_id).toBe(event.subjectRevisionId);
    expect(stored[kind === "DIMENSION_VALUE" ? "original_label" : "original_name"]).toBe(kind === "TAG" ? "Robot" : kind === "DIMENSION_VALUE" ? "Cell" : "Software");
    await f.execute("vocabulary.retire", kind, row.id, event.subjectRevisionId);
    const retired = (await owner.query(`select * from ${table} where id=$1`, [row.id])).rows[0];
    for (const action of ["vocabulary.rename", "vocabulary.retire"] as const) await expect(f.execute(action, kind, row.id, retired.current_revision_id, action === "vocabulary.rename" ? "Again" : undefined)).rejects.toMatchObject({ httpStatus: 409, code: "VOCABULARY_RETIRED" });
    await expect(owner.query(`update ${table} set lifecycle_state='ACTIVE' where id=$1`, [row.id])).rejects.toMatchObject({ code: "55000" });
    const revisions = kind === "TAG" ? "tag_revisions" : kind === "DIMENSION_VALUE" ? "project_dimension_value_revisions" : "resource_type_revisions";
    await expect(owner.query(`update ${revisions} set change_sequence=change_sequence where id=$1`, [event.subjectRevisionId])).rejects.toMatchObject({ code: "55000" });
    await expect(app.query(`update ${revisions} set change_sequence=change_sequence where id=$1`, [event.subjectRevisionId])).rejects.toMatchObject({ code: "42501" });
  });
  it("rejects normalized duplicates including retired names, while names freed by rename may be reused", async () => {
    const f = await fixture(), spare = f.snapshot.tags.find(row => row.name === "Spare")!;
    await expect(f.execute("vocabulary.rename", "TAG", spare.id, null, " ＲＯＢＯＴ ")).rejects.toMatchObject({ httpStatus: 422, details: { issues: [{ path: ["name"] }] } });
    await f.execute("vocabulary.rename", "TAG", f.tag.id, null, "Robot renamed");
    await f.execute("vocabulary.rename", "TAG", spare.id, null, "Robot");
    const fresh = await new EditingQueries(database).snapshot(f.projectId), original = fresh.tags.find(row => row.id === f.tag.id)!;
    await f.execute("vocabulary.retire", "TAG", f.tag.id, original.currentRevisionId!);
    const other = fresh.tags.find(row => row.id === spare.id)!;
    await expect(f.execute("vocabulary.rename", "TAG", spare.id, other.currentRevisionId!, "Robot renamed")).rejects.toMatchObject({ httpStatus: 422 });
    await expect(editing.execute(f.projectId, { action: "projectSetup.add", requestId: newUuidV7(), changeSetId: f.changeSetId, values: { tags: [{ category: "FEATURE", name: "Robot renamed" }], dimensions: [], dimensionValues: [], resourceTypes: [] } }, f.actor)).rejects.toMatchObject({ httpStatus: 422 });
  });
  it.each(["DIMENSION_VALUE", "RESOURCE_TYPE"] as const)("reserves retired %s names under normalized duplicate validation", async kind => {
    const f = await fixture(), existing = kind === "DIMENSION_VALUE" ? f.value : f.resource;
    const name = kind === "DIMENSION_VALUE" ? "Cell" : "Software";
    const other = kind === "DIMENSION_VALUE" ? await projects.createDimensionValue({ ...f.command(), dimensionId: f.snapshot.dimensions[0]!.id, key: "spare", label: "Spare", sortOrder: 1 })
      : await new PlanningService(database).createResourceType({ ...f.command(), key: "spare", name: "Spare", sortOrder: 1 });
    await f.execute("vocabulary.retire", kind, existing.id, null);
    await expect(f.execute("vocabulary.rename", kind, other.entityId, null, name.toUpperCase())).rejects.toMatchObject({ httpStatus: 422, details: { issues: [{ path: ["name"] }] } });
  });
  it("allows case and internal spacing corrections while rejecting an unchanged stored name", async () => {
    const f = await fixture();
    await expect(f.execute("vocabulary.rename", "TAG", f.tag.id, null, " Robot ")).rejects.toMatchObject({ httpStatus: 422 });
    await f.execute("vocabulary.rename", "TAG", f.tag.id, null, "ROBOT");
  });
  it("retires older legacy tag forms without renormalizing them into an existing matching key", async () => {
    const f = await fixture(), fullwidth = newUuidV7(), ascii = newUuidV7();
    await projects.runProjectMutation(f.command(), "SYNTHETIC_LEGACY_MATCHING_FORMS", async (tx, sequence) => {
      const entries = [{ id: fullwidth, name: "Ａ", normalizedName: "ａ" }, { id: ascii, name: "A", normalizedName: "a" }];
      await tx.insert(schema.tags).values(entries.map(row => ({ ...row, projectId: f.projectId, category: "legacy_mvp", originalName: row.name })));
      for (const row of entries) await projects.recordAuditEvent(tx, { projectId: f.projectId, projectSequence: sequence, changeSetId: f.changeSetId, actor: f.actor,
        eventType: "TAG_CREATED", subjectType: "TAG", subjectId: row.id, subjectRevisionId: null, summaryJson: { name: row.name } });
      return { entityType: "TAG", entityId: fullwidth };
    });
    await f.execute("vocabulary.retire", "TAG", fullwidth, null);
    expect((await database.select().from(schema.tags).where(eq(schema.tags.id, fullwidth)))[0]).toMatchObject({ name: "Ａ", normalizedName: "ａ", lifecycleState: "RETIRED" });
    expect((await database.select().from(schema.tagRevisions).where(eq(schema.tagRevisions.entryId, fullwidth)))[0]).toMatchObject({ name: "Ａ", normalizedName: "ａ", lifecycleState: "RETIRED" });
    expect((await database.select().from(schema.tags).where(eq(schema.tags.id, ascii)))[0]!.lifecycleState).toBe("ACTIVE");
  });
  it("rejects changes to technical identity, originals and mirrors without matching revisions", async () => {
    const f = await fixture();
    for (const [table, id, field] of [["tags", f.tag.id, "category"], ["tags", f.tag.id, "original_name"], ["project_dimension_values", f.value.id, "key"], ["project_dimension_values", f.value.id, "original_label"], ["resource_types", f.resource.id, "key"], ["resource_types", f.resource.id, "original_name"]]) {
      await expect(owner.query(`update ${table} set ${field}='Changed' where id=$1`, [id])).rejects.toMatchObject({ code: "55000" });
    }
    await expect(app.query("update tags set original_name='Changed' where id=$1", [f.tag.id])).rejects.toMatchObject({ code: "42501" });
    await expect(owner.query("update tags set name='Changed' where id=$1", [f.tag.id])).rejects.toMatchObject({ code: "55000" });
    await expect(owner.query("insert into tags(id,project_id,category,name,normalized_name,lifecycle_state) values($1,$2,'FEATURE','Bad','bad','RETIRED')", [newUuidV7(), f.projectId])).rejects.toMatchObject({ code: "23514" });
  });
  it("enforces next/committed sequence and requires every inserted revision to become current", async () => {
    const f = await fixture(), conn = await owner.connect();
    const seq = Number((await owner.query("select change_sequence from projects where id=$1", [f.projectId])).rows[0].change_sequence);
    const insert = (sequence: number) => conn.query("insert into tag_revisions(id,project_id,tag_id,change_sequence,change_set_id,name,normalized_name,lifecycle_state,created_by,actor_assurance) values($1,$2,$3,$4,$5,'New','new','ACTIVE',$6,'LOCAL_UNVERIFIED')", [newUuidV7(), f.projectId, f.tag.id, sequence, f.changeSetId, f.actor.userId]);
    try {
      await expect(insert(seq)).rejects.toMatchObject({ code: "23514" });
      await conn.query("begin"); await insert(seq + 1);
      await conn.query("update projects set change_sequence=change_sequence+1 where id=$1", [f.projectId]);
      await expect(conn.query("commit")).rejects.toMatchObject({ code: "23514" }); await conn.query("rollback");
      await conn.query("begin"); await insert(seq + 1); await expect(insert(seq + 1)).rejects.toMatchObject({ code: "23505" }); await conn.query("rollback");
    } finally { await conn.query("rollback"); conn.release(); }
  });
  it("rejects a mirror that differs from its new pending revision or points at another entry's revision", async () => {
    const f = await fixture(), conn = await owner.connect(), other = f.snapshot.tags.find(row => row.name === "Spare")!;
    const seq = Number((await owner.query("select change_sequence from projects where id=$1", [f.projectId])).rows[0].change_sequence);
    const revision = async (tagId: string, lifecycle = "ACTIVE") => {
      const id = newUuidV7();
      await conn.query("insert into tag_revisions(id,project_id,tag_id,change_sequence,change_set_id,name,normalized_name,lifecycle_state,created_by,actor_assurance) values($1,$2,$3,$4,$5,'New','new',$6,$7,'LOCAL_UNVERIFIED')", [id, f.projectId, tagId, seq + 1, f.changeSetId, lifecycle, f.actor.userId]);
      return id;
    };
    const attempt = async (setup: () => Promise<string>, set: string) => {
      await conn.query("begin");
      try {
        const id = await setup();
        await expect(conn.query(`update tags set ${set}, current_revision_id=$2 where id=$1`, [f.tag.id, id])).rejects.toMatchObject({ code: "23514" });
      } finally { await conn.query("rollback"); }
    };
    try {
      await attempt(() => revision(f.tag.id), "name='Other', normalized_name='new'");
      await attempt(() => revision(f.tag.id), "name='New', normalized_name='other'");
      await attempt(() => revision(f.tag.id, "RETIRED"), "name='New', normalized_name='new', lifecycle_state='ACTIVE'");
      await attempt(() => revision(other.id), "name='New', normalized_name='new'");
    } finally { conn.release(); }
  });
  it("allows retired carry-over per item and resource type, but blocks new assignment and re-adding after removal", async () => {
    const f = await fixture(), root = f.snapshot.items.find(row => row.values.parentScopeItemId === null)!;
    const item = await projects.createScopeItem({ ...f.command(), nodeType: "WORK_PACKAGE", parentScopeItemId: root.id, sortOrder: 0, title: "Carry over", tagIds: [f.tag.id], dimensionValueIds: [f.value.id], resourceAssignments: [{ resourceTypeId: f.resource.id, phaseId: null, phaseRevisionId: null, assignmentUnits: null, sortOrder: 0 }] });
    for (const [kind, row] of [["TAG", f.tag], ["DIMENSION_VALUE", f.value], ["RESOURCE_TYPE", f.resource]] as const) await f.execute("vocabulary.retire", kind, row.id, null);
    const get = async () => (await new EditingQueries(database).snapshot(f.projectId)).items.find(row => row.id === item.entityId)!;
    let current = await get();
    await projects.reviseScopeItem({ ...f.command(), scopeItemId: item.entityId, baseRevisionId: current.revisionId, patch: { title: "Unrelated edit" } });
    current = await get(); expect(current.values.tagIds).toContain(f.tag.id); expect(current.values.resourceAssignments).toHaveLength(1);
    const planning = new PlanningService(database);
    const phaseIds: Array<{ id: string; revisionId: string }> = [];
    for (const name of ["First", "Second"]) {
      const phase = await planning.createPhase({ ...f.command(), name, phaseCode: name, sortOrder: phaseIds.length, parentPhaseId: null, startDate: null, finishDate: null, workingDurationMinutes: "480" });
      const fresh = await new EditingQueries(database).snapshot(f.projectId);
      phaseIds.push({ id: phase.entityId, revisionId: fresh.phases.find(row => row.id === phase.entityId)!.revisionId });
    }
    await projects.reviseScopeItem({ ...f.command(), scopeItemId: item.entityId, baseRevisionId: current.revisionId, patch: {
      resourceAssignments: phaseIds.map((phase, sortOrder) => ({ resourceTypeId: f.resource.id, phaseId: phase.id, phaseRevisionId: phase.revisionId, assignmentUnits: "0.2", sortOrder })),
    } });
    current = await get(); expect(current.values.resourceAssignments).toHaveLength(2);
    for (const patch of [{ tagIds: [f.tag.id] }, { dimensionValueIds: [f.value.id] }, { resourceAssignments: current.values.resourceAssignments }]) {
      await expect(projects.createScopeItem({ ...f.command(), nodeType: "WORK_PACKAGE", parentScopeItemId: root.id, sortOrder: 1, title: "New item", ...patch })).rejects.toMatchObject({ httpStatus: 422 });
    }
    await projects.reviseScopeItem({ ...f.command(), scopeItemId: item.entityId, baseRevisionId: current.revisionId, patch: { tagIds: [], dimensionValueIds: [], resourceAssignments: [] } });
    current = await get();
    for (const patch of [{ tagIds: [f.tag.id] }, { dimensionValueIds: [f.value.id] }, { resourceAssignments: [{ resourceTypeId: f.resource.id, phaseId: null, phaseRevisionId: null, assignmentUnits: null, sortOrder: 0 }] }]) await expect(projects.reviseScopeItem({ ...f.command(), scopeItemId: item.entityId, baseRevisionId: current.revisionId, patch })).rejects.toMatchObject({ httpStatus: 422 });
  });
  it("preserves baseline and delta exactness through rename and uses dictionary labels even when unused on one side", async () => {
    const f = await fixture(true), snapshots = new BaselineQueries(database), baselines = new BaselineService(database);
    const current = await new ScopeWorkspaceQueries(database).snapshot(f.projectId), leaf = current.items.find(row => row.nodeType === "WORK_PACKAGE" && row.dimensions.some(value => value.key === "machine"))!, machine = leaf.dimensions.find(row => row.key === "machine")!;
    await projects.reviseScopeItem({ ...f.command(), scopeItemId: leaf.id, baseRevisionId: leaf.revisionId, patch: { tagIds: [f.tag.id], resourceAssignments: [{ resourceTypeId: f.resource.id, phaseId: null, phaseRevisionId: null, assignmentUnits: null, sortOrder: 0 }] } });
    const a = await baselines.createBaseline({ actor: f.actor, projectId: f.projectId, name: "Before" });
    for (const [kind, id, name] of [["TAG", f.tag.id, "Robotics"], ["DIMENSION_VALUE", machine.valueId, "New Machine"], ["RESOURCE_TYPE", f.resource.id, "Software engineering"]] as const) await f.execute("vocabulary.rename", kind, id, null, name);
    const b = await baselines.createBaseline({ actor: f.actor, projectId: f.projectId, name: "After" });
    const old = await snapshots.snapshot(f.projectId, a.baselineId), fresh = await snapshots.snapshot(f.projectId, b.baselineId);
    expect(old.items.find(row => row.id === leaf.id)!.tags[0]!.name).toBe("Robot"); expect(fresh.items.find(row => row.id === leaf.id)!.tags[0]!.name).toBe("Robotics");
    const history = await new ScopeWorkspaceQueries(database).snapshot(f.projectId, old.baseline.snapshotSequence);
    expect(history.items.find(row => row.id === leaf.id)!.tags[0]!.name).toBe("Robot");
    const c = await snapshots.compare(f.projectId, a.baselineId, b.baselineId);
    expect(c).toMatchObject({ delta: "0.000000", reconciled: true });
    expect(c.components.every(row => row.classification === "UNCHANGED")).toBe(true);
    expect(c.items.every(row => row.classifications.length === 1 && row.classifications[0] === "UNCHANGED")).toBe(true);
    expect(c.summaries.tags.find(row => row.id === f.tag.id)).toMatchObject({ beforeLabel: "FEATURE: Robot", afterLabel: "FEATURE: Robotics", label: 'FEATURE: Robotics (called "FEATURE: Robot" in Before)', delta: "0.000000" });
    expect(c.summaries.machines.some(row => row.label.includes('New Machine (called "'))).toBe(true);
    expect(c.resourceLedger.summaries[0]!.label).toContain('Software engineering · No phase (called "Software · No phase" in Before)');
    const report = buildCustomerReport(c, { includeInternalReasons: false, branchLevels: "all", generatedAt: new Date().toISOString() });
    expect(report.tags[0]!.label).toBe('FEATURE: Robotics (called "FEATURE: Robot" in Before)');
    expect(renderBaselineReport(c)).toContain('Robotics');
    const reversed = await snapshots.compare(f.projectId, b.baselineId, a.baselineId);
    expect(reversed.summaries.tags[0]!.label).toContain('FEATURE: Robot (called "FEATURE: Robotics" in After)');
    const later = (await new EditingQueries(database).snapshot(f.projectId)).items.find(row => row.id === leaf.id)!;
    await projects.reviseScopeItem({ ...f.command(), scopeItemId: leaf.id, baseRevisionId: later.revisionId, patch: { tagIds: [] } });
    const removed = await baselines.createBaseline({ actor: f.actor, projectId: f.projectId, name: "Unused" });
    expect((await snapshots.compare(f.projectId, a.baselineId, removed.baselineId)).summaries.tags.find(row => row.id === f.tag.id)!.afterLabel).toBe("FEATURE: Robotics");
  });
  it("excludes definitions born after an older side and closes a rename race after a workspace pin", async () => {
    const f = await fixture(true), baselines = new BaselineService(database), queries = new BaselineQueries(database);
    const a = await baselines.createBaseline({ actor: f.actor, projectId: f.projectId, name: "Older" });
    const future = await projects.createTag({ ...f.command(), category: "FEATURE", name: "Future definition" });
    const older = await queries.snapshot(f.projectId, a.baselineId);
    expect(older.vocabulary!.tags.some(row => row.id === future.entityId)).toBe(false);
    const current = await new ScopeWorkspaceQueries(database).snapshot(f.projectId), leaf = current.items.find(row => row.nodeType === "WORK_PACKAGE")!;
    await projects.reviseScopeItem({ ...f.command(), scopeItemId: leaf.id, baseRevisionId: leaf.revisionId, patch: { tagIds: [future.entityId] } });
    const b = await baselines.createBaseline({ actor: f.actor, projectId: f.projectId, name: "Newer" });
    const reverse = await queries.compare(f.projectId, b.baselineId, a.baselineId);
    expect(reverse.summaries.tags.find(row => row.id === future.entityId)).toMatchObject({ beforeLabel: "FEATURE: Future definition", afterLabel: null, label: "FEATURE: Future definition" });
    const pinned = await new ScopeWorkspaceQueries(database, async () => { await f.execute("vocabulary.rename", "TAG", future.entityId, null, "After pin"); }).snapshot(f.projectId);
    expect(pinned.items.find(row => row.id === leaf.id)!.tags[0]!.name).toBe("Future definition");
  });
  it("uses stable-ID creation evidence even when two definition timestamps coincide", async () => {
    const f = await fixture(true), baselines = new BaselineService(database), queries = new BaselineQueries(database);
    const a = await baselines.createBaseline({ actor: f.actor, projectId: f.projectId, name: "Before coincident timestamp" });
    const id = newUuidV7();
    await projects.runProjectMutation(f.command(), "SYNTHETIC_COINCIDENT_CREATION", async (tx, sequence) => {
      await tx.execute(sql`insert into tags(id,project_id,category,name,normalized_name,created_at)
        select ${id},project_id,'FEATURE','Later definition','later definition',created_at from tags where id=${f.tag.id}`);
      await projects.recordAuditEvent(tx, { projectId: f.projectId, projectSequence: sequence, changeSetId: f.changeSetId, actor: f.actor,
        eventType: "TAG_CREATED", subjectType: "TAG", subjectId: id, subjectRevisionId: null, summaryJson: { name: "Later definition" } });
      return { entityType: "TAG", entityId: id };
    });
    expect((await queries.snapshot(f.projectId, a.baselineId)).vocabulary!.tags.some(row => row.id === id)).toBe(false);
  });
  it("treats ambiguous older import creation evidence as present instead of failing the read", async () => {
    const f = await fixture(true), baselines = new BaselineService(database), queries = new BaselineQueries(database);
    const a = await baselines.createBaseline({ actor: f.actor, projectId: f.projectId, name: "Before ambiguous old evidence" });
    const id = newUuidV7();
    await projects.runProjectMutation(f.command(), "SYNTHETIC_OLD_IMPORT_CREATION", async (tx, sequence) => {
      await tx.execute(sql`insert into tags(id,project_id,category,name,normalized_name,created_at)
        select ${id},project_id,'FEATURE','Old unaudited definition','old unaudited definition',created_at from tags where id=${f.tag.id}`);
      // Older imports recorded a project event only. Simulate two transaction
      // timestamps coinciding without rewriting any existing evidence.
      await tx.execute(sql`insert into audit_events(id,project_id,project_sequence,change_set_id,event_type,subject_type,subject_id,summary_json,created_by,actor_assurance,created_at)
        select ${newUuidV7()},project_id,${sequence},${f.changeSetId},'SYNTHETIC_OLD_IMPORT','PROJECT',project_id,'{}'::jsonb,${f.actor.userId},'LOCAL_UNVERIFIED',created_at from tags where id=${f.tag.id}`);
      return { entityType: "TAG", entityId: id };
    });
    const snapshot = await queries.snapshot(f.projectId, a.baselineId);
    expect(snapshot.vocabulary!.tags.find(row => row.id === id)!.name).toBe("Old unaudited definition");
  });
  it("round trips retired definitions and existing associations through transfer", async () => {
    const f = await fixture(), root = f.snapshot.items.find(row => row.values.parentScopeItemId === null)!;
    await projects.createScopeItem({ ...f.command(), nodeType: "WORK_PACKAGE", parentScopeItemId: root.id, sortOrder: 0, title: "Transfer carried choices", tagIds: [f.tag.id], dimensionValueIds: [f.value.id], resourceAssignments: [{ resourceTypeId: f.resource.id, phaseId: null, phaseRevisionId: null, assignmentUnits: null, sortOrder: 0 }] });
    for (const [kind, row] of [["TAG", f.tag], ["DIMENSION_VALUE", f.value], ["RESOURCE_TYPE", f.resource]] as const) await f.execute("vocabulary.retire", kind, row.id, null);
    const exported = (await new ProjectExportService(database).export(f.projectId)).document;
    expect(exported.tags!.find(row => row.name === "Robot")!.retired).toBe(true); expect(exported.tags!.find(row => row.name === "Spare")!).not.toHaveProperty("retired");
    const content = JSON.stringify(exported), importer = new ProjectImportService(database), code = newUuidV7(), name = "Round trip";
    const preview = await importer.preview({ content, code, name }); expect(preview.errors).toEqual([]);
    const result = await importer.commit({ content, code, name, requestId: newUuidV7(), actor: f.actor, sha256: preview.sha256, fingerprint: preview.fingerprint, acknowledgedWarningIds: preview.warnings.map(row => row.id), changeSet: { reasonCode: "OTHER", internalReason: "Retired round trip" } });
    const imported = (await new ProjectExportService(database).export(result.projectId)).document;
    expect(imported.tags).toEqual(exported.tags); expect(imported.dimensions).toEqual(exported.dimensions); expect(imported.resourceTypes).toEqual(exported.resourceTypes);
    const snapshot = await new EditingQueries(database).snapshot(result.projectId); expect(snapshot.items.find(row => row.values.title === "Transfer carried choices")!.values.tagIds).toHaveLength(1);
    for (const table of ["tag_revisions", "project_dimension_value_revisions", "resource_type_revisions"]) expect((await owner.query(`select change_sequence,lifecycle_state from ${table} where project_id=$1`, [result.projectId])).rows).toEqual([{ change_sequence: "1", lifecycle_state: "RETIRED" }]);
  });
  it("backfills originals without authoring revisions and fixes originals on every insert", async () => {
    const url = new URL(process.env.TEST_DATABASE_URL!); url.pathname = "/scopesigma_vocabulary_upgrade_test";
    await recreateVerificationDatabase({ adminConnectionString: process.env.DATABASE_ADMIN_URL!, targetConnectionString: url.toString() });
    const pool = new Pool({ connectionString: url.toString() });
    try {
      const journal = JSON.parse(await readFile("drizzle/meta/_journal.json", "utf8"));
      for (const entry of journal.entries.filter((row: { idx: number }) => row.idx < 16)) await pool.query(await readFile(`drizzle/${entry.tag}.sql`, "utf8"));
      const userId = newUuidV7(), projectId = newUuidV7(), tagId = newUuidV7(), dimensionId = newUuidV7(), valueId = newUuidV7(), resourceId = newUuidV7();
      await pool.query("insert into users(id,external_key,name) values($1::uuid,$1::text,'Upgrade')", [userId]);
      await pool.query("insert into projects(id,code,name,created_by) values($1::uuid,$1::text,'Upgrade',$2)", [projectId, userId]);
      await pool.query("insert into tags(id,project_id,category,name,normalized_name) values($1,$2,'FEATURE','Before migration','before migration')", [tagId, projectId]);
      await pool.query("insert into project_dimensions(id,project_id,key,name) values($1,$2,'machine','Machine')", [dimensionId, projectId]);
      await pool.query("insert into project_dimension_values(id,project_id,dimension_id,key,label,sort_order) values($1,$2,$3,'fixed','Before value',0)", [valueId, projectId, dimensionId]);
      await pool.query("insert into resource_types(id,project_id,key,name,sort_order) values($1,$2,'fixed','Before resource',0)", [resourceId, projectId]);
      await pool.query(await readFile("drizzle/0016_vocabulary_revisions.sql", "utf8"));
      expect((await pool.query("select original_label from project_dimension_values where id=$1", [valueId])).rows[0].original_label).toBe("Before value");
      expect((await pool.query("select original_name from resource_types where id=$1", [resourceId])).rows[0].original_name).toBe("Before resource");
      expect((await pool.query("select original_name,name,lifecycle_state,current_revision_id from tags where id=$1", [tagId])).rows[0]).toEqual({ original_name: "Before migration", name: "Before migration", lifecycle_state: "ACTIVE", current_revision_id: null });
      expect((await pool.query("select count(*)::int as n from tag_revisions")).rows[0].n).toBe(0);
      await pool.query("insert into tags(id,project_id,category,name,normalized_name,original_name) values($1,$2,'FEATURE','Inserted','inserted','Forged')", [newUuidV7(), projectId]);
      expect((await pool.query("select original_name from tags where name='Inserted'")).rows[0].original_name).toBe("Inserted");
    } finally { await pool.end(); }
  }, 30000);
});
