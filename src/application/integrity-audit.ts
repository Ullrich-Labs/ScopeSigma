import { readSignInConfiguration } from "@/config/sign-in";
import guardManifest from "./integrity-audit-manifest.json" with { type: "json" };
import { readIntegrityGuardManifest, compareIntegrityGuards, readGuardBypassCounts, type GuardManifest } from "./integrity-audit-schema";
import { IntegrityAuditError, requireIntegrityAuditQueries } from "./integrity-audit-errors";
import { EstimateValidationError, validateEstimateValues } from "../domain/estimation/validate-estimate";
import type { Client, PoolClient } from "pg";

export interface IntegrityCheck {
  id: string;
  /** Static check description; never read from project data. */
  description: string;
  violationCount: number;
  offendingIds: string[];
  /** Schema checks only: missing/changed keys, always taken from the committed manifest. */
  offendingNames?: string[];
  /** Schema checks only: unexpected live objects are counted, never named. */
  unexpectedCount?: number;
  /** Informational checks never affect `ok` or the CLI exit code. */
  severity?: "warning";
}
interface Reference {
  table: string;
  columns: string[];
  referencedTable: string;
  referencedColumns: string[];
  source: "foreign-key" | "convention" | "polymorphic";
  discriminator?: { column: string; value: string };
  enforced: boolean;
}
interface Revision {
  table: string;
  stable: string;
  entity: string;
  sequence: string;
}
const quote = (name: string) => `"${name.replaceAll('"', '""')}"`;
const literal = (value: string) => `'${value.replaceAll("'", "''")}'`;
const relation = (name: string) => `public.${quote(name)}`;

/**
 * Requires an idle, exclusively held connection (Client or checked-out PoolClient).
 * Never pass a pool: every statement must use the same read-only snapshot.
 * No SQL, database error detail, CHECK expression, or project text is returned.
 * Counts are failing row/predicate pairs; a row can fail multiple predicates.
 * Samples contain distinct UUIDs, deterministically capped at 50 per check.
 */
