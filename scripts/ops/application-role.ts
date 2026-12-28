import { Client } from "pg";
import { z } from "zod";
import { databaseConnection, databaseConnectionsMatch, localPurgePassword } from "../../src/config/database-connections";
import { recoveryClientConfig } from "./recovery-connection";

// Audited against the INSERT and UPDATE paths in application/*-service.ts.
// No DELETE, TRUNCATE, DDL, seal writes, revision UPDATE, or inherited roles.
const insertTables = [
  "diagnostic_events", "users", "user_sessions", "project_access_grants", "system_admin_grants", "company_logo_revisions", "projects", "change_sets", "project_mutation_requests", "audit_events",
  "tag_revisions", "project_dimension_value_revisions", "resource_type_revisions", "departments", "department_revisions",
  "scope_items", "scope_item_revisions", "project_template_revisions", "project_staffing_setting_revisions", "project_weekly_hours_setting_revisions", "weekly_hours_snapshots", "billing_packages", "billing_package_revisions", "scope_item_copy_provenance", "tags", "project_dimensions", "project_dimension_values",
  "scope_item_revision_tags", "scope_item_revision_dimension_values", "resource_types", "scope_item_revision_resource_assignments",
  "phases", "phase_revisions", "estimates", "estimate_revisions", "estimate_components", "phase_allocations", "estimate_revision_lookup_versions",
  "calculator_definition_events", "calculation_model_families", "calculation_model_versions", "lookup_sets", "lookup_set_versions", "lookup_entries",
  "baselines", "baseline_scope_item_revisions", "baseline_estimate_revisions", "baseline_phase_revisions",
  "legacy_imports", "legacy_source_mappings", "legacy_import_rows",
] as const;
export const entraProfileUpdateColumns = ["email", "email_source", "last_signed_in_at", "upn"] as const;
export const entraSessionUpdateColumns = ["end_reason", "ended_at", "last_seen_at"] as const;
const updates = {
  users: entraProfileUpdateColumns,
  project_access_grants: ["ended_at", "ended_by", "end_reason"],
  system_admin_grants: ["ended_at", "ended_by", "end_reason"],
  user_sessions: entraSessionUpdateColumns,
  tags: ["name", "normalized_name", "lifecycle_state", "current_revision_id"],
  project_dimension_values: ["label", "lifecycle_state", "current_revision_id"],
  resource_types: ["name", "lifecycle_state", "current_revision_id"],
  departments: ["name", "lifecycle_state", "current_revision_id"],
  billing_packages: ["code", "name", "modul", "lifecycle_state", "current_revision_id"],
  projects: ["change_sequence", "updated_at"], scope_items: ["current_revision_id", "lifecycle_state"],
  estimates: ["current_revision_id", "lifecycle_state"], phases: ["current_revision_id"],
  calculation_model_versions: ["status", "published_by", "published_at", "configured_definition_json", "draft_revision", "input_schema_json", "component_manifest_json", "rounding_manifest_json", "implementation_reference"], lookup_set_versions: ["status", "published_by", "published_at"],
} as const;

