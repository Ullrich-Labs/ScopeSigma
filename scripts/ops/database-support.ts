import { MIGRATION_POOL_MAX } from "../../src/db/pool-limits";
import { purgeFunctionSignatures, purgeSignatures } from "./application-role";
import { isBrowserDatabaseClone } from "../../src/config/verification-database-names";
import migrationJournal from "../../drizzle/meta/_journal.json" with { type: "json" };
import { resolve } from "node:path";

import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Client, Pool } from "pg";
import { getDatabaseName, recoveryClientConfig } from "./recovery-connection";

const smokeTableName = "public.scaffold_migration_smoke";
const expectedTables = [
  "drizzle.__drizzle_migrations",
  "public.audit_events",
  "public.baseline_estimate_revisions",
  "public.baseline_membership_seals",
  "public.baseline_phase_revisions",
  "public.baseline_scope_item_revisions",
  "public.baselines",
  "public.calculation_model_families",
  "public.calculation_model_versions",
  "public.change_sets",
  "public.estimate_components",
  "public.estimate_revision_lookup_versions",
  "public.estimate_revisions",
  "public.estimates",
  "public.legacy_import_rows",
  "public.legacy_imports",
  "public.legacy_source_mappings",
  "public.lookup_entries",
  "public.lookup_set_versions",
  "public.lookup_sets",
  "public.phase_allocations",
  "public.phase_revisions",
  "public.phases",
  "public.project_dimension_values",
  "public.project_dimensions",
  "public.project_mutation_requests",
  "public.projects",
  "public.resource_types",
  smokeTableName,
  "public.scope_item_revision_dimension_values",
  "public.scope_item_revision_resource_assignments",
  "public.scope_item_revision_tags",
  "public.scope_item_revisions",
  "public.scope_items",
  "public.tags",
  "public.users",
] as const;

export async function recreateVerificationDatabase(options: {
  adminConnectionString: string;
  targetConnectionString: string;
  templateConnectionString?: string;
}): Promise<string> {
  const targetDatabase = getDatabaseName(options.targetConnectionString);
  const adminDatabase = getDatabaseName(options.adminConnectionString);

  if (!/^scopesigma_[a-z0-9_]+$/.test(targetDatabase)) {
    throw new Error(
      "Verification database must be lowercase and begin with scopesigma_.",
    );
  }
  if (targetDatabase === "scopesigma" || targetDatabase === adminDatabase) {
    throw new Error("The verification target must not be the main or admin database.");
  }

  const templateDatabase = options.templateConnectionString ? getDatabaseName(options.templateConnectionString) : undefined;
  if (templateDatabase) {
    const source = new URL(options.templateConnectionString!);
    const target = new URL(options.targetConnectionString);
    const admin = new URL(options.adminConnectionString);
    if (!isBrowserDatabaseClone(templateDatabase, targetDatabase) ||
        templateDatabase === adminDatabase ||
        source.host !== target.host || source.host !== admin.host || source.search || target.search || admin.search) {
      throw new Error("Cloning requires a dedicated verification e2e template and a derived target on the same server.");
    }
  }

  const adminClient = new Client({
    connectionString: options.adminConnectionString,
    application_name: "scopesigma-verification-database",
  });
  await adminClient.connect();
  try {
    await adminClient.query(
      "select pg_terminate_backend(pid) from pg_stat_activity where datname = $1 and pid <> pg_backend_pid()",
      [targetDatabase],
    );
    await adminClient.query(`drop database if exists "${targetDatabase}"`);
    await adminClient.query(`create database "${targetDatabase}"${templateDatabase ? ` template "${templateDatabase}"` : ""}`);
  } finally {
    await adminClient.end();
  }

  return targetDatabase;
}