export async function runIntegrityAudit(client: Client | PoolClient) {
  const checks: IntegrityCheck[] = [];
  const manifest = guardManifest as GuardManifest;
  const schemaDifferences: Record<string, ReturnType<typeof compareIntegrityGuards>> = {};
  let failure: unknown;
  const references: Reference[] = [];
  try {
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    await client.query("SET LOCAL transaction_timeout = '120s'");
    await client.query("SET LOCAL statement_timeout = '15s'");
    await client.query("SET LOCAL lock_timeout = '5s'");
    await client.query("SET LOCAL search_path = pg_catalog, public");
    const actual = await readIntegrityGuardManifest(client);
    // Catalog text (constraint/index definitions, expressions) is version-specific.
    if (actual.postgresMajor !== manifest.postgresMajor) throw new IntegrityAuditError("UNSUPPORTED_SCHEMA");
    for (const [kind, id] of [["triggers","schema-triggers"], ["constraints","schema-constraints"], ["functions","schema-guard-functions"], ["columns","schema-columns"]] as const) {
      const diff = compareIntegrityGuards(manifest[kind],actual[kind]);
      schemaDifferences[kind] = diff;
      checks.push({ id, description: "Schema guards exactly match the committed migration manifest.",
        violationCount: diff.missing.length + diff.changed.length + diff.unexpected.length,
        offendingIds: [], offendingNames: [...diff.missing,...diff.changed].sort().slice(0,50), unexpectedCount: diff.unexpected.length });
    }
    // Enforcement can also be bypassed outside pg_trigger: database/role settings
    // (session_replication_role), rewrite rules, row security and event triggers.
    const bypass = await readGuardBypassCounts(client);
    const bypassNames = Object.entries(bypass).filter(([,n]) => n > 0).map(([name]) => name).sort();
    checks.push({ id: "schema-guard-bypass", description: "No database/role settings, rules, row security or event triggers can bypass or alter guards.",
      violationCount: Object.values(bypass).reduce((a,b) => a+b,0), offendingIds: [], offendingNames: bypassNames, unexpectedCount: 0 });
    if (process.env.SCOPESIGMA_SIGN_IN !== undefined && readSignInConfiguration().mode === "entra") {
      const { projectsWithoutOwners } = await import("./project-access");
      const orphans = await projectsWithoutOwners(client);
      checks.push({ id: "active-project-owners", description: "Every active project in Entra mode has an Owner.",
        violationCount: orphans.count, offendingIds: orphans.ids });
    }
    // Nullability comes from the committed manifest: a dropped NOT NULL must not
    // relax data checks. Live columns only decide which queries can run.
    const expectedColumns = new Map(manifest.columns.map(c => [`${c.table}.${c.column}`, c]));
    const notNull = (table: string, column: string) => expectedColumns.get(`${table}.${column}`)?.notNull === true;
    const columns = (await client.query<{ table_name: string; column_name: string; udt_name: string }>(`
      SELECT table_name, column_name, udt_name FROM information_schema.columns
      WHERE table_schema='public' ORDER BY table_name, ordinal_position`)).rows;
    const tables = new Map<string, Set<string>>();
    for (const row of columns) {
      if (!tables.has(row.table_name)) tables.set(row.table_name, new Set());
      tables.get(row.table_name)!.add(row.column_name);
    }
    const has = (table: string, column: string) => tables.get(table)?.has(column) ?? false;
    const fks = (await client.query<{
      table: string; name: string; columns: string[]; referencedTable: string; referencedColumns: string[];
    }>(`
      SELECT c.conname::text AS name,t.relname AS table, array_agg(a.attname::text ORDER BY k.n) AS columns,
        rt.relname AS "referencedTable", array_agg(ra.attname::text ORDER BY k.n) AS "referencedColumns"
      FROM pg_constraint c JOIN pg_class t ON t.oid=c.conrelid JOIN pg_namespace ns ON ns.oid=t.relnamespace
      JOIN pg_class rt ON rt.oid=c.confrelid JOIN pg_namespace rns ON rns.oid=rt.relnamespace
      CROSS JOIN LATERAL unnest(c.conkey,c.confkey) WITH ORDINALITY k(src,dst,n)
      JOIN pg_attribute a ON a.attrelid=t.oid AND a.attnum=k.src
      JOIN pg_attribute ra ON ra.attrelid=rt.oid AND ra.attnum=k.dst
      WHERE c.contype='f' AND ns.nspname='public' AND rns.nspname='public'
      GROUP BY c.oid,t.relname,rt.relname ORDER BY t.relname,c.conname`)).rows;
    // Expected FK structure drives data checks when the catalog FK is missing or changed.
    // In particular, dropping a revision-owner FK must not prevent owner discovery.
    for (const expected of manifest.constraints.filter(c => c.type === "f" && c.referencedSchema === "public")) {
      const index = fks.findIndex(fk => fk.table === expected.table && fk.name === expected.constraintName);
      const expectedFk = { table: expected.table!, name: expected.constraintName!, columns: expected.columns as string[],
        referencedTable: expected.referencedTable as string, referencedColumns: expected.referencedColumns as string[] };
      if (index < 0) fks.push(expectedFk);
      else fks[index] = expectedFk;
    }
    for (const fk of fks) references.push({ ...fk, source: "foreign-key", enforced:
      actual.constraints.some(c => c.type === "f" && c.table === fk.table && c.constraintName === fk.name
        && c.referencedTable === fk.referencedTable && JSON.stringify(c.columns) === JSON.stringify(fk.columns)
        && JSON.stringify(c.referencedColumns) === JSON.stringify(fk.referencedColumns))
      && fk.columns.some((column, i) => column === "project_id" && fk.referencedColumns[i] === "project_id") });
    // Project settings are owned directly by the project and use the latest sequence as their current state, without a
    // persisted current pointer: the template setting (ADR-101), the Staffing setting (ADR-110) and the Weekly hours import setting (ADR-116).
    const projectSettings = [
      { table: "project_template_revisions", entity: "project_id", sequence: "project_sequence", event: "PROJECT_TEMPLATE_CHANGED" },
      { table: "project_staffing_setting_revisions", entity: "project_id", sequence: "project_sequence", event: "PROJECT_STAFFING_SETTING_CHANGED" },
      { table: "project_weekly_hours_setting_revisions", entity: "project_id", sequence: "project_sequence", event: "PROJECT_WEEKLY_HOURS_SETTING_CHANGED" },
    ] as const;
    const settingFor = (table: string) => projectSettings.find(setting => setting.table === table);
    const revisions: Revision[] = [];
    for (const [table, fields] of tables) {
      if (settingFor(table) || !table.endsWith("_revisions") || !fields.has("change_set_id")) continue;
      // A revision may also reference other revisioned vocabulary (D-208: scope revisions name a
      // department); the owner is the stable table the revision table is named after.
      const candidates = fks.filter(fk => fk.table === table && has(fk.referencedTable, "current_revision_id")
        && fk.columns.length >= 2 && fk.referencedColumns[1] === "id" && fk.columns[0] === "project_id" && !fk.columns[1]!.startsWith("parent_"));
      const owner = candidates.find(fk => fk.referencedTable === table.replace(/_revisions$/, "s")) ?? (candidates.length === 1 ? candidates[0] : undefined);
      if (!owner) throw new IntegrityAuditError("UNSUPPORTED_SCHEMA");
      revisions.push({ table, stable: owner.referencedTable, entity: owner.columns[1]!,
        sequence: fields.has("project_sequence") ? "project_sequence" : "change_sequence" });
    }
    const allRevisions = [...revisions, ...projectSettings.filter(setting => tables.has(setting.table))];
    // Fail closed on incompatible/partial schemas rather than reporting an empty audit as clean.
    if (revisions.length < 6 || !has("baseline_membership_seals", "baseline_id")) throw new IntegrityAuditError("UNSUPPORTED_SCHEMA");
    const idFor = (table: string, alias = "r") => {
      const column = ["id", "request_id", "baseline_id", "scope_item_revision_id", "estimate_revision_id"].find(c => columns.some(row => row.table_name === table && row.column_name === c && row.udt_name === "uuid"));
      return column ? `${alias}.${quote(column)}::text` : "NULL::text";
    };
    async function check(id: string, description: string, queries: string[]) {
      const sql = requireIntegrityAuditQueries(queries);
      const result = await client.query<{ count: string; ids: string[] }>(`
        WITH violations AS MATERIALIZED (${sql})
        SELECT (SELECT count(*)::text FROM violations) AS count,
          ARRAY(SELECT DISTINCT id FROM violations WHERE id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' ORDER BY id LIMIT 50) AS ids`);
      checks.push({ id, description, violationCount: Number(result.rows[0]!.count), offendingIds: result.rows[0]!.ids });
    }
    await check("revision-sequence", "Revision sequences do not exceed their project sequence.", allRevisions.map(r =>
      `SELECT r.id::text AS id FROM ${relation(r.table)} r JOIN public.projects p ON p.id=r.project_id WHERE r.${quote(r.sequence)}>p.change_sequence`));
    await check("committed-row-sequence", "Audit, Change Set and historical import sequences do not exceed their project sequence.",
      [["audit_events", "project_sequence"], ["change_sets", "created_sequence"], ["legacy_imports", "committed_sequence"]].map(([table, sequence]) =>
        `SELECT r.id::text AS id FROM ${relation(table!)} r JOIN public.projects p ON p.id=r.project_id WHERE r.${quote(sequence!)}<=0 OR r.${quote(sequence!)}>p.change_sequence`));
    await check("terminal-retirement", "No revision follows a retired revision of the same stable entity.", revisions.filter(r => has(r.table, "lifecycle_state")).map(r =>
      `SELECT r.id::text AS id FROM ${relation(r.table)} r WHERE EXISTS (SELECT 1 FROM ${relation(r.table)} previous WHERE previous.project_id=r.project_id AND previous.${quote(r.entity)}=r.${quote(r.entity)} AND previous.${quote(r.sequence)}<r.${quote(r.sequence)} AND previous.lifecycle_state='RETIRED')`));
    await check("baseline-sequence", "Baseline snapshots do not exceed their project sequence.", [
      "SELECT b.id::text AS id FROM public.baselines b JOIN public.projects p ON p.id=b.project_id WHERE b.snapshot_sequence>p.change_sequence"]);
    await check("revision-uniqueness", "At most one revision per entity, project and sequence.", allRevisions.map(r => {
      const partition = [...new Set(["project_id", r.entity, r.sequence])].map(quote).join(",");
      return `SELECT id::text AS id FROM (SELECT id,count(*) OVER (PARTITION BY ${partition}) n FROM ${relation(r.table)}) r WHERE n>1`;
    }));
    await check("revision-change-set", "Revisions and audit events reference a Change Set in their project.", [...allRevisions.map(r => r.table), "audit_events"].map(table =>
      `SELECT r.id::text AS id FROM ${relation(table)} r WHERE NOT EXISTS (SELECT 1 FROM public.change_sets c WHERE c.project_id=r.project_id AND c.id=r.change_set_id)`));
    await check("revision-audit-trace", "Every revision sequence has same-project audit provenance.", allRevisions.map(r => {
      const setting = settingFor(r.table);
      const settingEvent = setting ? ` AND a.event_type=${literal(setting.event)} AND a.subject_revision_id=r.id` : "";
      return `SELECT r.id::text AS id FROM ${relation(r.table)} r WHERE NOT EXISTS (SELECT 1 FROM public.audit_events a WHERE a.project_id=r.project_id AND a.project_sequence=r.${quote(r.sequence)}${settingEvent})`;
    }));
    await check("revision-change-set-sequence", "A revision never predates the creation of its Change Set.", allRevisions.map(r =>
      `SELECT r.id::text AS id FROM ${relation(r.table)} r JOIN public.change_sets c ON c.id=r.change_set_id AND c.project_id=r.project_id WHERE c.created_sequence>r.${quote(r.sequence)}`));
    await check("current-reference", "Non-null current pointers reference the same entity and project.", revisions.map(r =>
      `SELECT s.id::text AS id FROM ${relation(r.stable)} s WHERE s.current_revision_id IS NOT NULL AND NOT EXISTS
        (SELECT 1 FROM ${relation(r.table)} r WHERE r.id=s.current_revision_id AND r.project_id=s.project_id AND r.${quote(r.entity)}=s.id)`));
    await check("current-missing", "Entities with revisions, and entities requiring revisions, have a current pointer.", revisions.map(r => {
      const nullable = !notNull(r.stable, "current_revision_id");
      return `SELECT s.id::text AS id FROM ${relation(r.stable)} s WHERE s.current_revision_id IS NULL ${nullable ? `AND EXISTS (SELECT 1 FROM ${relation(r.table)} r WHERE r.project_id=s.project_id AND r.${quote(r.entity)}=s.id)` : ""}`;
    }));
    await check("current-latest", "Current pointers reference the latest revision by sequence.", revisions.map(r =>
      `SELECT s.id::text AS id FROM ${relation(r.stable)} s JOIN ${relation(r.table)} r ON r.id=s.current_revision_id AND r.project_id=s.project_id AND r.${quote(r.entity)}=s.id
       WHERE EXISTS (SELECT 1 FROM ${relation(r.table)} later WHERE later.project_id=s.project_id AND later.${quote(r.entity)}=s.id AND later.${quote(r.sequence)}>r.${quote(r.sequence)})`));
    await check("revision-entity", "Every revision has a stable entity in its project.", revisions.map(r =>
      `SELECT r.id::text AS id FROM ${relation(r.table)} r WHERE NOT EXISTS (SELECT 1 FROM ${relation(r.stable)} s WHERE s.id=r.${quote(r.entity)} AND s.project_id=r.project_id)`));
    await check("lifecycle-mirror", "Stable lifecycle mirrors match their current revisions.", revisions.filter(r => has(r.stable, "lifecycle_state")).map(r =>
      `SELECT s.id::text AS id FROM ${relation(r.stable)} s JOIN ${relation(r.table)} r ON r.id=s.current_revision_id AND r.project_id=s.project_id WHERE s.lifecycle_state IS DISTINCT FROM r.lifecycle_state`));
    await check("vocabulary-mirror", "Vocabulary mirrors agree with current revisions or unrevised originals.", revisions.filter(r => r.sequence === "change_sequence").map(r => {
      const value = has(r.stable, "label") ? "label" : "name";
      return `SELECT s.id::text AS id FROM ${relation(r.stable)} s LEFT JOIN ${relation(r.table)} r ON r.id=s.current_revision_id AND r.project_id=s.project_id
        WHERE (r.id IS NOT NULL AND (s.${value} IS DISTINCT FROM r.${value} ${value === "name" && has(r.table, "normalized_name") ? "OR s.normalized_name IS DISTINCT FROM r.normalized_name" : ""}))
        OR (s.current_revision_id IS NULL AND (s.lifecycle_state<>'ACTIVE' OR s.${value} IS DISTINCT FROM s.original_${value}))`;
    }));
    const members = revisions.filter(r => has(`baseline_${r.table}`, "baseline_id"));
    const membership = (r: Revision) => `${relation(`baseline_${r.table}`)} m JOIN public.baselines b ON b.id=m.baseline_id AND b.project_id=m.project_id
      JOIN ${relation(r.table)} r ON r.id=m.${quote(r.table.replace(/s$/, "_id"))} AND r.project_id=m.project_id AND r.${quote(r.entity)}=m.${quote(r.entity)}`;
    const memberRevision = (r: Revision) => quote(r.table.replace(/s$/, "_id"));
    await check("baseline-member-reference", "Baseline members reference existing revisions of the same entity and project.", members.map(r =>
      `SELECT m.baseline_id::text AS id FROM ${relation(`baseline_${r.table}`)} m WHERE NOT EXISTS (SELECT 1 FROM public.baselines b WHERE b.id=m.baseline_id AND b.project_id=m.project_id)
       OR NOT EXISTS (SELECT 1 FROM ${relation(r.table)} r WHERE r.id=m.${memberRevision(r)} AND r.project_id=m.project_id AND r.${quote(r.entity)}=m.${quote(r.entity)})`));
    await check("baseline-member-sequence", "Captured revisions are no later than their snapshot.", members.map(r =>
      `SELECT m.baseline_id::text AS id FROM ${membership(r)} WHERE r.${quote(r.sequence)}>b.snapshot_sequence`));
    await check("baseline-member-latest", "Captured revisions are latest at the snapshot.", members.map(r =>
      `SELECT m.baseline_id::text AS id FROM ${membership(r)} WHERE EXISTS (SELECT 1 FROM ${relation(r.table)} later
        WHERE later.project_id=m.project_id AND later.${quote(r.entity)}=m.${quote(r.entity)} AND later.${quote(r.sequence)}>r.${quote(r.sequence)} AND later.${quote(r.sequence)}<=b.snapshot_sequence)`));
    await check("baseline-member-active", "Scope and estimate members are active at the snapshot.", members.filter(r => has(r.table, "lifecycle_state")).map(r =>
      `SELECT m.baseline_id::text AS id FROM ${membership(r)} WHERE r.lifecycle_state<>'ACTIVE'`));
    await check("baseline-completeness", "Every latest active scope/estimate and every latest phase at the snapshot is captured.", members.map(r =>
      `SELECT b.id::text AS id FROM public.baselines b CROSS JOIN LATERAL
        (SELECT DISTINCT ON (${quote(r.entity)}) * FROM ${relation(r.table)} WHERE project_id=b.project_id AND ${quote(r.sequence)}<=b.snapshot_sequence ORDER BY ${quote(r.entity)},${quote(r.sequence)} DESC) r
       WHERE ${has(r.table, "lifecycle_state") ? "r.lifecycle_state='ACTIVE' AND" : ""} NOT EXISTS (SELECT 1 FROM ${relation(`baseline_${r.table}`)} m WHERE m.baseline_id=b.id AND m.project_id=b.project_id AND m.${memberRevision(r)}=r.id AND m.${quote(r.entity)}=r.${quote(r.entity)})`));
    await check("baseline-scope-closure", "Captured scope parents are captured groups.", [
      `SELECT m.baseline_id::text AS id FROM public.baseline_scope_item_revisions m JOIN public.scope_item_revisions r ON r.id=m.scope_item_revision_id
       WHERE r.parent_scope_item_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.baseline_scope_item_revisions p JOIN public.scope_item_revisions pr ON pr.id=p.scope_item_revision_id
         WHERE p.project_id=m.project_id AND p.baseline_id=m.baseline_id AND p.scope_item_id=r.parent_scope_item_id AND pr.node_type='GROUP')`]);
    await check("baseline-scope-root", "Each baseline captures exactly one group root.", [
      `SELECT b.id::text AS id FROM public.baselines b WHERE (SELECT count(*) FROM public.baseline_scope_item_revisions m JOIN public.scope_item_revisions r ON r.id=m.scope_item_revision_id
        WHERE m.project_id=b.project_id AND m.baseline_id=b.id AND r.parent_scope_item_id IS NULL AND r.node_type='GROUP')<>1`]);
    await check("baseline-estimate-ownership", "Captured work packages and estimate owners correspond exactly one to one.", [
      `WITH w AS (SELECT m.project_id,m.baseline_id,m.scope_item_id FROM public.baseline_scope_item_revisions m JOIN public.scope_item_revisions r ON r.id=m.scope_item_revision_id WHERE r.node_type='WORK_PACKAGE'),
       e AS (SELECT m.project_id,m.baseline_id,r.scope_item_id FROM public.baseline_estimate_revisions m JOIN public.estimate_revisions r ON r.id=m.estimate_revision_id)
       SELECT coalesce(w.baseline_id,e.baseline_id)::text AS id FROM w FULL JOIN e USING(project_id,baseline_id,scope_item_id) WHERE w.scope_item_id IS NULL OR e.scope_item_id IS NULL
       UNION ALL SELECT baseline_id::text AS id FROM e GROUP BY project_id,baseline_id,scope_item_id HAVING count(*)>1`]);
    await check("baseline-phase-closure", "Captured phase parents are captured in the same baseline.", [
      `SELECT m.baseline_id::text AS id FROM public.baseline_phase_revisions m JOIN public.phase_revisions r ON r.id=m.phase_revision_id
       WHERE r.parent_phase_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.baseline_phase_revisions p WHERE p.project_id=m.project_id AND p.baseline_id=m.baseline_id AND p.phase_id=r.parent_phase_id)`]);
    for (const [id, member, rev, entity, parent, pointer] of [
      ["baseline-scope-cycle","baseline_scope_item_revisions","scope_item_revisions","scope_item_id","parent_scope_item_id","scope_item_revision_id"],
      ["baseline-phase-cycle","baseline_phase_revisions","phase_revisions","phase_id","parent_phase_id","phase_revision_id"],
    ] as const) await check(id, "Captured baseline hierarchy contains no cycles.", [
      `WITH RECURSIVE captured AS MATERIALIZED (SELECT m.project_id,m.baseline_id,m.${quote(entity)} AS entity,r.${quote(parent)} AS parent
         FROM ${relation(member)} m JOIN ${relation(rev)} r ON r.project_id=m.project_id AND r.id=m.${quote(pointer)}),
       walk AS (SELECT project_id,baseline_id,entity AS origin,parent AS next,ARRAY[entity] AS path,false AS cycle FROM captured
         UNION ALL SELECT w.project_id,w.baseline_id,w.origin,c.parent,w.path||c.entity,c.entity=ANY(w.path)
         FROM walk w JOIN captured c ON c.project_id=w.project_id AND c.baseline_id=w.baseline_id AND c.entity=w.next WHERE NOT w.cycle)
       SELECT DISTINCT baseline_id::text AS id FROM walk WHERE cycle`]);
    await check("baseline-seal", "Every baseline has its mandatory membership seal.", [
      "SELECT b.id::text AS id FROM public.baselines b WHERE NOT EXISTS (SELECT 1 FROM public.baseline_membership_seals s WHERE s.baseline_id=b.id AND s.project_id=b.project_id)"]);
    // Check all FK data, even composite/enforced FKs: a restored database may have bypassed triggers.
    // NULL in a manifest NOT NULL column is a violation, never a MATCH SIMPLE skip.
    await check("foreign-key-integrity", "All catalog foreign keys have matching referenced rows (MATCH SIMPLE null semantics for nullable columns).", fks.map(fk => {
      const required = fk.columns.filter(c => notNull(fk.table, c));
      return `SELECT ${idFor(fk.table)} AS id FROM ${relation(fk.table)} r WHERE ${required.length ? `(${required.map(c => `r.${quote(c)} IS NULL`).join(" OR ")}) OR ` : ""}(${fk.columns.map(c => `r.${quote(c)} IS NOT NULL`).join(" AND ")}
        AND NOT EXISTS (SELECT 1 FROM ${relation(fk.referencedTable)} target WHERE ${fk.columns.map((c,i) => `target.${quote(fk.referencedColumns[i]!)}=r.${quote(c)}`).join(" AND ")}))`;
    }));
    const scoped = references.filter(fk => has(fk.table, "project_id") && has(fk.referencedTable, "project_id"));
    await check("project-isolation", "Project-scoped FK references never cross project boundaries.", scoped.map(fk => {
      const pairs = fk.columns.map((column,i) => [column,fk.referencedColumns[i]!] as const).filter(([a,b]) => a !== "project_id" || b !== "project_id");
      return `SELECT ${idFor(fk.table)} AS id FROM ${relation(fk.table)} r JOIN ${relation(fk.referencedTable)} target ON ${pairs.map(([a,b]) => `r.${quote(a)}=target.${quote(b)}`).join(" AND ")}
        WHERE ${notNull(fk.table, "project_id") && notNull(fk.referencedTable, "project_id") ? "r.project_id IS DISTINCT FROM target.project_id" : "r.project_id<>target.project_id"}`;
    }));
    await check("not-null-columns", "Columns that are NOT NULL in the committed manifest contain no NULLs.", [...tables].flatMap(([table, fields]) => {
      const required = [...fields].filter(c => notNull(table, c));
      return required.length ? [`SELECT ${idFor(table)} AS id FROM ${relation(table)} r WHERE ${required.map(c => `r.${quote(c)} IS NULL`).join(" OR ")}`] : [];
    }));
    // Infer unambiguous non-FK *_id links from table names and revision owner names.
    const targets = new Map<string, string>();
    for (const [table, fields] of tables) if (fields.has("id") && fields.has("project_id") && table !== "admin_project_purges") {
      targets.set(`${table.replace(/ies$/, "y").replace(/s$/, "")}_id`, table);
    }
    for (const r of revisions) targets.set(r.entity, r.stable);
    targets.set("value_id", "project_dimension_values");
    targets.set("dimension_id", "project_dimensions");
    targets.set("import_id", "legacy_imports");
    targets.set("created_import_id", "legacy_imports");
    targets.set("mapping_id", "legacy_source_mappings");
    for (const [table, fields] of tables) if (fields.has("project_id") && table !== "admin_project_purges") {
      for (const column of fields) {
        if (!column.endsWith("_id") || column === "project_id" || fks.some(fk => fk.table === table && fk.columns.includes(column))) continue;
        const target = targets.get(column.replace(/^parent_/, ""));
        if (target) references.push({ table, columns: [column], referencedTable: target, referencedColumns: ["id"], source: "convention", enforced: false });
      }
    }
    // Emitted by ProjectService/PlanningService, legacy/transfer import, refresh,
    // setup/visibility and VocabularyService (DIMENSION_VALUE is its historical alias).
    const entityTypes = new Map<string,string>(Object.entries({ PROJECT: "projects", CHANGE_SET: "change_sets",
      SCOPE_ITEM: "scope_items", ESTIMATE: "estimates", PHASE: "phases", TAG: "tags",
      PROJECT_DIMENSION: "project_dimensions", PROJECT_DIMENSION_VALUE: "project_dimension_values",
      DIMENSION_VALUE: "project_dimension_values", RESOURCE_TYPE: "resource_types", DEPARTMENT: "departments", BILLING_PACKAGE: "billing_packages", LEGACY_IMPORT: "legacy_imports" }));
    const logicalQueries = references.filter(r => r.source === "convention").map(ref =>
      `SELECT ${idFor(ref.table)} AS id FROM ${relation(ref.table)} r WHERE r.${quote(ref.columns[0]!)} IS NOT NULL AND NOT EXISTS
        (SELECT 1 FROM ${relation(ref.referencedTable)} t WHERE t.id=r.${quote(ref.columns[0]!)} AND t.project_id=r.project_id)`);
    for (const [table, column, type] of [["audit_events", "subject_id", "subject_type"], ["project_mutation_requests", "result_entity_id", "result_entity_type"]]) {
      logicalQueries.push(`SELECT ${idFor(table!)} AS id FROM ${relation(table!)} r WHERE
        (r.${quote(column!)} IS NULL)<>(r.${quote(type!)} IS NULL)
        OR (r.${quote(type!)} IS NOT NULL AND r.${quote(type!)} NOT IN (${[...entityTypes.keys()].map(literal).join(",")}))`);
      for (const [kind, target] of entityTypes) {
        references.push({ table: table!, columns: [column!], referencedTable: target, referencedColumns: ["id"], source: "polymorphic", enforced: false,
          discriminator: { column: type!, value: kind } });
        logicalQueries.push(`SELECT ${idFor(table!)} AS id FROM ${relation(table!)} r WHERE r.${quote(type!)}=${literal(kind)} AND r.${quote(column!)} IS NOT NULL AND NOT EXISTS
          (SELECT 1 FROM ${relation(target)} t WHERE t.id=r.${quote(column!)} AND ${target === "projects" ? "t.id" : "t.project_id"}=r.project_id)`);
      }
    }
    for (const r of revisions) for (const [kind,target] of entityTypes) if (target === r.stable) {
      references.push({ table: "audit_events", columns: ["subject_revision_id"], referencedTable: r.table, referencedColumns: ["id"], source: "polymorphic", enforced: false,
        discriminator: { column: "subject_type", value: kind } });
      logicalQueries.push(`SELECT a.id::text AS id FROM public.audit_events a WHERE a.subject_type=${literal(kind)} AND a.subject_revision_id IS NOT NULL AND NOT EXISTS
        (SELECT 1 FROM ${relation(r.table)} r WHERE r.id=a.subject_revision_id AND r.project_id=a.project_id AND r.${quote(r.entity)}=a.subject_id)`);
    }
    const presentSettings = projectSettings.filter(setting => tables.has(setting.table));
    for (const setting of presentSettings) {
      references.push({ table: "audit_events", columns: ["subject_revision_id"], referencedTable: setting.table,
        referencedColumns: ["id"], source: "polymorphic", enforced: false,
        discriminator: { column: "event_type", value: setting.event } });
      logicalQueries.push(`SELECT a.id::text AS id FROM public.audit_events a WHERE a.event_type=${literal(setting.event)}
        AND (a.subject_type IS DISTINCT FROM 'PROJECT' OR NOT EXISTS
          (SELECT 1 FROM ${relation(setting.table)} r WHERE r.id=a.subject_revision_id AND r.project_id=a.subject_id
            AND r.project_id=a.project_id AND r.change_set_id=a.change_set_id AND r.project_sequence=a.project_sequence))`);
    }
    // Other events for entities without their own revision table carry no revision ID.
    const unrevised = [...entityTypes].filter(([,target]) => !revisions.some(r => r.stable === target)).map(([kind]) => kind);
    logicalQueries.push(`SELECT a.id::text AS id FROM public.audit_events a WHERE a.subject_revision_id IS NOT NULL AND a.subject_type IN (${unrevised.map(literal).join(",")})
      AND a.event_type NOT IN (${presentSettings.map(setting => literal(setting.event)).join(",")})`);
    await check("logical-references", "Inferred and typed non-FK entity/revision references exist in the same project.", logicalQueries);
    await check("group-active-estimate", "Active estimates belong to active work packages, never groups.", [
      `SELECT e.id::text AS id FROM public.estimates e LEFT JOIN public.scope_items s ON s.id=e.scope_item_id AND s.project_id=e.project_id
       LEFT JOIN public.scope_item_revisions r ON r.id=s.current_revision_id WHERE e.lifecycle_state='ACTIVE' AND (s.id IS NULL OR s.lifecycle_state<>'ACTIVE' OR r.node_type IS DISTINCT FROM 'WORK_PACKAGE')`]);
    await check("work-package-estimate-uniqueness", "A work package owns at most one active estimate.", [
      "SELECT id::text AS id FROM (SELECT id,count(*) OVER (PARTITION BY project_id,scope_item_id) n FROM public.estimates WHERE lifecycle_state='ACTIVE') e WHERE n>1"]);
    await check("estimate-owner-mirror", "Estimate revisions retain their stable owner's scope identity.", [
      "SELECT e.id::text AS id FROM public.estimates e JOIN public.estimate_revisions r ON r.id=e.current_revision_id WHERE e.scope_item_id IS DISTINCT FROM r.scope_item_id"]);
    await check("work-package-leaf", "Work packages have no children, including retired children.", [
      `SELECT s.id::text AS id FROM public.scope_items s JOIN public.scope_item_revisions r ON r.id=s.current_revision_id
       WHERE r.node_type='WORK_PACKAGE' AND EXISTS (SELECT 1 FROM public.scope_items c JOIN public.scope_item_revisions cr ON cr.id=c.current_revision_id WHERE c.project_id=s.project_id AND cr.parent_scope_item_id=s.id)`]);
    await check("current-scope-parent", "Active scope children have active group parents.", [
      `SELECT s.id::text AS id FROM public.scope_items s JOIN public.scope_item_revisions r ON r.id=s.current_revision_id WHERE s.lifecycle_state='ACTIVE' AND r.parent_scope_item_id IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM public.scope_items p JOIN public.scope_item_revisions pr ON pr.id=p.current_revision_id WHERE p.id=r.parent_scope_item_id AND p.project_id=s.project_id AND p.lifecycle_state='ACTIVE' AND pr.node_type='GROUP')`]);
    await check("current-scope-root", "Projects have at most one active scope root.", [
      `SELECT s.project_id::text AS id FROM public.scope_items s JOIN public.scope_item_revisions r ON r.id=s.current_revision_id WHERE s.lifecycle_state='ACTIVE' AND r.parent_scope_item_id IS NULL GROUP BY s.project_id HAVING count(*)>1`]);
    for (const [id, stable, rev, parent] of [
      ["scope-cycle", "scope_items", "scope_item_revisions", "parent_scope_item_id"],
      ["phase-cycle", "phases", "phase_revisions", "parent_phase_id"],
    ] as const) await check(id, "Current hierarchy contains no cycles.", [
      `WITH RECURSIVE walk AS (
        SELECT s.project_id,s.id AS origin,r.${quote(parent)} AS next,ARRAY[s.id] AS path,false AS cycle FROM ${relation(stable)} s JOIN ${relation(rev)} r ON r.id=s.current_revision_id
        UNION ALL SELECT w.project_id,w.origin,r.${quote(parent)},w.path||s.id,s.id=ANY(w.path) FROM walk w
          JOIN ${relation(stable)} s ON s.id=w.next AND s.project_id=w.project_id JOIN ${relation(rev)} r ON r.id=s.current_revision_id WHERE NOT w.cycle
       ) SELECT DISTINCT origin::text AS id FROM walk WHERE cycle`]);
    await check("resource-owner", "Resource assignments belong to work package revisions.", [
      "SELECT a.id::text AS id FROM public.scope_item_revision_resource_assignments a JOIN public.scope_item_revisions r ON r.id=a.scope_item_revision_id WHERE r.node_type<>'WORK_PACKAGE'"]);
    await check("single-value-dimension", "Single-value dimensions have at most one value per scope revision.", [
      `SELECT v.scope_item_revision_id::text AS id FROM public.scope_item_revision_dimension_values v JOIN public.project_dimensions d ON d.id=v.dimension_id WHERE NOT d.is_multi_value GROUP BY v.project_id,v.scope_item_revision_id,v.dimension_id HAVING count(*)>1`]);
    // Evaluate expected CHECKs even if the catalog guard has been dropped/changed.
    const expectedChecks = manifest.constraints.filter(c => c.type === "c");
    const toCheck = (c: GuardManifest["constraints"][number], expected: boolean) =>
      ({ table: c.table!, name: c.constraintName!, expression: c.expression!, columns: (c.columns as string[] | null) ?? [], expected });
    const constraints = [...expectedChecks.map(c => toCheck(c, true)),
      ...actual.constraints.filter(c => c.type === "c" && !expectedChecks.some(e => e.key === c.key)).map(c => toCheck(c, false))];
    // A CHECK accepts NULL results. That is only legitimate when no manifest NOT NULL
    // operand is NULL (a dropped NOT NULL must not let NULL escape the predicate).
    const violates = (c: (typeof constraints)[number]) => {
      const required = c.columns.filter(column => notNull(c.table, column));
      return `SELECT ${idFor(c.table)} AS id FROM ${relation(c.table)} r WHERE NOT (${c.expression})${required.length
        ? ` OR ((${c.expression}) IS NULL AND (${required.map(column => `r.${quote(column)} IS NULL`).join(" OR ")}))` : ""}`;
    };
    // Give each committed revision-row CHECK its own identifier; other committed row
    // predicates are scanned as one check. Unexpected live predicates are aggregated
    // under a fixed id so catalog names never reach check ids (never print expressions).
    for (const c of constraints.filter(c => c.expected && allRevisions.some(r => r.table === c.table))) {
      await check(`row:${c.name}`, "Revision row satisfies its catalog CHECK predicate.", [violates(c)]);
    }
    await check("row-constraints", "Non-revision rows satisfy all committed CHECK predicates.", constraints.filter(c => c.expected && !allRevisions.some(r => r.table === c.table)).map(violates));
    const unexpectedChecks = constraints.filter(c => !c.expected);
    if (unexpectedChecks.length) await check("row-constraints-unexpected", "Rows satisfy CHECK predicates absent from the committed manifest.", unexpectedChecks.map(violates));
    else checks.push({ id: "row-constraints-unexpected", description: "Rows satisfy CHECK predicates absent from the committed manifest.", violationCount: 0, offendingIds: [] });
    await check("receipt-sequence", "Mutation receipt sequences are positive and no later than their project's sequence.", [
      "SELECT r.request_id::text AS id FROM public.project_mutation_requests r JOIN public.projects p ON p.id=r.project_id WHERE r.committed_sequence<=0 OR r.committed_sequence>p.change_sequence"]);
    // Receipts have no change_set_id column. Validate an explicit payload link
    // when present, and require audit provenance at every committed sequence.
    await check("receipt-change-set", "Mutation receipts have audit provenance to an existing Change Set at their sequence.", [
      `SELECT r.request_id::text AS id FROM public.project_mutation_requests r WHERE NOT EXISTS
       (SELECT 1 FROM public.audit_events a JOIN public.change_sets c ON c.id=a.change_set_id AND c.project_id=a.project_id WHERE a.project_id=r.project_id AND a.project_sequence=r.committed_sequence)`,
      `SELECT r.request_id::text AS id FROM public.project_mutation_requests r WHERE r.request_payload_json ? 'changeSetId' AND NOT EXISTS
       (SELECT 1 FROM public.change_sets c WHERE c.project_id=r.project_id AND c.id::text=r.request_payload_json->>'changeSetId')`]);
    await check("published-model", "Estimate model versions have been published (later retirement is valid).", [
      "SELECT e.id::text AS id FROM public.estimate_revisions e JOIN public.calculation_model_versions m ON m.id=e.model_version_id WHERE m.status='DRAFT'"]);
    await check("published-lookup", "Estimate lookup versions have been published (later retirement is valid).", [
      "SELECT e.estimate_revision_id::text AS id FROM public.estimate_revision_lookup_versions e JOIN public.lookup_set_versions l ON l.id=e.lookup_set_version_id WHERE l.status='DRAFT'"]);
    // Exactly the stored-data validation used by BaselineService.loadAndValidateCandidate,
    // also applied to current active estimates, as PlanningService validates them on writes.
    // No calculator execution or reconstruction from audit JSON.
    const target = `SELECT r.id FROM public.estimate_revisions r WHERE EXISTS
      (SELECT 1 FROM public.baseline_estimate_revisions b WHERE b.project_id=r.project_id AND b.estimate_revision_id=r.id)
      OR EXISTS (SELECT 1 FROM public.estimates e WHERE e.project_id=r.project_id AND e.current_revision_id=r.id AND e.lifecycle_state='ACTIVE')`;
    type ValidationInput = Parameters<typeof validateEstimateValues>[0];
    const calculations = (await client.query<{ id: string; current: boolean; totals: ValidationInput["totals"]; targets: unknown }>(`
      SELECT r.id,EXISTS (SELECT 1 FROM public.estimates e WHERE e.project_id=r.project_id AND e.current_revision_id=r.id AND e.lifecycle_state='ACTIVE') AS current,jsonb_build_object('expectedEffortHours',r.expected_effort_hours::text,'contingencyHours',r.contingency_hours::text,
        'commercialBufferHours',r.commercial_buffer_hours::text,'quotedEffortHours',r.quoted_effort_hours::text) AS totals,
        m.component_manifest_json->'allocationTargets' AS targets FROM public.estimate_revisions r
      LEFT JOIN public.calculation_model_versions m ON m.id=r.model_version_id WHERE r.id IN (${target})`)).rows;
    const components = (await client.query<{ revision: string; componentKey: string; metricCategory: ValidationInput["components"][number]["metricCategory"]; hours: string }>(`
      SELECT c.estimate_revision_id AS revision,c.component_key AS "componentKey",c.metric_category AS "metricCategory",c.hours::text
      FROM public.estimate_components c JOIN public.estimate_revisions r ON r.id=c.estimate_revision_id AND r.project_id=c.project_id
      WHERE r.id IN (${target})`)).rows;
    const allocations = (await client.query<{ revision: string } & ValidationInput["allocations"][number]>(`
      SELECT a.estimate_revision_id AS revision,a.allocation_target_key AS "allocationTargetKey",a.phase_id AS "phaseId",
        a.basis_type AS "basisType",a.basis_value::text AS "basisValue",a.resolved_hours::text AS "resolvedHours"
      FROM public.phase_allocations a JOIN public.estimate_revisions r ON r.id=a.estimate_revision_id AND r.project_id=a.project_id
      WHERE r.id IN (${target})`)).rows;
    const group = <T extends { revision: string }>(rows: T[]) => {
      const result = new Map<string,T[]>();
      for (const row of rows) { const values = result.get(row.revision) ?? []; values.push(row); result.set(row.revision,values); }
      return result;
    };
    const byComponents = group(components), byAllocations = group(allocations);
    const invalidCalculations: string[] = [], historicalQuoted: string[] = [];
    const validate = (c: (typeof calculations)[number], totals: ValidationInput["totals"]) => {
      if (!Array.isArray(c.targets)) throw new Error("Invalid stored manifest.");
      validateEstimateValues({ totals, components: byComponents.get(c.id) ?? [], allocationTargets: c.targets, allocations: byAllocations.get(c.id) ?? [] });
    };
    for (const c of calculations) {
      try { validate(c, c.totals); }
      catch (error) {
        // F-13 (2026-10-31): BaselineService rejects a quoted-total mismatch for current
        // active estimates, but captured historical revisions predate the identity rule and
        // are compared as stored with a warning. Their remaining validation still applies.
        if (c.current || !(error instanceof EstimateValidationError) || error.code !== "QUOTED_TOTAL_MISMATCH") { invalidCalculations.push(c.id); continue; }
        try {
          const t = c.totals;
          const quoted = (error.details.calculatedQuotedHours as string | undefined) ?? t.quotedEffortHours;
          validate(c, { ...t, quotedEffortHours: quoted });
          historicalQuoted.push(c.id);
        } catch { invalidCalculations.push(c.id); }
      }
    }
    checks.push({ id: "calculation-completeness", description: "Captured and current active estimates satisfy stored arithmetic and allocation policy validation.",
      violationCount: invalidCalculations.length, offendingIds: invalidCalculations.sort().slice(0,50) });
    checks.push({ id: "calculation-quoted-total-historical", severity: "warning",
      description: "Captured historical (non-current) estimate revisions whose stored quoted total differs from expected + contingency + buffer (F-13; informational).",
      violationCount: historicalQuoted.length, offendingIds: historicalQuoted.sort().slice(0,50) });
    return { checks, ok: checks.every(c => c.severity === "warning" || c.violationCount === 0), metadata: {
      revisionTables: allRevisions.map(r => r.table), schemaDifferences,
      manifestCounts: { triggers: manifest.triggers.length, constraints: manifest.constraints.length, functions: manifest.functions.length, columns: manifest.columns.length },
      projectReferences: references.filter(r => has(r.table, "project_id") && has(r.referencedTable, "project_id")),
      rowConstraintCount: constraints.length, sampleLimit: 50,
    } };
  } catch (error) { failure = error; throw error; }
  finally {
    try { await client.query("ROLLBACK"); } catch (error) { if (!failure) throw error; }
  }
}
