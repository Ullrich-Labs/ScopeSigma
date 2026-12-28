import { reviseSyntheticRoot } from "@/application/synthetic-root";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { BaselineQueries } from "@/application/baseline-queries";
import { BaselineService } from "@/application/baseline-service";
import { createApprovedLegacyDefinitions } from "@/application/legacy-definitions";
import { PlanningService } from "@/application/planning-service";
import { ProjectService } from "@/application/project-service";
import { scopeHistory } from "@/application/scope-history-queries";
import { ScopeWorkspaceQueries } from "@/application/scope-workspace-queries";
import { HISTORY_LIMITS, type WorkspaceHistoryRevision } from "@/contracts/scope-workspace";
import type { ScopeSigmaDatabase } from "@/db/client";
import * as schema from "@/db/schema";
import { newUuidV7 } from "@/shared/uuid";
import { requireDatabase } from "../../tests/helpers/database-test";
requireDatabase(["APP_TEST_DATABASE_URL"]);

const field = (row: WorkspaceHistoryRevision, key: string) => row.fields.find(field => field.field === key)!;

describe.sequential("ULL-31 bounded revision comparisons through the non-owner role", () => {
  let pool: Pool; let database: ScopeSigmaDatabase;
  beforeAll(() => {
    pool = new Pool({ connectionString: process.env.APP_TEST_DATABASE_URL });
    database = drizzle({ client: pool, schema });
  });
  afterAll(async () => pool.end());

  async function fixture() {
    const scopes = new ProjectService(database); const planning = new PlanningService(database);
    const actor = { ...(await scopes.ensureLocalUser({ externalKey: `ull31-${newUuidV7()}`, name: "History test actor" })), assurance: "LOCAL_UNVERIFIED" as const };
    const project = await scopes.createProject({ requestId: newUuidV7(), actor, code: `ULL31-${newUuidV7()}`, name: "Synthetic history" });
    const projectId = project.projectId;
    const change = await scopes.createChangeSet({ projectId, requestId: newUuidV7(), actor,
      code: "HISTORY", reasonCode: "CLARIFIED_SCOPE", internalReason: "Explain exact synthetic revisions",
      sourceType: "SYSTEM", sourceReference: "Synthetic ULL-31 provenance" });
    const command = () => ({ projectId, requestId: newUuidV7(), actor, changeSetId: change.entityId });
    const root = await reviseSyntheticRoot(scopes, { ...command(), patch: { title: "Root" } });
    const phase = await planning.createPhase({ ...command(), parentPhaseId: null, name: "Implementation", sortOrder: 0,
      startDate: null, finishDate: null, workingDurationMinutes: "4800" });
    const [phaseRevision] = await database.select().from(schema.phaseRevisions)
      .where(and(eq(schema.phaseRevisions.projectId, projectId), eq(schema.phaseRevisions.phaseId, phase.entityId)));
    const resource = await planning.createResourceType({ ...command(), key: "PLC", name: "PLC", sortOrder: 0 });
    const tag = await scopes.createTag({ ...command(), category: "FEATURE", name: "Test feature" });
    const dimension = await scopes.createDimension({ ...command(), key: "machine", name: "Machine", isMultiValue: false });
    const dimensionValue = await scopes.createDimensionValue({ ...command(), dimensionId: dimension.entityId, key: "line", label: "Line", sortOrder: 0 });
    const assignment = { resourceTypeId: resource.entityId, phaseId: phase.entityId, phaseRevisionId: phaseRevision!.id, assignmentUnits: "2", sortOrder: 0 };
    const item = await scopes.createWorkPackage({ ...command(), parentScopeItemId: root.entityId, title: "Original title", sortOrder: 0,
      tagIds: [tag.entityId], dimensionValueIds: [dimensionValue.entityId], resourceAssignments: [assignment] });
    const definitions = await createApprovedLegacyDefinitions(database, actor);
    const allocation = { allocationTargetKey: "direct_hours/direct_effort", phaseId: phase.entityId, phaseRevisionId: phaseRevision!.id,
      basisType: "HOURS" as const, basisValue: "10", resolvedHours: "10", sortOrder: 0 };
    const inputs = { directEffortHours: "10", commercialMode: "FIXED", commercialBufferRate: "0", sourceKind: "DIRECT", sourceFormula: null };
    const estimate = await planning.createCalculatedEstimate({ ...command(), scopeItemId: item.entityId,
      modelVersionId: definitions.modelVersionIds.directHours, inputsJson: inputs, lookupSetVersionIds: [], allocations: [allocation] });
    const queries = new ScopeWorkspaceQueries(database);
    const snapshot = () => queries.snapshot(projectId);
    const current = async () => (await snapshot()).items.find(row => row.id === item.entityId)!;
    const history = async () => scopeHistory(database, projectId, item.entityId, (await snapshot()).sequence);
    return { scopes, planning, actor, projectId, changeSetId: change.entityId, command, itemId: item.entityId,
      phaseId: phase.entityId, phaseRevision: phaseRevision!, assignment, allocation, inputs, estimateId: estimate.entityId,
      definitions, queries, snapshot, current, history };
  }

  it("adjacent revisions versus baseline endpoints and carry-forward", async () => {
    const f = await fixture(); const before = await f.current(); const baselineService = new BaselineService(database);
    const a = await baselineService.createBaseline({ projectId: f.projectId, actor: f.actor, name: "Before" });
    const first = await f.scopes.reviseScopeItem({ ...f.command(), scopeItemId: f.itemId, baseRevisionId: before.revisionId, patch: { title: "Intermediate title" } });
    const intermediate = await f.current();
    const second = await f.scopes.reviseScopeItem({ ...f.command(), scopeItemId: f.itemId, baseRevisionId: intermediate.revisionId, patch: { title: before.title } });
    const b = await baselineService.createBaseline({ projectId: f.projectId, actor: f.actor, name: "After" });
    const detail = await f.queries.detail(f.projectId, f.itemId, second.committedSequence);
    const latest = detail.history.find(row => row.kind === "Scope")!;
    expect(latest.previousRevision).toEqual({ revisionId: intermediate.revisionId, revisionNumber: 2, sequence: first.committedSequence });
    expect(latest.changedFields).toEqual(["title"]);
    expect(field(latest, "title")).toMatchObject({ previous: { value: "Intermediate title" }, next: { value: before.title } });
    expect(latest.carriedForwardFields).toEqual(expect.arrayContaining(["tags", "dimensions", "resourceAssignments"]));
    expect(field(latest, "resourceAssignments").previous).toEqual({ present: true, truncated: false, collectionTruncated: false });
    expect(field(latest, "resourceAssignments").next.value).toEqual([expect.objectContaining({ phaseRevisionId: f.phaseRevision.id, assignmentUnits: "2.0000" })]);
    expect(latest).toMatchObject({ entityId: f.itemId, actorId: f.actor.userId, actorAssurance: "LOCAL_UNVERIFIED", comparison: "REVISION",
      change: { changeSetId: f.changeSetId, actorName: "History test actor", sourceReference: "Synthetic ULL-31 provenance", sequence: second.committedSequence } });
    const creation = detail.history.find(row => row.kind === "Scope" && row.revisionNumber === 1)!;
    const storedScopes = await database.select().from(schema.scopeItemRevisions).where(eq(schema.scopeItemRevisions.projectId, f.projectId));
    const storedEstimates = await database.select().from(schema.estimateRevisions).where(eq(schema.estimateRevisions.projectId, f.projectId));
    for (const row of detail.history) {
      const stored = (row.kind === "Scope" ? storedScopes : storedEstimates).find(stored => stored.id === row.revisionId)!;
      expect(row.change.at).toBe(stored.createdAt.toISOString());
      expect(row.change.sequence).toBe(stored.projectSequence);
      expect(row.revisionNumber).toBe(stored.revisionNumber);
      for (const unchanged of row.fields.filter(field => field.status === "UNCHANGED")) {
        expect(unchanged.previous.present).toBe(true);
        expect(unchanged.previous).not.toHaveProperty("value");
        expect(unchanged.previous).not.toHaveProperty("preview");
      }
    }
    expect(creation).toMatchObject({ previousRevision: null, comparison: "CREATION", carriedForwardFields: [] });
    expect(field(creation, "description")).toMatchObject({ status: "ADDED", previous: { present: false }, next: { present: true, value: null } });
    const comparison = await new BaselineQueries(database).compare(f.projectId, a.baselineId, b.baselineId, "EXPECTED_EFFORT");
    expect(comparison.delta).toBe("0.000000");
    expect(comparison.items.find(row => row.scopeItemId === f.itemId)!.classifications).not.toContain("RENAMED");
  });

  it("inputs, model, lookup, override and phase pins", async () => {
    const f = await fixture(); const before = await f.current();
    const phaseChange = await f.planning.revisePhase({ ...f.command(), phaseId: f.phaseId, baseRevisionId: f.phaseRevision.id, patch: { name: "Implementation revised" } });
    await f.planning.reviseEstimate({ ...f.command(), estimateId: f.estimateId, baseRevisionId: before.estimate!.revisionId,
      patch: { inputsJson: { ...f.inputs, commercialBufferRate: "0.2" } } });
    const carried = (await f.history()).history.find(row => row.kind === "Estimate")!;
    expect(carried.changedFields).toContain("inputs");
    expect(carried.carriedForwardFields).toEqual(expect.arrayContaining(["allocations", "lookupVersionIds", "modelVersionId"]));
    expect(field(carried, "allocations").next.value).toEqual([expect.objectContaining({ phaseRevisionId: f.phaseRevision.id })]);
    const current = await f.current();
    const [newPhase] = await database.select().from(schema.phaseRevisions)
      .where(and(eq(schema.phaseRevisions.projectId, f.projectId), eq(schema.phaseRevisions.projectSequence, phaseChange.committedSequence)));
    await f.planning.reviseEstimate({ ...f.command(), estimateId: f.estimateId, baseRevisionId: current.estimate!.revisionId,
      patch: { modelVersionId: f.definitions.modelVersionIds.legacyPsp, lookupSetVersionIds: Object.values(f.definitions.lookupVersionIds),
        inputsJson: { workPackageType: "Robot task", sizeOrDirectHours: "XS", commercialMode: "EFFORT_DRIVEN",
          selectedEffortOverride: { hours: "7", reason: "Synthetic approved override", sourceFormula: null } },
        allocations: [{ ...f.allocation, allocationTargetKey: "legacy_psp/selected_expected_effort", phaseRevisionId: newPhase!.id, basisValue: "7", resolvedHours: "7" }] } });
    const changed = (await f.history()).history.find(row => row.kind === "Estimate")!;
    expect(changed.entityId).toBe(f.estimateId);
    expect(changed.previousRevision?.revisionId).toBe(current.estimate!.revisionId);
    expect(changed.changedFields).toEqual(expect.arrayContaining(["inputs", "modelVersionId", "lookupVersionIds", "overrideSummary", "allocations", "components"]));
    expect(field(changed, "modelVersionId").next.value).toBe(f.definitions.modelVersionIds.legacyPsp);
    expect(field(changed, "lookupVersionIds").next.value).toEqual(Object.values(f.definitions.lookupVersionIds).sort());
    expect(field(changed, "allocations").next.value).toEqual([expect.objectContaining({ phaseRevisionId: newPhase!.id, hours: "7.000000" })]);
    expect(field(changed, "expectedEffortHours").next.value).toBe("7.000000");
  });

  it("resource edits, estimate replacement and retirement", async () => {
    const f = await fixture(); const original = await f.current();
    await f.scopes.reviseScopeItem({ ...f.command(), scopeItemId: f.itemId, baseRevisionId: original.revisionId,
      patch: { resourceAssignments: [{ ...f.assignment, assignmentUnits: "0.2" }] } });
    const scope = (await f.history()).history.find(row => row.kind === "Scope")!;
    expect(scope.changedFields).toEqual(["resourceAssignments"]);
    expect(field(scope, "resourceAssignments")).toMatchObject({ previous: { value: [expect.objectContaining({ assignmentUnits: "2.0000" })] },
      next: { value: [expect.objectContaining({ assignmentUnits: "0.2000" })] } });
    await f.planning.retireEstimate({ ...f.command(), estimateId: f.estimateId, baseRevisionId: original.estimate!.revisionId, retiredReason: "REPLACED" });
    const replacement = await f.planning.createCalculatedEstimate({ ...f.command(), scopeItemId: f.itemId,
      modelVersionId: f.definitions.modelVersionIds.directHours, inputsJson: f.inputs, lookupSetVersionIds: [], allocations: [f.allocation] });
    const estimates = (await f.history()).history.filter(row => row.kind === "Estimate");
    expect(estimates[0]).toMatchObject({ entityId: replacement.entityId, revisionNumber: 1, previousRevision: null, comparison: "CREATION" });
    const retired = estimates.find(row => row.lifecycle === "RETIRED")!;
    expect(retired.previousRevision?.revisionId).toBe(original.estimate!.revisionId);
    expect(field(retired, "lifecycleState")).toMatchObject({ previous: { value: "ACTIVE" }, next: { value: "RETIRED" } });
  });

  it("project/sequence isolation and immutable read-only history", async () => {
    const f = await fixture(); const pinned = await f.snapshot(); const item = await f.current();
    const before = await f.queries.detail(f.projectId, f.itemId, pinned.sequence);
    const storedBefore = await database.select().from(schema.scopeItemRevisions).where(eq(schema.scopeItemRevisions.projectId, f.projectId));
    await f.scopes.reviseScopeItem({ ...f.command(), scopeItemId: f.itemId, baseRevisionId: item.revisionId, patch: { title: "Later commit" } });
    expect(await f.queries.detail(f.projectId, f.itemId, pinned.sequence)).toEqual(before);
    const other = await f.scopes.createProject({ requestId: newUuidV7(), actor: f.actor, code: `OTHER-${newUuidV7()}`, name: "Other" });
    expect((await scopeHistory(database, other.projectId, f.itemId, Number.MAX_SAFE_INTEGER)).history).toEqual([]);
    await expect(f.queries.detail(other.projectId, f.itemId, other.committedSequence)).rejects.toMatchObject({ httpStatus: 404 });
    const latestSequence = (await f.snapshot()).sequence;
    await f.queries.detail(f.projectId, f.itemId, latestSequence);
    expect((await f.snapshot()).sequence).toBe(latestSequence);
    const storedAfter = await database.select().from(schema.scopeItemRevisions).where(eq(schema.scopeItemRevisions.projectId, f.projectId));
    expect(storedBefore.every(row => storedAfter.some(after => JSON.stringify(row) === JSON.stringify(after)))).toBe(true);
  });

  it("history/baseline caps and off-window calculation", async () => {
    const f = await fixture(); const original = await f.current(); let revisionId = original.revisionId;
    for (let index = 0; index < HISTORY_LIMITS.revisions + 2; index++) {
      await f.scopes.reviseScopeItem({ ...f.command(), scopeItemId: f.itemId, baseRevisionId: revisionId, patch: { title: `Revision ${index}` } });
      revisionId = (await f.current()).revisionId;
      await new BaselineService(database).createBaseline({ projectId: f.projectId, actor: f.actor, name: `Baseline ${index}` });
    }
    const detail = await f.queries.detail(f.projectId, f.itemId, (await f.snapshot()).sequence);
    expect(detail.history).toHaveLength(HISTORY_LIMITS.revisions);
    expect(detail.historyWindow).toMatchObject({ limit: HISTORY_LIMITS.revisions, hasMore: true });
    const oldest = detail.history.at(-1)!;
    expect(detail.historyWindow.oldestKey).toEqual({ sequence: oldest.change.sequence, kind: oldest.kind, revisionId: oldest.revisionId });
    expect(detail.historyWindow.oldestSequence).toBe(oldest.change.sequence);
    expect(oldest.previousRevision).not.toBeNull();
    expect(detail.history.some(row => row.revisionId === oldest.previousRevision!.revisionId)).toBe(false);
    expect(field(oldest, "title").previous.value).toBe(`Revision ${oldest.revisionNumber - 3}`);
    expect(detail.baselines).toHaveLength(HISTORY_LIMITS.baselines);
    expect(detail.baselinesWindow.hasMore).toBe(true);
    expect(detail.history.some(row => row.revisionId === original.estimate!.revisionId)).toBe(false);
    expect(detail.calculation?.inputs.directEffortHours).toBe("10.000000");
  }, 120_000);

  it("long values, shared prefixes, exact collection boundary and empty history", async () => {
    const f = await fixture(); const prefix = "x".repeat(HISTORY_LIMITS.valueCharacters + 10); let current = await f.current();
    await f.scopes.reviseScopeItem({ ...f.command(), scopeItemId: f.itemId, baseRevisionId: current.revisionId, patch: { description: prefix + "before" } });
    current = await f.current();
    await f.scopes.reviseScopeItem({ ...f.command(), scopeItemId: f.itemId, baseRevisionId: current.revisionId, patch: { description: prefix + "after" } });
    const history = (await f.history()).history;
    const description = field(history[0]!, "description");
    expect(description.status).toBe("CHANGED");
    expect(description.previous.preview).toBe(description.next.preview);
    expect(description.previous).toMatchObject({ value: null, truncated: true });
    expect(description.next).toMatchObject({ value: null, truncated: true });
    expect(description.next.preview).toHaveLength(HISTORY_LIMITS.valueCharacters);
    const tags: string[] = [];
    for (let index = 0; index < HISTORY_LIMITS.collectionEntries + 1; index++) {
      tags.push((await f.scopes.createTag({ ...f.command(), category: "TEST", name: `Tag ${index}` })).entityId);
    }
    current = await f.current();
    await f.scopes.reviseScopeItem({ ...f.command(), scopeItemId: f.itemId, baseRevisionId: current.revisionId,
      patch: { tagIds: tags.slice(0, HISTORY_LIMITS.collectionEntries) } });
    const boundary = (await f.history()).history[0]!;
    expect(field(boundary, "tags")).toMatchObject({ status: "CHANGED",
      previous: { collectionTruncated: false }, next: { collectionTruncated: false } });
    expect(boundary.incompleteFields).not.toContain("tags");
    current = await f.current();
    await f.scopes.reviseScopeItem({ ...f.command(), scopeItemId: f.itemId, baseRevisionId: current.revisionId, patch: { tagIds: tags } });
    const oversized = (await f.history()).history[0]!;
    expect(field(oversized, "description")).toMatchObject({ status: "UNCHANGED",
      previous: { present: true, truncated: true }, next: { preview: description.next.preview, truncated: true } });
    expect(field(oversized, "description").previous).not.toHaveProperty("value");
    expect(field(oversized, "description").previous).not.toHaveProperty("preview");
    expect(oversized.incompleteFields).toContain("tags");
    expect(oversized.carriedForwardFields).not.toContain("tags");
    expect(field(oversized, "tags")).toMatchObject({ status: "INCOMPLETE",
      previous: { collectionTruncated: false }, next: { collectionTruncated: true } });
    const empty = await scopeHistory(database, f.projectId, newUuidV7(), (await f.snapshot()).sequence);
    expect(empty).toEqual({ history: [],
      historyWindow: { limit: HISTORY_LIMITS.revisions, hasMore: false, oldestSequence: null, oldestKey: null } });
  }, 120_000);
});
