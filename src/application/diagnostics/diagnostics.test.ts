import { describe, expect, it } from "vitest";
import { catalogue } from "./catalogue";
import { sanitizeError } from "./sanitizer";
import { DiagnosticLogger } from "./logger";

describe("diagnostic privacy and delivery", () => {
  it("declares constant catalogue messages and typed details", () => {
    for (const [action, entry] of Object.entries(catalogue)) {
      expect(action).toMatch(/^[a-z][a-z0-9]*(\.[a-z][a-z0-9_]*){1,3}$/);
      expect(typeof entry.message).toBe("string");
      expect(entry.message.length).toBeGreaterThan(0);
      expect(entry.levels.length).toBeGreaterThan(0);
      for (const [field, rule] of Object.entries(entry.details)) {
        expect(["detail_time", "detail_count", "detail_label"]).toContain(field);
        expect(["timestamp", "integer", "label"]).toContain(rule.type);
        if (rule.type === "label") expect(rule.pattern).toBeInstanceOf(RegExp);
      }
    }
  });
  it("discards error messages, forged names/codes and hostile frames", () => {
    const clean = sanitizeError({ name: "secret", code: "secret", message: "secret", stack:
      "Error: secret\n at run (src/app/test.ts:10:20)\n at stolen (https://evil.test/src/secret.ts?secret:1:2)\n at eval (eval at secret)\n at x (/_next/static/chunk.js?secret#secret:2:3)" });
    expect(clean.error_name).toBe("Error");
    expect(clean.error_code).toBeNull();
    expect(clean.error_stack).toContain("src/app/test.ts:10:20");
    expect(clean.error_stack).toContain("/_next/static/chunk.js:2:3");
    expect(clean.error_stack).toContain("2 frames omitted");
    expect(JSON.stringify(clean)).not.toContain("secret");
  });
  it("keeps safe SQLSTATE and HTTP codes", () => {
    expect(sanitizeError({ name: "TypeError", code: "23505" }).error_code).toBe("23505");
    expect(sanitizeError({ code: "409" }).error_code).toBe("409");
  });
  it("retries failed batches with original times without throwing to callers", async () => {
    let fail = true; const rows: unknown[] = [];
    const logger = new DiagnosticLogger({ now: () => 1000, write: async batch => { if (fail) throw Error("offline"); rows.push(...batch); }, stdout: () => { throw Error("broken pipe"); } });
    expect(() => logger.error({ action: "database.connection_lost" })).not.toThrow();
    await logger.flush(); expect(logger.pending).toBe(1);
    fail = false; await logger.flush(); expect(logger.pending).toBe(0);
    expect(rows).toMatchObject([{ time: new Date(1000) }]);
  });
  it("bounds warning bursts and reports admission drops once per minute", async () => {
    let now = 0; const rows: {action:string;detail_count:number|null}[] = [];
    const logger = new DiagnosticLogger({ now: () => now, stdout: () => {}, write: async batch => { rows.push(...batch); } });
    for (let i = 0; i < 700; i++) logger.warn({ action: "database.connection_lost" });
    await logger.flush(); expect(rows).toHaveLength(500);
    now = 60000; logger.info({ action: "server.started" }); await logger.flush();
    expect(rows.filter(r => r.action === "diagnostics.events_dropped")).toMatchObject([{ detail_count: 200 }]);
  });
  it("drops oldest above 5000, preserves the bound during failed flushes", async () => {
    let now = 0;
    const logger = new DiagnosticLogger({ now: () => now, stdout: () => {}, write: async () => { throw Error("offline"); } });
    for (let minute = 0; minute < 3; minute++) { now = minute * 60000; for (let i = 0; i < 2500; i++) logger.info({ action: "http.request" }); }
    expect(logger.pending).toBe(5000); await logger.flush(); expect(logger.pending).toBe(5000);
  });
});

it("normalizes trusted application hosts and server paths without keeping query values", () => {
  const clean = sanitizeError({ name: "Error", stack: "Error: secret\n at run (/app/src/app/api/test.ts:1:2)\nfn@http://localhost:3400/_next/static/chunk.js?secret=value#secret:3:4\n at bad (https://foreign.invalid/_next/static/chunk.js:3:4)" });
  expect(clean.error_stack).toContain("src/app/api/test.ts:1:2");
  expect(clean.error_stack).toContain("/_next/static/chunk.js:3:4");
  expect(clean.error_stack).toContain("1 frames omitted");
  expect(JSON.stringify(clean)).not.toMatch(/secret|localhost|foreign/);
});

it("drops all V8 multiline message lines before the first frame", () => {
  const result = sanitizeError({ stack: "Error: private\nforged@src/private-message.ts:1:2\n at run (src/real.ts:3:4)" });
  expect(result.error_stack).toBe("at run (src/real.ts:3:4)");
});
it("reports exact overflow after database recovery", async () => {
  let down = true, now = 0; const rows: {action:string;detail_count:number|null}[] = [];
  const logger = new DiagnosticLogger({now:()=>now, stdout:()=>{}, write:async batch=>{if(down) throw Error("offline"); rows.push(...batch);}});
  for(let minute=0;minute<3;minute++){now=minute*60000; for(let i=0;i<2500;i++) logger.info({action:"http.request"}); await logger.flush();}
  down=false; await logger.flush(); await logger.flush();
  expect(logger.pending).toBe(0);
  expect(rows.filter(row=>row.action==="diagnostics.events_dropped")).toMatchObject([{detail_count:2500}]);
});
it("does not store or print debug polling while verbose is off",async()=>{
 const rows:unknown[]=[], lines:string[]=[];
 const logger=new DiagnosticLogger({stdout:line=>lines.push(line),write:async batch=>{rows.push(...batch);}});
 logger.debug({action:"http.request",http_route:"/api/health"});await logger.flush();expect(rows).toEqual([]);expect(lines).toEqual([]);
});

it("preserves an exact omitted-frame count when request context is sanitized again", () => {
  const error = { stack: "Error: private\n at run (src/real.ts:1:2)\n at bad (/private/file.ts:1:2)\n at eval (eval at private)" };
  const first = sanitizeError(error);
  expect(first.error_stack).toBe("at run (src/real.ts:1:2)\n<2 frames omitted>");
  expect(sanitizeError({name:first.error_name,code:first.error_code,stack:first.error_stack})).toEqual(first);
});
it.each(["Error [ERR_X]: private", "TypeError [ERR_INVALID_ARG_TYPE]: private", "Error", "CustomError: private"])("drops frameless V8 header and forged message frames: %s", header => {
  expect(sanitizeError({stack: header + "\nforged@src/private-message.ts:1:2"}).error_stack).toBeNull();
});
