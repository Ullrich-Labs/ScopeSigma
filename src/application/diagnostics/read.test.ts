import { SINGLE_CONNECTION_TEST_POOL_MAX } from "@/db/pool-limits";
import { Pool } from "pg";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import * as dbClient from "@/db/client";
import { diagnosticsQueryInput, eventQuerySchema, DIAGNOSTIC_FIELDS, exportEvents, toDiagnosticLine, readEvents, readStatus } from "./read";
import { describeWithDatabase } from "../../../tests/helpers/database-test";
const db = describeWithDatabase({ sequential: false });
db("diagnosis reads", () => {
  let pool: Pool;
  beforeAll(() => { pool = new Pool({ connectionString: process.env.TEST_DATABASE_URL, max: SINGLE_CONNECTION_TEST_POOL_MAX }); vi.spyOn(dbClient,"getDatabasePool").mockReturnValue(pool); });
  afterAll(async () => { vi.restoreAllMocks(); await pool.end(); });
  it("exports newest matching rows at the real cap, oldest first, excluding expired rows, in bounded batches", async () => {
    await pool.query("begin");
    try {
      const project = "01900000-0000-7000-8000-000000000098";
      await pool.query(`insert into diagnostic_events(id,time,level,source,action,subject_project_id,message,server_instance,error_stack)
        select gen_random_uuid(),now()-n*interval '1 millisecond','warning','server','database.restarted',$1,'Database restart detected.',$1,repeat('x',2000) from generate_series(1,50002) n`, [project]);
      await pool.query(`insert into diagnostic_events(id,time,level,source,action,subject_project_id,message,server_instance)
        values(gen_random_uuid(),now()-interval '8 days','warning','server','database.restarted',$1,'Database restart detected.',$1)`, [project]);
      const input = { projectId: project, level: ["warning", "info"] as ("warning" | "info")[], source: "server" as const, action: "database." };
      const query = vi.spyOn(pool, "query");
      for (const [limit, batchSize] of [[3, 2], [50000, 1000]] as const) {
        query.mockClear();
        const result = await exportEvents(input, { limit, batchSize });
        expect(result).toMatchObject({ count: limit, cut: true });
        const rows = [];
        for await (const row of result.rows) {
          rows.push(row);
          // Lazy: only the batches needed so far have been read.
          if (rows.length === 1) expect(query.mock.calls.length).toBe(2);
        }
        const calls = [...query.mock.calls], results = [...query.mock.results];
        expect(rows).toHaveLength(limit);
        const expected = (await pool.query("select id from diagnostic_events where subject_project_id=$1 order by time desc,id desc limit $2",[project,limit])).rows.reverse().map(row=>row.id);
        expect(rows.map(row=>row.id)).toEqual(expected);
        for (const row of rows) expect(Object.keys(row).every(key => (DIAGNOSTIC_FIELDS as readonly string[]).includes(key))).toBe(true);
        expect(rows.map(row=>row.time)).toEqual(rows.map(row=>row.time as string).sort());
        // No query selects every column or returns more than one batch of rows.
        for (const call of calls) expect(String(call[0])).not.toMatch(/select \*/i);
        for (const settled of results) expect((await settled.value as { rows: unknown[] }).rows.length).toBeLessThanOrEqual(batchSize);
      }
      query.mockRestore();
      const empty = async (filters: Record<string, unknown>) => { const result = await exportEvents({ ...input, ...filters }); const rows = []; for await (const row of result.rows) rows.push(row); return { count: result.count, cut: result.cut, rows }; };
      expect(await empty({ from: "2000-01-01T00:00:00Z", to: "2000-01-02T00:00:00Z" })).toEqual({ count: 0, cut: false, rows: [] });
      expect(await empty({ to: new Date(Date.now()-7*86400000-1000).toISOString() })).toEqual({ count: 0, cut: false, rows: [] });
      expect(await empty({ level: ["error"] })).toEqual({ count: 0, cut: false, rows: [] });
      expect(await empty({ source: "client" })).toEqual({ count: 0, cut: false, rows: [] });
      expect(await empty({ action: "server." })).toEqual({ count: 0, cut: false, rows: [] });
    } finally { await pool.query("rollback"); }
  }, 30000);
  it("export keyset keeps microsecond order and equal-time ties across batches", async () => {
    await pool.query("begin");
    try {
      const project = "01900000-0000-7000-8000-000000000097";
      await pool.query(`insert into diagnostic_events(id,time,level,source,action,subject_project_id,message,server_instance)
        select gen_random_uuid(),date_trunc('second',now())-(n/3)*interval '1 microsecond','info','server','database.restarted',$1,'m',$1 from generate_series(1,20) n`, [project]);
      const result = await exportEvents({ projectId: project }, { limit: 17, batchSize: 4 });
      const ids = []; for await (const row of result.rows) ids.push(row.id);
      const expected = (await pool.query("select id from diagnostic_events where subject_project_id=$1 order by time desc,id desc limit 17",[project])).rows.reverse().map(row=>row.id);
      expect({ count: result.count, cut: result.cut, ids }).toEqual({ count: 17, cut: true, ids: expected });
      // Below the cap: everything, oldest first, no cut.
      const all = await exportEvents({ projectId: project }, { limit: 50, batchSize: 6 });
      const allIds = []; for await (const row of all.rows) allIds.push(row.id);
      const everything = (await pool.query("select id from diagnostic_events where subject_project_id=$1 order by time asc,id asc",[project])).rows.map(row=>row.id);
      expect({ count: all.count, cut: all.cut, ids: allIds }).toEqual({ count: 20, cut: false, ids: everything });
    } finally { await pool.query("rollback"); }
  });
  it("export emits the counted snapshot range when newer rows arrive before or during the download", async () => {
    await pool.query("begin");
    try {
      const project = "01900000-0000-7000-8000-000000000095";
      const insert = (from: number, to: number, offset: string) => pool.query(`insert into diagnostic_events(id,time,level,source,action,subject_project_id,message,server_instance)
        select gen_random_uuid(),now()+$2::interval-n*interval '1 millisecond','info','server','database.restarted',$1,'m',$1 from generate_series($3::int,$4::int) n`, [project, offset, from, to]);
      await insert(1, 10, "0 seconds");
      const expected = (await pool.query("select id from diagnostic_events where subject_project_id=$1 order by time desc,id desc limit 8",[project])).rows.reverse().map(row=>row.id);
      const result = await exportEvents({ projectId: project }, { limit: 8, batchSize: 3 });
      await insert(1, 5, "1 second");
      const ids = []; for await (const row of result.rows) { ids.push(row.id); if (ids.length === 3) await insert(1, 5, "2 seconds"); }
      expect({ count: result.count, cut: result.cut, ids }).toEqual({ count: 8, cut: true, ids: expected });
    } finally { await pool.query("rollback"); }
  });
  it("export route streams the headers and body of the service", async () => {
    await pool.query("begin");
    try {
      const project = "01900000-0000-7000-8000-000000000096";
      await pool.query(`insert into diagnostic_events(id,time,level,source,action,subject_project_id,message,server_instance)
        select gen_random_uuid(),now()-n*interval '1 millisecond','warning','server','database.restarted',$1,'Database restart detected.',$1 from generate_series(1,50001) n`, [project]);
      const { GET } = await import("@/app/api/diagnostics/export/route");
      const response = await GET(new Request(`http://localhost/api/diagnostics/export?projectId=${project}&level=warning,info&level=error`));
      expect(response.status).toBe(200);
      expect(response.headers.get("Content-Type")).toBe("text/plain; charset=utf-8");
      expect(response.headers.get("Cache-Control")).toBe("no-store");
      expect(response.headers.get("X-Diagnostics-Count")).toBe("50000");
      expect(response.headers.get("X-Diagnostics-Cut")).toBe("50000");
      expect(response.headers.get("Content-Disposition")).toMatch(/^attachment; filename="scopesigma-diagnostics-\d{8}T\d{6}Z\.txt"$/);
      expect(response.body).toBeInstanceOf(ReadableStream);
      const text = await response.text(); expect(text.endsWith("\n")).toBe(true);
      const rows = text.trim().split("\n").map(line => JSON.parse(line));
      const expected = (await pool.query("select id from diagnostic_events where subject_project_id=$1 order by time desc,id desc limit 50000",[project])).rows.reverse().map(row=>row.id);
      expect(rows.map(row => row.id)).toEqual(expected);
      const small = await GET(new Request(`http://localhost/api/diagnostics/export?projectId=${project}&from=${encodeURIComponent(new Date(Date.now()-60000).toISOString())}&to=2000-01-02T00:00:00Z`));
      expect(small.headers.get("X-Diagnostics-Count")).toBe("0"); expect(small.headers.has("X-Diagnostics-Cut")).toBe(false); expect(await small.text()).toBe("");
    } finally { await pool.query("rollback"); }
  }, 30000);
  it("validates filter/cursor input", async () => {
    for (const suffix of ["?level=secret", "?source=unknown", "?unexpected=value", "?projectId=bad", "?from=bad", "?cursor=bad"]) expect(eventQuerySchema.safeParse(diagnosticsQueryInput(new URL(`http://localhost/api/diagnostics/events${suffix}`).searchParams)).success).toBe(false);
  });
  it("filters and pages newest first while excluding expired rows on every read", async () => {
    await pool.query("begin");
    try {
      const project = "01900000-0000-7000-8000-000000000099";
      await pool.query(`insert into diagnostic_events(id,time,level,source,action,subject_project_id,message,server_instance)
        select gen_random_uuid(),now()-n*interval '1 microsecond','warning','server','database.restarted',$1,'Database restart detected.',$1 from generate_series(1,205) n`, [project]);
      await pool.query(`insert into diagnostic_events(id,time,level,source,action,subject_project_id,message,server_instance)
        values(gen_random_uuid(),now()-interval '8 days','warning','server','database.restarted',$1,'Database restart detected.',$1)`, [project]);
      const url = `http://localhost/api/diagnostics/events?level=warning,info&level=error&source=server&action=database.&projectId=${project}`;
      const first = await readEvents(eventQuerySchema.parse(diagnosticsQueryInput(new URL(url).searchParams))); expect(first.events).toHaveLength(200); expect(first.cursor).not.toBeNull();
      expect(first.events[0]).toMatchObject({ projectId: project });
      expect(first.events[0]).not.toHaveProperty("subject_project_id");
      const second = await readEvents(eventQuerySchema.parse(diagnosticsQueryInput(new URL(`${url}&cursor=${encodeURIComponent(first.cursor!)}`).searchParams))); expect(second.events).toHaveLength(5); expect(second.cursor).toBeNull();
      expect(new Set([...first.events,...second.events].map(row=>row.id)).size).toBe(205);
      const ordered = [...first.events, ...second.events];
      // The cursor preserves microseconds that pg's Date parser truncates.
      const expectedIds = (await pool.query("select id from diagnostic_events where subject_project_id=$1 and time >= now()-interval '7 days' order by time desc,id desc", [project])).rows.map(row => row.id);
      expect(ordered.map(row => row.id)).toEqual(expectedIds);
      expect((await readEvents(eventQuerySchema.parse(diagnosticsQueryInput(new URL(url+"&from=2000-01-01T00:00:00Z&to=2000-01-02T00:00:00Z").searchParams)))).events).toEqual([]);
      expect(await readStatus()).toMatchObject({ verbose: { on: false } });
    } finally { await pool.query("rollback"); }
  });
});

