import { describe, expect, it } from "vitest";
import { z } from "zod";
import { adminResponse } from "@/application/admin-http";
import { baselineResponse } from "@/application/baseline-http";
import { editingResponse } from "@/application/editing-http";
import { ApplicationError, isDatabaseUnavailable, isPostgresValidationError } from "@/application/errors";
import { classifyHttpError, httpErrorResponse, UNEXPECTED_ERROR } from "@/application/http-error-envelope";
import { plainError } from "@/shared/plain-language";
import { guardWriteRequest, WRITE_SURFACES } from "@/application/http-request-guard";
import { parseJsonBytes, readRequestBytes } from "@/application/json-body";
import { projectCreateResponse } from "@/application/project-create-http";
import { projectImportResponse } from "@/application/project-import-http";
import { projectRefreshResponse } from "@/application/project-refresh-http";
import { isCrossOriginRequest } from "@/application/request-origin";
import { workspaceResponse } from "@/application/workspace-http";

// Synthetic node-postgres/Drizzle shapes: Drizzle wraps the driver error in `cause`.
const wrapped = (code: string, extra: Record<string, unknown> = {}) => Object.assign(new Error("Failed query: insert ..."), { cause: Object.assign(new Error("private database detail"), { code, ...extra }) });
const body = async (response: Response) => (await response.json()) as { error: { code: string; message: string; retryable: boolean; details?: unknown } };

describe("PostgreSQL validation classification", () => {
  it.each(["22021", "23505", "54000"])("treats SQLSTATE %s as a validation failure", code => {
    expect(isPostgresValidationError({ code })).toBe(true);
    expect(isPostgresValidationError(wrapped(code))).toBe(true);
  });
  it.each(["57P01", "42P01", undefined])("does not treat %s as a validation failure", code => {
    expect(isPostgresValidationError(code === undefined ? new Error("boom") : { code })).toBe(false);
  });
});

describe("database availability classification", () => {
  it.each([
    ["wrapped transaction rollback SQLSTATE", wrapped("40001"), true],
    ["explicit crash shutdown SQLSTATE", { code: "57P02" }, true],
    ["OS broken pipe error", { code: "EPIPE" }, true],
    ["wrapped driver socket failure without a code", new Error("Failed query", { cause: new Error("Connection terminated unexpectedly") }), true],
    ["unrelated error containing the socket text", new Error("Unexpected error: Connection terminated unexpectedly"), false],
    ["too many connections SQLSTATE", { code: "53300" }, true],
    ["OS connection refused error", { code: "ECONNREFUSED" }, true],
    ["OS connection timeout error", { code: "ETIMEDOUT" }, true],
  ] as const)("classifies database availability: %s", (_label, error, unavailable) => {
    expect(isDatabaseUnavailable(error)).toBe(unavailable);
  });
});

describe("project creation HTTP error mapping", () => {
  it.each([
    ["unhandled duplicate key", wrapped("23505", { constraint: "some_unhandled_unique" }), "Check the code and name"],
    ["index row too large", wrapped("54000"), "too long to store"],
  ])("maps a database %s to a non-retryable 422 instead of a retryable 503", async (_label, error, message) => {
    const response = await projectCreateResponse(async () => { throw error; });
    expect(response.status).toBe(422);
    const failure = await body(response);
    expect(failure.error).toMatchObject({ code: "VALIDATION_FAILED", retryable: false, message: expect.stringContaining(message) });
    expect(JSON.stringify(failure)).not.toContain("private database detail");
  });

  it("keeps database loss retryable and reports unexpected failures as a non-retryable 500 without leaking details", async () => {
    const response = await projectCreateResponse(async () => { throw Object.assign(new Error("postgres://user:secret@db/scopesigma"), { code: "ECONNREFUSED" }); });
    expect(response.status).toBe(503);
    const text = await response.text();
    expect(JSON.parse(text).error).toEqual({ code: "PROJECT_CREATE_UNAVAILABLE", retryable: true,
      message: "The project could not be created. Check the database connection and retry with the same form." });
    expect(text).not.toContain("secret");
    const unexpected = await projectCreateResponse(async () => { throw new Error("postgres://user:secret@db/scopesigma"); });
    const unexpectedText = await unexpected.text();
    expect([unexpected.status, JSON.parse(unexpectedText).error]).toEqual([500, { code: "INTERNAL_ERROR", retryable: false, message: "The request could not be completed. Try again." }]);
    expect(unexpectedText).not.toContain("secret");
  });

  it("keeps explicit application, Zod and JSON syntax failures", async () => {
    const conflict = await projectCreateResponse(async () => { throw new ApplicationError({ code: "PROJECT_CODE_EXISTS", httpStatus: 409, message: "Taken." }); });
    expect([conflict.status, (await body(conflict)).error.code]).toEqual([409, "PROJECT_CODE_EXISTS"]);
    const invalid = await projectCreateResponse(async () => z.strictObject({ code: z.string() }).parse({ code: 1 }));
    expect([invalid.status, (await body(invalid)).error.code]).toEqual([400, "INVALID_REQUEST"]);
    const syntax = await projectCreateResponse(async () => JSON.parse("{"));
    expect(await body(syntax)).toMatchObject({ error: { code: "INVALID_REQUEST", message: "The project creation request is not valid JSON." } });
    const ok = await projectCreateResponse(async () => ({ projectId: "p" }));
    expect([ok.status, ok.headers.get("cache-control"), await ok.json()]).toEqual([200, "no-store", { projectId: "p" }]);
  });
});

