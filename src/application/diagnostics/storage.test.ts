import { Pool } from "pg";
import { afterAll, beforeAll, expect, it } from "vitest";
import { v7 as uuidv7 } from "uuid";
import { describeWithDatabase } from "../../../tests/helpers/database-test";
const db = describeWithDatabase({ sequential: false });
db("diagnostic retention SQL", () => {
  let pool: Pool;
  beforeAll(() => { pool = new Pool({ connectionString: process.env.TEST_DATABASE_URL }); });
  afterAll(async () => { await pool.end(); });
  it("prunes age/surplus but retains an old observation behind 100000 rows", async () => {
    const client = await pool.connect();
    try {
      await client.query("begin");
      await client.query("set local statement_timeout = '10s'");
      await client.query("delete from diagnostic_events");
      const baseline = uuidv7();
      await client.query(`insert into diagnostic_events (id,time,level,source,action,message,server_instance,detail_time)
        values ($1,now()-interval '10 days','info','server','database.started_observed','Database start time observed.',$1,now()-interval '10 days')`, [baseline]);
      // Deliberately stale one-row statistics must not rescan/sort the surplus per row.
      await client.query("analyze diagnostic_events");
      await client.query(`insert into diagnostic_events (id,time,level,source,action,message,server_instance)
        select gen_random_uuid(), now()-interval '8 days','info','server','http.request','API request completed.',$1 from generate_series(1,3)`, [baseline]);
      await client.query(`insert into diagnostic_events (id,time,level,source,action,message,server_instance)
        select gen_random_uuid(), now()-n*interval '1 microsecond','info','server','http.request','API request completed.',$1 from generate_series(1,100005) n`, [baseline]);
      const expected = (await client.query("select id from diagnostic_events where action='http.request' and time>=now()-interval '7 days' order by time desc,id desc limit 100000")).rows.map(row=>row.id);
      await client.query("select diagnostic_events_prune()");
      expect((await client.query("select id from diagnostic_events where action='http.request' order by time desc,id desc")).rows.map(row=>row.id)).toEqual(expected);
      expect((await client.query("select count(*)::int as n from diagnostic_events where time<now()-interval '7 days'")).rows[0].n).toBe(1);
      expect((await client.query("select id from diagnostic_events where id=$1", [baseline])).rowCount).toBe(1);
      expect((await client.query("select count(*)::int as n from diagnostic_events")).rows[0].n).toBe(100001);
      const fn = (await client.query("select prosecdef,proconfig,pronargs from pg_proc where oid='diagnostic_events_prune()'::regprocedure")).rows[0];
      expect(fn.prosecdef).toBe(true); expect(fn.pronargs).toBe(0); expect(fn.proconfig).toContain("search_path=pg_catalog, public");
    } finally { await client.query("rollback"); client.release(); }
  }, 30000);
});
