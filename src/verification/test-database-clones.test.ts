import { Client } from "pg";
import { expect, it } from "vitest";
import { purgeRoleConnection } from "../../scripts/ops/application-role";
import { cloneDatabaseForWorker, cloneDatabaseNames, cloneWorkerId, dropCloneDatabases, prepareCloneTemplate, rewriteCloneConnections, withDatabaseName } from "../../tests/test-database-clones";
import { requireDatabase } from "../../tests/helpers/database-test";
requireDatabase(["DATABASE_ADMIN_URL", "TEST_DATABASE_URL", "APP_TEST_DATABASE_URL"]);

it.each(["postgresql://admin:secret@postgres/postgres", "postgresql://admin:secret@postgres/scopesigma", "postgresql://admin:secret@postgres/scopesigma_test?dbname=other", `postgresql://admin:secret@postgres/scopesigma_${"x".repeat(48)}`])("refuses unsafe or truncated derived database names (%s)", url => {
  expect(() => cloneDatabaseNames(url)).toThrow();
});

it("copies the template's database ACL and effective role/PUBLIC privileges, preserving in-database grants", async () => {
  const adminUrl = process.env.DATABASE_ADMIN_URL!;
  const base = withDatabaseName(process.env.TEST_DATABASE_URL!, `${decodeURIComponent(new URL(process.env.TEST_DATABASE_URL!).pathname.slice(1))}_aclproof`);
  const app = withDatabaseName(process.env.APP_TEST_DATABASE_URL!, decodeURIComponent(new URL(base).pathname.slice(1)));
  const purge = purgeRoleConnection(base);
  const client = new Client({ connectionString: adminUrl });
  await client.connect();
  try {
    await prepareCloneTemplate(adminUrl, base, app);
    const template = cloneDatabaseNames(base).template;
    const clone = await cloneDatabaseForWorker(adminUrl, base, "1");
    const acl = async (database: string) => (await client.query(`select coalesce(r.rolname, 'PUBLIC') as grantee, g.rolname as grantor, a.privilege_type, a.is_grantable
      from pg_database d cross join lateral aclexplode(coalesce(d.datacl,acldefault('d',d.datdba))) a
      left join pg_roles r on r.oid=a.grantee join pg_roles g on g.oid=a.grantor
      where d.datname=$1 order by grantee,grantor,privilege_type,is_grantable`, [database])).rows;
    expect(await acl(clone)).toEqual(await acl(template));
    const roles = [decodeURIComponent(new URL(app).username), decodeURIComponent(new URL(purge).username), "public"];
    for (const role of roles) for (const privilege of ["CONNECT", "TEMPORARY"]) {
      const result = await client.query("select has_database_privilege($1,$2,$4) as template, has_database_privilege($1,$3,$4) as clone", [role, template, clone, privilege]);
      expect(result.rows[0]!.clone, `${role} ${privilege}`).toBe(result.rows[0]!.template);
    }
    // Independent expectations detect a broken template as well as a broken copy.
    expect((await client.query("select has_database_privilege('public',$1,'CONNECT') as connect, has_database_privilege('public',$1,'TEMPORARY') as temporary", [clone])).rows[0]).toEqual({ connect: false, temporary: false });
    for (const database of [template, clone]) for (const connection of [app, purge]) {
      const login = new Client({ connectionString: withDatabaseName(connection, database) });
      await login.connect();
      try {
        expect((await login.query("select has_table_privilege(current_user,'public.projects','SELECT') as read, has_table_privilege(current_user,'public.projects','DELETE') as remove")).rows[0]).toEqual({ read: connection === app, remove: false });
        expect((await login.query("select has_function_privilege(current_user,oid,'EXECUTE') as execute from pg_proc where proname='admin_purge_project'")).rows).toEqual([{ execute: connection === purge }]);
        if (connection === app) expect((await login.query("select count(*)::int as count from drizzle.__drizzle_migrations")).rows[0]!.count).toBeGreaterThan(0);
      } finally { await login.end(); }
    }
    const second = await cloneDatabaseForWorker(adminUrl, base, "2");
    expect(second).not.toBe(clone);
    const firstWorker = new Client({ connectionString: withDatabaseName(base, clone) });
    const secondWorker = new Client({ connectionString: withDatabaseName(base, second) });
    await firstWorker.connect(); await secondWorker.connect();
    try {
      await firstWorker.query("create table public.worker_isolation_proof(value integer); insert into public.worker_isolation_proof values(1)");
      expect((await secondWorker.query("select to_regclass('public.worker_isolation_proof') as object")).rows[0]!.object).toBeNull();
    } finally { await firstWorker.end(); await secondWorker.end(); }
    // Watch reruns restart Vitest's counter: the same name must be fresh.
    await client.query(`comment on database "${clone}" is 'stale clone marker'`);
    expect(await cloneDatabaseForWorker(adminUrl, base, "1")).toBe(clone);
    expect((await client.query("select shobj_description(oid,'pg_database') as comment from pg_database where datname=$1", [clone])).rows[0]!.comment).toBeNull();
    const refreshed = new Client({ connectionString: withDatabaseName(base, clone) });
    await refreshed.connect();
    try {
      expect((await refreshed.query("select to_regclass('public.worker_isolation_proof') as object")).rows[0]!.object).toBeNull();
    } finally { await refreshed.end(); }
    expect(await acl(clone)).toEqual(await acl(template));
  } finally {
    await dropCloneDatabases(adminUrl, base);
    await client.end();
  }
}, 30_000);

it("uses the unique fork identity when a project transition reuses a Vitest pool slot", () => {
  const first = { VITEST_POOL_ID: "2", VITEST_WORKER_ID: "121" };
  const second = { VITEST_POOL_ID: "2", VITEST_WORKER_ID: "122" };
  expect(cloneWorkerId(first)).not.toBe(cloneWorkerId(second));
  expect([cloneWorkerId(first), cloneWorkerId(second)]).toEqual(["122", "123"]);
  expect(cloneWorkerId({ VITEST_WORKER_ID: "0" })).toBe("1");
  expect(() => cloneWorkerId({ VITEST_POOL_ID: "2" })).toThrow();
});


it.each([false, true])("preserves optional clone connection configuration (configured=%s)", configured => {
  const test = "postgresql://owner:secret@postgres/test_base";
  const application = "postgresql://app:secret@postgres/test_base";
  const environment: Record<string, string | undefined> = {
    TEST_DATABASE_URL: test, APP_TEST_DATABASE_URL: application,
    ...(configured ? { DATABASE_URL: application, APPLICATION_DATABASE_URL: application, PURGE_DATABASE_URL: purgeRoleConnection(test) } : {}),
  };
  rewriteCloneConnections(environment, { test, application }, "test_clone");
  expect(environment).toEqual({
    TEST_DATABASE_URL: "postgresql://owner:secret@postgres/test_clone",
    APP_TEST_DATABASE_URL: "postgresql://app:secret@postgres/test_clone",
    ...(configured ? {
      DATABASE_URL: "postgresql://app:secret@postgres/test_clone",
      APPLICATION_DATABASE_URL: "postgresql://app:secret@postgres/test_clone",
      PURGE_DATABASE_URL: purgeRoleConnection("postgresql://owner:secret@postgres/test_clone"),
    } : {}),
  });
});
