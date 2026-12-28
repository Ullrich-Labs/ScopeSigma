import { readFile } from "node:fs/promises";
import { Pool } from "pg";
import { afterAll, describe, expect, it } from "vitest";
import { requireDatabase } from "../../tests/helpers/database-test";
requireDatabase(["TEST_DATABASE_URL"]);

// F-19 (migration 0018): the per-row integrity guards keep value-independent
// generic plans in every session, including force_custom_plan sessions, so a
// dense mutation does not replan every guard statement for every row event.
const guards = [
  "guard_pending_owned_insert", "validate_audit_event_committed_sequence", "validate_change_set_committed_sequence",
  "validate_current_estimate_state", "validate_current_phase_state", "validate_current_scope_state", "validate_latest_current_revision",
  "validate_mutation_receipt_sequence", "validate_project_revision_committed_sequence", "validate_scope_revision_sequence",
];

describe("F-19 row-guard plan mode", () => {
  const owner = new Pool({ connectionString: process.env.TEST_DATABASE_URL });
  afterAll(async () => { await owner.end(); });

  it("pins generic plans on exactly the guards named by migration 0018", async () => {
    const migration = await readFile("drizzle/0018_generic_plans_for_row_guards.sql", "utf8");
    const altered = [...migration.matchAll(/^ALTER FUNCTION (\w+)\(\) SET plan_cache_mode = force_generic_plan;$/gm)].map(match => match[1]!).sort();
    expect(altered).toEqual(guards);
    const rows = (await owner.query<{ name: string; config: string[] | null }>(
      "select p.proname as name, p.proconfig as config from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname=any($1::text[]) order by p.proname",
      [guards])).rows;
    expect(rows.map(row => row.name)).toEqual(guards);
    for (const row of rows) expect(row.config?.filter(setting => setting.startsWith("plan_cache_mode="))).toEqual(["plan_cache_mode=force_generic_plan"]);
  });
});