describe("baseline HTTP error mapping", () => {
  it.each([["23514", "The request conflicts with the project rules."], ["54000", "too long to store"]])(
    "maps database validation SQLSTATE %s to a non-retryable 422 with neutral text", async (code, message) => {
      const response = await baselineResponse(async () => { throw wrapped(code); });
      expect(response.status).toBe(422);
      const failure = await body(response);
      expect(failure.error).toMatchObject({ code: "VALIDATION_FAILED", retryable: false, message: expect.stringContaining(message) });
      expect(failure.error.message).not.toContain("version label");
      expect(failure.error.details).toBeUndefined();
      expect(JSON.stringify(failure)).not.toContain("private database detail");
    });

  it("uses a caller's validation text (baseline creation) for 22/23 but not for 54000", async () => {
    const custom = await body(await baselineResponse(async () => { throw wrapped("23514"); }, "Custom rule text."));
    expect(custom.error.message).toBe("Custom rule text.");
    expect((await body(await baselineResponse(async () => { throw wrapped("54000"); }, "Custom rule text."))).error.message).toContain("too long to store");
  });

  it("keeps unavailable failures retryable 503, unexpected failures a non-retryable 500, and explicit failures unchanged", async () => {
    const response = await baselineResponse(async () => { throw wrapped("57P01"); });
    expect([response.status, (await body(response)).error]).toEqual([503, { code: "BASELINES_UNAVAILABLE", retryable: true, message: "Baselines are unavailable. Check the database connection and retry." }]);
    const unexpected = await baselineResponse(async () => { throw new Error("boom"); });
    expect([unexpected.status, (await body(unexpected)).error]).toEqual([500, { code: "INTERNAL_ERROR", retryable: false, message: "The request could not be completed. Try again." }]);
    const stale = await baselineResponse(async () => { throw new ApplicationError({ code: "STALE_REVISION", httpStatus: 409, message: "Changed.", details: { currentSequence: 3 } }); });
    expect([stale.status, await body(stale)]).toEqual([409, { error: { code: "STALE_REVISION", message: "Changed.", retryable: false, details: { currentSequence: 3 } } }]);
    const invalid = await baselineResponse(async () => z.uuid().parse("x"));
    expect([invalid.status, (await body(invalid)).error.code]).toEqual([400, "INVALID_REQUEST"]);
  });
});

