import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { SINGLE_CONNECTION_TEST_POOL_MAX } from "@/db/pool-limits";
import * as schema from "@/db/schema";
import { copyFixture, copyTargetFixture } from "@/domain/project-copy/fixtures";
import { newUuidV7 } from "@/shared/uuid";
import { F19_COPY_PREVIEW_BUDGET_MS, F19_COPY_TOTAL_BUDGET_MS } from "../../tests/f19-budgets";
import { ProjectCopyService } from "./project-copy-service";
import { copyTestCommit, copyTestImport, copyTestPreview } from "./project-copy-test-fixture";
import { ProjectService } from "./project-service";
import { requireDatabase } from "../../tests/helpers/database-test";
requireDatabase(["APP_TEST_DATABASE_URL"]);

it("copies 500 populated scope items within the preview and commit budgets", async () => {
  const app = new Pool({ connectionString: process.env.APP_TEST_DATABASE_URL, max: SINGLE_CONNECTION_TEST_POOL_MAX, options: "-c statement_timeout=15000" });
  const db = drizzle({ client: app, schema });
  try {
    const actor = { ...await new ProjectService(db).ensureLocalUser({ externalKey: `copy-perf-${newUuidV7()}`, name: "Copy performance operator" }), assurance: "LOCAL_UNVERIFIED" as const };
    const source = copyFixture(`COPY-PERF-SOURCE-${newUuidV7()}`, 499);
    const target = copyTargetFixture(`COPY-PERF-TARGET-${newUuidV7()}`);
    target.phases![1]!.name = "Fabrication";
    target.resourceTypes!.push({ key: "TARGET_FIELD", name: "Field technicians" });
    const { projectId: sourceProjectId } = await copyTestImport(db, actor, source);
    const { projectId: targetProjectId } = await copyTestImport(db, actor, target);
    const sourceScope = await db.select().from(schema.scopeItemRevisions).where(eq(schema.scopeItemRevisions.projectId, sourceProjectId));
    const targetScope = await db.select().from(schema.scopeItemRevisions).where(eq(schema.scopeItemRevisions.projectId, targetProjectId));
    const input = { sourceProjectId, sourceItemId: sourceScope.find(row => row.parentScopeItemId === null)!.scopeItemId,
      targetParentId: targetScope.find(row => row.parentScopeItemId === null)!.scopeItemId, phaseChoices: {}, resourceChoices: {} };
    const previewStart = performance.now();
    const preview = await copyTestPreview(db, targetProjectId, input);
    const previewMs = performance.now() - previewStart;
    expect(preview).toMatchObject({ canCommit: true, itemCount: 500, estimateCount: 499, warnings: [] });
    const commitStart = performance.now();
    const result = await new ProjectCopyService(db).commit(targetProjectId, copyTestCommit(input, preview), actor);
    const commitMs = performance.now() - commitStart;
    console.info(`F-19 COPY 500: preview ${previewMs.toFixed(1)} ms; commit ${commitMs.toFixed(1)} ms`);
    expect(result.itemCount).toBe(500);
    expect(previewMs).toBeLessThan(F19_COPY_PREVIEW_BUDGET_MS);
    expect(commitMs).toBeLessThan(F19_COPY_TOTAL_BUDGET_MS);
  } finally { await app.end(); }
}, 60_000);
