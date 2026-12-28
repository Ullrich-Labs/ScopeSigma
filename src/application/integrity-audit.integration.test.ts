import guardManifest from "./integrity-audit-manifest.json" with { type: "json" };
import { drizzle } from "drizzle-orm/node-postgres";
import { getTableConfig } from "drizzle-orm/pg-core";
import * as schema from "@/db/schema";
import { expect, it } from "vitest";
import { q, setupIntegrityAuditFixture } from "../../tests/fixtures/integrity-audit";
import { localAccess } from "./project-access";
import { setProjectTemplate } from "./project-template-service";
import { ProjectService } from "./project-service";
import { runIntegrityAudit } from "@/application/integrity-audit";
import { newUuidV7 } from "@/shared/uuid";
import { describeWithDatabase } from "../../tests/helpers/database-test";

const databaseDescribe = describeWithDatabase();

// Guard-dropping DDL cases restore in finally; bound each so a hang cannot stall the suite.
databaseDescribe("Read-only integrity audit", { timeout: 60_000 }, () => {
  const auditFixture = setupIntegrityAuditFixture();
  const { fixture, corrupt, snapshotSchema } = auditFixture;

  it("fresh migrations exactly match the committed guard manifest", async () => {
    expect(await snapshotSchema(), "Guard manifest drift: regenerate with pnpm db:integrity-manifest and commit it with the migration").toEqual(guardManifest);
  });

  it("audits realistic imported, edited, retired and baselined state clean without exposing project content", async () => {
    const { projectId, context } = await fixture();
    await setProjectTemplate(drizzle({ client: auditFixture.pool, schema }), localAccess, {
      projectId, actor: context.actor, requestId: newUuidV7(), isTemplate: true, baseRevisionId: null,
    });
    await new ProjectService(drizzle({ client: auditFixture.pool, schema })).setProductiveHours({
      projectId, actor: context.actor, changeSetId: context.changeSetId, requestId: newUuidV7(), baseRevisionId: null, productiveHoursPerDay: "7.6",
    });
    await new ProjectService(drizzle({ client: auditFixture.pool, schema })).setWeeklyHoursSetting({
      projectId, actor: context.actor, changeSetId: context.changeSetId, requestId: newUuidV7(), baseRevisionId: null, enabled: true,
    });
    const result = await runIntegrityAudit(auditFixture.client);
    expect(result.checks.filter(c => c.violationCount)).toEqual([]);
    expect(result.ok).toBe(true);
    expect(result.metadata.revisionTables).toHaveLength(11);
    expect(result.metadata.revisionTables).toContain("project_weekly_hours_setting_revisions");
    expect(result.metadata.revisionTables).toContain("project_template_revisions");
    expect(result.metadata.revisionTables).toContain("project_staffing_setting_revisions");
    expect(result.metadata.revisionTables).toContain("billing_package_revisions");
    expect(result.metadata.projectReferences.some(r => r.enforced)).toBe(true);
    expect(result.metadata.projectReferences.some(r => !r.enforced)).toBe(true);
    expect(result.metadata.rowConstraintCount).toBeGreaterThan(70);
    expect(JSON.stringify(result)).not.toContain("PRIVATE");
    for (const c of result.checks) for (const id of c.offendingIds) expect(id).toMatch(/^[\da-f-]{36}$/);
  });

  // Each case damages a committed synthetic fixture only. Multiple independent checks
  // can diagnose the same corruption (e.g. an orphan is also an FK violation).
  // The exact set is asserted below, so accidental omissions/extra positives fail.
  type Fixture = Awaited<ReturnType<typeof fixture>>;
  const cases: Array<{
    id: string; sql: (f: Fixture) => [string, unknown[]]; offender: (f: Fixture) => string;
    also?: string[];
  }> = [
    { id: "committed-row-sequence", sql: f => ["update audit_events set project_sequence=(select change_sequence+1 from projects where id=$1) where subject_id=$2 and subject_revision_id=$3", [f.projectId,f.workId,f.revisionId]], offender: f => f.evidence.current_audit, also: ["receipt-change-set","revision-audit-trace"] },
    { id: "terminal-retirement", sql: f => ["update scope_item_revisions set lifecycle_state='RETIRED',retired_reason='SCOPE_REMOVED' where id=$1", [f.oldRevisionId]], offender: f => f.revisionId, also: ["baseline-member-active"] },
    { id: "revision-sequence", sql: f => ["update scope_item_revisions set project_sequence=(select change_sequence+1 from projects where id=$1) where id=$2", [f.projectId,f.revisionId]], offender: f => f.revisionId, also: ["baseline-member-sequence","baseline-completeness","revision-audit-trace"] },
    { id: "baseline-sequence", sql: f => ["update baselines set snapshot_sequence=(select change_sequence+1 from projects where id=$1) where id=$2", [f.projectId,f.baselineId]], offender: f => f.baselineId },
    { id: "revision-change-set", sql: f => ["update scope_item_revisions set change_set_id=$1 where id=$2", [newUuidV7(),f.revisionId]], offender: f => f.revisionId, also: ["foreign-key-integrity"] },
    { id: "current-reference", sql: f => ["update scope_items set current_revision_id=$1 where id=$2", [newUuidV7(),f.workId]], offender: f => f.workId, also: ["foreign-key-integrity","group-active-estimate"] },
    { id: "current-missing", sql: f => ["update tags set current_revision_id=null where id=$1", [f.tagId]], offender: f => f.tagId, also: ["vocabulary-mirror"] },
    { id: "current-latest", sql: f => ["update scope_items set current_revision_id=$1 where id=$2", [f.oldRevisionId,f.workId]], offender: f => f.workId },
    { id: "revision-entity", sql: f => ["update scope_item_revisions set scope_item_id=$1 where id=$2", [newUuidV7(),f.revisionId]], offender: f => f.revisionId, also: ["current-reference","baseline-member-reference","foreign-key-integrity","baseline-completeness","logical-references"] },
    { id: "lifecycle-mirror", sql: f => ["update scope_items set lifecycle_state='RETIRED' where id=$1", [f.workId]], offender: f => f.workId, also: ["group-active-estimate"] },
    { id: "vocabulary-mirror", sql: f => ["update tags set name='CORRUPT' where id=$1", [f.tagId]], offender: f => f.tagId },
    { id: "baseline-member-reference", sql: f => ["update baseline_scope_item_revisions set scope_item_revision_id=$1 where baseline_id=$2 and scope_item_id=$3", [newUuidV7(),f.baselineId,f.workId]], offender: f => f.baselineId, also: ["baseline-completeness","baseline-estimate-ownership","foreign-key-integrity"] },
    { id: "baseline-member-sequence", sql: f => ["update baselines set snapshot_sequence=1 where id=$1", [f.baselineId]], offender: f => f.baselineId, also: ["baseline-completeness"] },
    { id: "baseline-member-latest", sql: f => ["update baseline_scope_item_revisions set scope_item_revision_id=$1 where baseline_id=$2 and scope_item_id=$3", [f.oldRevisionId,f.baselineId,f.workId]], offender: f => f.baselineId, also: ["baseline-completeness"] },
    { id: "baseline-member-active", sql: f => ["insert into baseline_scope_item_revisions select project_id,$1,scope_item_id,id from scope_item_revisions where scope_item_id=$2 and lifecycle_state='RETIRED'", [f.baselineId,f.retiredId]], offender: f => f.baselineId },
    { id: "baseline-completeness", sql: f => ["delete from baseline_scope_item_revisions where baseline_id=$1 and scope_item_id=$2", [f.baselineId,f.workId]], offender: f => f.baselineId, also: ["baseline-estimate-ownership"] },
    { id: "baseline-scope-closure", sql: f => ["delete from baseline_scope_item_revisions where baseline_id=$1 and scope_item_id=$2", [f.baselineId,f.rootId]], offender: f => f.baselineId, also: ["baseline-completeness","baseline-scope-root"] },
    { id: "baseline-scope-root", sql: f => ["delete from baseline_scope_item_revisions where baseline_id=$1 and scope_item_id=$2", [f.baselineId,f.rootId]], offender: f => f.baselineId, also: ["baseline-completeness","baseline-scope-closure"] },
    { id: "baseline-estimate-ownership", sql: f => ["delete from baseline_estimate_revisions where baseline_id=$1 and estimate_id=$2", [f.baselineId,f.estimateId]], offender: f => f.baselineId, also: ["baseline-completeness"] },
    { id: "baseline-phase-closure", sql: f => ["update phase_revisions set parent_phase_id=$1 where id=$2", [newUuidV7(),f.phaseRevisionId]], offender: f => f.baselineId, also: ["foreign-key-integrity"] },
    { id: "baseline-seal", sql: f => ["delete from baseline_membership_seals where baseline_id=$1", [f.baselineId]], offender: f => f.baselineId },
    { id: "foreign-key-integrity", sql: f => ["update scope_item_revision_tags set tag_id=$1 where scope_item_revision_id=$2", [newUuidV7(),f.revisionId]], offender: f => f.revisionId },
    { id: "logical-references", sql: f => ["update audit_events set subject_id=$1 where id=$2", [newUuidV7(),f.evidence.tag_audit]], offender: f => f.evidence.tag_audit },
    { id: "group-active-estimate", sql: f => ["update scope_item_revisions set node_type='GROUP', department_id=null where id=$1", [f.revisionId]], offender: f => f.estimateId, also: ["baseline-estimate-ownership","resource-owner"] },
    { id: "estimate-owner-mirror", sql: f => ["update estimate_revisions set scope_item_id=$1 where id=$2", [f.rootId,f.estimateRevisionId]], offender: f => f.estimateId, also: ["baseline-estimate-ownership","foreign-key-integrity"] },
    { id: "work-package-leaf", sql: f => ["update scope_item_revisions set parent_scope_item_id=$1 where id=$2", [f.workId,f.retiredCurrentRevisionId]], offender: f => f.workId },
    { id: "current-scope-parent", sql: f => ["update scope_item_revisions set parent_scope_item_id=$1 where id=$2", [f.retiredId,f.revisionId]], offender: f => f.workId, also: ["baseline-scope-closure"] },
    { id: "current-scope-root", sql: f => ["update scope_item_revisions set parent_scope_item_id=null where id=$1", [f.activeGroupRevisionId]], offender: f => f.projectId, also: ["baseline-scope-root"] },
    { id: "scope-cycle", sql: f => ["update scope_item_revisions set parent_scope_item_id=$1 where id=$2", [f.rootId,f.rootRevisionId]], offender: f => f.rootId, also: ["baseline-scope-root","baseline-scope-cycle"] },
    { id: "phase-cycle", sql: f => ["update phase_revisions set parent_phase_id=phase_id where id=$1", [f.phaseRevisionId]], offender: f => f.phaseId, also: ["baseline-phase-cycle"] },
    { id: "resource-owner", sql: f => ["update scope_item_revision_resource_assignments set scope_item_revision_id=$1 where scope_item_revision_id=$2", [f.rootRevisionId,f.revisionId]], offender: f => f.evidence.assignment },
    { id: "single-value-dimension", sql: f => ["insert into scope_item_revision_dimension_values(project_id,scope_item_revision_id,dimension_id,value_id) values($1,$2,$3,$4)", [f.projectId,f.revisionId,f.dimensionId,f.value2Id]], offender: f => f.revisionId },
    { id: "receipt-sequence", sql: f => ["update project_mutation_requests set committed_sequence=(select change_sequence+1 from projects where id=$1) where request_id=(select request_id from project_mutation_requests where project_id=$1 order by request_id limit 1)", [f.projectId]], offender: f => f.evidence.receipt, also: ["receipt-change-set"] },
    { id: "receipt-change-set", sql: f => ["update audit_events set project_sequence=(select change_sequence from projects where id=$1) where project_sequence=1 and project_id=$1", [f.projectId]], offender: f => f.projectRequestId, also: ["revision-audit-trace"] },
    { id: "published-model", sql: f => ["update calculation_model_versions set status='DRAFT',published_at=null,published_by=null where id=(select model_version_id from estimate_revisions where id=$1)", [f.estimateRevisionId]], offender: f => f.estimateRevisionId },
    { id: "published-lookup", sql: () => ["update lookup_set_versions set status='DRAFT',published_at=null,published_by=null where id=(select lookup_set_version_id from estimate_revision_lookup_versions order by lookup_set_version_id,estimate_revision_id limit 1)", []], offender: f => f.evidence.lookup_estimate },
  ];

  for (const c of cases) it(`detects ${c.id} with only identifiers in its evidence`, async () => {
    const f = await fixture();
    const [sql, values] = c.sql(f);
    await corrupt(sql, values);
    const result = await runIntegrityAudit(auditFixture.client);
    const failed = result.checks.filter(check => check.violationCount);
    expect(failed.map(check => check.id).sort()).toEqual([c.id,...(c.also ?? [])].sort());
    const finding = failed.find(check => check.id === c.id)!;
    expect(finding.violationCount).toBeGreaterThan(0);
    expect(finding.offendingIds).toContain(c.offender(f));
    expect(result.ok).toBe(false);
    expect(JSON.stringify(result)).not.toContain("PRIVATE");
    for (const check of result.checks) for (const id of check.offendingIds) expect(id).toMatch(/^[\da-f-]{36}$/);
  });

  it("database rejects invalid updates with the expected constraints even with triggers bypassed", async () => {
    const f = await fixture();
    const revisionSequence = "scope_item_revisions_sequence_unique";
    await expect(corrupt("update scope_item_revisions set project_sequence=(select project_sequence from scope_item_revisions where id=$1) where id=$2", [f.oldRevisionId,f.revisionId]), revisionSequence)
      .rejects.toMatchObject({ code: "23505", constraint: revisionSequence });

    const activeEstimate = "estimates_one_active_per_scope_item";
    const other = await auditFixture.pool.query("select id from estimates where id<>$1 and lifecycle_state='ACTIVE' limit 1", [f.estimateId]);
    await expect(corrupt("update estimates set scope_item_id=$1 where id=$2", [f.workId,other.rows[0].id]), activeEstimate)
      .rejects.toMatchObject({ code: "23505", constraint: activeEstimate });

    const allocationValues = "phase_allocations_values_nonnegative";
    await expect(corrupt("update phase_allocations set resolved_hours=-1,basis_value=-1 where estimate_revision_id=$1", [f.estimateRevisionId]), allocationValues)
      .rejects.toMatchObject({ code: "23514", constraint: allocationValues });

    const completionRange = "scope_item_revisions_completion_percent_range";
    const completionWorkPackage = "scope_item_revisions_completion_percent_work_package_only";
    const setCompletion = "update scope_item_revisions set completion_percent=$1 where id=$2";
    for (const value of ["-0.01", "100.01"]) {
      await expect(corrupt(setCompletion, [value, f.revisionId]), completionRange)
        .rejects.toMatchObject({ code: "23514", constraint: completionRange });
    }
    await expect(corrupt(setCompletion, ["0", f.rootRevisionId]), completionWorkPackage)
      .rejects.toMatchObject({ code: "23514", constraint: completionWorkPackage });

    // Each rejected update has its own transaction, so one fixture and a final audit
    // suffice. Use the live CHECK expressions to find candidates for revision rows.
    const revisionChecks: string[] = [];
    for (const table of [schema.scopeItemRevisions, schema.estimateRevisions, schema.phaseRevisions,
      schema.tagRevisions, schema.projectDimensionValueRevisions, schema.resourceTypeRevisions]) {
      const config = getTableConfig(table);
      for (const constraint of config.checks) {
        revisionChecks.push(constraint.name);
        if (constraint.name === completionRange || constraint.name === completionWorkPackage) continue;
        const target = `public.${q(config.name)}`;
        const meta = await auditFixture.client.query<{ expression: string; columns: Array<{ name: string; type: string; nullable: boolean; enums: string[] | null }> }>(`
          select pg_get_expr(c.conbin,c.conrelid) as expression,
            jsonb_agg(jsonb_build_object('name',a.attname,'type',t.typname,'nullable',not a.attnotnull,
              'enums',(select array_agg(e.enumlabel order by e.enumsortorder) from pg_enum e where e.enumtypid=t.oid))) as columns
          from pg_constraint c cross join lateral unnest(c.conkey) k(num)
          join pg_attribute a on a.attrelid=c.conrelid and a.attnum=k.num join pg_type t on t.oid=a.atttypid
          where c.conrelid=$1::regclass and c.conname=$2 group by c.oid`, [target,constraint.name]);
        const definition = meta.rows[0]!;
        if (constraint.name === "phase_revisions_dates_ordered") {
          await expect(corrupt(`update ${target} set start_date='2026-01-02',finish_date='2026-01-01' where id=(select id from ${target} limit 1)`), constraint.name).rejects.toMatchObject({ code: "23514", constraint: constraint.name });
          continue;
        }
        const rows = await auditFixture.client.query<{ row: Record<string, unknown> }>(`select to_jsonb(r) as row from ${target} r limit 10`);
        let invalid: { column: string; value: unknown; id: unknown } | undefined;
        for (const { row } of rows.rows) {
          for (const column of definition.columns) {
            const values: unknown[] = column.enums ?? (column.type === "text" ? ["", " ", "invalid"]
              : column.type === "uuid" ? [newUuidV7()] : column.type === "bool" ? [true,false]
              : column.type === "date" || column.type === "timestamptz" ? ["1900-01-01", "2999-01-01"] : constraint.name === "scope_item_revisions_actual_effort_work_package_only" ? [0,1] : [-1,0,1]);
            if (column.nullable) values.push(null);
            for (const value of values) {
              const candidate = { ...row, [column.name]: value };
              const evaluated = await auditFixture.client.query<{ invalid: boolean }>(`select NOT (${definition.expression}) as invalid from jsonb_populate_record(NULL::${target},$1::jsonb)`, [JSON.stringify(candidate)]);
              if (evaluated.rows[0]!.invalid) { invalid = { column: column.name, value, id: row.id }; break; }
            }
            if (invalid) break;
          }
          if (invalid) break;
        }
        expect(invalid, `missing adversarial candidate for ${constraint.name}`).toBeDefined();
        await expect(corrupt(`update ${target} set ${q(invalid!.column)}=$1 where id=$2`, [invalid!.value,invalid!.id]), constraint.name).rejects.toMatchObject({ code: "23514", constraint: constraint.name });
      }
    }

    const result = await runIntegrityAudit(auditFixture.client);
    for (const name of revisionChecks) {
      expect(result.checks.find(c => c.id === `row:${name}`), name).toMatchObject({ violationCount: 0 });
    }
    expect(result.ok).toBe(true);
  });
});