it("status endpoint retains memory fields during outage", async()=>{
 const { GET }=await import("@/app/api/diagnostics/status/route");
 const spy=vi.spyOn(dbClient,"getDatabasePool").mockImplementation(()=>{throw Error("offline");});
 try {const response=await GET(new Request("http://localhost/api/diagnostics/status"));expect(response.status).toBe(200);expect(await response.json()).toMatchObject({serverStartedAt:expect.any(String),databaseStartedAt:null,verbose:{on:false}});}finally{spy.mockRestore();}
});

it("retains the last successfully read restart through an outage", async () => {
  const restart = {at:new Date(123),detectedAt:new Date(456)};
  const query = vi.fn().mockResolvedValueOnce({rows:[restart]}).mockRejectedValueOnce(Error("offline")).mockResolvedValueOnce({rows:[]});
  const spy=vi.spyOn(dbClient,"getDatabasePool").mockReturnValue({query} as unknown as Pool);
  try {
    expect((await readStatus()).lastDatabaseRestart).toEqual(restart);
    expect((await readStatus()).lastDatabaseRestart).toEqual(restart);
    expect((await readStatus()).lastDatabaseRestart).toBeNull();
  } finally {spy.mockRestore();}
});


it("rejects excessive repeated level filters before querying", async () => {
  const { eventQuerySchema } = await import("./read");
  expect(eventQuerySchema.safeParse({ level: Array(17).fill("error") }).success).toBe(false);
});

