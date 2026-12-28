import { execFileSync } from "node:child_process";
import { Pool } from "pg";
import { expect, it } from "vitest";
import { requireDatabase } from "../../tests/helpers/database-test";
requireDatabase(["TEST_DATABASE_URL"]);

it("release builder migration hashes equal Drizzle's migrated rows in journal order", async () => {
  const expected = JSON.parse(execFileSync("python3", ["scripts/release/migration-hashes.py", "drizzle"], { encoding: "utf8" })) as { tag: string; hash: string }[];
  const pool = new Pool({ connectionString: process.env.TEST_DATABASE_URL });
  try {
    const result = await pool.query<{ hash: string }>("select hash from drizzle.__drizzle_migrations order by id");
    expect(result.rows.map(row => row.hash)).toEqual(expected.map(row => row.hash));
  } finally { await pool.end(); }
});
