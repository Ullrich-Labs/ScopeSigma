import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { performance } from "node:perf_hooks";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { syntheticPreview } from "./m7-synthetic-preview";
import * as schema from "@/db/schema";
import { PlanningService } from "@/application/planning-service";
import { ProjectService } from "@/application/project-service";
import { EditingQueries } from "@/application/editing-queries";
import { VocabularyService } from "@/application/vocabulary-service";
import { BaselineService } from "@/application/baseline-service";
import { BaselineQueries } from "@/application/baseline-queries";
import { seedSyntheticProject } from "@/application/synthetic-project";
import { ScopeWorkspaceQueries } from "@/application/scope-workspace-queries";
import { deriveWorkspace, emptyFilters, indexWorkspace } from "@/domain/workspace/project-view";
import { newUuidV7 } from "@/shared/uuid";

// Deliberately separate from source-bearing restored measurements. No fallback to
// a runtime connection and no deletion: author one fresh synthetic project only.
const connectionString = process.env.APP_TEST_DATABASE_URL;
assert(connectionString && new URL(connectionString).pathname === "/scopesigma_m2b_test", "Vocabulary performance requires the isolated verification database.");
const pool = new Pool({ connectionString, statement_timeout: 60000 });
const database = drizzle({ client: pool, schema }), projects = new ProjectService(database), baselines = new BaselineService(database);
const timings: Record<string, { samplesMs: number[]; medianMs: number; commitMs: number[] }> = {};
let activeOperation: string | null = null;
const commits = new Map<string, number[]>();
pool.on("connect", client => {
  const query = client.query.bind(client) as (...args: unknown[]) => Promise<unknown>;
  let projectWrite = false;
  client.query = ((...args: unknown[]) => {
    const statement = typeof args[0] === "string" ? args[0] : (args[0] as { text?: string })?.text;
    // Seed export/preview and global-definition transactions are not project write commits.
    if (statement?.trim().toLowerCase().startsWith("begin")) projectWrite = false;
    if (statement?.startsWith('update "projects" set "change_sequence"') || statement?.startsWith('insert into "baselines"')) projectWrite = true;
    if (statement?.trim().toLowerCase() !== "commit" || !activeOperation || !projectWrite) return query(...args);
    const name = activeOperation, start = performance.now();
    return query(...args).then(result => { const values = commits.get(name) ?? []; values.push(Number((performance.now() - start).toFixed(2))); commits.set(name, values); return result; });
  }) as typeof client.query;
});
async function measure<T>(name: string, run: () => Promise<T> | T, count = 3) {
  const samples: number[] = []; let result!: T; activeOperation = name;
  for (let i = 0; i < count; i++) { const t = performance.now(); result = await run(); samples.push(Number((performance.now() - t).toFixed(2))); }
  timings[name] = { samplesMs: samples, medianMs: [...samples].sort((a, b) => a - b)[Math.floor(count / 2)]!, commitMs: commits.get(name) ?? [] };
  activeOperation = null;
  return result;
}
try {
  const identity = (await pool.query("select r.rolsuper or r.rolcreatedb or r.rolcreaterole or has_schema_privilege(current_user,'public','CREATE') as privileged from pg_roles r where rolname=current_user")).rows[0];
  assert.equal(identity.privileged, false);
  const actor = { ...await projects.ensureLocalUser({ externalKey: newUuidV7(), name: "Synthetic vocabulary performance" }), assurance: "LOCAL_UNVERIFIED" as const };
  const project = await projects.createProject({ requestId: newUuidV7(), actor, code: `VOCAB-PERF-${newUuidV7()}`, name: "Synthetic 3,000-item vocabulary history" });
  const projectId = project.projectId;
  await measure("seed", () => seedSyntheticProject(database, { requestId: newUuidV7(), projectId, actor, dataset: syntheticPreview() }), 1);
  await new PlanningService(database).createResourceType({ projectId, actor, changeSetId: project.bootstrapChangeSetId, requestId: newUuidV7(), key: "synthetic", name: "Synthetic resource", sortOrder: 0 });
  const a = await measure("baselineA", () => baselines.createBaseline({ projectId, actor, name: "Before vocabulary edits" }), 1);
  const choices = await new EditingQueries(database).snapshot(projectId), service = new VocabularyService(database);
  for (const [kind, row, name] of [["TAG", choices.tags[0]!, choices.tags[0]!.name], ["DIMENSION_VALUE", choices.dimensions[0]!.values[0]!, choices.dimensions[0]!.values[0]!.label], ["RESOURCE_TYPE", choices.resourceTypes[0]!, choices.resourceTypes[0]!.name]] as const) {
    let revisionId: string | null = null;
    for (let i = 0; i < 5; i++) {
      await measure(`${kind}-rename-${i}`, () => service.execute({ action: "vocabulary.rename", requestId: newUuidV7(), projectId, actor, changeSetId: project.bootstrapChangeSetId, kind, id: row.id, baseRevisionId: revisionId, name: `${name} revision ${i + 1}` }), 1);
      const fresh = await new EditingQueries(database).snapshot(projectId);
      revisionId = kind === "TAG" ? fresh.tags.find(choice => choice.id === row.id)!.currentRevisionId! : kind === "RESOURCE_TYPE" ? fresh.resourceTypes.find(choice => choice.id === row.id)!.currentRevisionId! : fresh.dimensions.flatMap(d => d.values).find(choice => choice.id === row.id)!.currentRevisionId!;
    }
    await service.execute({ action: "vocabulary.retire", requestId: newUuidV7(), projectId, actor, changeSetId: project.bootstrapChangeSetId, kind, id: row.id, baseRevisionId: revisionId });
  }
  const b = await measure("baselineB", () => baselines.createBaseline({ projectId, actor, name: "After vocabulary edits" }), 1);
  const workspace = await measure("workspace", () => new ScopeWorkspaceQueries(database).snapshot(projectId));
  assert.equal(workspace.items.filter(row => row.nodeType === "WORK_PACKAGE").length, 3000);
  const index = indexWorkspace(workspace.items);
  await measure("dailyDerivation", () => deriveWorkspace(workspace, index, emptyFilters, index.groups));
  const comparison = await measure("comparison", () => new BaselineQueries(database).compare(projectId, a.baselineId, b.baselineId));
  assert.equal(comparison.delta, "0.000000"); assert(comparison.reconciled);
  // The documented bound is actual COMMIT, including deferred checks. Whole
  // operation timings are reported separately; read timings are diagnostic.
  for (const operation of ["seed", "baselineA", "baselineB"]) {
    assert.equal(timings[operation]!.commitMs.length, 1);
    assert(timings[operation]!.commitMs[0]! < 15000, `${operation} COMMIT exceeds the documented 15-second bound`);
  }
  const evidence = { status: "PASS", dataset: "synthetic-mixed-3000-with-vocabulary-history", workPackages: 3000, vocabularyRevisions: 18, projectId, timings, budgetMs: 15000, limitations: "Isolated synthetic service measurements; approved-source restore and human usability are not measured by this mode." };
  await mkdir("reports/m7", { recursive: true }); await writeFile("reports/m7/vocabulary-performance.json", JSON.stringify(evidence, null, 2) + "\n");
  console.log(JSON.stringify(evidence, null, 2));
} finally { await pool.end(); }
