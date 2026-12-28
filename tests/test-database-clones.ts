import { purgeRoleConnection } from "../scripts/ops/application-role";
import { unitCloneDatabaseNames } from "../src/config/verification-database-names";
import { Client } from "pg";
import { prepareVerificationDatabase } from "./vitest-global-setup";

const identifier = (value: string) => `"${value.replaceAll('"', '""')}"`;

export function withDatabaseName(connection: string, database: string): string {
  const url = new URL(connection);
  url.pathname = `/${database}`;
  return url.toString();
}

/** Preserve absent optional runtime connections while redirecting configured ones. */
export function rewriteCloneConnections(environment: Record<string, string | undefined>, connections: { test: string; application: string }, database: string): void {
  environment.TEST_DATABASE_URL = withDatabaseName(connections.test, database);
  environment.APP_TEST_DATABASE_URL = withDatabaseName(connections.application, database);
  for (const key of ["DATABASE_URL", "APPLICATION_DATABASE_URL"]) {
    if (environment[key] !== undefined) environment[key] = environment.APP_TEST_DATABASE_URL;
  }
  if (environment.PURGE_DATABASE_URL !== undefined) environment.PURGE_DATABASE_URL = purgeRoleConnection(environment.TEST_DATABASE_URL);
}

export function cloneDatabaseNames(testUrl: string) {
  const url = new URL(testUrl);
  const base = decodeURIComponent(url.pathname.slice(1));
  if (!["postgres:", "postgresql:"].includes(url.protocol) || !url.hostname || url.search || url.hash
    || !/^scopesigma_[a-z0-9_]+$/.test(base) || base.length > 48) {
    throw new Error("Clone tests require an explicit scopesigma_ test database (at most 48 characters) without connection overrides.");
  }
  return { base, ...unitCloneDatabaseNames(base) };
}

/** Pool slots can be recycled across project groups; fork ids remain unique. */
export function cloneWorkerId(environment: Record<string, string | undefined>): string {
  const worker = environment.VITEST_WORKER_ID;
  if (!worker || !/^(?:0|[1-9][0-9]{0,7})$/.test(worker)) throw new Error("A valid unique VITEST_WORKER_ID is required for a test database clone.");
  // Vitest's unique fork counter starts at zero; derived suffixes start at one.
  return String(Number(worker) + 1);
}

async function withCloneLock<T>(adminUrl: string, testUrl: string, action: (client: Client) => Promise<T>): Promise<T> {
  const { base } = cloneDatabaseNames(testUrl);
  const admin = new URL(adminUrl), test = new URL(testUrl);
  if (admin.host !== test.host || admin.search || admin.hash || decodeURIComponent(admin.pathname.slice(1)) === base) {
    throw new Error("Clone administration requires the same host and a distinct admin database without connection overrides.");
  }
  const client = new Client({ connectionString: adminUrl });
  await client.connect();
  try {
    // CREATE DATABASE cannot run in a transaction. A session lock serializes
    // concurrent forks using one disconnected template and reuse of fork ids.
    await client.query("select pg_advisory_lock(hashtext($1))", [`${base}:vitest-clones`]);
    return await action(client);
  } finally { await client.end(); }
}

export async function dropCloneDatabases(adminUrl: string, testUrl: string): Promise<void> {
  const names = cloneDatabaseNames(testUrl);
  await withCloneLock(adminUrl, testUrl, async client => {
    const databases = await client.query<{ datname: string }>("select datname from pg_database order by datname");
    const workers = databases.rows.map(row => row.datname).filter(names.isWorker);
    for (const name of [...workers, names.template]) {
      // Only exact names derived from TEST_DATABASE_URL reach FORCE, including
      // teardown after interruption. Never drop the base or unrelated databases.
      await client.query(`drop database if exists ${identifier(name)} with (force)`);
    }
  });
}

export async function prepareCloneTemplate(adminUrl: string, testUrl: string, applicationUrl: string): Promise<void> {
  const { template } = cloneDatabaseNames(testUrl);
  await dropCloneDatabases(adminUrl, testUrl);
  try {
    await prepareVerificationDatabase(withDatabaseName(testUrl, template), withDatabaseName(applicationUrl, template), adminUrl);
    // Migrator and role provisioners close every connection before returning.
  } catch (error) {
    await dropCloneDatabases(adminUrl, testUrl);
    throw error;
  }
}

/** PostgreSQL clones object grants, but database ACLs must be replayed explicitly. */
async function reapplyTemplateDatabaseAcl(client: Client, template: string, clone: string, owner: string): Promise<void> {
  const acl = await client.query<{ grantee: string | null; grantor: string; privilege_type: string; is_grantable: boolean }>(`
    select r.rolname as grantee, g.rolname as grantor, a.privilege_type, a.is_grantable
    from pg_database d cross join lateral aclexplode(coalesce(d.datacl,acldefault('d',d.datdba))) a
    left join pg_roles r on r.oid=a.grantee join pg_roles g on g.oid=a.grantor
    where d.datname=$1 order by grantee,privilege_type`, [template]);
  // Provisioning issues all grants as the database owner. Fail closed if that
  // contract changes rather than silently changing grantors or grant chains.
  if (acl.rows.some(row => row.grantor !== owner || !["CREATE", "CONNECT", "TEMPORARY"].includes(row.privilege_type))) {
    throw new Error("Unsupported grantor or privilege in the test template's database ACL.");
  }
  const current = await client.query<{ grantee: string | null }>(`
    select distinct r.rolname as grantee from pg_database d
    cross join lateral aclexplode(coalesce(d.datacl,acldefault('d',d.datdba))) a
    left join pg_roles r on r.oid=a.grantee where d.datname=$1`, [clone]);
  await client.query("begin");
  try {
    for (const row of current.rows) await client.query(`revoke all on database ${identifier(clone)} from ${row.grantee === null ? "public" : identifier(row.grantee)}`);
    await client.query(`set local role ${identifier(owner)}`);
    for (const row of acl.rows) {
      await client.query(`grant ${row.privilege_type} on database ${identifier(clone)} to ${row.grantee === null ? "public" : identifier(row.grantee)}${row.is_grantable ? " with grant option" : ""}`);
    }
    await client.query("commit");
  } catch (error) {
    await client.query("rollback");
    throw error;
  }
}

export async function cloneDatabaseForWorker(adminUrl: string, testUrl: string, workerId: string): Promise<string> {
  const { template, workerPrefix, isWorker } = cloneDatabaseNames(testUrl);
  const name = `${workerPrefix}${workerId}`;
  if (!isWorker(name)) throw new Error("Invalid Vitest worker id for a test database clone.");
  return withCloneLock(adminUrl, testUrl, async client => {
    // executeTests resets Vitest's counter on watch reruns. Never inherit data
    // or privileges from the previous file that received this derived name.
    await client.query(`drop database if exists ${identifier(name)} with (force)`);
    const owner = (await client.query<{ owner: string }>("select pg_get_userbyid(datdba) as owner from pg_database where datname=$1", [template])).rows[0]?.owner;
    if (!owner) throw new Error("Test clone template is missing.");
    await client.query(`create database ${identifier(name)} with template ${identifier(template)} owner ${identifier(owner)}`);
    try {
      await reapplyTemplateDatabaseAcl(client, template, name, owner);
    } catch (error) {
      // A failed replay must never leave a partially configured reusable clone.
      await client.query(`drop database ${identifier(name)} with (force)`);
      throw error;
    }
    return name;
  });
}