describe("one error envelope for every surface (#235)", () => {
  const surfaces = [
    ["editing", editingResponse, "EDITING_UNAVAILABLE", "INTERNAL_ERROR"], ["baseline", baselineResponse, "BASELINES_UNAVAILABLE", "INTERNAL_ERROR"],
    ["workspace", workspaceResponse, "WORKSPACE_UNAVAILABLE", "INTERNAL_ERROR"], ["admin", adminResponse, "ADMIN_UNAVAILABLE", "INTERNAL_ERROR"],
    ["project creation", projectCreateResponse, "PROJECT_CREATE_UNAVAILABLE", "INTERNAL_ERROR"],
    ["import", projectImportResponse, "IMPORT_UNAVAILABLE", "IMPORT_FAILED"], ["refresh", projectRefreshResponse, "REFRESH_UNAVAILABLE", "REFRESH_FAILED"],
  ] as const;
  it.each(surfaces)("%s answers an unexpected error with a non-retryable 500 and database loss with a retryable 503", async (_, respond, unavailable, unexpected) => {
    for (const error of [new TypeError("private detail"), new RangeError("private detail"), { private: "detail" }]) {
      const response = await respond(async () => { throw error; });
      const text = await response.text();
      expect([response.status, JSON.parse(text).error]).toEqual([500, expect.objectContaining({ code: unexpected, retryable: false })]);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(text).not.toContain("private");
    }
    const lost = await respond(async () => { throw wrapped("08006"); });
    expect([lost.status, (await body(lost)).error]).toEqual([503, expect.objectContaining({ code: unavailable, retryable: true })]);
  });

  it("maps in a fixed order: statement timeout, explicit error, schema, syntax, validation, unavailability, unexpected", () => {
    const policy = { invalid: "Bad.", syntax: "Not JSON.", validation: "Rule.", unavailable: { code: "X_UNAVAILABLE", message: "Down." } };
    const classify = (error: unknown) => { const failure = classifyHttpError(error, policy); return [failure.httpStatus, failure.code, failure.retryable, failure.message]; };
    expect(classify(wrapped("57014"))).toEqual([503, "DATABASE_TIMEOUT", false, "That took longer than the 15-second database limit. Try again later."]);
    expect(classify(wrapped("57014"))[3]).toBe(plainError({ code: "DATABASE_TIMEOUT" }));
    expect(classify(new ApplicationError({ code: "OWN", httpStatus: 409, message: "Own." }))).toEqual([409, "OWN", false, "Own."]);
    expect(classify(z.uuid().safeParse("x").error)).toEqual([400, "INVALID_REQUEST", false, "Bad."]);
    expect(classify(new SyntaxError("x"))).toEqual([400, "INVALID_REQUEST", false, "Not JSON."]);
    expect(classify(wrapped("23505"))).toEqual([422, "VALIDATION_FAILED", false, "Rule."]);
    expect(classify(wrapped("54000"))).toEqual([422, "VALIDATION_FAILED", false, "A value is too long to store. Shorten it and retry."]);
    expect(classify(wrapped("55P03"))).toEqual([503, "X_UNAVAILABLE", true, "Down."]);
    expect(classify(wrapped("42P01"))).toEqual([500, "INTERNAL_ERROR", false, "The request could not be completed. Try again."]);
    // A surface without validation text treats 22/23 as unexpected; without schema text, Zod too.
    expect(classifyHttpError(wrapped("23505"), { unavailable: policy.unavailable })).toMatchObject({ httpStatus: 500, retryable: false });
    expect(classifyHttpError(z.uuid().safeParse("x").error, { unavailable: policy.unavailable })).toMatchObject({ httpStatus: 500, retryable: false });
    expect(classifyHttpError(new SyntaxError("x"), { ...policy, syntax: null })).toMatchObject({ httpStatus: 500 });
  });

  it("sends the client's existing INTERNAL_ERROR wording for an unexpected error", () => {
    expect(UNEXPECTED_ERROR.message).toBe(plainError({ code: "INTERNAL_ERROR" }));
  });

  it("omits details where a surface hides them and adds surface headers", async () => {
    const failure = new ApplicationError({ code: "RATE", httpStatus: 429, message: "Wait.", details: { retryAfter: 7 } });
    const shown = httpErrorResponse(failure, { headers: f => ({ "Retry-After": String(f.details?.retryAfter) }) });
    expect([shown.status, shown.headers.get("retry-after"), await shown.json()]).toEqual([429, "7", { error: { code: "RATE", message: "Wait.", retryable: false, details: { retryAfter: 7 } } }]);
    expect(await httpErrorResponse(failure, { details: false }).json()).toEqual({ error: { code: "RATE", message: "Wait.", retryable: false } });
  });
});

