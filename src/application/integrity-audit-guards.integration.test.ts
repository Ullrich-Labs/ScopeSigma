import guardManifest from "./integrity-audit-manifest.json" with { type: "json" };
import { drizzle } from "drizzle-orm/node-postgres";
import { PlanningService } from "@/application/planning-service";
import { ProjectService } from "@/application/project-service";
import * as schema from "@/db/schema";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { IntegrityAuditError, requireIntegrityAuditQueries } from "./integrity-audit-errors";
import { integrityAuditConnection, integrityAuditFailure } from "../../scripts/ops/integrity-audit-support";
import { expect, it } from "vitest";
import { q, setupIntegrityAuditFixture } from "../../tests/fixtures/integrity-audit";
import { runIntegrityAudit } from "@/application/integrity-audit";
import { newUuidV7 } from "@/shared/uuid";
import { describeWithDatabase } from "../../tests/helpers/database-test";

const databaseDescribe = describeWithDatabase();

// Guard-dropping DDL cases restore in finally; bound each so a hang cannot stall the suite.
databaseDescribe("Read-only integrity audit", { timeout: 60_000 }, () => {
  const auditFixture = setupIntegrityAuditFixture();
  const { fixture, corrupt } = auditFixture;

  it.each(["disabled", "missing", "update-only", "conditional"])("detects %s immutability guards by table name", async kind => {
    await fixture();
    const original = (await auditFixture.client.query("select pg_get_triggerdef(oid) as sql from pg_trigger where tgname='scope_item_revisions_immutable'")).rows[0].sql as string;
    try {
      if (kind === "disabled") await auditFixture.client.query("alter table scope_item_revisions disable trigger scope_item_revisions_immutable");
      else {
        await auditFixture.client.query("drop trigger scope_item_revisions_immutable on scope_item_revisions");
        if (kind !== "missing") await auditFixture.client.query(`create trigger scope_item_revisions_immutable before ${kind === "update-only" ? "update" : "update or delete"} on scope_item_revisions for each row ${kind === "conditional" ? "when (false)" : ""} execute function reject_immutable_row_change()`);
      }
      const result = await runIntegrityAudit(auditFixture.client);
      expect(result.checks.filter(c => c.violationCount)).toEqual([{ id: "schema-triggers", description: expect.any(String), violationCount: 1, offendingIds: [], offendingNames: ["t:scope_item_revisions/scope_item_revisions_immutable"], unexpectedCount: 0 }]);
      expect(result.metadata.schemaDifferences.triggers!.changed.length + result.metadata.schemaDifferences.triggers!.missing.length).toBe(1);
    } finally {
      await auditFixture.client.query("drop trigger if exists scope_item_revisions_immutable on scope_item_revisions");
      await auditFixture.client.query(original);
    }
  });

  it("detects project-isolation via enforced composite FKs and derived non-composite pairs", async () => {
    const f = await fixture();
    const database = drizzle({ client: auditFixture.pool, schema });
    const other = await new ProjectService(database).createProject({ requestId: newUuidV7(), code: "OTHER", name: "PRIVATE other", actor: { userId: (await auditFixture.pool.query("select id from users limit 1")).rows[0].id, assurance: "LOCAL_UNVERIFIED" } });
    await corrupt("update scope_item_revision_tags set project_id=$1 where scope_item_revision_id=$2", [other.projectId,f.revisionId]);
    const result = await runIntegrityAudit(auditFixture.client);
    expect(result.checks.filter(c => c.violationCount).map(c => c.id).sort()).toEqual(["foreign-key-integrity","project-isolation"]);
    expect(result.checks.find(c => c.id === "project-isolation")!.offendingIds).toContain(f.revisionId);
  });

  it.each(["audit", "receipt"])("flags unrecognized %s reference types without printing them", async kind => {
    const f = await fixture();
    const id = kind === "audit" ? f.evidence.tag_audit : f.evidence.receipt;
    await corrupt(kind === "audit" ? "update audit_events set subject_type='PRIVATE unrecognized' where id=$1"
      : "update project_mutation_requests set result_entity_type='PRIVATE unrecognized' where request_id=$1", [id]);
    const result = await runIntegrityAudit(auditFixture.client);
    expect(result.checks.filter(c => c.violationCount)).toEqual([{
      id: "logical-references", description: expect.any(String), violationCount: 1, offendingIds: [id],
    }]);
    expect(JSON.stringify(result)).not.toContain("PRIVATE");
  });

  it("checks explicit Change Set references in mutation receipt payloads", async () => {
    const f = await fixture();
    await corrupt("update project_mutation_requests set request_payload_json=jsonb_set(request_payload_json,'{changeSetId}',to_jsonb($1::text)) where request_id=$2", [newUuidV7(),f.evidence.receipt]);
    const result = await runIntegrityAudit(auditFixture.client);
    expect(result.checks.filter(c => c.violationCount)).toEqual([{
      id: "receipt-change-set", description: expect.any(String), violationCount: 1, offendingIds: [f.evidence.receipt],
    }]);
  });

  it("counts all violations while capping deterministic UUID-only evidence at 50", async () => {
    await fixture();
    await corrupt(`insert into project_mutation_requests(project_id,request_id,command_type,request_payload_json,status,result_entity_type,result_entity_id,committed_sequence)
      select p.project_id,gen_random_uuid(),p.command_type,p.request_payload_json,p.status,'TAG',gen_random_uuid(),p.committed_sequence
      from (select * from project_mutation_requests limit 1) p cross join generate_series(1,75)`);
    const first = await runIntegrityAudit(auditFixture.client);
    const finding = first.checks.find(c => c.id === "logical-references")!;
    expect(first.checks.filter(c => c.violationCount).map(c => c.id)).toEqual(["logical-references"]);
    expect(finding.violationCount).toBe(75);
    expect(finding.offendingIds).toHaveLength(50);
    expect((await runIntegrityAudit(auditFixture.client)).checks).toEqual(first.checks);
  });

  it("keeps the same snapshot when another connection commits during the audit", async () => {
    const f = await fixture();
    const original = auditFixture.client.query.bind(auditFixture.client);
    let inserted = false;
    const proxy = new Proxy(auditFixture.client, { get(target, property) {
      if (property !== "query") return Reflect.get(target,property);
      return async (sql: string, ...args: unknown[]) => {
        const result = await original(sql, ...args as []);
        if (!inserted && sql.includes("SELECT table_name, column_name")) {
          inserted = true;
          const tag = await f.service.createTag({ ...f.context, requestId: newUuidV7(), category: "snapshot", name: "PRIVATE concurrent" });
          const writer = await auditFixture.pool.connect();
          try {
            await writer.query("BEGIN");
            await writer.query("SET LOCAL session_replication_role=replica");
            await writer.query("update tags set name='CORRUPT' where id=$1", [tag.entityId]);
            await writer.query("COMMIT");
          } finally { await writer.query("ROLLBACK"); writer.release(); }
        }
        return result;
      };
    } });
    expect((await runIntegrityAudit(proxy)).ok).toBe(true);
    expect(inserted).toBe(true);
    expect((await runIntegrityAudit(auditFixture.client)).checks.filter(c => c.violationCount).map(c => c.id)).toEqual(["vocabulary-mirror"]);
  });

  it("accepts historical references to subsequently retired published definitions", async () => {
    await fixture();
    await auditFixture.client.query("update calculation_model_versions set status='RETIRED' where status='PUBLISHED'");
    await auditFixture.client.query("update lookup_set_versions set status='RETIRED' where status='PUBLISHED'");
    expect((await runIntegrityAudit(auditFixture.client)).ok).toBe(true);
  });

  it("CLI emits JSON with exit 0/1/2 for clean, violations and redacted errors", async () => {
    const f = await fixture();
    const run = promisify(execFile);
    const cli = (args?: [string, string]) => run("node_modules/.bin/tsx", [
      "scripts/ops/integrity-audit.ts", ...(args ? [args[0], args[1]] : []),
    ], {
      env: { ...process.env, DATABASE_ADMIN_URL: process.env.DATABASE_ADMIN_URL, DATABASE_URL: process.env.TEST_DATABASE_URL },
    });
    const clean = await cli();
    const output = JSON.parse(clean.stdout);
    expect(output.ok).toBe(true);
    expect(Object.keys(output).sort()).toEqual(["checks","ok","summary"]);
    for (const row of output.checks) expect(Object.keys(row).sort()).toEqual(row.id.startsWith("schema-") ? ["id","offendingIds","offendingNames","unexpectedCount","violationCount"]
      : row.id === "calculation-quoted-total-historical" ? ["id","offendingIds","severity","violationCount"] : ["id","offendingIds","violationCount"]);
    expect(Object.keys(output.summary).sort()).toEqual(["checkCount","manifestCounts","referencePairCount","revisionTables","violationCount","warningCount"]);
    expect(output.summary.manifestCounts).toEqual({ triggers: guardManifest.triggers.length, constraints: guardManifest.constraints.length, functions: guardManifest.functions.length, columns: guardManifest.columns.length });
    await corrupt("update tags set name='CORRUPT' where id=$1", [f.tagId]);
    const dataOnly = await cli(["--database", new URL(process.env.TEST_DATABASE_URL!).pathname.slice(1)])
      .catch((error: { code: number; stdout: string }) => error);
    expect(dataOnly).toMatchObject({ code: 1, stdout: expect.stringContaining('"ok": false') });
    try {
      await auditFixture.client.query("alter table tag_revisions add constraint audit_private_sensitive_constraint check (false) not valid");
      const result = await runIntegrityAudit(auditFixture.client);
      expect(result.checks.map(c => c.id).join()).not.toContain("audit_private_sensitive");
      expect(result.checks.find(c => c.id === "row-constraints-unexpected")!.violationCount).toBeGreaterThan(0);

      const failure = await cli(["--database", new URL(process.env.TEST_DATABASE_URL!).pathname.slice(1)])
        .catch((error: { code: number; stdout: string }) => error);
      expect(failure).toMatchObject({ code: 1, stdout: expect.stringContaining('"ok": false') });
      expect(failure.stdout).not.toContain("audit_private_sensitive");
      const violations = JSON.parse(failure.stdout);
      expect(violations.checks.find((c: { id: string }) => c.id === "vocabulary-mirror").violationCount).toBeGreaterThan(0);
      expect(violations.checks.find((c: { id: string }) => c.id === "schema-constraints")).toMatchObject({ offendingNames: [], unexpectedCount: 1 });
      expect(violations.checks.find((c: { id: string }) => c.id === "row-constraints-unexpected").violationCount).toBeGreaterThan(0);
    } finally { await auditFixture.client.query("alter table tag_revisions drop constraint if exists audit_private_sensitive_constraint"); }
    await expect(cli(["--invalid", "PRIVATE"])).rejects.toMatchObject({ code: 2, stdout: "", stderr: '{"reason":"INVALID_ARGUMENTS"}\n' });
  }, 15_000);

  async function withoutConstraint(table: string, name: string, body: () => Promise<void>) {
    const original = (await auditFixture.client.query("select pg_get_constraintdef(oid) as definition from pg_constraint where conrelid=$1::regclass and conname=$2", [`public.${q(table)}`,name])).rows[0]?.definition as string | undefined;
    const index = original ? undefined : (await auditFixture.client.query("select indexdef from pg_indexes where schemaname='public' and tablename=$1 and indexname=$2", [table,name])).rows[0]?.indexdef as string | undefined;
    expect(original ?? index).toBeDefined();
    try {
      await auditFixture.client.query(original ? `alter table public.${q(table)} drop constraint ${q(name)}` : `drop index public.${q(name)}`);
      await body();
    } finally {
      // Remove synthetic bad rows before putting the original validated guard back.
      await auditFixture.client.query("truncate users, calculation_model_families, lookup_sets restart identity cascade");
      await auditFixture.client.query(original ? `alter table public.${q(table)} add constraint ${q(name)} ${original}` : index!);
    }
  }

  it("detects a rewritten guard function by name only and restores its body/config", async () => {
    await fixture();
    const original = (await auditFixture.client.query("select pg_get_functiondef('public.reject_immutable_row_change()'::regprocedure) as sql")).rows[0].sql as string;
    try {
      await auditFixture.client.query("create or replace function public.reject_immutable_row_change() returns trigger language plpgsql as $$ begin return NEW; end $$");
      const result = await runIntegrityAudit(auditFixture.client);
      expect(result.checks.filter(c => c.violationCount)).toEqual([{ id: "schema-guard-functions", description: expect.any(String), violationCount: 1,
        offendingIds: [], offendingNames: ["f:public.reject_immutable_row_change()"], unexpectedCount: 0 }]);
      expect(JSON.stringify(result)).not.toContain("return NEW");
    } finally { await auditFixture.client.query(original); }
  });

  it("detects an UPDATE OF column-restricted trigger replacement", async () => {
    await fixture();
    const original = (await auditFixture.client.query("select pg_get_triggerdef(oid) as sql from pg_trigger where tgname='scope_item_revisions_immutable'")).rows[0].sql as string;
    try {
      await auditFixture.client.query("drop trigger scope_item_revisions_immutable on scope_item_revisions");
      await auditFixture.client.query("create trigger scope_item_revisions_immutable before update of title or delete on scope_item_revisions for each row execute function reject_immutable_row_change()");
      const finding = (await runIntegrityAudit(auditFixture.client)).checks.filter(c => c.violationCount);
      expect(finding).toEqual([{ id: "schema-triggers", description: expect.any(String), violationCount: 1, offendingIds: [], offendingNames: ["t:scope_item_revisions/scope_item_revisions_immutable"], unexpectedCount: 0 }]);
    } finally { await auditFixture.client.query("drop trigger scope_item_revisions_immutable on scope_item_revisions"); await auditFixture.client.query(original); }
  });

  it("detects missing ownership, baseline, pointer and publication guards", async () => {
    await fixture();
    const names = ["scope_tags_pending_owner", "baseline_scope_membership_sealed", "baseline_membership_complete_and_sealed",
      "scope_item_revisions_latest_pointer_valid", "calculation_model_versions_protect"];
    const { rows: saved } = await auditFixture.client.query<{ name: string; table: string; sql: string }>(`
      select t.tgname as name, c.relname as table, pg_get_triggerdef(t.oid) as sql
      from pg_trigger t join pg_class c on c.oid=t.tgrelid where t.tgname=any($1::name[])
    `, [names]);
    expect(saved.map(guard => guard.name).sort()).toEqual(names.sort());
    const dropped: typeof saved = [];
    try {
      for (const guard of saved) {
        await auditFixture.client.query(`drop trigger ${q(guard.name)} on public.${q(guard.table)}`);
        dropped.push(guard);
      }
      const result = await runIntegrityAudit(auditFixture.client);
      expect(result.checks.filter(c => c.violationCount).map(c => c.id)).toEqual(["schema-triggers"]);
      expect(result.metadata.schemaDifferences.triggers!.missing).toEqual(saved.map(guard => `t:${guard.table}/${guard.name}`).sort());
    } finally {
      for (const guard of dropped) await auditFixture.client.query(guard.sql);
    }
  });

  it("pins function settings and flags unexpected guards", async () => {
    await fixture();
    const original = (await auditFixture.client.query("select pg_get_functiondef('public.validate_current_scope_state()'::regprocedure) as sql")).rows[0].sql as string;
    try {
      await auditFixture.client.query("alter function public.validate_current_scope_state() reset plan_cache_mode");
      await auditFixture.client.query("create trigger audit_unexpected_guard before update on scope_item_revisions for each row execute function reject_immutable_row_change()");
      const result = await runIntegrityAudit(auditFixture.client);
      expect(result.checks.filter(c => c.violationCount).map(c => c.id).sort()).toEqual(["schema-guard-functions","schema-triggers"]);
      expect(result.metadata.schemaDifferences.triggers!.unexpected).toEqual(["t:scope_item_revisions/audit_unexpected_guard"]);
    } finally { await auditFixture.client.query("drop trigger if exists audit_unexpected_guard on scope_item_revisions"); await auditFixture.client.query(original); }
  });

  it("detects a dropped revision CHECK and the invalid row it permits", async () => {
    const f = await fixture();
    await withoutConstraint("scope_item_revisions","scope_item_revisions_retirement_consistent",async () => {
      await corrupt("update scope_item_revisions set retired_reason='SCOPE_REMOVED' where id=$1", [f.revisionId]);
      const result = await runIntegrityAudit(auditFixture.client);
      expect(result.checks.filter(c => c.violationCount).map(c => c.id).sort()).toEqual(["row:scope_item_revisions_retirement_consistent","schema-constraints"]);
      expect(result.checks.find(c => c.id === "row:scope_item_revisions_retirement_consistent")!.offendingIds).toContain(f.revisionId);
    });
  });

  it("still audits data when a revision-owner FK has been dropped", async () => {
    const f = await fixture();
    await withoutConstraint("scope_item_revisions","scope_item_revisions_scope_item_fk",async () => {
      await corrupt("update scope_item_revisions set scope_item_id=$1 where id=$2", [newUuidV7(),f.revisionId]);
      const result = await runIntegrityAudit(auditFixture.client);
      expect(result.checks.find(c => c.id === "schema-constraints")!.offendingNames).toContain("c:scope_item_revisions.scope_item_revisions_scope_item_fk");
      expect(result.checks.find(c => c.id === "revision-entity")!.offendingIds).toContain(f.revisionId);
      expect(result.checks.find(c => c.id === "foreign-key-integrity")!.offendingIds).toContain(f.revisionId);
    });
  });

  it("reports a changed owner FK without inventing data violations for its wrong target", async () => {
    await fixture();
    const name = "scope_item_revisions_scope_item_fk";
    await withoutConstraint("scope_item_revisions",name,async () => {
      try {
        await auditFixture.client.query(`alter table scope_item_revisions add constraint ${q(name)} foreign key(project_id,scope_item_id) references tags(project_id,id) not valid`);
        const result = await runIntegrityAudit(auditFixture.client);
        expect(result.checks.filter(c => c.violationCount).map(c => c.id)).toEqual(["schema-triggers","schema-constraints"]);
        expect(result.metadata.projectReferences.find(r => r.table === "scope_item_revisions" && r.columns[1] === "scope_item_id")!.enforced).toBe(false);
      } finally { await auditFixture.client.query(`alter table scope_item_revisions drop constraint if exists ${q(name)}`); }
    });
  });

  it("detects invalid non-revision rows after their CHECK is dropped", async () => {
    const f = await fixture();
    const id = (await auditFixture.client.query("select id from phase_allocations where estimate_revision_id=$1 limit 1", [f.estimateRevisionId])).rows[0].id as string;
    await withoutConstraint("phase_allocations","phase_allocations_values_nonnegative",async () => {
      await corrupt("update phase_allocations set basis_value=-1,resolved_hours=-1 where id=$1", [id]);
      const result = await runIntegrityAudit(auditFixture.client);
      expect(result.checks.find(c => c.id === "row-constraints")!.offendingIds).toContain(id);
      expect(result.checks.find(c => c.id === "schema-constraints")!.violationCount).toBeGreaterThan(0);
    });
  });

  it("detects duplicate revision sequences after their UNIQUE constraint is dropped", async () => {
    const f = await fixture();
    await withoutConstraint("scope_item_revisions","scope_item_revisions_sequence_unique",async () => {
      await corrupt("update scope_item_revisions set project_sequence=(select project_sequence from scope_item_revisions where id=$1) where id=$2", [f.oldRevisionId,f.revisionId]);
      const result = await runIntegrityAudit(auditFixture.client);
      expect(result.checks.find(c => c.id === "revision-uniqueness")!.offendingIds).toEqual(expect.arrayContaining([f.oldRevisionId,f.revisionId]));
    });
  });

  it("detects duplicate active estimates after their unique index is dropped", async () => {
    const f = await fixture();
    const other = (await auditFixture.client.query("select id from estimates where id<>$1 and lifecycle_state='ACTIVE' limit 1", [f.estimateId])).rows[0].id as string;
    await withoutConstraint("estimates","estimates_one_active_per_scope_item",async () => {
      await corrupt("update estimates set scope_item_id=$1 where id=$2", [f.workId,other]);
      const result = await runIntegrityAudit(auditFixture.client);
      expect(result.checks.find(c => c.id === "work-package-estimate-uniqueness")!.offendingIds).toEqual(expect.arrayContaining([f.estimateId,other]));
    });
  });

  it("detects historical captured scope cycles while current hierarchy stays valid", async () => {
    const f = await fixture();
    await corrupt("update scope_item_revisions set parent_scope_item_id=scope_item_id where id=$1", [f.retiredRevisionId]);
    const result = await runIntegrityAudit(auditFixture.client);
    expect(result.checks.filter(c => c.violationCount)).toEqual([{ id: "baseline-scope-cycle", description: expect.any(String), violationCount: 1, offendingIds: [f.firstBaselineId] }]);
  });

  it("detects historical captured phase cycles while current hierarchy stays valid", async () => {
    const f = await fixture();
    await new PlanningService(drizzle({ client: auditFixture.pool,schema })).revisePhase({ ...f.context,requestId: newUuidV7(),phaseId: f.phaseId,baseRevisionId: f.phaseRevisionId,patch: { name: "PRIVATE current phase" } });
    await corrupt("update phase_revisions set parent_phase_id=phase_id where id=$1", [f.phaseRevisionId]);
    const result = await runIntegrityAudit(auditFixture.client);
    expect(result.checks.filter(c => c.violationCount).map(c => c.id)).toEqual(["baseline-phase-cycle"]);
    expect(result.checks.find(c => c.id === "baseline-phase-cycle")!.offendingIds).toEqual([f.firstBaselineId,f.baselineId].sort());
  });

  it.each(["components", "quoted", "allocations", "unknown-target"])("detects calculation completeness: %s", async damage => {
    const f = await fixture();
    const id = f.estimateRevisionId;
    if (damage === "components") await corrupt("update estimate_components set hours=hours+1 where id=(select id from estimate_components where estimate_revision_id=$1 limit 1)", [id]);
    if (damage === "quoted") await corrupt("update estimate_revisions set quoted_effort_hours=quoted_effort_hours+1 where id=$1", [id]);
    if (damage === "allocations") await corrupt("delete from phase_allocations where estimate_revision_id=$1", [id]);
    if (damage === "unknown-target") await corrupt("update phase_allocations set allocation_target_key='unknown/target' where estimate_revision_id=$1", [id]);
    const result = await runIntegrityAudit(auditFixture.client);
    expect(result.checks.filter(c => c.violationCount).map(c => c.id)).toEqual(["calculation-completeness"]);
    expect(result.checks.find(c => c.id === "calculation-completeness")!.offendingIds).toContain(id);
  });

  it("reports historical captured quoted-total mismatches as warnings only (F-13)", async () => {
    await fixture();
    const id = (await auditFixture.client.query("select b.estimate_revision_id as id from baseline_estimate_revisions b join estimates e on e.id=b.estimate_id where e.lifecycle_state='RETIRED' limit 1")).rows[0].id as string;
    await corrupt("update estimate_revisions set quoted_effort_hours=quoted_effort_hours+1 where id=$1", [id]);
    const result = await runIntegrityAudit(auditFixture.client);
    expect(result.checks.filter(c => c.violationCount).map(c => c.id)).toEqual(["calculation-quoted-total-historical"]);
    expect(result.checks.find(c => c.id === "calculation-quoted-total-historical")).toMatchObject({ severity: "warning", violationCount: 1, offendingIds: [id] });
    expect(result.ok).toBe(true);
  });

  it("still rejects other stored-arithmetic damage on historical captured estimates", async () => {
    await fixture();
    const id = (await auditFixture.client.query("select b.estimate_revision_id as id from baseline_estimate_revisions b join estimates e on e.id=b.estimate_id where e.lifecycle_state='RETIRED' limit 1")).rows[0].id as string;
    await corrupt("update estimate_revisions set quoted_effort_hours=quoted_effort_hours+1 where id=$1", [id]);
    await corrupt("update estimate_components set hours=hours+1 where id=(select id from estimate_components where estimate_revision_id=$1 limit 1)", [id]);
    const result = await runIntegrityAudit(auditFixture.client);
    expect(result.checks.filter(c => c.violationCount).map(c => c.id)).toEqual(["calculation-completeness"]);
    expect(result.checks.find(c => c.id === "calculation-completeness")!.offendingIds).toEqual([id]);
    expect(result.ok).toBe(false);
  });

  it("detects dropped NOT NULL guards and the NULLs they permit", async () => {
    const f = await fixture();
    const targets = [["scope_item_revision_resource_assignments","project_id"],["scope_items","current_revision_id"]] as const;
    const saved: Array<{ table: string; column: string; name: string }> = [];
    try {
      for (const [table, column] of targets) {
        const name = (await auditFixture.client.query("select c.conname from pg_constraint c join pg_attribute a on a.attrelid=c.conrelid and a.attnum=c.conkey[1] where c.conrelid=$1::regclass and c.contype='n' and a.attname=$2", [`public.${table}`,column])).rows[0].conname as string;
        saved.push({ table, column, name });
        await auditFixture.client.query(`alter table public.${q(table)} alter column ${q(column)} drop not null`);
      }
      await corrupt("update scope_item_revision_resource_assignments set project_id=null where id=$1", [f.evidence.assignment]);
      await corrupt("update scope_items set current_revision_id=null where id=$1", [f.workId]);
      const result = await runIntegrityAudit(auditFixture.client);
      const find = (id: string) => result.checks.find(c => c.id === id)!;
      expect(find("schema-columns")).toMatchObject({ offendingNames: ["col:scope_item_revision_resource_assignments.project_id","col:scope_items.current_revision_id"], unexpectedCount: 0 });
      expect(result.metadata.schemaDifferences.constraints!.missing).toEqual(saved.map(s => `c:${s.table}.${s.name}`).sort());
      expect(find("not-null-columns").offendingIds).toEqual(expect.arrayContaining([f.evidence.assignment,f.workId]));
      expect(find("current-missing").offendingIds).toContain(f.workId);
      expect(find("foreign-key-integrity").offendingIds).toContain(f.evidence.assignment);
      expect(find("project-isolation").offendingIds).toContain(f.evidence.assignment);
      expect(result.ok).toBe(false);
    } finally {
      await auditFixture.client.query("truncate users, calculation_model_families, lookup_sets restart identity cascade");
      for (const s of saved) await auditFixture.client.query(`alter table public.${q(s.table)} add constraint ${q(s.name)} not null ${q(s.column)}`);
    }
  });

  it("treats a NULL CHECK result as a violation when a manifest NOT NULL operand is NULL", async () => {
    const f = await fixture();
    const id = (await auditFixture.client.query("select id from phase_allocations where estimate_revision_id=$1 limit 1", [f.estimateRevisionId])).rows[0].id as string;
    const name = (await auditFixture.client.query("select c.conname from pg_constraint c join pg_attribute a on a.attrelid=c.conrelid and a.attnum=c.conkey[1] where c.conrelid='public.phase_allocations'::regclass and c.contype='n' and a.attname='resolved_hours'")).rows[0].conname as string;
    try {
      await auditFixture.client.query("alter table phase_allocations alter column resolved_hours drop not null");
      await corrupt("update phase_allocations set resolved_hours=null where id=$1", [id]);
      const result = await runIntegrityAudit(auditFixture.client);
      expect(result.checks.find(c => c.id === "row-constraints")!.offendingIds).toContain(id);
      expect(result.checks.find(c => c.id === "not-null-columns")!.offendingIds).toContain(id);
    } finally {
      await auditFixture.client.query("truncate users, calculation_model_families, lookup_sets restart identity cascade");
      await auditFixture.client.query(`alter table phase_allocations add constraint ${q(name)} not null resolved_hours`);
    }
  });

  it("detects guard bypass outside pg_trigger by fixed category only", async () => {
    await fixture();
    const database = new URL(process.env.TEST_DATABASE_URL!).pathname.slice(1);
    const superuser = (await auditFixture.client.query("select rolsuper from pg_roles where rolname=current_user")).rows[0].rolsuper as boolean;
    try {
      await auditFixture.client.query(`alter database ${q(database)} set work_mem='8MB'`);
      await auditFixture.client.query("create table public.audit_bypass_probe(id uuid primary key)");
      await auditFixture.client.query("create rule audit_bypass_probe_rule as on update to public.audit_bypass_probe do instead nothing");
      await auditFixture.client.query("alter table public.audit_bypass_probe enable row level security");
      await auditFixture.client.query("create policy audit_bypass_probe_policy on public.audit_bypass_probe using (false)");
      // Role-level session_replication_role and event triggers require superuser.
      if (superuser) {
        await auditFixture.client.query("drop role if exists audit_bypass_probe");
        await auditFixture.client.query("create role audit_bypass_probe nologin");
        await auditFixture.client.query("alter role audit_bypass_probe set session_replication_role=replica");
        await auditFixture.client.query("create function public.audit_bypass_probe_event() returns event_trigger language plpgsql as $$ begin end $$");
        await auditFixture.client.query("create event trigger audit_bypass_probe_event on ddl_command_start execute function public.audit_bypass_probe_event()");
        await auditFixture.client.query("set session_replication_role=replica");
      }
      const result = await runIntegrityAudit(auditFixture.client);
      const finding = result.checks.find(c => c.id === "schema-guard-bypass")!;
      expect(finding.offendingNames).toEqual(superuser ? ["event-triggers","rewrite-rules","role-database-settings","row-security","session-replication-role"] : ["rewrite-rules","role-database-settings","row-security"]);
      expect(finding.violationCount).toBe(superuser ? 7 : 4);
      expect(JSON.stringify(result.checks)).not.toContain("audit_bypass_probe");
    } finally {
      await auditFixture.client.query("reset session_replication_role");
      await auditFixture.client.query("drop event trigger if exists audit_bypass_probe_event");
      await auditFixture.client.query("drop function if exists public.audit_bypass_probe_event()");
      await auditFixture.client.query("drop table if exists public.audit_bypass_probe");
      if (superuser) await auditFixture.client.query("drop role if exists audit_bypass_probe");
      await auditFixture.client.query(`alter database ${q(database)} reset work_mem`);
    }
    expect((await runIntegrityAudit(auditFixture.client)).checks.find(c => c.id === "schema-guard-bypass")!.violationCount).toBe(0);
  });

  it("flags revision references on audit subject types without revision tables", async () => {
    await fixture();
    const audit = (await auditFixture.client.query("select id from audit_events where subject_type='PROJECT' limit 1")).rows[0].id as string;
    await corrupt("update audit_events set subject_revision_id=$1 where id=$2", [newUuidV7(),audit]);
    const result = await runIntegrityAudit(auditFixture.client);
    expect(result.checks.filter(c => c.violationCount)).toEqual([{ id: "logical-references", description: expect.any(String), violationCount: 1, offendingIds: [audit] }]);
  });

  it("keeps index and constraint keys apart when names collide", async () => {
    await fixture();
    try {
      await auditFixture.client.query("create unique index scope_item_revisions_retirement_consistent on scope_item_revisions(id)");
      const result = await runIntegrityAudit(auditFixture.client);
      expect(result.checks.filter(c => c.violationCount).map(c => c.id)).toEqual(["schema-constraints"]);
      expect(result.metadata.schemaDifferences.constraints!.unexpected).toEqual(["i:scope_item_revisions.scope_item_revisions_retirement_consistent"]);
    } finally { await auditFixture.client.query("drop index if exists public.scope_item_revisions_retirement_consistent"); }
  });

  it("fails closed on PostgreSQL major version drift and empty required checks", async () => {
    expect(() => requireIntegrityAuditQueries([])).toThrow(new IntegrityAuditError("UNSUPPORTED_SCHEMA"));
    const original = guardManifest.postgresMajor;
    try {
      (guardManifest as { postgresMajor: number }).postgresMajor = original + 1;
      await expect(runIntegrityAudit(auditFixture.client)).rejects.toEqual(new IntegrityAuditError("UNSUPPORTED_SCHEMA"));
    } finally { (guardManifest as { postgresMajor: number }).postgresMajor = original; }
  });

  it("detects revision sequences without audit provenance", async () => {
    const f = await fixture();
    await corrupt("delete from audit_events where project_id=$1 and project_sequence=(select project_sequence from scope_item_revisions where id=$2)", [f.projectId,f.revisionId]);
    expect((await runIntegrityAudit(auditFixture.client)).checks.find(c => c.id === "revision-audit-trace")!.offendingIds).toContain(f.revisionId);
  });

  it("detects revisions that predate their referenced Change Set", async () => {
    const f = await fixture();
    await corrupt("update change_sets set created_sequence=(select change_sequence from projects where id=$1) where id=(select change_set_id from scope_item_revisions where id=$2)", [f.projectId,f.revisionId]);
    expect((await runIntegrityAudit(auditFixture.client)).checks.find(c => c.id === "revision-change-set-sequence")!.offendingIds).toContain(f.revisionId);
  });

  it("omits non-UUID samples for a table with a boolean id", async () => {
    await fixture();
    try {
      await auditFixture.client.query("create table public.audit_non_uuid(id boolean primary key,value integer)");
      await auditFixture.client.query("insert into audit_non_uuid values(true,-1)");
      await auditFixture.client.query("alter table audit_non_uuid add constraint audit_non_uuid_positive check(value>0) not valid");
      const result = await runIntegrityAudit(auditFixture.client);
      const row = result.checks.find(c => c.id === "row-constraints-unexpected")!;
      expect(row.violationCount).toBe(1); expect(row.offendingIds).toEqual([]);
      expect(JSON.stringify(result.checks.flatMap(c => c.offendingIds))).not.toContain("true");
    } finally { await auditFixture.client.query("drop table if exists public.audit_non_uuid"); }
  });

  it("selects application database with admin credentials and requires an explicit fallback", () => {
    const admin = "postgresql://admin:secret@postgres:5432/postgres";
    const app = "postgresql://app:secret@postgres:5432/scopesigma_m2b_test";
    expect(new URL(integrityAuditConnection({ DATABASE_ADMIN_URL: admin,DATABASE_URL: app })).pathname).toBe("/scopesigma_m2b_test");
    expect(new URL(integrityAuditConnection({ DATABASE_ADMIN_URL: admin,DATABASE_URL: app })).username).toBe("admin");
    expect(() => integrityAuditConnection({ DATABASE_ADMIN_URL: admin })).toThrow(new IntegrityAuditError("INVALID_ARGUMENTS"));
    expect(new URL(integrityAuditConnection({ DATABASE_ADMIN_URL: admin },"scopesigma_restore_audit")).pathname).toBe("/scopesigma_restore_audit");
    expect(new URL(integrityAuditConnection({ DATABASE_URL: app })).pathname).toBe("/scopesigma_m2b_test");
  });

  it.each([
    ["57014",true,"TIMEOUT"], ["55P03",true,"TIMEOUT"], ["25P04",true,"TIMEOUT"],
    ["42P01",true,"UNSUPPORTED_SCHEMA"], ["23514",true,"QUERY_FAILED"], ["28P01",false,"CONNECTION_FAILED"],
  ] as const)("redacts failure %s to a fixed reason and SQLSTATE", (code,connected,reason) => {
    expect(integrityAuditFailure({ code,severity: "ERROR",message: "PRIVATE data" },connected)).toEqual({ reason,sqlstate: code });
    expect(integrityAuditFailure({ code: "EPERM",message: "PRIVATE data" },connected)).not.toHaveProperty("sqlstate");
  });

  it("holds one repeatable-read read-only snapshot, rejects writes, rolls back, and preserves row counts and sequences", async () => {
    await fixture();
    const before = await auditFixture.pool.query("select id,change_sequence,(select count(*) from scope_item_revisions) as revisions,(select count(*) from audit_events) as audits from projects order by id");
    const original = auditFixture.client.query.bind(auditFixture.client);
    const statements: string[] = [];
    let readOnlyProved = false;
    // Observe the actual server settings inside the audit's transaction, then try a write.
    const proxy = new Proxy(auditFixture.client, { get(target, property) {
      if (property !== "query") return Reflect.get(target,property);
      return async (sql: string, ...args: unknown[]) => {
        statements.push(sql);
        const result = await original(sql, ...args as []);
        if (sql.startsWith("SET LOCAL lock_timeout")) {
          const settings = await original("select current_setting('transaction_read_only') as ro,current_setting('transaction_isolation') as isolation,current_setting('statement_timeout') as timeout,current_setting('transaction_timeout') as total_timeout");
          expect(settings.rows[0]).toEqual({ ro: "on", isolation: "repeatable read", timeout: "15s", total_timeout: "2min" });
          readOnlyProved = true;
        }
        return result;
      };
    } });
    expect((await runIntegrityAudit(proxy)).ok).toBe(true);
    expect(readOnlyProved).toBe(true);
    expect(statements[0]).toBe("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    expect(statements.at(-1)).toBe("ROLLBACK");
    const writeProxy = new Proxy(auditFixture.client, { get(target, property) {
      if (property !== "query") return Reflect.get(target,property);
      return async (sql: string, ...args: unknown[]) => {
        if (sql.startsWith("SET LOCAL lock_timeout")) await original("update projects set change_sequence=change_sequence+1");
        return original(sql, ...args as []);
      };
    } });
    await expect(runIntegrityAudit(writeProxy)).rejects.toMatchObject({ code: "25006" });
    expect((await original("select current_setting('transaction_read_only') as ro")).rows[0].ro).toBe("off");
    const after = await auditFixture.pool.query("select id,change_sequence,(select count(*) from scope_item_revisions) as revisions,(select count(*) from audit_events) as audits from projects order by id");
    expect(after.rows).toEqual(before.rows);
  });
});
