import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { CalculatorCatalogueQueries } from "@/application/calculator-catalogue-queries";
import { EditingQueries } from "@/application/editing-queries";
import { PlanningService } from "@/application/planning-service";
import { ProjectService } from "@/application/project-service";
import { ScopeWorkspaceQueries } from "@/application/scope-workspace-queries";
import { seedEditingWorkspace } from "@/application/synthetic-editing-workspace";
import type { ScopeSigmaDatabase } from "@/db/client";
import * as schema from "@/db/schema";
import { managedModels } from "@/domain/calculators/registry";
import { newUuidV7 } from "@/shared/uuid";

const { getDatabase } = vi.hoisted(() => ({ getDatabase: vi.fn() }));
vi.mock("@/db/client", () => ({ getDatabase }));
import { GET } from "@/app/api/projects/[projectId]/calculators/route";
import { requireDatabase } from "../../tests/helpers/database-test";
requireDatabase(["APP_TEST_DATABASE_URL"]);

describe.sequential("F-010 read-only calculator catalogue with application privileges", () => {
  let pool: Pool, database: ScopeSigmaDatabase, projectId: string, otherId: string;
  let actor: { userId: string; assurance: "LOCAL_UNVERIFIED" };
  const historicalId = newUuidV7(), draftId = newUuidV7(), retiredLookupId = newUuidV7(), draftLookupId = newUuidV7();
  const read = (id: string) => GET(new Request(`http://local/api/projects/${id}/calculators`), { params: Promise.resolve({ projectId: id }) });
  beforeAll(async () => {
    pool = new Pool({ connectionString: process.env.APP_TEST_DATABASE_URL }); database = drizzle({ client: pool, schema }); getDatabase.mockReturnValue(database);
    const service = new ProjectService(database);
    actor = { ...await service.ensureLocalUser({ externalKey: `f010-${newUuidV7()}`, name: "Catalogue synthetic author" }), assurance: "LOCAL_UNVERIFIED" };
    projectId = (await seedEditingWorkspace(database, `F010-A-${newUuidV7()}`, { actor })).projectId;
    otherId = (await seedEditingWorkspace(database, `F010-B-${newUuidV7()}`, { actor })).projectId;
    const [family] = await database.select().from(schema.calculationModelFamilies).where(eq(schema.calculationModelFamilies.key, "direct_hours"));
    const definition = managedModels.direct_hours;
    for (const [id, version, status] of [[historicalId, "f010-historical", "PUBLISHED"], [draftId, "f010-draft", "DRAFT"]] as const) {
      await database.insert(schema.calculationModelVersions).values({ ...definition, id, familyId: family!.id, version, status,
        componentManifestJson: { components: definition.componentManifestJson.components.map(row => ({ ...row })), allocationTargets: definition.componentManifestJson.allocationTargets.map(row => ({ ...row })) },
        publishedBy: status === "PUBLISHED" ? actor.userId : null, publishedAt: status === "PUBLISHED" ? new Date("2026-11-08T12:00:00Z") : null });
    }
    await database.update(schema.calculationModelVersions).set({ status: "RETIRED" }).where(eq(schema.calculationModelVersions.id, historicalId));
    const setId = newUuidV7(); await database.insert(schema.lookupSets).values({ id: setId, key: `f010-${setId}`, name: "Catalogue synthetic lookup" });
    for (const [id, version] of [[retiredLookupId, "1"], [draftLookupId, "2"]]) {
      await database.insert(schema.lookupSetVersions).values({ id: id!, lookupSetId: setId, version: version!, status: "DRAFT" });
      await database.insert(schema.lookupEntries).values([2, 0, 1].map(sortOrder => ({ id: newUuidV7(), lookupSetVersionId: id!, key: `entry-${sortOrder}`, inputJson: { size: `Size ${sortOrder}` }, outputJson: { hours: "0.123456" }, sortOrder })));
    }
    await database.update(schema.lookupSetVersions).set({ status: "PUBLISHED", publishedBy: actor.userId, publishedAt: new Date() }).where(eq(schema.lookupSetVersions.id, retiredLookupId));
    await database.update(schema.lookupSetVersions).set({ status: "RETIRED" }).where(eq(schema.lookupSetVersions.id, retiredLookupId));
  });
  afterAll(async () => { await pool.end(); });
  it("lists every publication state and preserves stored definitions, authors, timestamps and lookup order", async () => {
    const result = await new CalculatorCatalogueQueries(database).snapshot(projectId);
    expect(new Set(result.models.map(row => row.status))).toEqual(new Set(["PUBLISHED", "RETIRED", "DRAFT"]));
    expect(new Set(result.lookups.map(row => row.status))).toEqual(new Set(["PUBLISHED", "RETIRED", "DRAFT"]));
    expect(result.models.find(row => row.id === historicalId)).toMatchObject({ status: "RETIRED", offeredForNewEstimates: false, publishedBy: "Catalogue synthetic author", publishedAt: "2026-11-08T12:00:00.000Z", inputSchemaJson: managedModels.direct_hours.inputSchemaJson });
    expect(result.models.find(row => row.id === draftId)).toMatchObject({ status: "DRAFT", publishedAt: null, publishedBy: null, offeredForNewEstimates: false });
    for (const id of [retiredLookupId, draftLookupId]) expect(result.lookups.find(row => row.id === id)?.entries.map(row => [row.sortOrder, row.outputJson.hours])).toEqual([[0, "0.123456"], [1, "0.123456"], [2, "0.123456"]]);
    const legacy = result.models.find(row => row.familyKey === "legacy_psp" && row.offeredForNewEstimates)!;
    expect(legacy.lookupSetVersionIds).toHaveLength(2);
    expect(result.models.find(row => row.familyKey === "direct_hours" && row.offeredForNewEstimates)?.lookupSetVersionIds).toEqual([]);
  });
  it("agrees with the editor admission rule, including the PSP two-lookup condition", async () => {
    const check = async (db: ScopeSigmaDatabase, missingLookup: boolean) => {
      const catalogue = await new CalculatorCatalogueQueries(db).snapshot(projectId), editing = await new EditingQueries(db).snapshot(projectId);
      for (const model of catalogue.models) expect(model.offeredForNewEstimates).toBe(editing.models.find(row => row.id === model.id)?.editable ?? false);
      expect(catalogue.models.find(row => row.familyKey === "legacy_psp" && row.version === "260722-v2")?.offeredForNewEstimates).toBe(!missingLookup);
    };
    await check(database, false);
    const rollback = new Error("rollback synthetic retirement");
    await expect(database.transaction(async tx => {
      const [lookup] = await tx.select().from(schema.lookupSetVersions).innerJoin(schema.lookupSets, eq(schema.lookupSets.id, schema.lookupSetVersions.lookupSetId))
        .where(and(eq(schema.lookupSets.key, "base-hours"), eq(schema.lookupSetVersions.status, "PUBLISHED")));
      await tx.update(schema.lookupSetVersions).set({ status: "RETIRED" }).where(eq(schema.lookupSetVersions.id, lookup!.lookup_set_versions.id));
      await check(tx as unknown as ScopeSigmaDatabase, true);
      throw rollback;
    })).rejects.toBe(rollback);
  });
  it("counts only current active estimates on this project's active scope, matching the Scope workspace", async () => {
    const service = new ProjectService(database), planning = new PlanningService(database);
    const other = await new ScopeWorkspaceQueries(database).snapshot(otherId), item = other.items.find(row => row.estimate)!;
    const change = await service.createChangeSet({ projectId: otherId, requestId: newUuidV7(), actor, reasonCode: "OTHER", internalReason: "Catalogue isolation fixture", sourceType: "SYSTEM" });
    await planning.retireEstimate({ projectId: otherId, requestId: newUuidV7(), changeSetId: change.entityId, actor, estimateId: item.estimate!.id, baseRevisionId: item.estimate!.revisionId, retiredReason: "REPLACED" });
    const next = other.items.find(row => row.estimate && row.id !== item.id)!;
    await service.retireScopeSubtree({ projectId: otherId, requestId: newUuidV7(), changeSetId: change.entityId, actor, rootScopeItemId: next.id,
      baseRevisionIds: { [next.id]: next.revisionId }, baseEstimateRevisionIds: { [next.estimate!.id]: next.estimate!.revisionId }, retiredReason: "SCOPE_REMOVED" });
    for (const id of [projectId, otherId]) {
      const workspace = await new ScopeWorkspaceQueries(database).snapshot(id), catalogue = await new CalculatorCatalogueQueries(database).snapshot(id);
      expect(catalogue.models.reduce((sum, row) => sum + row.usedByCurrentEstimates, 0)).toBe(id === projectId ? 3 : 1);
      for (const model of catalogue.models) expect(model.usedByCurrentEstimates).toBe(workspace.items.filter(row => row.estimate?.modelFamilyKey === model.familyKey && row.estimate.modelVersion === model.version).length);
    }
  });
  it("serves the real service through GET, returns 404/400, and leaves project sequence and mutation receipts unchanged", async () => {
    const before = await database.select().from(schema.projects).where(eq(schema.projects.id, projectId));
    const receipts = await database.select().from(schema.projectMutationRequests).where(eq(schema.projectMutationRequests.projectId, projectId));
    const response = await read(projectId);
    expect(response.status).toBe(200); expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual(await new CalculatorCatalogueQueries(database).snapshot(projectId));
    expect((await read(newUuidV7())).status).toBe(404); expect((await read("invalid")).status).toBe(400);
    expect(await database.select().from(schema.projects).where(eq(schema.projects.id, projectId))).toEqual(before);
    expect(await database.select().from(schema.projectMutationRequests).where(eq(schema.projectMutationRequests.projectId, projectId))).toEqual(receipts);
  });
});
