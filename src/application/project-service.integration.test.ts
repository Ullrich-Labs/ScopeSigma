import { reviseSyntheticRoot } from "@/application/synthetic-root";
import { TEST_FIXTURE_POOL_MAX } from "@/db/pool-limits";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool, type PoolClient } from "pg";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";

import * as schema from "@/db/schema";
import type { ScopeSigmaDatabase } from "@/db/client";
import { HierarchyQueries } from "@/application/hierarchy-queries";
import { seedM2AProof } from "@/application/m2a-synthetic-seed";
import { scopeHistory } from "@/application/scope-history-queries";
import { ProjectService } from "@/application/project-service";
import { isUuidV7, newUuidV7 } from "@/shared/uuid";
import { describeWithDatabase } from "../../tests/helpers/database-test";

const testDatabaseUrl = process.env.TEST_DATABASE_URL;
const databaseDescribe = describeWithDatabase();

databaseDescribe("M2A project services and schema integrity", () => {
  let pool: Pool;
  let database: ScopeSigmaDatabase;

  beforeAll(() => {
    pool = new Pool({
      connectionString: testDatabaseUrl,
      application_name: "scopesigma-m2a-integration-tests",
      max: TEST_FIXTURE_POOL_MAX,
    });
    database = drizzle({ client: pool, schema });
  });

  beforeEach(async () => {
    await pool.query(
      `truncate table
        audit_events,
        project_mutation_requests,
        scope_item_revision_dimension_values,
        scope_item_revision_tags,
        scope_item_revisions,
        scope_items,
        project_dimension_values,
        project_dimensions,
        tags,
        change_sets,
        projects,
        users
      restart identity cascade`,
    );
  });

  afterAll(async () => {
    await pool.end();
  });

  async function createBasicProject(codePrefix: string) {
    const service = new ProjectService(database);
    const queries = new HierarchyQueries(database);
    const { userId } = await service.ensureLocalUser({
      externalKey: `${codePrefix.toLowerCase()}-actor`,
      name: `${codePrefix} actor`,
    });
    const actor = { userId, assurance: "LOCAL_UNVERIFIED" as const };
    const project = await service.createProject({
      requestId: newUuidV7(),
      code: `${codePrefix}-${newUuidV7().slice(0, 8)}`,
      name: `${codePrefix} project`,
      actor,
    });
    const changeSet = await service.createChangeSet({
      projectId: project.projectId,
      requestId: newUuidV7(),
      actor,
      code: "TEST",
      reasonCode: "OTHER",
      internalReason: "M2A integration test",
      sourceType: "SYSTEM",
    });
    const root = await reviseSyntheticRoot(service, {
      projectId: project.projectId,
      requestId: newUuidV7(),
      changeSetId: changeSet.entityId,
      actor,
      patch: { title: "Root" },
    });
    return { service, queries, actor, project, changeSet, root };
  }

  it("rejects starting a Change Set on an archived project", async () => {
    const { service, actor, project } = await createBasicProject("ARCHIVED");
    await pool.query("update projects set status='ARCHIVED', change_sequence=change_sequence+1 where id=$1", [project.projectId]);
    await expect(service.createChangeSet({
      projectId: project.projectId,
      requestId: newUuidV7(),
      actor,
      reasonCode: "OTHER",
      internalReason: "Attempt to edit archived project",
      sourceType: "SYSTEM",
    })).rejects.toMatchObject({ httpStatus: 422, message: "Archived projects cannot be mutated." });
  });

  it("refuses a Viewer's valid Change Set write in the project service", async () => {
    const { actor: grantor, project } = await createBasicProject("VIEWER");
    const actor = { userId: newUuidV7(), assurance: "ENTRA_VERIFIED" } as const;
    await database.insert(schema.users).values({
      id: actor.userId, externalKey: "viewer-fixture", name: "Synthetic Viewer",
      identitySource: "ENTRA", entraTenantId: newUuidV7(), entraObjectId: newUuidV7(),
    });
    await database.insert(schema.projectAccessGrants).values({
      id: newUuidV7(), projectId: project.projectId, userId: actor.userId,
      role: "VIEWER", grantedBy: grantor.userId, grantedAssurance: grantor.assurance,
    });
    const service = new ProjectService(database, { access: { mode: "entra", userId: actor.userId } });
    await expect(service.createChangeSet({
      projectId: project.projectId, requestId: newUuidV7(), actor,
      reasonCode: "OTHER", internalReason: "Synthetic Viewer write", sourceType: "MANUAL",
    })).rejects.toMatchObject({ code: "PROJECT_PERMISSION_DENIED", httpStatus: 403 });
  });

  it("carries actual hours through unrelated edits, moves and retirement and rejects group conversion", async () => {
    const f = await createBasicProject("ACTUAL"), command = () => ({ projectId: f.project.projectId, actor: f.actor, changeSetId: f.changeSet.entityId, requestId: newUuidV7() });
    const group = await f.service.createGroup({ ...command(), parentScopeItemId: f.root.entityId, title: "Group", sortOrder: 1 });
    const wp = await f.service.createWorkPackage({ ...command(), parentScopeItemId: f.root.entityId, title: "Recorded", sortOrder: 0, actualEffortHours: "12.500001" });
    const current = async () => (await f.queries.current(f.project.projectId)).items.find(i => i.scopeItemId === wp.entityId)!;
    for (const patch of [{ title: "Renamed" }, { parentScopeItemId: group.entityId, sortOrder: 2 }]) {
      await f.service.reviseScopeItem({ ...command(), scopeItemId: wp.entityId, baseRevisionId: (await current()).revisionId, patch });
      expect((await current()).actualEffortHours).toBe("12.500001");
    }
    await expect(f.service.reviseScopeItem({ ...command(), scopeItemId: wp.entityId, baseRevisionId: (await current()).revisionId, patch: { nodeType: "GROUP" } })).rejects.toMatchObject({ httpStatus: 422, details: { issues: [{ path: ["actualEffortHours"] }] } });
    await f.service.retireScopeSubtree({ ...command(), rootScopeItemId: wp.entityId, baseRevisionIds: { [wp.entityId]: (await current()).revisionId }, retiredReason: "SCOPE_REMOVED" });
    const retired = (await f.queries.atSequence(f.project.projectId, undefined, { includeRetired: true })).items.find(i => i.scopeItemId === wp.entityId)!;
    expect(retired).toMatchObject({ lifecycleState: "RETIRED", actualEffortHours: "12.500001" });
    const history = await scopeHistory(database, f.project.projectId, wp.entityId, retired.projectSequence);
    expect(history.history[0]!.fields.find(field => field.field === "actualEffortHours")).toMatchObject({ status: "UNCHANGED", next: { value: "12.500001" } });
    await expect(f.service.createGroup({ ...command(), parentScopeItemId: f.root.entityId, title: "Group with hours", sortOrder: 3, actualEffortHours: "1" }))
      .rejects.toMatchObject({ httpStatus: 422, message: "Only work packages can record actual effort.", details: { issues: [{ path: ["actualEffortHours"] }] } });
  });

  it("ADR-104 keeps blank completion distinct from zero, carries it forward, rejects groups and conflicting bases", async () => {
    const f = await createBasicProject("COMPLETION"), command = () => ({ projectId: f.project.projectId, actor: f.actor, changeSetId: f.changeSet.entityId, requestId: newUuidV7() });
    const group = await f.service.createGroup({ ...command(), parentScopeItemId: f.root.entityId, title: "Group", sortOrder: 1 });
    const blank = await f.service.createWorkPackage({ ...command(), parentScopeItemId: f.root.entityId, title: "Blank", sortOrder: 2 });
    const zero = await f.service.createWorkPackage({ ...command(), parentScopeItemId: f.root.entityId, title: "Zero", sortOrder: 3, completionPercent: "0" });
    const wp = await f.service.createWorkPackage({ ...command(), parentScopeItemId: f.root.entityId, title: "Recorded", sortOrder: 0, completionPercent: "40.5" });
    const find = async (id: string) => (await f.queries.current(f.project.projectId)).items.find(i => i.scopeItemId === id)!;
    expect((await find(blank.entityId)).completionPercent).toBeNull();
    expect((await find(zero.entityId)).completionPercent).toBe("0.00");
    expect((await find(wp.entityId)).completionPercent).toBe("40.50");
    for (const patch of [{ title: "Renamed" }, { parentScopeItemId: group.entityId, sortOrder: 2 }, { sortOrder: 0 }, { actualEffortHours: "3" }]) {
      await f.service.reviseScopeItem({ ...command(), scopeItemId: wp.entityId, baseRevisionId: (await find(wp.entityId)).revisionId, patch });
      expect((await find(wp.entityId)).completionPercent).toBe("40.50");
    }
    const stale = (await find(wp.entityId)).revisionId;
    await f.service.reviseScopeItem({ ...command(), scopeItemId: wp.entityId, baseRevisionId: stale, patch: { completionPercent: "60" } });
    await expect(f.service.reviseScopeItem({ ...command(), scopeItemId: wp.entityId, baseRevisionId: stale, patch: { completionPercent: "70" } })).rejects.toMatchObject({ httpStatus: 409 });
    expect((await find(wp.entityId)).completionPercent).toBe("60.00");
    await expect(f.service.reviseScopeItem({ ...command(), scopeItemId: wp.entityId, baseRevisionId: (await find(wp.entityId)).revisionId, patch: { completionPercent: "100.5" } })).rejects.toBeTruthy();
    await expect(f.service.reviseScopeItem({ ...command(), scopeItemId: wp.entityId, baseRevisionId: (await find(wp.entityId)).revisionId, patch: { nodeType: "GROUP", actualEffortHours: null } }))
      .rejects.toMatchObject({ httpStatus: 422, message: "Clear the completion before changing this work package to a group.", details: { issues: [{ path: ["completionPercent"] }] } });
    await f.service.retireScopeSubtree({ ...command(), rootScopeItemId: wp.entityId, baseRevisionIds: { [wp.entityId]: (await find(wp.entityId)).revisionId }, retiredReason: "SCOPE_REMOVED" });
    const retired = (await f.queries.atSequence(f.project.projectId, undefined, { includeRetired: true })).items.find(i => i.scopeItemId === wp.entityId)!;
    expect(retired).toMatchObject({ lifecycleState: "RETIRED", completionPercent: "60.00" });
    const history = await scopeHistory(database, f.project.projectId, wp.entityId, retired.projectSequence);
    expect(history.history[0]!.fields.find(field => field.field === "completionPercent")).toMatchObject({ status: "UNCHANGED", next: { value: "60.00" } });
    await expect(f.service.createGroup({ ...command(), parentScopeItemId: f.root.entityId, title: "Group with completion", sortOrder: 4, completionPercent: "0" }))
      .rejects.toMatchObject({ httpStatus: 422, message: "Only work packages can record completion.", details: { issues: [{ path: ["completionPercent"] }] } });
  });

  // Exercise the deferred SQL itself; service hierarchy validation would reject
  // invalid parents before these database candidate-enumeration checks execute.
  async function parentGuardFixture(retiredChild: boolean) {
    const f = await createBasicProject("PARENT-GUARD");
    const command = () => ({ projectId: f.project.projectId, actor: f.actor, changeSetId: f.changeSet.entityId, requestId: newUuidV7() });
    const a = await f.service.createGroup({ ...command(), parentScopeItemId: f.root.entityId, title: "A", sortOrder: 0 });
    const b = await f.service.createGroup({ ...command(), parentScopeItemId: f.root.entityId, title: "B", sortOrder: 1 });
    const child = await f.service.createWorkPackage({ ...command(), parentScopeItemId: a.entityId, title: "Child", sortOrder: 0 });
    if (retiredChild) {
      const revision = (await f.queries.current(f.project.projectId)).items.find(i => i.scopeItemId === child.entityId)!.revisionId;
      await f.service.retireScopeSubtree({ ...command(), rootScopeItemId: child.entityId, baseRevisionIds: { [child.entityId]: revision }, retiredReason: "SCOPE_REMOVED" });
    }
    return { ...f, a: a.entityId, b: b.entityId, child: child.entityId, command };
  }

  async function stageGuardRevision(client: PoolClient, projectId: string, id: string, sequence: number,
    patch: { nodeType?: "GROUP" | "WORK_PACKAGE"; lifecycle?: "ACTIVE" | "RETIRED"; parent?: string }) {
    const revision = newUuidV7();
    await client.query(`insert into scope_item_revisions select (jsonb_populate_record(null::scope_item_revisions,
      to_jsonb(r)||jsonb_build_object('id',$3::text,'revision_number',r.revision_number+1,'project_sequence',$4::bigint,
        'node_type',coalesce($5::text,r.node_type::text),'lifecycle_state',coalesce($6::text,r.lifecycle_state::text),
        'retired_reason',case when $6='RETIRED' then 'SCOPE_REMOVED' else r.retired_reason::text end,
        'parent_scope_item_id',coalesce($7::uuid,r.parent_scope_item_id)))).*
      from scope_items s join scope_item_revisions r on r.project_id=s.project_id and r.id=s.current_revision_id
      where s.project_id=$1 and s.id=$2`, [projectId, id, revision, sequence, patch.nodeType ?? null, patch.lifecycle ?? null, patch.parent ?? null]);
    await client.query("update scope_items set current_revision_id=$3,lifecycle_state=coalesce($4::lifecycle_state,lifecycle_state) where project_id=$1 and id=$2", [projectId, id, revision, patch.lifecycle ?? null]);
  }

  async function exerciseParentGuard(f: Awaited<ReturnType<typeof parentGuardFixture>>, patch: Parameters<typeof stageGuardRevision>[4], reject: boolean, moveInTransaction = false) {
    const projectId = f.project.projectId;
    const snapshot = async () => ({
      project: (await pool.query("select change_sequence from projects where id=$1", [projectId])).rows,
      pointers: (await pool.query("select id,current_revision_id,lifecycle_state from scope_items where project_id=$1 order by id", [projectId])).rows,
      history: (await pool.query("select count(*)::int as n from scope_item_revisions where project_id=$1", [projectId])).rows,
    });
    const before = await snapshot(), client = await pool.connect();
    try {
      await client.query("begin"); await client.query("set local plan_cache_mode=force_custom_plan");
      const locked = await client.query("select change_sequence from projects where id=$1 for update", [projectId]);
      const sequence = Number(locked.rows[0].change_sequence) + 1;
      // Queue the parent first: its check must still see the child's final move.
      await stageGuardRevision(client, projectId, f.a, sequence, patch);
      if (moveInTransaction) await stageGuardRevision(client, projectId, f.child, sequence, { parent: f.b });
      await client.query("update projects set change_sequence=$2 where id=$1", [projectId, sequence]);
      const checked = client.query("set constraints scope_current_state_valid immediate");
      if (reject) await expect(checked).rejects.toMatchObject({ code: "23514", message: "a WORK_PACKAGE must remain a leaf and an active child must have an active GROUP parent" });
      else { await checked; await client.query("set constraints all immediate"); }
    } finally { await client.query("rollback"); client.release(); }
    expect(await snapshot()).toEqual(before);
  }

  it.each([false, true])("deferred parent guard rejects a work package with a current child, retired=%s", async retired => {
    await exerciseParentGuard(await parentGuardFixture(retired), { nodeType: "WORK_PACKAGE" }, true);
  });
  it("deferred parent guard rejects parent retirement without a queued child update", async () => {
    await exerciseParentGuard(await parentGuardFixture(false), { lifecycle: "RETIRED" }, true);
  });
  it("deferred parent guard accepts retirement when every current child is already retired", async () => {
    await exerciseParentGuard(await parentGuardFixture(true), { lifecycle: "RETIRED" }, false);
  });
  it.each([false, true])("deferred parent guard ignores historical placement, same transaction=%s", async sameTransaction => {
    const f = await parentGuardFixture(false);
    if (!sameTransaction) {
      const child = (await f.queries.current(f.project.projectId)).items.find(i => i.scopeItemId === f.child)!;
      await f.service.reviseScopeItem({ ...f.command(), scopeItemId: f.child, baseRevisionId: child.revisionId, patch: { parentScopeItemId: f.b } });
    }
    await exerciseParentGuard(f, { nodeType: "WORK_PACKAGE" }, false, sameTransaction);
  });

  it("reconstructs exact synthetic history and preserves project isolation", async () => {
    const proof = await seedM2AProof(database);
    const queries = new HierarchyQueries(database);
    const initial = await queries.atSequence(proof.projectAId, proof.initialSequence, {
      includeRetired: true,
    });
    const final = await queries.atSequence(proof.projectAId, proof.finalSequence, {
      includeRetired: true,
    });

    const movedInitially = initial.items.find(
      (item) => item.scopeItemId === proof.movedWorkPackageId,
    );
    const movedFinally = final.items.find(
      (item) => item.scopeItemId === proof.movedWorkPackageId,
    );
    const retiredFinally = final.items.find(
      (item) => item.scopeItemId === proof.retiredWorkPackageId,
    );
    expect(movedInitially).toMatchObject({
      title: "Original synthetic package",
      outlineCode: "1.1.1.1.1.1",
      tagIds: [],
    });
    expect(movedFinally).toMatchObject({
      title: "Moved and renamed synthetic package",
      outlineCode: "1.1.1.1.2.1",
      tagIds: [proof.featureTagId],
    });
    expect(movedFinally?.parentScopeItemId).not.toBe(movedInitially?.parentScopeItemId);
    expect(movedFinally?.dimensionValues.map((value) => value.valueId)).toContain(
      proof.machineValueId,
    );
    expect(retiredFinally?.lifecycleState).toBe("RETIRED");
    expect((await queries.current(proof.projectAId)).items).not.toContainEqual(
      expect.objectContaining({ scopeItemId: proof.retiredWorkPackageId }),
    );

    const byId = new Map(final.items.map((item) => [item.scopeItemId, item]));
    let depth = 0;
    let cursor = movedFinally;
    while (cursor) {
      depth += 1;
      cursor = cursor.parentScopeItemId ? byId.get(cursor.parentScopeItemId) : undefined;
    }
    expect(depth).toBe(6);
    expect(isUuidV7(proof.projectAId)).toBe(true);
    expect(isUuidV7(movedFinally?.revisionId ?? "")).toBe(true);

    const projectB = await queries.current(proof.projectBId);
    expect(projectB.items).toHaveLength(2);
    expect(projectB.items.some((item) => item.scopeItemId === proof.movedWorkPackageId)).toBe(false);
  });

  it("detects stale revisions and replays an identical request exactly once", async () => {
    const { service, queries, actor, project, changeSet, root } = await createBasicProject("STALE");
    const workPackage = await service.createWorkPackage({
      projectId: project.projectId,
      requestId: newUuidV7(),
      changeSetId: changeSet.entityId,
      actor,
      parentScopeItemId: root.entityId,
      sortOrder: 0,
      title: "Original",
      tagIds: [],
      dimensionValueIds: [],
    });
    const before = await queries.current(project.projectId);
    const base = before.items.find((item) => item.scopeItemId === workPackage.entityId);
    expect(base).toBeDefined();

    const requestId = newUuidV7();
    const command = {
      projectId: project.projectId,
      requestId,
      changeSetId: changeSet.entityId,
      actor,
      scopeItemId: workPackage.entityId,
      baseRevisionId: base!.revisionId,
      patch: { title: "Client A" },
    };
    const first = await service.reviseScopeItem(command);
    const replay = await service.reviseScopeItem(command);
    expect(first.replayed).toBe(false);
    expect(replay).toMatchObject({
      replayed: true,
      committedSequence: first.committedSequence,
      entityId: workPackage.entityId,
    });

    await expect(
      service.reviseScopeItem({
        ...command,
        requestId: newUuidV7(),
        patch: { title: "Client B" },
      }),
    ).rejects.toMatchObject({ httpStatus: 409, code: "STALE_REVISION" });
    await expect(
      service.reviseScopeItem({ ...command, patch: { title: "Different replay" } }),
    ).rejects.toMatchObject({ httpStatus: 409, code: "IDEMPOTENCY_KEY_REUSED" });

    const after = await queries.current(project.projectId);
    expect(after.items.find((item) => item.scopeItemId === workPackage.entityId)?.title).toBe(
      "Client A",
    );
    const revisionCount = await pool.query<{ count: string }>(
      "select count(*)::text as count from scope_item_revisions where project_id = $1 and scope_item_id = $2",
      [project.projectId, workPackage.entityId],
    );
    expect(revisionCount.rows[0]?.count).toBe("2");
  });

  it("rejects a request ID already committed in another project before running the mutation", async () => {
    const first = await createBasicProject("REQUEST-A");
    const second = await createBasicProject("REQUEST-B");
    const requestId = newUuidV7();
    await first.service.createChangeSet({ projectId: first.project.projectId, requestId, actor: first.actor,
      reasonCode: "OTHER", internalReason: "Original request", sourceType: "SYSTEM" });
    const before = await second.queries.current(second.project.projectId);
    const counts = async () => (await pool.query(`select
      (select count(*) from change_sets where project_id=$1)::int as changes,
      (select count(*) from project_mutation_requests where project_id=$1)::int as receipts,
      (select count(*) from audit_events where project_id=$1)::int as events`, [second.project.projectId])).rows[0];
    const originalCounts = await counts();
    const attempt = second.service.createChangeSet({ projectId: second.project.projectId, requestId, actor: second.actor,
      reasonCode: "OTHER", internalReason: "Reused request", sourceType: "SYSTEM" });
    await expect(attempt).rejects.toMatchObject({
      httpStatus: 409, code: "IDEMPOTENCY_KEY_REUSED", message: expect.stringContaining("different project"),
    });
    await expect(attempt).rejects.toHaveProperty("details", { requestId });
    expect(await second.queries.current(second.project.projectId)).toEqual(before);
    expect(await counts()).toEqual(originalCounts);
  });

  it("rejects cycles, cross-project parents, and children below work packages without writing", async () => {
    const first = await createBasicProject("VALIDATE-A");
    const second = await createBasicProject("VALIDATE-B");
    const group = await first.service.createGroup({
      projectId: first.project.projectId,
      requestId: newUuidV7(),
      changeSetId: first.changeSet.entityId,
      actor: first.actor,
      parentScopeItemId: first.root.entityId,
      sortOrder: 0,
      title: "Group",
      tagIds: [],
      dimensionValueIds: [],
    });
    const leaf = await first.service.createWorkPackage({
      projectId: first.project.projectId,
      requestId: newUuidV7(),
      changeSetId: first.changeSet.entityId,
      actor: first.actor,
      parentScopeItemId: group.entityId,
      sortOrder: 0,
      title: "Leaf",
      tagIds: [],
      dimensionValueIds: [],
    });
    const snapshot = await first.queries.current(first.project.projectId);
    const rootRevision = snapshot.items.find((item) => item.scopeItemId === first.root.entityId)!;
    const groupRevision = snapshot.items.find((item) => item.scopeItemId === group.entityId)!;
    const beforeSequence = snapshot.sequence;
    const failedRequestId = newUuidV7();

    await expect(
      first.service.moveScopeSubtree({
        projectId: first.project.projectId,
        requestId: failedRequestId,
        changeSetId: first.changeSet.entityId,
        actor: first.actor,
        scopeItemId: first.root.entityId,
        baseRevisionId: rootRevision.revisionId,
        parentScopeItemId: group.entityId,
        sortOrder: 0,
      }),
    ).rejects.toMatchObject({ httpStatus: 422 });
    await expect(
      first.service.reviseScopeItem({
        projectId: first.project.projectId,
        requestId: newUuidV7(),
        changeSetId: first.changeSet.entityId,
        actor: first.actor,
        scopeItemId: group.entityId,
        baseRevisionId: groupRevision.revisionId,
        patch: { nodeType: "WORK_PACKAGE" },
      }),
    ).rejects.toMatchObject({ httpStatus: 422 });
    await expect(
      first.service.createWorkPackage({
        projectId: first.project.projectId,
        requestId: newUuidV7(),
        changeSetId: first.changeSet.entityId,
        actor: first.actor,
        parentScopeItemId: leaf.entityId,
        sortOrder: 0,
        title: "Illegal child",
        tagIds: [],
        dimensionValueIds: [],
      }),
    ).rejects.toMatchObject({ httpStatus: 422 });
    await expect(
      first.service.createGroup({
        projectId: first.project.projectId,
        requestId: newUuidV7(),
        changeSetId: first.changeSet.entityId,
        actor: first.actor,
        parentScopeItemId: second.root.entityId,
        sortOrder: 0,
        title: "Cross-project child",
        tagIds: [],
        dimensionValueIds: [],
      }),
    ).rejects.toMatchObject({ httpStatus: 422 });
    expect((await first.queries.current(first.project.projectId)).sequence).toBe(beforeSequence);
    const failedReceiptCount = await pool.query<{ count: string }>(
      "select count(*)::text as count from project_mutation_requests where request_id = $1",
      [failedRequestId],
    );
    expect(failedReceiptCount.rows[0]?.count).toBe("0");
  });

  it("retires a complete subtree atomically and requires every base revision", async () => {
    const context = await createBasicProject("RETIRE");
    const movableGroup = await context.service.createGroup({
      projectId: context.project.projectId,
      requestId: newUuidV7(),
      changeSetId: context.changeSet.entityId,
      actor: context.actor,
      parentScopeItemId: context.root.entityId,
      sortOrder: 1,
      title: "Movable active group",
      tagIds: [],
      dimensionValueIds: [],
    });
    const group = await context.service.createGroup({
      projectId: context.project.projectId,
      requestId: newUuidV7(),
      changeSetId: context.changeSet.entityId,
      actor: context.actor,
      parentScopeItemId: context.root.entityId,
      sortOrder: 0,
      title: "Retire group",
      tagIds: [],
      dimensionValueIds: [],
    });
    for (const [index, title] of ["First", "Second"].entries()) {
      await context.service.createWorkPackage({
        projectId: context.project.projectId,
        requestId: newUuidV7(),
        changeSetId: context.changeSet.entityId,
        actor: context.actor,
        parentScopeItemId: group.entityId,
        sortOrder: index,
        title,
        tagIds: [],
        dimensionValueIds: [],
      });
    }
    const before = await context.queries.current(context.project.projectId);
    const subtree = before.items.filter(
      (item) => item.scopeItemId === group.entityId || item.parentScopeItemId === group.entityId,
    );

    await expect(
      context.service.retireScopeSubtree({
        projectId: context.project.projectId,
        requestId: newUuidV7(),
        changeSetId: context.changeSet.entityId,
        actor: context.actor,
        rootScopeItemId: group.entityId,
        baseRevisionIds: { [group.entityId]: subtree.find((item) => item.scopeItemId === group.entityId)!.revisionId },
        retiredReason: "SCOPE_REMOVED",
      }),
    ).rejects.toMatchObject({ httpStatus: 409 });
    expect((await context.queries.current(context.project.projectId)).items).toHaveLength(
      before.items.length,
    );

    const baseRevisionIds = Object.fromEntries(
      subtree.map((item) => [item.scopeItemId, item.revisionId]),
    );
    const result = await context.service.retireScopeSubtree({
      projectId: context.project.projectId,
      requestId: newUuidV7(),
      changeSetId: context.changeSet.entityId,
      actor: context.actor,
      rootScopeItemId: group.entityId,
      baseRevisionIds,
      retiredReason: "SCOPE_REMOVED",
    });
    const after = await context.queries.atSequence(context.project.projectId, result.committedSequence, {
      includeRetired: true,
    });
    const retired = after.items.filter((item) => baseRevisionIds[item.scopeItemId]);
    expect(retired).toHaveLength(3);
    expect(retired.every((item) => item.lifecycleState === "RETIRED")).toBe(true);
    expect(retired.every((item) => item.projectSequence === result.committedSequence)).toBe(true);

    const movableRevision = after.items.find(
      (item) => item.scopeItemId === movableGroup.entityId,
    )!;
    await expect(
      context.service.moveScopeSubtree({
        projectId: context.project.projectId,
        requestId: newUuidV7(),
        changeSetId: context.changeSet.entityId,
        actor: context.actor,
        scopeItemId: movableGroup.entityId,
        baseRevisionId: movableRevision.revisionId,
        parentScopeItemId: group.entityId,
        sortOrder: 0,
      }),
    ).rejects.toMatchObject({
      httpStatus: 422,
      details: { hierarchyCode: "ACTIVE_UNDER_RETIRED" },
    });
    expect((await context.queries.current(context.project.projectId)).sequence).toBe(
      result.committedSequence,
    );
  });

  it("times out on a busy project while an independent project can still commit", async () => {
    const first = await createBasicProject("LOCK-A");
    const second = await createBasicProject("LOCK-B");
    const lockClient = await pool.connect();
    try {
      await lockClient.query("begin");
      await lockClient.query("select id from projects where id = $1 for update", [
        first.project.projectId,
      ]);

      await expect(
        second.service.createChangeSet({
          projectId: second.project.projectId,
          requestId: newUuidV7(),
          actor: second.actor,
          code: "INDEPENDENT",
          reasonCode: "OTHER",
          internalReason: "Independent project commit while project A is locked",
          sourceType: "SYSTEM",
        }),
      ).resolves.toMatchObject({ replayed: false });

      const shortTimeoutService = new ProjectService(database, { lockTimeoutMs: 50 });
      await expect(
        shortTimeoutService.createChangeSet({
          projectId: first.project.projectId,
          requestId: newUuidV7(),
          actor: first.actor,
          code: "TIMEOUT",
          reasonCode: "OTHER",
          internalReason: "Expected lock timeout",
          sourceType: "SYSTEM",
        }),
      ).rejects.toMatchObject({
        code: "PROJECT_LOCK_TIMEOUT",
        httpStatus: 503,
        retryable: true,
      });
    } finally {
      await lockClient.query("rollback");
      lockClient.release();
    }
  });

  it("enforces immutable revisions, no hard deletion, and composite project isolation", async () => {
    const first = await createBasicProject("SCHEMA-A");
    const second = await createBasicProject("SCHEMA-B");
    const tag = await first.service.createTag({
      projectId: first.project.projectId,
      requestId: newUuidV7(),
      changeSetId: first.changeSet.entityId,
      actor: first.actor,
      category: "FEATURE",
      name: "Schema tag",
    });
    const secondSnapshot = await second.queries.current(second.project.projectId);
    const secondRootRevision = secondSnapshot.items[0]!.revisionId;

    await expect(
      pool.query("update scope_item_revisions set title = 'tampered' where project_id = $1", [
        first.project.projectId,
      ]),
    ).rejects.toMatchObject({ code: "55000" });
    await expect(
      pool.query("delete from scope_items where project_id = $1", [first.project.projectId]),
    ).rejects.toMatchObject({ code: "55000" });
    await expect(
      pool.query(
        "insert into scope_item_revision_tags(project_id, scope_item_revision_id, tag_id) values ($1, $2, $3)",
        [second.project.projectId, secondRootRevision, tag.entityId],
      ),
    ).rejects.toMatchObject({ code: "55000" });

    // Exercise the composite FK on a pending owner, independently of the history guard.
    const isolationClient = await pool.connect();
    try {
      await isolationClient.query("begin");
      await isolationClient.query("select id from projects where id=$1 for update", [second.project.projectId]);
      const pendingRevision = newUuidV7();
      await isolationClient.query(`insert into scope_item_revisions(
        id,project_id,scope_item_id,revision_number,project_sequence,node_type,parent_scope_item_id,
        sort_order,outline_code,title,description,discipline,status_code,lifecycle_state,
        retired_reason,change_set_id,created_by,actor_assurance)
        select $1,project_id,scope_item_id,revision_number+1,$2,node_type,parent_scope_item_id,
        sort_order,outline_code,title,description,discipline,status_code,lifecycle_state,
        retired_reason,change_set_id,created_by,actor_assurance from scope_item_revisions where id=$3`,
        [pendingRevision, secondSnapshot.sequence + 1, secondRootRevision]);
      await expect(isolationClient.query(
        "insert into scope_item_revision_tags(project_id,scope_item_revision_id,tag_id) values($1,$2,$3)",
        [second.project.projectId, pendingRevision, tag.entityId],
      )).rejects.toMatchObject({ code: "23503" });
    } finally {
      await isolationClient.query("rollback");
      isolationClient.release();
    }

    const firstSnapshot = await first.queries.current(first.project.projectId);
    const firstRootRevision = firstSnapshot.items[0]!;
    const client = await pool.connect();
    try {
      await client.query("begin");
      await client.query("select id from projects where id = $1 for update", [
        first.project.projectId,
      ]);
      const pendingSequence = firstSnapshot.sequence + 1;
      await client.query(
        `insert into scope_item_revisions(
          id, project_id, scope_item_id, revision_number, project_sequence, node_type,
          parent_scope_item_id, sort_order, outline_code, title, description, discipline,
          status_code, lifecycle_state, retired_reason, change_set_id, created_by,
          actor_assurance
        )
        select $1, project_id, scope_item_id, revision_number + 1, $2, node_type,
          parent_scope_item_id, sort_order, outline_code, title, description, discipline,
          status_code, lifecycle_state, retired_reason, change_set_id, created_by,
          actor_assurance
        from scope_item_revisions where project_id = $3 and id = $4`,
        [newUuidV7(), pendingSequence, first.project.projectId, firstRootRevision.revisionId],
      );
      await expect(
        client.query(
          `insert into scope_item_revisions(
            id, project_id, scope_item_id, revision_number, project_sequence, node_type,
            parent_scope_item_id, sort_order, outline_code, title, description, discipline,
            status_code, lifecycle_state, retired_reason, change_set_id, created_by,
            actor_assurance
          )
          select $1, project_id, scope_item_id, revision_number + 2, $2, node_type,
            parent_scope_item_id, sort_order, outline_code, title, description, discipline,
            status_code, lifecycle_state, retired_reason, change_set_id, created_by,
            actor_assurance
          from scope_item_revisions where project_id = $3 and id = $4`,
          [newUuidV7(), pendingSequence, first.project.projectId, firstRootRevision.revisionId],
        ),
      ).rejects.toMatchObject({
        code: "23505",
        constraint: "scope_item_revisions_sequence_unique",
      });
    } finally {
      await client.query("rollback");
      client.release();
    }
  });
});