describe("one request guard for every write surface (#235)", () => {
  const actor = { "X-ScopeSigma-Actor-Key": "1b377cb6-3e49-44e5-a084-a5363288bc53", "X-ScopeSigma-Actor-Name": "Tester" };
  const request = (headers: Record<string, string>, body?: BodyInit, url = "http://localhost/api/x") =>
    new Request(url, { method: "POST", headers: { Host: "localhost", "Content-Type": "application/json", ...actor, ...headers }, body, duplex: "half" } as RequestInit);
  const rejected = (run: () => void) => { try { run(); return "accepted"; } catch (error) { return error instanceof ApplicationError ? `${error.httpStatus} ${error.code}` : String(error); } };

  it.each([["baseline", "BASELINE"], ["editing", "EDITING"], ["projectCreate", "PROJECT_CREATE"], ["import", "IMPORT"], ["refresh", "REFRESH"], ["admin", "ADMIN"], ["backup", "BACKUP"]] as const)(
    "%s checks origin, then JSON, then the actor where required", (surface, prefix) => {
      expect(rejected(() => guardWriteRequest(request({ Origin: "http://foreign.example", "Content-Type": "text/plain" }), surface))).toBe(`403 ${prefix}_ORIGIN_REJECTED`);
      expect(rejected(() => guardWriteRequest(request({ "Sec-Fetch-Site": "same-site" }), surface))).toBe(`403 ${prefix}_ORIGIN_REJECTED`);
      expect(rejected(() => guardWriteRequest(request({ "Content-Type": "text/plain", "X-ScopeSigma-Actor-Name": "" }), surface))).toBe(`415 ${prefix}_JSON_REQUIRED`);
      const noActor = new Request("http://localhost/api/x", { method: "POST", headers: { Host: "localhost", "Content-Type": "application/json; charset=utf-8" } });
      expect(rejected(() => guardWriteRequest(noActor, surface))).toBe(WRITE_SURFACES[surface].actor ? "400 INVALID_ACTOR" : "accepted");
      expect(rejected(() => guardWriteRequest(request({ Origin: "http://localhost" }), surface))).toBe("accepted");
    });

  it("checks the Host allowlist first on admin and backup", () => {
    expect(rejected(() => guardWriteRequest(request({ Host: "foreign.invalid", Origin: "http://foreign.example" }), "admin"))).toBe("403 HOST_REJECTED");
    expect(rejected(() => guardWriteRequest(request({ Host: "foreign.invalid" }), "backup"))).toBe("403 BACKUP_HOST_REJECTED");
    expect(rejected(() => guardWriteRequest(request({ Host: "foreign.invalid" }), "editing"))).toBe("accepted");
  });

  it("compares serialized origins: explicit default ports match, credentials and opaque origins do not", () => {
    expect(isCrossOriginRequest(request({ Host: "localhost:80", Origin: "http://localhost" }))).toBe(false);
    expect(isCrossOriginRequest(request({ Origin: "http://localhost:80" }))).toBe(false);
    for (const origin of ["http://user:pass@localhost", "null", "https://localhost", "http://localhost:3001", ":invalid"]) expect(isCrossOriginRequest(request({ Origin: origin })), origin).toBe(true);
  });

  it("bounds bodies by declared and streamed size, requires a length where asked and decodes strict UTF-8", async () => {
    const tooLarge = () => new ApplicationError({ code: "BIG", httpStatus: 413, message: "Big." });
    const declared = request({ "Content-Length": "11" }, "{}");
    await expect(readRequestBytes(declared, { limit: 10, tooLarge })).rejects.toMatchObject({ code: "BIG" });
    expect(declared.bodyUsed).toBe(false);
    await expect(readRequestBytes(request({ "Content-Length": "1e3" }, "{}"), { limit: 10, tooLarge })).rejects.toMatchObject({ code: "BIG" });
    let cancelled = false;
    const stream = new ReadableStream<Uint8Array>({ start(c) { c.enqueue(new Uint8Array(8)); c.enqueue(new Uint8Array(8)); }, cancel() { cancelled = true; } });
    await expect(readRequestBytes(request({}, stream), { limit: 10, tooLarge })).rejects.toMatchObject({ code: "BIG" });
    expect(cancelled).toBe(true);
    const lengthRequired = () => new ApplicationError({ code: "LENGTH", httpStatus: 411, message: "Length." });
    await expect(readRequestBytes(request({}, new ReadableStream()), { limit: 10, tooLarge, lengthRequired })).rejects.toMatchObject({ code: "LENGTH" });
    const undeclared = { limit: 4, error: () => new ApplicationError({ code: "UNDECLARED", httpStatus: 411, message: "Declare." }) };
    await expect(readRequestBytes(request({}, new ReadableStream({ start(c) { c.enqueue(new Uint8Array(5)); c.close(); } })), { limit: 10, tooLarge, undeclared })).rejects.toMatchObject({ code: "UNDECLARED" });
    expect(await readRequestBytes(request({ "Content-Length": "5" }, "12345"), { limit: 10, tooLarge, undeclared })).toHaveLength(5);
    expect(parseJsonBytes(new TextEncoder().encode('{"a":"ä"}'))).toEqual({ a: "ä" });
    expect(() => parseJsonBytes(new Uint8Array([0x7b, 0xff, 0x7d]))).toThrow(SyntaxError);
    expect(() => parseJsonBytes(new Uint8Array(0))).toThrow(SyntaxError);
  });
});
