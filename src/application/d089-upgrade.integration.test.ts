import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { describe, expect, it } from "vitest";
import * as schema from "@/db/schema";
import { d089Fixture } from "./d089-fixture";
import { BaselineService } from "./baseline-service";
import { BaselineQueries } from "./baseline-queries";
import { readProjectProgress } from "./progress-service";
import { recreateVerificationDatabase } from "../../scripts/ops/database-support";
import { provisionApplicationRole } from "../../scripts/ops/application-role";
import { newUuidV7 } from "@/shared/uuid";
import { renderBaselineReport } from "@/domain/delta/baseline-report";
import { oldBaselineQueries } from "../../tests/fixtures/d089-before/oracle";
import { comparisonMetrics } from "@/contracts/baseline-delta";
import { renderResourceCsv } from "@/domain/delta/resource-csv";
import { requireDatabase } from "../../tests/helpers/database-test";
requireDatabase(["DATABASE_ADMIN_URL", "TEST_DATABASE_URL", "APP_TEST_DATABASE_URL"]);

const run = promisify(execFile);
const urlFor = (source: string, name: string) => { const url = new URL(source); url.pathname = `/${name}`; return url.toString(); };

describe("D-089 additive upgrade and restored evidence", () => {
  it("preserves stale-pin history without heap rewrite, fails old inserts closed, and round trips both modes", async () => {
    const sourceUrl = urlFor(process.env.TEST_DATABASE_URL!, "scopesigma_d089_upgrade_test");
    const appUrl = urlFor(process.env.APP_TEST_DATABASE_URL!, "scopesigma_d089_upgrade_test");
    const restoredUrl = urlFor(process.env.TEST_DATABASE_URL!, "scopesigma_d089_restore_test");
    await recreateVerificationDatabase({ adminConnectionString: process.env.DATABASE_ADMIN_URL!, targetConnectionString: sourceUrl });
    const admin = new Pool({ connectionString: sourceUrl }), app = new Pool({ connectionString: appUrl });
    const directory = await mkdtemp(path.join(tmpdir(), "d089-restore-"));
    let restored: Pool | undefined;
    try {
      const journal = JSON.parse(await readFile("drizzle/meta/_journal.json", "utf8")) as { entries: Array<{ idx: number; tag: string }> };
      for (const entry of journal.entries.filter(row => row.idx < 12)) await admin.query(await readFile(`drizzle/${entry.tag}.sql`, "utf8"));
      await admin.query("create schema drizzle; create table drizzle.__drizzle_migrations(id serial primary key, hash text not null, created_at bigint)");
      // This test isolates migration 0012. Supply the unrelated additive flag
      // required by today's typed bootstrap/read model without applying 0013.
      await admin.query("alter table projects add column hidden boolean not null default false");
      // Current typed definition writers/readers also need the independent vocabulary columns.
      await admin.query(await readFile("drizzle/0016_vocabulary_revisions.sql", "utf8"));
      // Independent 0019 metadata required by today's typed definition readers;
      // this fixture still isolates the phase-resolution migration below.
      await admin.query("alter table calculation_model_versions add column configured_definition_json jsonb, add column draft_revision integer not null default 0");
      await admin.query("alter table scope_item_revisions add column actual_effort_hours numeric(18,6)");
      await admin.query("alter table scope_item_revisions add column completion_percent numeric(5,2)");
      // Independent 0032 Department/Expertise list required by today's project creation (D-208).
      await admin.query(await readFile("drizzle/0032_department_expertise.sql", "utf8"));
      // Current scope writers need the independent nullable contract type. The
      // fixture still creates its stale-pin baselines before applying 0012.
      await admin.query(await readFile("drizzle/0034_scope_item_contract_type.sql", "utf8"));
      await admin.query(await readFile("drizzle/0035_phase_retirement_and_milestones.sql", "utf8"));
      // Independent 0037 billing package column read and written by today's scope writers (D-222).
      await admin.query(await readFile("drizzle/0037_billing_packages.sql", "utf8"));
      await provisionApplicationRole(sourceUrl, appUrl);
      const db = drizzle({ client: app, schema }), f = await d089Fixture(db);
      // The revision also moves the dates (October pin, November captured revision) for the Progress check below.
      await f.planning.revisePhase({ ...f.command(), phaseId: f.phaseId, baseRevisionId: f.r1.id, patch: { workingDurationMinutes: "14400", startDate: "2026-11-01", finishDate: "2026-11-30" } });
      async function oldCapture(name: string) {
        const client = await app.connect(); const id = newUuidV7();
        try {
          await client.query("begin");
          const locked = await client.query("select change_sequence from projects where id=$1 for update", [f.projectId]);
          await client.query("insert into baselines(id,project_id,name,snapshot_sequence,created_by,actor_assurance) values($1,$2,$3,$4,$5,'LOCAL_UNVERIFIED')", [id, f.projectId, name, locked.rows[0].change_sequence, f.actor.userId]);
          await client.query("insert into baseline_scope_item_revisions select project_id,$2,id,current_revision_id from scope_items where project_id=$1 and lifecycle_state='ACTIVE'", [f.projectId,id]);
          await client.query("insert into baseline_estimate_revisions select project_id,$2,id,current_revision_id from estimates where project_id=$1 and lifecycle_state='ACTIVE'", [f.projectId,id]);
          await client.query("insert into baseline_phase_revisions select project_id,$2,id,current_revision_id from phases where project_id=$1", [f.projectId,id]);
          await client.query("commit"); return id;
        } finally { await client.query("rollback"); client.release(); }
      }
      const a = await oldCapture("Legacy A stale pin");
      await f.projects.createTag({ ...f.command(), category: "UNRELATED", name: "Advance legacy B" });
      const legacyB = await oldCapture("Legacy B stale pin");
      const OldQueries = await oldBaselineQueries(), oldQueries = new OldQueries(db);
      const oldComparisons = await Promise.all(comparisonMetrics.map(metric => oldQueries.compare(f.projectId, a, legacyB, metric)));
      expect(oldComparisons[0]!.phaseLedger.legs).toHaveLength(2);
      expect(oldComparisons[0]!.resourceLedger.legs).toHaveLength(2);
      const oldDemand = await admin.query(`select a.id, (a.assignment_units*p.working_duration_minutes/60)::numeric(18,6)::text as hours
        from scope_item_revision_resource_assignments a join phase_revisions p on p.id=a.phase_revision_id order by a.id`);
      const oldLegs = async () => (await admin.query(`select b.id as baseline_id,a.id, a.phase_revision_id, a.assignment_units::text,
        (a.assignment_units*p.working_duration_minutes/60)::numeric(18,6)::text as hours from baselines b
        join baseline_scope_item_revisions m on m.baseline_id=b.id join scope_item_revision_resource_assignments a on a.scope_item_revision_id=m.scope_item_revision_id
        join phase_revisions p on p.id=a.phase_revision_id order by b.id,a.id`)).rows;
      const beforeLegs = await oldLegs(); expect(oldDemand.rows[0].hours).toBe("32.000000");
      const tables = ["scope_items","scope_item_revisions","estimates","estimate_revisions","phases","phase_revisions","phase_allocations","scope_item_revision_resource_assignments",
        "baseline_scope_item_revisions","baseline_estimate_revisions","baseline_phase_revisions","baseline_membership_seals","baselines"];
      async function history() {
        return Object.fromEntries(await Promise.all(tables.map(async table => [table, (await admin.query(`select (to_jsonb(t)-'phase_resolution_mode') as value from ${table} t order by to_jsonb(t)::text`)).rows])));
      }
      const before = await history();
      const heap = (await admin.query("select relfilenode from pg_class where oid='baselines'::regclass")).rows;
      await admin.query(await readFile("drizzle/0012_d089_phase_resolution_mode.sql", "utf8"));
      expect((await admin.query("select relfilenode from pg_class where oid='baselines'::regclass")).rows).toEqual(heap);
      expect(await history()).toEqual(before); expect(await oldLegs()).toEqual(beforeLegs);
      expect((await admin.query("select distinct phase_resolution_mode from baselines")).rows).toEqual([{ phase_resolution_mode: "LEGACY_PINNED" }]);
      // Old-runtime inserts omit mode and fail even before any captured-mode row exists.
      await expect(oldCapture("Incompatible old image")).rejects.toMatchObject({ code: "23514", message: expect.stringContaining("CAPTURED_PHASE") });
      expect((await admin.query("select column_default from information_schema.columns where table_name='baselines' and column_name='phase_resolution_mode'")).rows[0].column_default).toBeNull();
      const service = new BaselineService(db), queries = new BaselineQueries(db);
      for (const [index, metric] of comparisonMetrics.entries()) {
        const oldBefore = oldComparisons[index]!;
        expect(await oldQueries.compare(f.projectId, a, legacyB, metric)).toEqual(oldBefore);
        const upgraded = await queries.compare(f.projectId, a, legacyB, metric);
        // Exact old legs and stored totals must survive; resource summary grouping
        // and labels deliberately change to stable-phase buckets under D-089.
        expect(upgraded).toMatchObject({ totalA: oldBefore.totalA, totalB: oldBefore.totalB,
          delta: oldBefore.delta, ledgerTotal: oldBefore.ledgerTotal, reconciled: oldBefore.reconciled,
          legs: oldBefore.legs, phaseLedger: oldBefore.phaseLedger });
        expect(upgraded.resourceLedger.legs).toMatchObject(oldBefore.resourceLedger.legs);
        const { id: oldGroup, label: oldLabel, ...oldResourceTotals } = oldBefore.resourceLedger.summaries[0]!;
        void oldGroup; void oldLabel;
        expect(upgraded.resourceLedger.summaries[0]).toMatchObject(oldResourceTotals);
        expect(upgraded.phaseLedger.legs).toHaveLength(oldBefore.phaseLedger.legs.length);
        expect(upgraded.resourceLedger.legs).toHaveLength(oldBefore.resourceLedger.legs.length);
      }
      // Progress keeps a legacy baseline's saved pin (ADR-045 decision 2): October dates, not the captured November revision.
      const progress = async (baselineId: string) => {
        const result = await readProjectProgress(db, f.projectId, { today: "2026-10-16", baselineId, timeZone: "UTC" });
        if (result.status !== "READY") throw new Error("A baseline was expected.");
        return result.figures;
      };
      const legacyProgress = await progress(a);
      expect(legacyProgress.phases).toMatchObject([{ phaseId: f.r1.id, name: "Implementation", startDate: "2026-10-01", finishDate: "2026-10-31", plannedHours: "10" }]);
      expect(legacyProgress.totals).toMatchObject({ plannedStart: "2026-10-01", plannedFinish: "2026-10-31" });
      const legacy = await queries.compare(f.projectId, a, legacyB);
      expect(legacy.resourceLedger.summaries[0]).toMatchObject({ beforeHours: "32.000000", afterHours: "32.000000", beforePinningEffectHours: "-2.180000", afterPinningEffectHours: "-2.180000", realChangeHours: "0.000000", bridgeReconciled: true });
      await f.projects.createTag({ ...f.command(), category: "UNRELATED", name: "Advance captured B" });
      const b = await service.createBaseline({ projectId: f.projectId, actor: f.actor, name: "Captured B same phase" });
      const bridge = await queries.compare(f.projectId, a, b.baselineId);
      expect((await progress(b.baselineId)).phases).toMatchObject([{ phaseId: f.phaseId, startDate: "2026-11-01", finishDate: "2026-11-30", plannedHours: "10" }]);
      expect(bridge.resourceLedger.summaries[0]).toMatchObject({ beforeHours: "32.000000", beforePinningEffectHours: "-2.180000", realChangeHours: "0.000000", afterHours: "29.820000", bridgeReconciled: true });
      expect(bridge.changeContext.every(change => change.phaseId === null)).toBe(true);
      const r2 = await f.currentPhase();
      await f.planning.revisePhase({ ...f.command(), phaseId: f.phaseId, baseRevisionId: r2.id, patch: { finishDate: "2026-12-14", workingDurationMinutes: "19200" } });
      const c = await service.createBaseline({ projectId: f.projectId, actor: f.actor, name: "Captured C real phase change" });
      const real = await queries.compare(f.projectId, a, c.baselineId);
      expect(real.resourceLedger.summaries[0]).toMatchObject({ beforeHours: "32.000000", beforePinningEffectHours: "-2.180000", realChangeHours: "14.200000", afterHours: "44.020000", bridgeReconciled: true });
      expect(real.resourceLedger.legs[0]!.resourceDemandHours).toBe("32.000000");
      // Old reads can still execute, but saved-pin interpretation is incompatible:
      // a compatible runtime resolves B's captured membership from its dates (21 working days × 7.1 h/day × 0.2 FTE = 29.82 h).
      const oldB = (await oldLegs()).find(row => row.baseline_id === b.baselineId)!;
      expect(oldB.hours).toBe("32.000000"); expect(bridge.resourceLedger.summaries[0]!.afterHours).toBe("29.820000");
      for (const mode of [null, "INVALID", "LEGACY_PINNED"]) {
        await expect(app.query("insert into baselines(id,project_id,name,snapshot_sequence,created_by,actor_assurance,phase_resolution_mode) select $1,id,'Rejected',change_sequence,$3,'LOCAL_UNVERIFIED',$4 from projects where id=$2", [newUuidV7(), f.projectId, f.actor.userId, mode])).rejects.toMatchObject({ code: "23514" });
      }
      await expect(app.query("update baselines set phase_resolution_mode='CAPTURED_PHASE' where id=$1", [a])).rejects.toBeDefined();
      // pg_dump/pg_restore retain the fast-default logical values, memberships and seals.
      const dump = path.join(directory, "both-modes.dump");
      await run("pg_dump", ["--dbname", sourceUrl, "--format=custom", "--file", dump]);
      await recreateVerificationDatabase({ adminConnectionString: process.env.DATABASE_ADMIN_URL!, targetConnectionString: restoredUrl });
      await run("pg_restore", ["--exit-on-error", "--dbname", restoredUrl, dump]);
      restored = new Pool({ connectionString: restoredUrl });
      const restoredQueries = new BaselineQueries(drizzle({ client: restored, schema }));
      for (const pair of [[a,legacyB],[a,b.baselineId],[a,c.baselineId],[b.baselineId,c.baselineId]]) {
        const original = await queries.compare(f.projectId, pair[0]!, pair[1]!);
        const copy = await restoredQueries.compare(f.projectId, pair[0]!, pair[1]!);
        expect(copy).toEqual(original); expect(renderBaselineReport(copy)).toBe(renderBaselineReport(original)); expect(renderResourceCsv(copy)).toBe(renderResourceCsv(original));
      }
      for (const table of ["baselines","baseline_scope_item_revisions","baseline_estimate_revisions","baseline_phase_revisions","baseline_membership_seals"]) {
        const sql = `select to_jsonb(t) as value from ${table} t order by to_jsonb(t)::text`;
        expect((await restored.query(sql)).rows).toEqual((await admin.query(sql)).rows);
      }
    } finally { await restored?.end(); await app.end(); await admin.end(); await rm(directory, { recursive: true, force: true }); }
  }, 60_000);
});
