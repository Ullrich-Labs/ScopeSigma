import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { expect, it } from "vitest";
import { SINGLE_CONNECTION_TEST_POOL_MAX } from "@/db/pool-limits";
import * as schema from "@/db/schema";
import { copyFixture } from "@/domain/project-copy/fixtures";
import { newUuidV7 } from "@/shared/uuid";
import { F19_RETIREMENT_LOCK_BUDGET_MS, F19_RETIREMENT_STATEMENT_BUDGET } from "../../tests/f19-budgets";
import { EditingQueries } from "./editing-queries";
import { copyTestImport } from "./project-copy-test-fixture";
import { ProjectService } from "./project-service";
import { requireDatabase } from "../../tests/helpers/database-test";
requireDatabase(["APP_TEST_DATABASE_URL"]);

it("retires 500 populated scope items within the project lock budgets", async () => {
  const app = new Pool({
    connectionString: process.env.APP_TEST_DATABASE_URL,
    max: SINGLE_CONNECTION_TEST_POOL_MAX,
    options: "-c statement_timeout=15000",
  });
  let measuring = false;
  let lockAcquiredAt: number | undefined;
  let lockDurationMs: number | undefined;
  let statements = 0;
  let projectLocks = 0;
  app.on("connect", client => {
    const query = client.query.bind(client) as (...args: unknown[]) => Promise<unknown>;
    client.query = (async (...args: unknown[]) => {
      if (!measuring) return query(...args);
      const sql = typeof args[0] === "string" ? args[0] : (args[0] as { text: string }).text;
      const statement = sql.trim().toLowerCase();
      if (lockAcquiredAt !== undefined) statements++;
      const result = await query(...args);
      // Measure the client-observed interval after lock acquisition through the
      // COMMIT response, including deferred checks. Count client SQL calls only.
      // The timer starts at the first project lock; a later lock statement would be
      // a protocol defect, so it is counted and asserted rather than restarting it.
      if (/^select\b.*\bfrom "projects".*\bfor (update|share|no key update|key share)$/s.test(statement)) {
        projectLocks++;
        lockAcquiredAt ??= performance.now();
      }
      if (statement === "commit" && lockAcquiredAt !== undefined) {
        lockDurationMs = performance.now() - lockAcquiredAt;
        measuring = false;
      }
      return result;
    }) as typeof client.query;
  });
  try {
    const database = drizzle({ client: app, schema });
    const projects = new ProjectService(database);
    const queries = new EditingQueries(database);
    const actor = {
      ...await projects.ensureLocalUser({ externalKey: `retire-perf-${newUuidV7()}`, name: "Retirement performance operator" }),
      assurance: "LOCAL_UNVERIFIED" as const,
    };
    const { projectId } = await copyTestImport(database, actor, copyFixture(`RETIRE-PERF-${newUuidV7()}`, 499));
    const { entityId: changeSetId } = await projects.createChangeSet({
      projectId, actor, requestId: newUuidV7(), reasonCode: "OTHER",
      internalReason: "Retire the synthetic subtree", sourceType: "MANUAL",
    });
    const snapshot = await queries.snapshot(projectId);
    const root = snapshot.items.find(item => item.values.parentScopeItemId === null);
    expect(root?.values.nodeType).toBe("GROUP");
    const rootScopeItemId = root!.id;
    const { baseRevisionIds, baseEstimateRevisionIds } = await queries.retirementPreview(projectId, rootScopeItemId);
    expect(Object.keys(baseRevisionIds)).toHaveLength(500);
    expect(Object.keys(baseEstimateRevisionIds)).toHaveLength(499);

    measuring = true;
    const result = await projects.retireScopeSubtree({
      projectId, actor, requestId: newUuidV7(), changeSetId, rootScopeItemId,
      baseRevisionIds, baseEstimateRevisionIds, retiredReason: "SCOPE_REMOVED",
    });
    expect(result).toMatchObject({ entityId: rootScopeItemId, committedSequence: snapshot.sequence + 1, replayed: false });
    expect(lockDurationMs, "expected a project lock followed by COMMIT").toBeDefined();
    console.info(`F-19 RETIREMENT 500: ${statements} statements under lock, ${lockDurationMs!.toFixed(1)} ms through COMMIT`);
    expect(projectLocks, "the project row is locked exactly once").toBe(1);
    expect(statements).toBeGreaterThan(0);
    expect(statements).toBeLessThanOrEqual(F19_RETIREMENT_STATEMENT_BUDGET);
    expect(lockDurationMs!).toBeLessThan(F19_RETIREMENT_LOCK_BUDGET_MS);

    const [items, estimates] = await Promise.all([
      database.select({ id: schema.scopeItems.id, state: schema.scopeItems.lifecycleState })
        .from(schema.scopeItems).where(eq(schema.scopeItems.projectId, projectId)),
      database.select({ id: schema.estimates.id, state: schema.estimates.lifecycleState })
        .from(schema.estimates).where(eq(schema.estimates.projectId, projectId)),
    ]);
    expect(items.filter(item => item.state === "RETIRED").map(item => item.id).sort()).toEqual(Object.keys(baseRevisionIds).sort());
    expect(estimates.filter(estimate => estimate.state === "RETIRED").map(estimate => estimate.id).sort()).toEqual(Object.keys(baseEstimateRevisionIds).sort());
  } finally {
    await app.end();
  }
}, 60_000);
