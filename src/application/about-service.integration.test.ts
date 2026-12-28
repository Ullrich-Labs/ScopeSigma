import { Pool } from "pg";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { getAboutDetails, readAppliedMigration } from "./about-service";
import { requireDatabase } from "../../tests/helpers/database-test";
requireDatabase(["APP_TEST_DATABASE_URL"]);

// This suite only reads the already-provisioned verification DB via its app role.
vi.mock("@/db/client", () => ({ getDatabasePool: () => application }));
let application: Pool;
beforeAll(() => { application = new Pool({ connectionString: process.env.APP_TEST_DATABASE_URL }); });
afterAll(async () => { await application.end(); });

it("reads actual applied migrations with the non-owner application role and leaves the journal unchanged", async () => {
  const before = (await application.query("select id, hash, created_at::text from drizzle.__drizzle_migrations order by id")).rows;
  const result = await getAboutDetails({}, { readMigration: readAppliedMigration, serverStartedAt: "2026-10-30T12:00:00Z", nodeVersion: "test", nextVersion: "test" });
  const latest = before.at(-1)!;
  expect(result.migration).toEqual({ status: "available", appliedCount: before.length, latestId: latest.id,
    latestCreatedAt: new Date(Number(latest.created_at)).toISOString() });
  const privileges = (await application.query(`select
    has_table_privilege(current_user,'drizzle.__drizzle_migrations','SELECT') as can_read,
    has_table_privilege(current_user,'drizzle.__drizzle_migrations','UPDATE') as can_write,
    rolsuper from pg_roles where rolname=current_user`)).rows[0];
  expect(privileges).toEqual({ can_read: true, can_write: false, rolsuper: false });
  expect((await application.query("select id, hash, created_at::text from drizzle.__drizzle_migrations order by id")).rows).toEqual(before);
});
