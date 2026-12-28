import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { BaselineService } from "@/application/baseline-service";
import { ProjectImportService, type ImportCommitInput } from "@/application/project-import-service";
import { ProjectService } from "@/application/project-service";
import { TEST_FIXTURE_POOL_MAX } from "@/db/pool-limits";
import * as schema from "@/db/schema";
import { transferFixture, transferWorkPackage } from "@/domain/project-transfer/fixtures";
import { newUuidV7 } from "@/shared/uuid";
import { F19_IMPORT_LIMIT_CASE_BUDGET_MS, F19_IMPORT_LIMIT_TIMEOUT_MS } from "../../tests/f19-budgets";
import { requireDatabase } from "../../tests/helpers/database-test";
requireDatabase(["TEST_DATABASE_URL"]);

describe("project transfer atomic import", () => {
  let pool: Pool;

  beforeAll(() => {
    pool = new Pool({ connectionString: process.env.TEST_DATABASE_URL, max: TEST_FIXTURE_POOL_MAX });
  });
  afterAll(async () => { await pool.end(); });

  it("previews and commits the 5,000-item limit within the existing import timeout", async () => {
    const caseStarted = performance.now();
    await pool.query("truncate projects, users, calculation_model_families, lookup_sets restart identity cascade");
    const database = drizzle({ client: pool, schema });
    const service = new ProjectImportService(database);
    const user = await new ProjectService(database).ensureLocalUser({ externalKey: "import-test", name: "Import tester" });
    const actor = { ...user, assurance: "LOCAL_UNVERIFIED" as const };
    const d = transferFixture(); d.scope!.children = Array.from({ length: 4999 }, (_, i) => transferWorkPackage(`s-${i}`));
    d.phases!.push(...Array.from({ length: 998 }, (_, i) => ({ ref: `p-${i}`, name: `Phase ${i}` })));
    const started = performance.now();
    const content = JSON.stringify(d);
    const preview = await service.preview({ content });
    expect(preview.errors).toEqual([]);
    const input: ImportCommitInput = {
      content, requestId: newUuidV7(), actor, sha256: preview.sha256, fingerprint: preview.fingerprint,
      acknowledgedWarningIds: preview.warnings.map(warning => warning.id), code: preview.project!.code, name: preview.project!.name,
      changeSet: preview.changeSet ?? { reasonCode: "OTHER", internalReason: "Test import" },
    };
    const previewMs = performance.now() - started;
    const commitStarted = performance.now();
    const r = await service.commit(input);
    console.info("Project transfer limit timing", { previewMs, commitMs: performance.now() - commitStarted, scopeItems: 5000 });
    expect(await database.select().from(schema.scopeItems).where(eq(schema.scopeItems.projectId, r.projectId))).toHaveLength(5000);
    expect((await new BaselineService(database).preflight(r.projectId)).valid).toBe(true);
    d.scope!.children.push(transferWorkPackage("overflow"));
    expect((await service.preview({ content: JSON.stringify(d), code: "OVERFLOW" })).errors[0]!.rule).toBe("E13");
    // The ordinary unit lane enforced this cap through its report checker.
    expect(performance.now() - caseStarted).toBeLessThanOrEqual(F19_IMPORT_LIMIT_CASE_BUDGET_MS);
  }, F19_IMPORT_LIMIT_TIMEOUT_MS);
});
