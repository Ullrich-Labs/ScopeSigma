import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { expect, it } from "vitest";
import { browserGroupDatabaseUrl, isolatedBrowserGroups } from "./browser-isolation";
import { e2eGateEnvironment } from "./gate-environment";
import { provisionApplicationRole, provisionPurgeRole } from "../../scripts/ops/application-role";
import { migrateDatabase, recreateVerificationDatabase } from "../../scripts/ops/database-support";
import { requireDatabase } from "../../tests/helpers/database-test";
requireDatabase(["DATABASE_ADMIN_URL"]);

it("provisions unit and browser roles concurrently when fresh and existing, then keeps browser logins valid through unit ALTER and DROP ROLE", async () => {
  const id = randomUUID().replaceAll("-", "");
  const connection = (database: string, role?: string) => {
    const url = new URL(process.env.DATABASE_ADMIN_URL!);
    url.pathname = `/${database}`;
    if (role) { url.username = role; url.password = "synthetic-role-password"; }
    return url.toString();
  };
  const unitDatabase = `scopesigma_lane_unit_${id}`, browserDatabase = `scopesigma_${id.slice(0, 20)}_e2e`;
  const unitAppRole = `gate_unit_app_${id}`, unitPurgeRole = `gate_unit_purge_${id}`;
  const browser = e2eGateEnvironment({ NODE_ENV: "test", E2E_APP_DATABASE_URL: connection(browserDatabase, unitAppRole),
    E2E_FRESH_APP_DATABASE_URL: connection(browserDatabase, unitAppRole), PURGE_DB_USER: unitPurgeRole, PURGE_DB_PASSWORD: "synthetic-role-password" }, id);
  const browserAppRole = new URL(browser.E2E_APP_DATABASE_URL!).username;
  const browserPurgeRole = browser.PURGE_DB_USER!;
  const roles = [unitAppRole, unitPurgeRole, browserAppRole, browserPurgeRole];
  const admin = new Client({ connectionString: process.env.DATABASE_ADMIN_URL! });
  await admin.connect();
  const created: string[] = [];
  const clones: string[] = [];
  const login = async (database: string, role: string) => {
    const client = new Client({ connectionString: connection(database, role), connectionTimeoutMillis: 5000 });
    try { await client.connect(); return (await client.query("select current_user as role")).rows[0].role; }
    finally { await client.end(); }
  };
  const provision = async (database: string, app: string, purge: string) => {
    await provisionApplicationRole(connection(database), connection(database, app));
    await provisionPurgeRole(connection(database), connection(database, purge));
  };
  try {
    for (const database of [unitDatabase, browserDatabase]) {
      await recreateVerificationDatabase({ adminConnectionString: process.env.DATABASE_ADMIN_URL!, targetConnectionString: connection(database) });
      created.push(database);
      await migrateDatabase(connection(database));
    }
    expect(new Set(roles).size).toBe(4);
    for (const phase of ["fresh", "already provisioned"]) {
      await Promise.all([provision(unitDatabase, unitAppRole, unitPurgeRole), provision(browserDatabase, browserAppRole, browserPurgeRole)]);
      expect(await login(unitDatabase, unitAppRole), phase).toBe(unitAppRole);
      expect(await login(unitDatabase, unitPurgeRole), phase).toBe(unitPurgeRole);
      if (phase === "fresh") {
        // Match browser global setup: TEMPLATE copies table ACLs, but CONNECT
        // and purge access must be provisioned for the unchanged per-run logins.
        for (const group of isolatedBrowserGroups) {
          const clone = browserGroupDatabaseUrl(connection(browserDatabase), group.name);
          await recreateVerificationDatabase({ adminConnectionString: process.env.DATABASE_ADMIN_URL!,
            targetConnectionString: clone, templateConnectionString: connection(browserDatabase) });
          const name = decodeURIComponent(new URL(clone).pathname.slice(1));
          created.push(name); clones.push(name);
          await provision(name, browserAppRole, browserPurgeRole);
        }
      }
      // Model the catalogue mutations that must never affect a running browser app.
      await admin.query(`alter role "${unitAppRole}" nologin password 'changed-unit-password'`);
      await admin.query(`alter role "${unitPurgeRole}" nologin password 'changed-unit-password'`);
      expect(await login(browserDatabase, browserAppRole), phase).toBe(browserAppRole);
      expect(await login(browserDatabase, browserPurgeRole), phase).toBe(browserPurgeRole);
      for (const clone of clones) {
        const app = new Client({ connectionString: connection(clone, browserAppRole) });
        const purge = new Client({ connectionString: connection(clone, browserPurgeRole) });
        try {
          await Promise.all([app.connect(), purge.connect()]);
          // Verify the login identity and its privileges on the same connections.
          const [projectRows, purgeFunction] = await Promise.all([
            app.query("select current_user as role, count(*)::int as count from projects"),
            purge.query(`select current_user as role, count(*)::int as count,
              bool_and(has_function_privilege(current_user, p.oid, 'EXECUTE')) as allowed
              from pg_proc p join pg_namespace n on n.oid=p.pronamespace
              where n.nspname='public' and p.proname='admin_purge_project'`),
          ]);
          expect(projectRows.rows[0], phase).toEqual({ role: browserAppRole, count: 0 });
          expect(purgeFunction.rows[0], phase).toEqual({ role: browserPurgeRole, count: 1, allowed: true });
        } finally { await Promise.all([app.end(), purge.end()]); }
      }
    }
    await admin.query(`drop database "${unitDatabase}" with (force)`);
    created.splice(created.indexOf(unitDatabase), 1);
    await admin.query(`drop role "${unitAppRole}"`); await admin.query(`drop role "${unitPurgeRole}"`);
    expect(await login(browserDatabase, browserAppRole)).toBe(browserAppRole);
    expect(await login(browserDatabase, browserPurgeRole)).toBe(browserPurgeRole);
    for (const clone of clones) {
      expect(await login(clone, browserAppRole)).toBe(browserAppRole);
      expect(await login(clone, browserPurgeRole)).toBe(browserPurgeRole);
    }
  } finally {
    try {
      for (const database of created) await admin.query(`drop database "${database}" with (force)`);
      for (const role of roles) await admin.query(`drop role if exists "${role}"`);
    } finally { await admin.end(); }
  }
}, 60_000);