it("counts errors and warnings with a 24-hour and retention cutoff",async()=>{
 const {readCounts}=await import("./read");const query=vi.fn().mockResolvedValue({rows:[{error:3,warning:4}]});
 const spy=vi.spyOn(dbClient,"getDatabasePool").mockReturnValue({query} as unknown as Pool);
 try{expect(await readCounts()).toMatchObject({error:3,warning:4});expect(query.mock.calls[0]?.[0]).toContain("interval '7 days'");expect(Date.now()-Date.parse(query.mock.calls[0]?.[1][0])).toBeCloseTo(86400000,-3);
 query.mockRejectedValueOnce(Error("offline"));await expect(readCounts()).rejects.toThrow("offline");}finally{spy.mockRestore();}
});

it("counts route returns a no-store 503 on database failure",async()=>{
 const spy=vi.spyOn(dbClient,"getDatabasePool").mockImplementation(()=>{throw Error("offline");});
 try{const {GET}=await import("@/app/api/diagnostics/counts/route");const response=await GET(new Request("http://localhost/api/diagnostics/counts"));expect(response.status).toBe(503);expect(response.headers.get("Cache-Control")).toBe("no-store");expect(await response.json()).toEqual({error:{code:"DIAGNOSTICS_UNAVAILABLE"}});}finally{spy.mockRestore();}
});

