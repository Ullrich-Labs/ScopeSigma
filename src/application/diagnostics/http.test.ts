import { expect, it, vi } from "vitest";
import { withDiagnostics } from "./http";
import { diagnostics } from "./index";
it("summarizes templates and valid actors without URL/query/body content", async () => {
  const capture = vi.spyOn(diagnostics, "info").mockImplementation(() => {});
  const id = "01900000-0000-7000-8000-000000000001";
  const handler = withDiagnostics("/api/projects/[projectId]/items", async (_request: Request, _context: {params:Promise<{projectId:string}>}) => { void _request; void _context; return Response.json({ ok: true }); });
  await handler(new Request(`http://localhost/api/projects/${id}/items?q=secret-query`, { method: "POST", body: "secret-body", headers: { "X-Request-Id": id, "X-ScopeSigma-Actor-Key": id, "X-ScopeSigma-Actor-Name": "Test%20profile" } }), { params: Promise.resolve({projectId:id}) });
  expect(capture.mock.calls[0]?.[0]).toMatchObject({ http_route: "/api/projects/[projectId]/items", subject_project_id: id, actor_name: "Test profile", request_id: id, outcome: "ok", http_status: 200 });
  expect(JSON.stringify(capture.mock.calls)).not.toMatch(/secret|localhost/); capture.mockRestore();
});
it("does not fail the response if instrumentation throws", async () => {
  const capture = vi.spyOn(diagnostics, "debug").mockImplementation(() => { throw Error("sink"); });
  expect((await withDiagnostics("/api/health", async (_request:Request) => { void _request; return new Response("ok"); })(new Request("http://localhost/api/health"))).status).toBe(200); capture.mockRestore();
});

it("retains sanitized mapped application and database exceptions in request context", async () => {
  const { workspaceResponse } = await import("../workspace-http");
  const { editingResponse } = await import("../editing-http");
  const { ApplicationError } = await import("../errors");
  const { sanitizeError } = await import("./sanitizer");
  const capture = vi.spyOn(diagnostics,"error").mockImplementation(()=>{});
  try {
    for (const mapper of [workspaceResponse, editingResponse]) for (const error of [new ApplicationError({code:"PROJECT_LOCK_TIMEOUT",httpStatus:503,message:"private"}), Object.assign(new Error("private"),{code:"08006"})]) {
      error.stack="Error: private\n at run (/app/src/test.ts:1:2)\n at bad (/private.ts:1:2)\n at eval (eval at private)";
      const response=await withDiagnostics("/api/projects",async (_request:Request)=>{void _request;return mapper(async()=>{throw error;});})(new Request("http://localhost/api/projects"));
      expect(response.status).toBeGreaterThanOrEqual(500);
      expect(sanitizeError(capture.mock.lastCall?.[0].error)).toMatchObject({error_name:error.name,error_code:error.code,error_stack:"at run (src/test.ts:1:2)\n<2 frames omitted>"});
    }
  } finally { capture.mockRestore(); }
});
it("records successful polling reads at debug level", async()=>{
 const capture=vi.spyOn(diagnostics,"debug").mockImplementation(()=>{});
 try { for(const route of ["/api/health","/api/diagnostics/status"]) await withDiagnostics(route,async(_r:Request)=>{void _r;return new Response();})(new Request("http://localhost"+route)); expect(capture).toHaveBeenCalledTimes(2); } finally {capture.mockRestore();}
});

it("health 503 records sanitized database error fields", async () => {
 const db=await import("@/db/client"), env=await import("@/config/environment");
 const environment=vi.spyOn(env,"readEnvironment").mockReturnValue({DATABASE_URL:"postgres://unused"} as ReturnType<typeof env.readEnvironment>);
 const error=Object.assign(new Error("private"),{code:"08006",stack:"Error: private\n at health (src/health.ts:1:2)"});
 const pool=vi.spyOn(db,"getDatabasePool").mockImplementation(()=>{throw error;});
 const capture=vi.spyOn(diagnostics,"error").mockImplementation(()=>{});
 try {
   const {GET}=await import("@/app/api/health/route");
   expect((await GET(new Request("http://localhost/api/health"))).status).toBe(503);
   const {sanitizeError}=await import("./sanitizer");
   expect(sanitizeError(capture.mock.lastCall?.[0].error)).toEqual({error_name:"Error",error_code:"08006",error_stack:"at health (src/health.ts:1:2)"});
 } finally {environment.mockRestore();pool.mockRestore();capture.mockRestore();}
});

it("client ingestion uses debug for success and no per-request warning for 429",async()=>{
 const debug=vi.spyOn(diagnostics,"debug").mockImplementation(()=>{}),warn=vi.spyOn(diagnostics,"warn").mockImplementation(()=>{});
 try{
  for(const status of [202,429,429]){
   const response=await withDiagnostics("/api/diagnostics/client-events",async(_r:Request)=>{void _r;return new Response(null,{status});})(new Request("http://localhost/api/diagnostics/client-events"));
   expect(response.status).toBe(status);
  }
  expect(debug).toHaveBeenCalledTimes(1);expect(warn).not.toHaveBeenCalled();
 }finally{debug.mockRestore();warn.mockRestore();}
});

it("records nothing for a successful private route and a failure without the project (#744)", async () => {
  const levels = (["debug", "info", "warn", "error"] as const).map(level => vi.spyOn(diagnostics, level).mockImplementation(() => {}));
  const id = "01900000-0000-7000-8000-000000000001";
  try {
    for (const status of [200, 400, 500]) {
      const handler = withDiagnostics("/api/projects/[projectId]/export/jira", async (_request: Request, _context: {params:Promise<{projectId:string}>}) => { void _request; void _context; return new Response(null, { status }); }, { private: true });
      await handler(new Request(`http://localhost/api/projects/${id}/export/jira`, { method: "POST" }), { params: Promise.resolve({ projectId: id }) });
    }
    const calls = levels.flatMap(spy => spy.mock.calls.map(call => call[0]));
    expect(calls.map(call => call.http_status).sort()).toEqual([400, 500]);
    expect(JSON.stringify(calls)).not.toContain(id);
  } finally { levels.forEach(spy => spy.mockRestore()); }
});
