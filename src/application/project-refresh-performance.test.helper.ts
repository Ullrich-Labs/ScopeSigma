import { REFRESH_FIXTURE_POOL_MAX } from "@/db/pool-limits";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as schema from "@/db/schema";
import { ProjectService } from "./project-service";
import { ProjectImportService } from "./project-import-service";
import { ProjectExportService } from "./project-export-service";
import { ProjectRefreshService } from "./project-refresh-service";
import { BaselineService } from "./baseline-service";
import type { ProjectTransferDocument, TransferGroup, TransferWorkPackage } from "@/contracts/project-transfer";
import { newUuidV7 } from "@/shared/uuid";
import type * as f19Budgets from "../../tests/f19-budgets";

type RefreshBudgets = Pick<typeof f19Budgets,
  "F19_DATABASE_COMMIT_BUDGET_MS" | "F19_REFRESH_PREVIEW_BUDGET_MS" | "F19_REFRESH_TOTAL_BUDGET_MS">;

// F-19 standing gate: the D-089 two-plan-mode protocol, 15s statement/COMMIT bound,
// restricted role and restored diagnostic table options. No trigger is bypassed.
export function registerRefreshPerformanceTest(
  mode: "forced-custom-stale" | "normal",
  { F19_DATABASE_COMMIT_BUDGET_MS, F19_REFRESH_PREVIEW_BUDGET_MS, F19_REFRESH_TOTAL_BUDGET_MS }: RefreshBudgets,
) {
  describe.sequential("F-19 refresh with accumulated history and dense associations", () => {
    let admin: Pool;
    beforeAll(() => { admin = new Pool({ connectionString: process.env.TEST_DATABASE_URL }); });
    afterAll(async () => { await admin.end(); });
    it(`refreshes 3,000 populated work packages: ${mode}`, async () => {
      await admin.query("truncate users,calculation_model_families,lookup_sets restart identity cascade");
      // Fixture preparation uses normal planning; the measured preview/commit below
      // switch the sole restricted-role session to the requested plan mode. Statistics
      // remain stale and small in custom mode throughout fixture preparation.
      const app = new Pool({ connectionString: process.env.APP_TEST_DATABASE_URL, max: REFRESH_FIXTURE_POOL_MAX, options: "-c statement_timeout=15000 -c plan_cache_mode=auto" });
      const commits: number[] = [];
      app.on("connect", client => {
        const query = client.query.bind(client) as (...args: unknown[]) => Promise<unknown>;
        client.query = ((...args: unknown[]) => {
          const text = typeof args[0] === "string" ? args[0] : (args[0] as { text?: string })?.text;
          if (text?.trim().toLowerCase() !== "commit") return query(...args);
          const start = performance.now(); return query(...args).then(result => { commits.push(performance.now() - start); return result; });
        }) as typeof client.query;
      });
      const changed: string[] = [], tables = ["scope_items", "scope_item_revisions", "estimates", "estimate_revisions", "baseline_scope_item_revisions", "baseline_estimate_revisions", "baseline_phase_revisions"];
      try {
        for (const table of tables) { await admin.query(`alter table public.${table} set (autovacuum_enabled=false)`); changed.push(table); }
        // Keep stale, small-table statistics in custom mode through all fixture history.
        await admin.query("analyze projects,scope_items,scope_item_revisions,estimates,estimate_revisions,baseline_scope_item_revisions,baseline_estimate_revisions,baseline_phase_revisions");
        const db = drizzle({ client: app, schema }), actor = { ...await new ProjectService(db).ensureLocalUser({ externalKey: `refresh-perf-${mode}`, name: "Refresh performance operator" }), assurance: "LOCAL_UNVERIFIED" as const };
        const tags = Array.from({ length: 10 }, (_, i) => ({ category: "FEATURE", name: `Tag ${i}` }));
        const fixture: ProjectTransferDocument = { format: "scopesigma.project-transfer", formatVersion: "1.8", project: { code: `REFRESH-PERF-${mode}`, name: "Synthetic refresh performance" }, tags,
          resourceTypes: [{ key: "SW", name: "Software" }], phases: Array.from({ length: 10 }, (_, i) => ({ ref: `phase-${i}`, name: `Phase ${i}`, workingDurationMinutes: "9600" })),
          scope: { ref: "root", type: "GROUP", title: "Root", tags, children: Array.from({ length: 30 }, (_, group): TransferGroup => ({ ref: `group-${group}`, type: "GROUP", title: `Group ${group}`, tags,
            children: Array.from({ length: 100 }, (_, leaf): TransferWorkPackage => { const i = group * 100 + leaf; return { ref: `work-${i}`, type: "WORK_PACKAGE", title: `Work ${i}`, outlineCode: `WP-${i}`, tags,
              resources: [{ resourceType: "SW", phase: `phase-${i % 10}`, percent: "20" }], estimate: { model: "direct_hours", inputs: { directEffortHours: "10", commercialMode: "FIXED", commercialBufferRate: "0" }, phaseAllocation: { mode: "HOURS", rows: [{ phase: "phase-0", value: "10" }] } } }; }) })) } };
        const importer = new ProjectImportService(db), content = JSON.stringify(fixture), initial = await importer.preview({ content }); expect(initial.errors).toEqual([]);
        const created = await importer.commit({ requestId: newUuidV7(), actor, content, code: fixture.project.code, name: fixture.project.name, sha256: initial.sha256, fingerprint: initial.fingerprint, acknowledgedWarningIds: initial.warnings.map(w => w.id), changeSet: { reasonCode: "OTHER", internalReason: "F-19 dense fixture" } });
        const projectId = created.projectId, service = new ProjectRefreshService(db), exporter = new ProjectExportService(db);
        const groups = (d: ProjectTransferDocument) => d.scope!.children as TransferGroup[];
        const setEffort = (w: TransferWorkPackage, hours: string, phase: string) => {
          w.estimate = { model: "direct_hours", inputs: { directEffortHours: hours, commercialMode: "FIXED", commercialBufferRate: "0" }, phaseAllocation: { mode: "PERCENT", rows: [{ phase, value: "100" }] } };
        };
        const apply = async (d: ProjectTransferDocument) => {
          const content = JSON.stringify(d), p = await service.preview(projectId, { content }); expect(p.errors).toEqual([]);
          return service.commit({ projectId, actor, requestId: newUuidV7(), content, sha256: p.sha256, fingerprint: p.fingerprint, observedSequence: p.observedSequence,
            resolutions: p.resolutions, acknowledgedWarningIds: p.warnings.map(w => w.id), changeSet: { reasonCode: "OTHER", internalReason: "F-19 historical fixture revision" } });
        };
        for (let history = 1; history <= 3; history++) {
          const d = (await exporter.export(projectId)).document, g = groups(d), children = g.map(group => group.children!);
          d.scope!.title = `Root history ${history}`;
          for (const [index, group] of g.entries()) {
            group.title = `Group ${index} history ${history}`; group.children = children[(index + g.length - 1) % g.length]!;
            for (const item of group.children as TransferWorkPackage[]) { item.title = `${item.outlineCode} history ${history}`; setEffort(item, String(10 + history), d.phases![0]!.ref); }
          }
          await apply(d);
        }
        const history = await admin.query("select min(revision_number)::int as revisions from scope_item_revisions r join scope_items s on s.current_revision_id=r.id where s.project_id=$1", [projectId]); expect(history.rows[0].revisions).toBe(4);
        const earlier = await admin.query("select count(*)::int as n from scope_item_revisions where project_id=$1", [projectId]); expect(earlier.rows[0].n).toBe(3031 * 4);
        const d = (await exporter.export(projectId)).document, g = groups(d), all = g.flatMap(group => group.children as TransferWorkPackage[]).sort((a, b) => Number(a.outlineCode!.slice(3)) - Number(b.outlineCode!.slice(3)));
        for (const [i, w] of all.entries()) { setEffort(w, "20", d.phases![0]!.ref); if (i < 1000) w.title = `Renamed ${i}`; }
        const retired = new Set(all.slice(2700).map(w => w.ref)), moved = new Set(all.slice(1000, 1300).map(w => w.ref));
        for (const group of g) group.children = group.children!.filter(w => !retired.has(w.ref) && !moved.has(w.ref));
        for (const [i, w] of all.slice(1000, 1300).entries()) g[i % 3]!.children!.push(w);
        for (let i = 0; i < 300; i++) { const w = structuredClone(all[i]!); w.ref = `new-work-${i}`; w.title = `Added ${i}`; w.outlineCode = `NEW-${i}`; g[27 + i % 3]!.children!.push(w); }
        for (let i = 0; i < 5; i++) { d.phases![i]!.name += " revised"; d.phases!.push({ ref: `new-phase-${i}`, name: `New phase ${i}`, workingDurationMinutes: "14400" }); }
        if (mode === "normal") await admin.query("analyze projects,scope_items,scope_item_revisions,estimates,estimate_revisions,scope_item_revision_tags,scope_item_revision_resource_assignments,phase_allocations");
        else expect((await admin.query("select reltuples::int as n from pg_class where oid='estimates'::regclass")).rows[0].n).toBe(0);
        const planningClient = await app.connect();
        await planningClient.query(`set plan_cache_mode=${mode === "normal" ? "auto" : "force_custom_plan"}`); planningClient.release();
        // Only the renamed, moved, retired and added leaves change. Groups keep their
        // own parent/order keys: child membership is stored on the children.
        const expectedExisting = new Set([...all.slice(0, 1300), ...all.slice(2700)].map(w => w.ref.slice(2)));
        const beforeScope = new Map((await admin.query("select id,current_revision_id from scope_items where project_id=$1", [projectId])).rows.map(row => [row.id, row.current_revision_id]));
        const expectedScopeRevisions = 1000 + 300 + 300 + 300;
        const finalContent = JSON.stringify(d), started = performance.now(), p = await service.preview(projectId, { content: finalContent }), previewMs = performance.now() - started;
        expect(p.errors).toEqual([]); expect(p.conflicts).toEqual([]); expect(previewMs).toBeLessThan(F19_REFRESH_PREVIEW_BUDGET_MS);
        const beforeCommits = commits.length, commitStart = performance.now();
        const result = await service.commit({ projectId, actor, requestId: newUuidV7(), content: finalContent, sha256: p.sha256, fingerprint: p.fingerprint, observedSequence: p.observedSequence,
          resolutions: p.resolutions, acknowledgedWarningIds: p.warnings.map(w => w.id), changeSet: { reasonCode: "OTHER", internalReason: "F-19 measured refresh" } });
        const commitMs = performance.now() - commitStart, mutationCommitMs = commits.slice(beforeCommits).at(-1)!;
        console.info(`F-19 REFRESH ${mode}: preview ${previewMs.toFixed(1)} ms; commit ${commitMs.toFixed(1)} ms; DB COMMIT ${mutationCommitMs.toFixed(1)} ms; counts ${JSON.stringify(p.counts)}; Node ${process.version}; ${(await admin.query("select version() as v")).rows[0].v}`);
        expect(commitMs).toBeLessThan(F19_REFRESH_TOTAL_BUDGET_MS); expect(mutationCommitMs).toBeLessThan(F19_DATABASE_COMMIT_BUDGET_MS);
        const written = (await admin.query("select scope_item_id,revision_number from scope_item_revisions where project_id=$1 and project_sequence=$2", [projectId, result.committedSequence])).rows;
        expect(p.counts.scopeRevisions).toBe(expectedScopeRevisions); expect(written).toHaveLength(expectedScopeRevisions);
        expect(written.filter(row => beforeScope.has(row.scope_item_id)).map(row => row.scope_item_id).sort()).toEqual([...expectedExisting].sort());
        expect(written.filter(row => !beforeScope.has(row.scope_item_id))).toHaveLength(300);
        for (const row of written) expect(row.revision_number).toBe(beforeScope.has(row.scope_item_id) ? 5 : 1);
        const afterScope = (await admin.query("select id,current_revision_id from scope_items where project_id=$1", [projectId])).rows;
        for (const row of afterScope) if (beforeScope.has(row.id)) expect(row.current_revision_id === beforeScope.get(row.id)).toBe(!expectedExisting.has(row.id));
        expect((await admin.query("select count(*)::int as n from estimate_revisions where project_id=$1 and project_sequence=$2", [projectId, result.committedSequence])).rows[0].n).toBe(3300);
        expect((await admin.query("select count(*)::int as n from phase_revisions where project_id=$1 and project_sequence=$2", [projectId, result.committedSequence])).rows[0].n).toBe(10);
        expect((await admin.query("select count(*)::int as n from estimates where project_id=$1 and lifecycle_state='ACTIVE'", [projectId])).rows[0].n).toBe(3000);
        expect((await admin.query("select count(*)::int as n from scope_item_revision_tags t join scope_items s on s.current_revision_id=t.scope_item_revision_id where s.project_id=$1 and s.lifecycle_state='ACTIVE'", [projectId])).rows[0].n).toBe(30310);
        expect((await new BaselineService(db).preflight(projectId)).issues).toEqual([]);
      } finally { for (const table of changed) await admin.query(`alter table public.${table} reset (autovacuum_enabled)`); await app.end(); }
    }, 180000); // Same fixture-test allowance as D-089; statement/COMMIT bounds remain 15s.
  });
}