it("serializes only decision-2 fields in order, with UTC timestamps and no empty fields", () => {
  const row = Object.fromEntries([...DIAGNOSTIC_FIELDS].reverse().map(key=>[key,"value"]));
  Object.assign(row,{time:new Date(0),client_time:null,detail_time:"2026-11-14T12:00:00+02:00",actor_name:"",cursor_time:"secret",unknown:"secret"});
  const line = toDiagnosticLine(row);
  expect(Object.keys(line)).toEqual(DIAGNOSTIC_FIELDS.filter(key=>key!=="client_time" && key!=="actor_name"));
  expect(line.time).toBe("1970-01-01T00:00:00.000Z");
  expect(line.detail_time).toBe("2026-11-14T10:00:00.000Z");
});
it("export rejects cursor and maps database errors", async()=>{
  const {GET}=await import("@/app/api/diagnostics/export/route");
  const spy=vi.spyOn(dbClient,"getDatabasePool").mockImplementation(()=>{throw Error("offline");});
  try {
    expect((await GET(new Request("http://localhost/api/diagnostics/export?cursor=bad"))).status).toBe(400);
    const response=await GET(new Request("http://localhost/api/diagnostics/export"));
    expect(response.status).toBe(503);expect(response.headers.get("Cache-Control")).toBe("no-store");
  } finally {spy.mockRestore();}
});

