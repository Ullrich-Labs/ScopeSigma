import "dotenv/config";
import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { parseArgs } from "node:util";
import { z } from "zod";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { syntheticPreview } from "./m7-synthetic-preview";
import { assertRestoreReceiptTarget, restoreReceiptSchema } from "../ops/database-recovery";
import { BaselineQueries } from "@/application/baseline-queries";
import { BaselineService } from "@/application/baseline-service";
import { EditingQueries } from "@/application/editing-queries";
import { EditingService } from "@/application/editing-service";
import { ProjectService } from "@/application/project-service";
import { ScopeWorkspaceQueries } from "@/application/scope-workspace-queries";
import { seedSyntheticProject } from "@/application/synthetic-project";
import { comparisonMetrics, type BaselineComparison } from "@/contracts/baseline-delta";
import type { ScopeWorkspace } from "@/contracts/scope-workspace";
import * as schema from "@/db/schema";
import { reviewColumns, reviewProfiles } from "@/domain/workspace/calculation-review";
import { deriveWorkspace, emptyFilters, indexWorkspace } from "@/domain/workspace/project-view";
import { newUuidV7 } from "@/shared/uuid";

if(process.argv.includes("--vocabulary")){await import("./m7-vocabulary-performance");process.exit(process.exitCode??0);}
const {values:args}=parseArgs({options:{synthetic:{type:"boolean"},"restore-receipt":{type:"string"},output:{type:"string",default:"reports/m7/performance.json"}}});
// Explicit verification URL only. Restored targets retain their receipt gate.
const connectionString=args.synthetic?process.env.APP_TEST_DATABASE_URL:process.env.M7_PERFORMANCE_DATABASE_URL;
assert(connectionString,"Specify --synthetic with APP_TEST_DATABASE_URL, or M7_PERFORMANCE_DATABASE_URL with --restore-receipt.");
if(args.synthetic) assert.equal(new URL(connectionString).pathname,"/scopesigma_m2b_test");
else {assert(args["restore-receipt"],"--restore-receipt is required."); const receipt=restoreReceiptSchema.parse(JSON.parse(await readFile(args["restore-receipt"],"utf8")));assertRestoreReceiptTarget(connectionString,receipt);assert.equal(decodeURIComponent(new URL(connectionString).username),receipt.applicationRole.name);}
const pool=new Pool({connectionString,statement_timeout:60000}),database=drizzle({client:pool,schema});
const scopes=new ProjectService(database),baselines=new BaselineService(database),baselineQueries=new BaselineQueries(database),workspaceQueries=new ScopeWorkspaceQueries(database),editingQueries=new EditingQueries(database),editing=new EditingService(database);
const runId=newUuidV7(),timings:Array<{dataset:string;operation:string;layer:string;samplesMs:number[]}>=[];
const datasetCounts:Array<{dataset:string;projectId:string;sequence:number;scopeItems:number;workPackages:number;estimates:number;components:number;allocations:number;profiles:number}>=[];
async function measure<T>(dataset:string,operation:string,layer:string,run:()=>T|Promise<T>,count=3):Promise<T>{let result!:T;const samplesMs:number[]=[];for(let i=0;i<count;i++){const start=performance.now();result=await run();samplesMs.push(Number((performance.now()-start).toFixed(2)));}timings.push({dataset,operation,layer,samplesMs});process.stdout.write(`Measured ${dataset}/${operation}\n`);return result;}
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, nested]) => [key, canonical(nested)]));
  return value;
}
const snapshotIdentity = (value: unknown) => JSON.stringify(canonical(value));
try {
  const identity=(await pool.query("select r.rolsuper or r.rolcreatedb or r.rolcreaterole or has_schema_privilege(current_user,'public','CREATE') as privileged from pg_roles r where rolname=current_user")).rows[0];assert.equal(identity.privileged,false);
  const projectsBefore=await database.select({id:schema.projects.id,sequence:schema.projects.changeSequence}).from(schema.projects).orderBy(schema.projects.id);
  const actor={...await scopes.ensureLocalUser({externalKey:`m7-performance-${runId}`,name:"Synthetic performance operator"}),assurance:"LOCAL_UNVERIFIED" as const};
  async function measureWorkspace(dataset: string, projectId: string): Promise<ScopeWorkspace> {
    const workspace = await measure(dataset, "coherent-project-load", "APPLICATION_SERVICE", () => workspaceQueries.snapshot(projectId));
    const index = await measure(dataset, "hierarchy-index", "PURE_DOMAIN", () => indexWorkspace(workspace.items));
    const expanded = await measure(dataset, "expand-all", "PURE_DOMAIN", () => deriveWorkspace(workspace, index, emptyFilters, index.groups));
    assert.equal(expanded.rows.length, workspace.items.length);
    const collapsed = await measure(dataset, "collapse-all", "PURE_DOMAIN", () => deriveWorkspace(workspace, index, emptyFilters, []));
    assert.equal(collapsed.rows.length, workspace.items.filter(item => item.parentId === null).length);
    const leaf = workspace.items.find(item => item.nodeType === "WORK_PACKAGE"); assert(leaf);
    const filtered = await measure(dataset, "filter-one-item", "PURE_DOMAIN", () => deriveWorkspace(workspace, index, { ...emptyFilters, search: leaf.title }, index.groups));
    assert(filtered.matching.some(item => item.id === leaf.id));
    const profiles = reviewProfiles(workspace.items);
    await measure(dataset, "calculation-review-preparation", "PURE_DOMAIN", () => profiles.map(profile => {
      const derived = deriveWorkspace(workspace, index, emptyFilters, index.groups, profile.key);
      const columns = reviewColumns(workspace.items, profile.key, "All");
      return derived.rows.slice(0, 30).map(row => columns.map(column => column.value(row)));
    }));
    const snapshot = await editingQueries.snapshot(projectId);
    const estimateItem = snapshot.items.find(item => item.estimate && snapshot.models.some(model => model.id === item.estimate!.values.modelVersionId && model.familyKey === "legacy_psp"))
      ?? snapshot.items.find(item => item.estimate);
    assert(estimateItem?.estimate);
    const estimate = estimateItem.estimate;
    const calculation = await measure(dataset, "single-estimate-recalculation-preview", "APPLICATION_SERVICE", () => editing.execute(projectId,
      { action: "estimate.preview", scopeItemId: estimateItem.id, estimateId: estimate.id, baseRevisionId: estimate.revisionId, values: estimate.values }, actor));
    assert("kind" in calculation && calculation.kind === "estimate.preview");
    if ("kind" in calculation && calculation.kind === "estimate.preview") {
      assert(calculation.valid, "Stored inputs must reproduce a valid estimate preview.");
      for (const key of ["expectedEffortHours", "contingencyHours", "commercialBufferHours", "quotedEffortHours"] as const) assert.equal(calculation.calculation[key], estimate[key]);
    }
    datasetCounts.push({ dataset, projectId, sequence: workspace.sequence, scopeItems: workspace.items.length,
      workPackages: workspace.items.filter(item => item.nodeType === "WORK_PACKAGE").length,
      estimates: workspace.items.filter(item => item.estimate).length,
      components: workspace.items.reduce((total, item) => total + (item.estimate?.review.components.length ?? 0), 0),
      allocations: workspace.items.reduce((total, item) => total + (item.estimate?.allocations.length ?? 0), 0), profiles: profiles.length });
    return workspace;
  }

  // Restored-data comparisons need only the stored evidence and database, never source files.
  const restored = args.synthetic ? null : z.object({
    projectId: z.uuid(), baselineAId: z.uuid(), baselineBId: z.uuid(),
    comparisons: z.record(z.string(), z.object({ a: z.string(), b: z.string(), delta: z.string() })),
  }).parse(JSON.parse(await readFile("reports/private/m5-source/real-project-verification.json", "utf8")));
  const restoredBefore = restored ? snapshotIdentity(await Promise.all([
    baselineQueries.snapshot(restored.projectId, restored.baselineAId),
    baselineQueries.snapshot(restored.projectId, restored.baselineBId),
  ])) : null;
  if (restored) {
    await measureWorkspace("approved-source-restored", restored.projectId);
    for (const metric of comparisonMetrics) {
      const comparison: BaselineComparison = await measure<BaselineComparison>("approved-source-restored", `baseline-comparison-${metric}`, "APPLICATION_SERVICE",
        (): Promise<BaselineComparison> => baselineQueries.compare(restored.projectId, restored.baselineAId, restored.baselineBId, metric));
      assert(comparison.reconciled);
      assert.deepEqual({ a: comparison.totalA, b: comparison.totalB, delta: comparison.delta }, restored.comparisons[metric]);
    }
  }
  const dataset="synthetic-mixed-3000";
  const project=await scopes.createProject({requestId:newUuidV7(),actor,code:`M7-PERF-${runId}`,name:"Synthetic performance measurement · 3,000 mixed estimates"});
  const fixture=await measure(dataset,"synthetic-preview-generation","PURE_DOMAIN",syntheticPreview);
  await measure(dataset,"synthetic-seed","APPLICATION_SERVICE",()=>seedSyntheticProject(database,{projectId:project.projectId,requestId:newUuidV7(),actor,dataset:fixture}),1);
  const preflight=await measure(dataset,"baseline-preflight","APPLICATION_SERVICE",()=>baselines.preflight(project.projectId));assert(preflight.valid);
  const a=await measure(dataset,"baseline-creation","APPLICATION_SERVICE",()=>baselines.createBaseline({projectId:project.projectId,actor,name:"Performance A",versionLabel:"M7-PERF-A"}),1);
  const workspace=await measureWorkspace(dataset,project.projectId);assert.equal(workspace.items.filter(i=>i.nodeType==="WORK_PACKAGE").length,3000);
  const change=await scopes.createChangeSet({projectId:project.projectId,actor,requestId:newUuidV7(),reasonCode:"OTHER",internalReason:"Synthetic title-only comparison",sourceType:"MANUAL"});
  const item=workspace.items.find(i=>i.nodeType==="WORK_PACKAGE")!;
  await scopes.reviseScopeItem({projectId:project.projectId,actor,requestId:newUuidV7(),changeSetId:change.entityId,scopeItemId:item.id,baseRevisionId:item.revisionId,patch:{title:`${item.title} · comparison B`}});
  const b=await baselines.createBaseline({projectId:project.projectId,actor,name:"Performance B",versionLabel:"M7-PERF-B"});
  const comparisons=[];
  for(const metric of comparisonMetrics){const comparison=await measure(dataset,`baseline-comparison-${metric}`,"APPLICATION_SERVICE",()=>baselineQueries.compare(project.projectId,a.baselineId,b.baselineId,metric));assert(comparison.reconciled);assert.equal(comparison.delta,"0.000000");comparisons.push({metric,a:comparison.totalA,b:comparison.totalB,delta:comparison.delta});}
  const after=await database.select({id:schema.projects.id,sequence:schema.projects.changeSequence}).from(schema.projects).orderBy(schema.projects.id);
  assert.deepEqual(after.filter(p=>projectsBefore.some(prior=>prior.id===p.id)),projectsBefore);assert.equal(after.length,projectsBefore.length+1);
  if (restored) assert.equal(snapshotIdentity(await Promise.all([
    baselineQueries.snapshot(restored.projectId, restored.baselineAId),
    baselineQueries.snapshot(restored.projectId, restored.baselineBId),
  ])), restoredBefore);
  const output=path.resolve(args.output!);await mkdir(path.dirname(output),{recursive:true});
  await writeFile(output,JSON.stringify({status:"PASS",runId,datasets:datasetCounts,summary:fixture.summary,timings,comparisons,
    checks:{priorProjectSequencesUnchanged:true,nonOwnerApplicationRole:true},
    methodology:"Three read samples, one seed/baseline write sample. Invented inputs, two calculators, split allocations, title-only A/B. Workbook import retired by D-167; no source-file parsing benchmark. Local diagnostics, not browser usability or a production SLA."},null,2)+"\n");
  process.stdout.write(`PASS: ${timings.length} timing groups; ${JSON.stringify(datasetCounts)}\n`);
} finally {await pool.end();}