export async function provisionApplicationRole(adminUrl: string, applicationUrl: string, options: { preserveExistingRole?: boolean } = {}): Promise<void> {
  const application = new URL(applicationUrl);
  const admin = new URL(adminUrl);
  const roleName = z.string().regex(/^[a-z][a-z0-9_]{0,62}$/).parse(decodeURIComponent(application.username));
  const password = decodeURIComponent(application.password);
  if (!password || !databaseConnectionsMatch(applicationUrl, adminUrl) || roleName === decodeURIComponent(admin.username)) throw new Error("Application and migration URLs must target the same database with distinct roles and a nonempty application password.");
  const applicationName = "scopesigma-role-provisioning";
  const client = new Client(options.preserveExistingRole
    ? recoveryClientConfig(adminUrl, applicationName)
    : { connectionString: adminUrl, application_name: applicationName });
  await client.connect();
  try {
    await client.query("begin");
    await client.query("select pg_advisory_xact_lock(hashtext('scopesigma-application-role'))");
    const ownership = await client.query("select 1 from pg_class c join pg_roles r on r.oid = c.relowner where r.rolname = $1 union all select 1 from pg_database d join pg_roles r on r.oid = d.datdba where r.rolname = $1 and d.datname = current_database()", [roleName]);
    if (ownership.rowCount) throw new Error("Application role must not own database objects.");
    const memberships = await client.query("select 1 from pg_auth_members m join pg_roles r on r.oid = m.member where r.rolname = $1", [roleName]);
    if (memberships.rowCount) throw new Error("Application role must have no role memberships.");
    const existing = await client.query<{ unsafe: boolean }>("select rolsuper or rolcreatedb or rolcreaterole or rolinherit or rolreplication or rolbypassrls as unsafe from pg_roles where rolname = $1", [roleName]);
    if (existing.rowCount && options.preserveExistingRole) {
      if (existing.rows[0]!.unsafe) throw new Error("Existing recovery application role has unsafe attributes; choose a new restricted role instead.");
      // Roles are cluster-global. A recovery may grant access only in its new database,
      // and must never change another application's login/password or role attributes.
      const loginUrl = new URL(applicationUrl); loginUrl.pathname = "/postgres";
      const login = new Client(recoveryClientConfig(loginUrl.toString(), applicationName, 5_000));
      try { await login.connect(); await login.query("select current_user"); }
      catch { throw new Error("Existing recovery application credentials do not authenticate; its password was not changed."); }
      finally { await login.end(); }
    }
    if (!existing.rowCount) await client.query(`create role "${roleName}"`);
    if (!existing.rowCount || !options.preserveExistingRole) {
      const literal = await client.query<{ password_literal: string }>("select quote_literal($1::text) as password_literal", [password]);
      await client.query(`alter role "${roleName}" login nosuperuser nocreatedb nocreaterole noinherit noreplication nobypassrls password ${literal.rows[0]!.password_literal}`);
    }
    await client.query(`revoke all on schema public from "${roleName}"`);
    await client.query("revoke create on schema public from public");
    await client.query(`grant usage on schema public to "${roleName}"`);
    const database = await client.query<{ name: string }>("select quote_ident(current_database()) as name");
    await client.query(`revoke connect, temporary on database ${database.rows[0]!.name} from public`);
    await client.query(`grant connect on database ${database.rows[0]!.name} to "${roleName}"`);
    await client.query(`revoke all on all tables in schema public from "${roleName}"`);
    // Recovery also provisions historical dumps before forward migrations.
    const catalog = await client.query<{ table_name: string; column_name: string }>("select table_name,column_name from information_schema.columns where table_schema='public'");
    const columnsByTable = new Map<string, Set<string>>();
    for (const row of catalog.rows) { const columns = columnsByTable.get(row.table_name) ?? new Set<string>(); columns.add(row.column_name); columnsByTable.set(row.table_name, columns); }
    const presentInsertTables = insertTables.filter(table => columnsByTable.has(table));
    await client.query(`grant select on ${[...presentInsertTables, "baseline_membership_seals", "scaffold_migration_smoke"].map(name => `public.${name}`).join(", ")} to "${roleName}"`);
    // Fresh browser backups include migration bookkeeping. SELECT on the sequence
    // permits reading its captured value, but never nextval/setval or migration writes.
    await client.query(`revoke all on schema drizzle from "${roleName}"`);
    await client.query(`grant usage on schema drizzle to "${roleName}"`);
    await client.query(`revoke all on table drizzle.__drizzle_migrations from "${roleName}"`);
    await client.query(`grant select on table drizzle.__drizzle_migrations to "${roleName}"`);
    await client.query(`revoke all on sequence drizzle.__drizzle_migrations_id_seq from "${roleName}"`);
    await client.query(`grant select on sequence drizzle.__drizzle_migrations_id_seq to "${roleName}"`);
    await client.query(`grant insert on ${presentInsertTables.map(name => `public.${name}`).join(", ")} to "${roleName}"`);
    const updateGrants: string[] = [];
    for (const [table, columns] of Object.entries(updates)) {
      // Vocabulary UPDATE starts with migration 0016. Historical dumps retain
      // the original add-only grants even though their name columns already exist.
      if (["tags", "project_dimension_values", "resource_types"].includes(table) && !columnsByTable.get(table)?.has("current_revision_id")) continue;
      const present = columns.filter(column => columnsByTable.get(table)?.has(column));
      if (present.length) updateGrants.push(`grant update (${present.join(", ")}) on public.${table} to "${roleName}"`);
    }
    if (updateGrants.length) await client.query(updateGrants.join(";\n"));
    for (const table of ["admin_settings", "admin_project_purges"]) {
      if ((await client.query("select to_regclass($1) as object", [`public.${table}`])).rows[0]?.object) {
        await client.query(`grant select on public.${table} to "${roleName}"`);
      }
    }
    const hidden = await client.query("select 1 from information_schema.columns where table_schema='public' and table_name='projects' and column_name='hidden'");
    if (hidden.rowCount) await client.query(`grant update (hidden) on public.projects to "${roleName}"`);
    await client.query("revoke execute on all functions in schema public from public");
    await client.query(`grant execute on all functions in schema public to "${roleName}"`);
    for (const signature of [...await purgeFunctionSignatures(client), "public.project_purge_authorized(uuid)"]) {
      if ((await client.query("select to_regprocedure($1) as object", [signature])).rows[0]?.object) {
        await client.query(`revoke all on function ${signature} from public, "${roleName}"`);
      }
    }
    await client.query("commit");
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally { await client.end(); }
}

export const purgeSignatures = [
  "public.admin_purge_project(uuid,uuid,text,text,bigint,jsonb,text,bigint,text,uuid,text)",
  "public.admin_purge_project(uuid,uuid,text,bigint,jsonb,text,bigint,text,uuid,text)",
] as const;
export async function purgeFunctionSignatures(client: { query: Client["query"] }): Promise<string[]> {
  const functions = await client.query<{ signature: string }>(`select p.oid::regprocedure::text as signature from pg_proc p
    join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname='admin_purge_project'`);
  const present = functions.rows.map(row => `public.${row.signature.replace(/^public\./, "")}`);
  if (present.length > 1 || present.some(signature => !purgeSignatures.includes(signature as typeof purgeSignatures[number]))) throw new Error("Unexpected admin_purge_project overloads.");
  return present;
}
export function purgeRoleConnection(adminUrl: string, environment: Record<string, string | undefined> = process.env): string {
  const url = new URL(adminUrl);
  if (!environment.PURGE_DB_USER || !environment.PURGE_DB_PASSWORD) throw new Error("PURGE_DB_USER and PURGE_DB_PASSWORD are required for purge-role provisioning.");
  url.username = environment.PURGE_DB_USER; url.password = environment.PURGE_DB_PASSWORD;
  return url.toString();
}
export function validatePurgeRoleConnection(adminUrl: string, purgeUrl: string, environment: Record<string, string | undefined> = process.env) {
  const admin = databaseConnection(adminUrl), purge = databaseConnection(purgeUrl);
  if (!admin || !purge || !purge.password || !/^[a-z][a-z0-9_]{0,62}$/.test(purge.role)
    || !databaseConnectionsMatch(purgeUrl, adminUrl) || purge.role === admin.role) {
    throw new Error("Purge provisioning requires distinct valid roles, matching databases and a nonempty purge password.");
  }
  if ([adminUrl, purgeUrl].some(value => {
    const query = new URL(value).searchParams;
    return query.has("user") || query.has("password");
  })) throw new Error("Purge provisioning connections must not contain user or password query parameters.");
  if (purge.password === localPurgePassword && environment.SCOPESIGMA_ALLOW_LOCAL_DEFAULT_PASSWORDS !== "true") {
    throw new Error("The published purge password is allowed only with SCOPESIGMA_ALLOW_LOCAL_DEFAULT_PASSWORDS=true in local development or tests.");
  }
  return { role: purge.role, password: purge.password };
}
export async function provisionPurgeRole(adminUrl: string, purgeUrl: string, options: { preserveExistingRole?: boolean } = {}): Promise<void> {
  const { role, password } = validatePurgeRoleConnection(adminUrl, purgeUrl);
  const client = new Client(options.preserveExistingRole ? recoveryClientConfig(adminUrl) : { connectionString: adminUrl });
  await client.connect();
  try {
    await client.query("begin");
    await client.query("select pg_advisory_xact_lock(hashtext('scopesigma-purge-role'))");
    const unsafe = await client.query(`select 1 from pg_auth_members where member=(select oid from pg_roles where rolname=$1) or roleid=(select oid from pg_roles where rolname=$1)
      union all select 1 from pg_class where relowner=(select oid from pg_roles where rolname=$1)
      union all select 1 from pg_proc where proowner=(select oid from pg_roles where rolname=$1)
      union all select 1 from pg_namespace where nspowner=(select oid from pg_roles where rolname=$1)
      union all select 1 from pg_database where datdba=(select oid from pg_roles where rolname=$1)`, [role]);
    if (unsafe.rowCount) throw new Error("Purge role must not own objects or have memberships in either direction.");
    const existing = await client.query("select rolsuper or rolcreatedb or rolcreaterole or rolinherit or rolreplication or rolbypassrls or not rolcanlogin as unsafe from pg_roles where rolname=$1", [role]);
    if (existing.rowCount && options.preserveExistingRole) {
      if (existing.rows[0].unsafe) throw new Error("Existing recovery purge role has unsafe attributes.");
      // Test credentials against the admin database: target CONNECT is not granted yet.
      const loginUrl = new URL(purgeUrl); loginUrl.pathname = "/postgres";
      const login = new Client(recoveryClientConfig(loginUrl.toString(), "scopesigma-recovery", 5_000));
      try { await login.connect(); await login.query("select current_user"); }
      catch { throw new Error("Existing recovery purge credentials do not authenticate; its password was not changed."); }
      finally { await login.end(); }
    }
    if (!existing.rowCount) await client.query(`create role "${role}"`);
    if (!existing.rowCount || !options.preserveExistingRole) {
      const literal = (await client.query("select quote_literal($1::text) as value", [password])).rows[0].value;
      await client.query(`alter role "${role}" login nosuperuser nocreatedb nocreaterole noinherit noreplication nobypassrls password ${literal}`);
    }
    const database = (await client.query("select quote_ident(current_database()) as name")).rows[0].name;
    await client.query(`revoke all on database ${database} from "${role}"`);
    await client.query(`revoke connect, temporary on database ${database} from public`);
    await client.query(`grant connect on database ${database} to "${role}"`);
    await client.query(`revoke all on schema public from "${role}"`);
    await client.query(`grant usage on schema public to "${role}"`);
    await client.query(`revoke all on all tables in schema public from "${role}"`);
    await client.query(`revoke all on all sequences in schema public from "${role}"`);
    await client.query("revoke execute on all functions in schema public from public");
    await client.query(`revoke all on all functions in schema public from "${role}"`);
    if ((await client.query("select 1 from pg_namespace where nspname='drizzle'")).rowCount) {
      await client.query(`revoke all on schema drizzle from "${role}"`);
      await client.query(`revoke all on all tables in schema drizzle from "${role}"`);
      await client.query(`revoke all on all sequences in schema drizzle from "${role}"`);
      await client.query(`revoke all on all functions in schema drizzle from "${role}"`);
    }
    // Table-level REVOKE does not remove historical column grants.
    const columns = await client.query(`select quote_ident(n.nspname)||'.'||quote_ident(c.relname) as object,
      string_agg(quote_ident(a.attname),',' order by a.attnum) as columns from pg_class c join pg_namespace n on n.oid=c.relnamespace
      join pg_attribute a on a.attrelid=c.oid and a.attnum>0 and not a.attisdropped
      where n.nspname in ('public','drizzle') and c.relkind in ('r','p','v','m','f') group by n.nspname,c.relname`);
    // Catalog names are already quoted. Send the revokes together in this
    // transaction so provisioning each database avoids one round trip per table.
    const revokes = columns.rows.map(row => `revoke all (${row.columns}) on ${row.object} from "${role}"`);
    if (revokes.length) await client.query(revokes.join(";\n"));
    const inherited = await client.query(`select 1 from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname in ('public','drizzle')
      and ((c.relkind in ('r','p','v','m','f') and (has_table_privilege($1,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') or has_any_column_privilege($1,c.oid,'SELECT,INSERT,UPDATE,REFERENCES')))
        or (c.relkind='S' and has_sequence_privilege($1,c.oid,'USAGE,SELECT,UPDATE')))`, [role]);
    if (inherited.rowCount) throw new Error("Purge role must not inherit PUBLIC table or sequence privileges.");
    for (const signature of await purgeFunctionSignatures(client)) {
      // Remove every explicit caller other than the function owner before granting the dedicated login.
      const grantees = await client.query(`select distinct r.rolname from pg_proc p cross join lateral aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
        join pg_roles r on r.oid=a.grantee where p.oid=$1::regprocedure and a.grantee<>p.proowner`, [signature]);
      for (const { rolname } of grantees.rows) await client.query(`revoke all on function ${signature} from "${rolname.replaceAll('"', '""')}"`);
      await client.query(`revoke all on function ${signature} from public`);
      await client.query(`grant execute on function ${signature} to "${role}"`);
    }
    await client.query("commit");
  } catch (error) { await client.query("rollback"); throw error; }
  finally { await client.end(); }
}
