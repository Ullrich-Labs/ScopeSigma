import { SINGLE_CONNECTION_TEST_POOL_MAX } from "@/db/pool-limits";
import { Pool } from "pg";
import {expect,vi} from "vitest";
import * as store from "./store";
import {diagnostics,pruning} from "./index";
import { itWithDatabase } from "../../../tests/helpers/database-test";
const db = itWithDatabase();
db("replays a committed batch after lost acknowledgement and flushes later events, counting only inserts",async()=>{
 const pool=new Pool({connectionString:process.env.TEST_DATABASE_URL,max: SINGLE_CONNECTION_TEST_POOL_MAX});let lost=true;
 const proxy={query:async(sql:string,values:unknown[])=>{const result=await pool.query(sql,values);if(lost){lost=false;throw Error("lost acknowledgement");}return result;}};
 const spy=vi.spyOn(store,"getDiagnosticPool").mockReturnValue(proxy as unknown as Pool), inserted=vi.spyOn(pruning,"inserted");
 try {await pool.query("begin");diagnostics.info({action:"server.started"});await diagnostics.flush();expect(diagnostics.pending).toBe(1);
 diagnostics.info({action:"server.started"});await diagnostics.flush();expect(diagnostics.pending).toBe(0);expect(inserted).toHaveBeenCalledWith(1);
 expect((await pool.query("select count(*)::int as n from diagnostic_events where server_instance=$1",[diagnostics.serverInstance])).rows[0].n).toBe(2);
 }finally{spy.mockRestore();inserted.mockRestore();await pool.query("rollback");await pool.end();}
});