it("exports retired or unknown action names without a catalogue lookup", () => {
  const action = "retired.action";
  expect(toDiagnosticLine({ action, message: "Historic entry.", time: "2026-11-15T00:00:00Z" })).toMatchObject({ action, message: "Historic entry." });
});

it("events route rejects invalid queries before database access and preserves outage mapping", async () => {
  const { GET } = await import("@/app/api/diagnostics/events/route");
  const pool = vi.spyOn(dbClient, "getDatabasePool").mockImplementation(() => { throw Error("offline"); });
  try {
    // The last cursor matches the shape regex but holds an impossible timestamp; the route rejects it before the service.
    for (const query of ["level=secret", "source=unknown", "unexpected=value", "projectId=bad", "from=bad", "cursor=bad", `cursor=${encodeURIComponent("2026-99-99T00:00:00Z,550e8400-e29b-41d4-a716-446655440000")}`]) {
      const response = await GET(new Request(`http://localhost/api/diagnostics/events?${query}`));
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ error: { code: "INVALID_REQUEST" } });
    }
    expect(pool).not.toHaveBeenCalled();
    const response = await GET(new Request("http://localhost/api/diagnostics/events"));
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: { code: "DIAGNOSTICS_UNAVAILABLE" } });
  } finally { pool.mockRestore(); }
});

it("diagnosis export logs exactly one sanitized error after its first line and errors the consumer", async () => {
  const read = await import("./read"), { diagnostics } = await import("./index");
  const { GET } = await import("@/app/api/diagnostics/export/route");
  const failure = Object.assign(new Error("private database connection"), { code: "08006", stack: "Error: private\n at rows (/app/src/export.ts:1:2)" });
  async function* rows() { yield { action: "server.started" }; throw failure; }
  const service = vi.spyOn(read, "exportEvents").mockResolvedValue({ count: 2, cut: false, rows: rows() });
  const error = vi.spyOn(diagnostics, "error").mockImplementation(() => {});
  try {
    const response = await GET(new Request("http://localhost/api/diagnostics/export", { headers: { "X-Request-Id": "export-test" } }));
    expect(response.status).toBe(200);
    const reader = response.body!.getReader();
    expect(new TextDecoder().decode((await reader.read()).value)).toBe('{"action":"server.started"}\n');
    await expect(reader.read()).rejects.toBe(failure);
    await expect(reader.read()).rejects.toBe(failure);
    expect(error).toHaveBeenCalledExactlyOnceWith({ action: "http.request", http_route: "/api/diagnostics/export",
      http_method: "GET", http_status: 200, outcome: "failed", request_id: "export-test",
      error: { name: "Error", code: "08006", stack: "at rows (src/export.ts:1:2)" } });
    expect(JSON.stringify(error.mock.calls)).not.toContain("private");
  } finally { service.mockRestore(); error.mockRestore(); }
});

it("diagnosis export cancellation closes the generator without logging an error", async () => {
  const read = await import("./read"), { diagnostics } = await import("./index");
  const { GET } = await import("@/app/api/diagnostics/export/route");
  const closed = vi.fn();
  async function* rows() { try { while (true) yield { action: "server.started" }; } finally { closed(); } }
  const service = vi.spyOn(read, "exportEvents").mockResolvedValue({ count: 2, cut: false, rows: rows() });
  const error = vi.spyOn(diagnostics, "error").mockImplementation(() => {});
  try {
    const response = await GET(new Request("http://localhost/api/diagnostics/export"));
    const reader = response.body!.getReader();
    await reader.read(); await reader.cancel();
    expect(closed).toHaveBeenCalledOnce(); expect(error).not.toHaveBeenCalled();
  } finally { service.mockRestore(); error.mockRestore(); }
});