export async function migrateDatabase(connectionString: string): Promise<void> {
  const pool = new Pool({
    connectionString,
    application_name: "scopesigma-migrations",
    max: MIGRATION_POOL_MAX,
  });

  try {
    const database = drizzle({ client: pool });
    await migrate(database, { migrationsFolder: resolve(process.cwd(), "drizzle") });
  } finally {
    await pool.end();
  }
}

export async function verifyCurrentSchema(connection: string | { recoveryUrl: string }): Promise<void> {
  const applicationName = "scopesigma-migration-verification";
  const pool = new Pool(typeof connection === "string"
    ? { connectionString: connection, application_name: applicationName, max: MIGRATION_POOL_MAX }
    : { ...recoveryClientConfig(connection.recoveryUrl, applicationName), max: MIGRATION_POOL_MAX });

  try {
    const result = await pool.query<{ table_name: string | null }>(
      "select to_regclass($1)::text as table_name",
      [smokeTableName],
    );

    if (result.rows[0]?.table_name !== "scaffold_migration_smoke") {
      throw new Error(`Expected ${smokeTableName} after migration.`);
    }

    const tables = await pool.query<{ qualified_name: string }>(
      `select table_schema || '.' || table_name as qualified_name
       from information_schema.tables
       where table_schema not in ('information_schema', 'pg_catalog')
       order by table_schema, table_name`,
    );
    const migration13 = migrationJournal.entries.find(entry => entry.idx === 13)!;
    const applied = await pool.query("select 1 from drizzle.__drizzle_migrations where created_at >= $1", [migration13.when]);
    const hasAdmin = !!applied.rowCount;
    const hasPassword = !!(await pool.query("select 1 from drizzle.__drizzle_migrations where created_at >= $1", [migrationJournal.entries.find(entry => entry.idx === 14)!.when])).rowCount;
    const hasVocabulary = !!(await pool.query("select 1 from drizzle.__drizzle_migrations where created_at >= $1", [migrationJournal.entries.find(entry => entry.idx === 16)!.when])).rowCount;
    const hasDiagnostics = !!(await pool.query("select 1 from drizzle.__drizzle_migrations where created_at >= $1", [migrationJournal.entries.find(entry => entry.tag.endsWith("_diagnostic_events"))!.when])).rowCount;
    const hasConfigured = !!(await pool.query("select 1 from drizzle.__drizzle_migrations where created_at >= $1", [migrationJournal.entries.find(entry => entry.idx === 19)!.when])).rowCount;
    const hasSessions = !!(await pool.query("select 1 from drizzle.__drizzle_migrations where created_at >= $1", [migrationJournal.entries.find(entry => entry.tag.endsWith("_entra_sessions"))!.when])).rowCount;
    const hasAccessGrants = !!(await pool.query("select 1 from drizzle.__drizzle_migrations where created_at >= $1", [migrationJournal.entries.find(entry => entry.tag.endsWith("_project_access"))!.when])).rowCount;
    const hasCopyProvenance = !!(await pool.query("select 1 from drizzle.__drizzle_migrations where created_at >= $1",
      [migrationJournal.entries.find(entry => entry.tag.endsWith("_scope_item_copy_provenance"))!.when])).rowCount;
    const hasTemplates = !!(await pool.query("select 1 from drizzle.__drizzle_migrations where created_at >= $1",
      [migrationJournal.entries.find(entry => entry.tag.endsWith("_project_template_revisions"))!.when])).rowCount;
    const hasDepartments = !!(await pool.query("select 1 from drizzle.__drizzle_migrations where created_at >= $1",
      [migrationJournal.entries.find(entry => entry.tag.endsWith("_department_expertise"))!.when])).rowCount;
    const hasStaffingSetting = !!(await pool.query("select 1 from drizzle.__drizzle_migrations where created_at >= $1",
      [migrationJournal.entries.find(entry => entry.tag.endsWith("_project_staffing_setting_revisions"))!.when])).rowCount;
    const hasWeeklyHours = !!(await pool.query("select 1 from drizzle.__drizzle_migrations where created_at >= $1",
      [migrationJournal.entries.find(entry => entry.tag.endsWith("_weekly_hours_snapshots"))!.when])).rowCount;
    const hasBillingPackages = !!(await pool.query("select 1 from drizzle.__drizzle_migrations where created_at >= $1",
      [migrationJournal.entries.find(entry => entry.tag.endsWith("_billing_packages"))!.when])).rowCount;
    const hasCompanyLogo = !!(await pool.query("select 1 from drizzle.__drizzle_migrations where created_at >= $1",
      [migrationJournal.entries.find(entry => entry.tag.endsWith("_company_logo_revisions"))!.when])).rowCount;
    const hasPhaseLifecycle = !!(await pool.query("select 1 from drizzle.__drizzle_migrations where created_at >= $1",
      [migrationJournal.entries.find(entry => entry.tag.endsWith("_phase_retirement_and_milestones"))!.when])).rowCount;
    const vocabularyTables = ["project_dimension_value_revisions", "resource_type_revisions", "tag_revisions"];
    const signatures = await purgeFunctionSignatures(pool);
    if (JSON.stringify(signatures) !== JSON.stringify(hasAdmin ? [purgeSignatures[hasPassword ? 1 : 0]] : [])) throw new Error("Purge function does not match the migration level.");
    if (hasAdmin) {
      const hidden = await pool.query("select 1 from information_schema.columns where table_schema='public' and table_name='projects' and column_name='hidden' and data_type='boolean' and is_nullable='NO' and column_default='false'");
      if (hidden.rowCount !== 1) throw new Error("Migration 0013 requires projects.hidden boolean NOT NULL DEFAULT false.");
    }
    const expectedAtLevel = [...expectedTables, ...(hasCompanyLogo ? ["public.company_logo_revisions"] : []), ...(hasSessions ? ["public.user_sessions"] : []), ...(hasAccessGrants ? ["public.project_access_grants", "public.system_admin_grants"] : []), ...(hasCopyProvenance ? ["public.scope_item_copy_provenance"] : []), ...(hasTemplates ? ["public.project_template_revisions"] : []), ...(hasDepartments ? ["public.department_revisions", "public.departments"] : []), ...(hasStaffingSetting ? ["public.project_staffing_setting_revisions"] : []), ...(hasWeeklyHours ? ["public.project_weekly_hours_setting_revisions", "public.weekly_hours_snapshots"] : []), ...(hasBillingPackages ? ["public.billing_package_revisions", "public.billing_packages"] : []), ...(hasDiagnostics ? ["public.diagnostic_events"] : []), ...(hasConfigured ? ["public.calculator_definition_events"] : []), ...(hasVocabulary ? vocabularyTables.map(table => `public.${table}`) : []), ...(hasAdmin ? ["public.admin_project_purges", ...(hasPassword ? [] : ["public.admin_settings"])] : [])].sort();
    const actualTables = tables.rows.map((row) => row.qualified_name);
    if (
      actualTables.length !== expectedAtLevel.length ||
      actualTables.some((tableName, index) => tableName !== expectedAtLevel[index])
    ) {
      throw new Error(
        `Database table mismatch: ${actualTables.join(", ") || "none"}.`,
      );
    }

    const currentRevisionConstraints = await pool.query<{
      constraint_name: string;
      is_deferrable: boolean;
      is_initially_deferred: boolean;
    }>(
      `select conname as constraint_name, condeferrable as is_deferrable,
        condeferred as is_initially_deferred
       from pg_constraint
       where conname in (
         'scope_items_current_revision_fk',
         'estimates_current_revision_fk',
         'phases_current_revision_fk',
         'tags_current_revision_fk', 'project_dimension_values_current_revision_fk', 'resource_types_current_revision_fk'
       )
       order by conname`,
    );
    if (
      currentRevisionConstraints.rows.length !== (hasVocabulary ? 6 : 3) ||
      currentRevisionConstraints.rows.some(
        (constraint) =>
          constraint.is_deferrable !== true || constraint.is_initially_deferred !== true,
      )
    ) {
      throw new Error("All stable current-revision foreign keys must be initially deferred.");
    }

    const requiredIntegrityIndexes = [
      "baselines_project_sequence_unique",
      "estimate_components_revision_key_unique",
      "estimate_revisions_sequence_unique",
      "estimates_one_active_per_scope_item",
      "phase_allocations_revision_target_phase_unique",
      "phase_revisions_sequence_unique",
      "scope_item_revisions_parent_index",
      "scope_resource_assignments_revision_resource_phase_unique",
    ];
    if (hasTemplates) requiredIntegrityIndexes.push("project_template_revisions_sequence_unique");
    if (hasStaffingSetting) requiredIntegrityIndexes.push("project_staffing_setting_revisions_sequence_unique");
    if (hasWeeklyHours) requiredIntegrityIndexes.push("project_weekly_hours_setting_revisions_sequence_unique", "weekly_hours_snapshots_sequence_unique", "weekly_hours_snapshots_week_index");
    if (hasBillingPackages) requiredIntegrityIndexes.push("billing_package_revisions_sequence_unique", "billing_packages_project_code_unique", "scope_item_revisions_billing_package_index");
    if (hasCopyProvenance) requiredIntegrityIndexes.push("scope_item_copy_provenance_pk");
    if (hasVocabulary) requiredIntegrityIndexes.push(...vocabularyTables.flatMap(table => [`${table}_sequence_unique`, `${table}_sequence_index`]));
    requiredIntegrityIndexes.sort();
    const integrityIndexes = await pool.query<{ index_name: string }>(
      `select indexname as index_name
       from pg_indexes
       where schemaname = 'public' and indexname = any($1::text[])
       order by indexname`,
      [requiredIntegrityIndexes],
    );
    if (
      integrityIndexes.rows.length !== requiredIntegrityIndexes.length ||
      integrityIndexes.rows.some(
        (index, position) => index.index_name !== requiredIntegrityIndexes[position],
      )
    ) {
      throw new Error(
        `M2B integrity-index mismatch: ${integrityIndexes.rows.map((row) => row.index_name).join(", ") || "none"}.`,
      );
    }

    const boundedIndexes: Record<string, string[]> = {
      scope_items_exact_identity_index: ["project_id", "id"],
      scope_item_revisions_exact_identity_index: ["project_id", "id"],
      estimates_exact_identity_index: ["project_id", "id"],
      estimate_revisions_exact_identity_index: ["project_id", "id"],
    };
    const indexKeys = await pool.query<{ name: string; columns: string[]; valid: boolean }>(`
      select c.relname as name,i.indisvalid as valid,array_agg(a.attname::text order by k.ordinality) as columns
      from pg_index i join pg_class c on c.oid=i.indexrelid
      join pg_namespace n on n.oid=c.relnamespace
      cross join lateral unnest(i.indkey) with ordinality k(attnum,ordinality)
      join pg_attribute a on a.attrelid=i.indrelid and a.attnum=k.attnum
      where n.nspname='public' and c.relname=any($1::text[]) group by c.relname,i.indisvalid`,
    [Object.keys(boundedIndexes)]);
    if (indexKeys.rows.length !== Object.keys(boundedIndexes).length || indexKeys.rows.some(row =>
      !row.valid || JSON.stringify(row.columns) !== JSON.stringify(boundedIndexes[row.name]))) {
      throw new Error("BP2 exact-identity index keys are missing or invalid.");
    }

    const numericColumns = await pool.query<{
      table_name: string;
      column_name: string;
      numeric_precision: number;
      numeric_scale: number;
    }>(
      `select table_name, column_name, numeric_precision, numeric_scale
       from information_schema.columns
       where table_schema = 'public' and (
         (table_name = 'estimate_revisions' and column_name = 'expected_effort_hours')
         or (table_name = 'phase_allocations' and column_name = 'resolved_hours')
         or (table_name = 'scope_item_revision_resource_assignments' and column_name = 'assignment_units')
       )
       order by table_name, column_name`,
    );
    const expectedNumericColumns = [
      ["estimate_revisions", "expected_effort_hours", 18, 6],
      ["phase_allocations", "resolved_hours", 18, 6],
      ["scope_item_revision_resource_assignments", "assignment_units", 9, 4],
    ] as const;
    if (
      numericColumns.rows.length !== expectedNumericColumns.length ||
      numericColumns.rows.some((column, position) => {
        const expected = expectedNumericColumns[position]!;
        return (
          column.table_name !== expected[0] ||
          column.column_name !== expected[1] ||
          column.numeric_precision !== expected[2] ||
          column.numeric_scale !== expected[3]
        );
      })
    ) {
      throw new Error("M2B approved numeric precision/scale mismatch.");
    }

    const requiredTriggers = [
      ...(hasTemplates ? [
        "project_template_revisions_immutable", "project_template_revision_pending_sequence_valid",
        "project_template_revision_committed_sequence_valid",
      ] : []),
      ...(hasStaffingSetting ? [
        "project_staffing_setting_revisions_immutable", "project_staffing_setting_revision_pending_sequence_valid",
        "project_staffing_setting_revision_committed_sequence_valid",
      ] : []),
      ...(hasWeeklyHours ? ["project_weekly_hours_setting_revision", "weekly_hours_snapshot"].flatMap(prefix => [
        `${prefix}s_immutable`, `${prefix}_pending_sequence_valid`, `${prefix}_committed_sequence_valid`,
      ]) : []),
      ...(hasBillingPackages ? ["billing_packages_guard", "billing_package_revisions_immutable",
        "billing_package_revision_pending_sequence_valid", "billing_package_revision_committed_sequence_valid"] : []),
      ...(hasCopyProvenance ? ["scope_item_copy_provenance_immutable"] : []),
      ...(hasConfigured ? ["calculator_definition_events_immutable"] : []),
      ...(hasVocabulary ? ["tags", "project_dimension_values", "resource_types"].flatMap(table => [`${table}_original`, `${table}_guard`]) : []),
      ...(hasVocabulary ? vocabularyTables.flatMap(table => [`${table}_pending`, `${table}_committed`, `${table}_immutable`]) : []),
      ...(hasAdmin ? ["admin_project_purges_immutable"] : []),
      ...(hasCompanyLogo ? ["company_logo_revisions_immutable"] : []),
      "scope_items_latest_pointer_valid",
      "scope_item_revisions_latest_pointer_valid",
      "estimates_latest_pointer_valid",
      "estimate_revisions_latest_pointer_valid",
      "phases_latest_pointer_valid",
      "phase_revisions_latest_pointer_valid",
      "baseline_membership_complete_and_sealed",
      "baseline_membership_seals_immutable",
      "baseline_scope_membership_sealed",
      "baseline_estimate_membership_sealed",
      "baseline_phase_membership_sealed",
      "scope_tags_pending_owner",
      "scope_dimensions_pending_owner",
      "scope_resources_pending_owner",
      "estimate_components_pending_owner",
      "estimate_lookups_pending_owner",
      "estimate_allocations_pending_owner",
      "legacy_rows_pending_owner",
      "legacy_mappings_pending_owner",
      "audit_event_committed_sequence_valid",
      "audit_event_pending_sequence_valid",
      "audit_events_immutable",
      "baseline_estimate_member_valid",
      "baseline_estimate_membership_immutable",
      "baseline_phase_member_valid",
      "baseline_phase_membership_immutable",
      "baseline_scope_member_valid",
      "baseline_scope_membership_immutable",
      "baseline_snapshot_current",
      "baselines_immutable",
      "calculation_model_families_immutable",
      "calculation_model_versions_protect",
      "change_set_committed_sequence_valid",
      "change_set_pending_sequence_valid",
      "change_sets_protect",
      "estimate_components_immutable",
      "estimate_current_state_valid",
      "estimate_lookup_published",
      "estimate_model_published",
      "estimate_revision_committed_sequence_valid",
      "estimate_revision_lookup_versions_immutable",
      "estimate_revision_pending_sequence_valid",
      "estimate_revisions_immutable",
      "estimates_protect",
      "legacy_import_committed_sequence_valid",
      "legacy_import_pending_sequence_valid",
      "legacy_import_rows_immutable",
      "legacy_imports_immutable",
      "legacy_source_mappings_immutable",
      "lookup_entries_protect",
      "lookup_set_versions_protect",
      "lookup_sets_immutable",
      "mutation_receipt_pending_sequence_valid",
      "mutation_receipt_sequence_valid",
      "phase_allocations_immutable",
      "phase_current_state_valid",
      "phase_revision_committed_sequence_valid",
      "phase_revision_pending_sequence_valid",
      ...(hasPhaseLifecycle ? ["phase_revision_retirement_terminal"] : []),
      "phase_revisions_immutable",
      "phases_protect",
      ...(!hasVocabulary ? ["project_dimension_values_immutable"] : []),
      "project_dimensions_immutable",
      "project_mutation_requests_immutable",
      "projects_protect",
      "resource_assignment_owner_valid",
      ...(!hasVocabulary ? ["resource_types_immutable"] : []),
      "scope_current_state_valid",
      "scope_estimate_ownership_valid",
      "scope_item_revision_dimension_values_immutable",
      "scope_item_revision_tags_immutable",
      "scope_item_revisions_immutable",
      "scope_items_protect",
      "scope_resource_assignments_immutable",
      "scope_revision_pending_sequence_valid",
      "scope_revision_sequence_valid",
      "single_value_dimension_valid",
      ...(!hasVocabulary ? ["tags_immutable"] : []),
      ...(hasSessions ? ["user_sessions_end_immutable"] : []),
      ...(hasAccessGrants ? ["project_access_grants_end_stamp", "project_access_grants_delete_guard", "system_admin_grants_end_stamp", "system_admin_grants_delete_guard"] : []),
      ...(hasDepartments ? ["department_revisions_committed", "department_revisions_immutable", "department_revisions_pending", "departments_guard", "departments_original"] : []),
      "users_immutable",
    ].sort();
    const triggerResult = await pool.query<{ trigger_name: string }>(
      `select trigger.tgname as trigger_name
       from pg_trigger trigger
       join pg_class table_class on table_class.oid = trigger.tgrelid
       join pg_namespace table_schema on table_schema.oid = table_class.relnamespace
       where table_schema.nspname = 'public' and not trigger.tgisinternal
       order by trigger.tgname`,
    );
    const actualTriggers = triggerResult.rows.map((row) => row.trigger_name);
    if (
      actualTriggers.length !== requiredTriggers.length ||
      actualTriggers.some((triggerName, index) => triggerName !== requiredTriggers[index])
    ) {
      throw new Error(`Database trigger mismatch: ${actualTriggers.join(", ") || "none"}.`);
    }
    const latestPointerGuards = await pool.query<{ deferred: boolean }>(
      `select tgdeferrable and tginitdeferred and tgenabled = 'O' as deferred
       from pg_trigger where tgfoid = 'public.validate_latest_current_revision()'::regprocedure`,
    );
    if (latestPointerGuards.rows.length !== 6 || latestPointerGuards.rows.some(row => !row.deferred)) {
      throw new Error("All six latest-current-revision guards must be enabled and initially deferred.");
    }
  } finally {
    await pool.end();
  }
}
