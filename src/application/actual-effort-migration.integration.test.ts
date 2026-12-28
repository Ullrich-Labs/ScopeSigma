import { readFileSync } from "node:fs";
import { Pool } from "pg";
import { expect, it } from "vitest";
import { requireDatabase } from "../../tests/helpers/database-test";
requireDatabase(["TEST_DATABASE_URL"]);
it("0020 leaves existing actual effort null without rewriting rows and enforces both checks", async () => {
  const pool = new Pool({ connectionString: process.env.TEST_DATABASE_URL }); const client = await pool.connect();
  try {
    await client.query("begin");
    await client.query("create schema actual_effort_migration_test; set local search_path = actual_effort_migration_test");
    await client.query("create table scope_item_revisions(id integer, node_type text); insert into scope_item_revisions values(1,'WORK_PACKAGE'),(2,'GROUP')");
    const before = (await client.query("select relfilenode from pg_class where oid='scope_item_revisions'::regclass")).rows;
    await client.query(readFileSync("drizzle/0020_luxuriant_falcon.sql", "utf8"));
    expect((await client.query("select actual_effort_hours from scope_item_revisions")).rows).toEqual([{ actual_effort_hours: null }, { actual_effort_hours: null }]);
    expect((await client.query("select relfilenode from pg_class where oid='scope_item_revisions'::regclass")).rows).toEqual(before);
    for (const [type, value, constraint] of [["WORK_PACKAGE", "-1", "scope_item_revisions_actual_effort_nonnegative"], ["GROUP", "0", "scope_item_revisions_actual_effort_work_package_only"]]) {
      await client.query("savepoint rejected");
      await expect(client.query("insert into scope_item_revisions values(3,$1,$2)", [type, value])).rejects.toMatchObject({ code: "23514", constraint });
      await client.query("rollback to savepoint rejected");
    }
    await client.query("insert into scope_item_revisions values(3,'WORK_PACKAGE',0)");
  } finally { await client.query("rollback"); client.release(); await pool.end(); }
});

it("0031 leaves existing completion null without rewriting rows and enforces both checks", async () => {
  const pool = new Pool({ connectionString: process.env.TEST_DATABASE_URL }); const client = await pool.connect();
  try {
    await client.query("begin");
    await client.query("create schema completion_migration_test; set local search_path = completion_migration_test");
    await client.query("create table scope_item_revisions(id integer, node_type text); insert into scope_item_revisions values(1,'WORK_PACKAGE'),(2,'GROUP')");
    const before = (await client.query("select relfilenode from pg_class where oid='scope_item_revisions'::regclass")).rows;
    await client.query(readFileSync("drizzle/0031_scope_item_completion_percent.sql", "utf8"));
    expect((await client.query("select completion_percent from scope_item_revisions")).rows).toEqual([{ completion_percent: null }, { completion_percent: null }]);
    expect((await client.query("select relfilenode from pg_class where oid='scope_item_revisions'::regclass")).rows).toEqual(before);
    for (const [type, value, constraint] of [["WORK_PACKAGE", "-0.01", "scope_item_revisions_completion_percent_range"], ["WORK_PACKAGE", "100.01", "scope_item_revisions_completion_percent_range"], ["GROUP", "0", "scope_item_revisions_completion_percent_work_package_only"]]) {
      await client.query("savepoint rejected");
      await expect(client.query("insert into scope_item_revisions values(3,$1,$2)", [type, value])).rejects.toMatchObject({ code: "23514", constraint });
      await client.query("rollback to savepoint rejected");
    }
    await client.query("insert into scope_item_revisions values(3,'WORK_PACKAGE',0),(4,'WORK_PACKAGE',100)");
  } finally { await client.query("rollback"); client.release(); await pool.end(); }
});
