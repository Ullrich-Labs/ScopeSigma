import { describe, expect, it, vi } from "vitest";
import { handleProjectImport, IMPORT_BODY_LIMIT, readImportBody, projectImportResponse } from "./project-import-http";
import { newUuidV7 } from "@/shared/uuid";
const headers = { "content-type": "application/json", "X-ScopeSigma-Actor-Key": newUuidV7(), "X-ScopeSigma-Actor-Name": "Import%20tester" };
const db = vi.fn(() => { throw new Error("Database must not be used"); });
function request(body = "{}", extra = {}) { return new Request("http://localhost/api/projects/import/preview", { method: "POST", headers: { ...headers, "content-length": String(Buffer.byteLength(body)), ...extra }, body }); }
describe("project import HTTP boundary", () => {
  it.each(["preview", "commit"] as const)("requires actor and JSON/same-origin for %s", async kind => {
    for (const [extra, status] of [[{ "X-ScopeSigma-Actor-Key": "" }, 400], [{ "content-type": "text/plain" }, 415], [{ origin: "http://elsewhere" }, 403]] as const) expect((await handleProjectImport(db, request("{}", extra), kind)).status).toBe(status);
    expect(db).not.toHaveBeenCalled();
  });
  it.each(["preview", "commit"] as const)("requires Content-Length with structured 411 for %s", async command => {
    const req = request(); req.headers.delete("content-length");
    const response = await handleProjectImport(db, req, command);
    expect(response.status).toBe(411); expect(await response.json()).toMatchObject({ error: { code: "IMPORT_LENGTH_REQUIRED", retryable: false } }); expect(req.bodyUsed).toBe(false);
  });
  it("maps malformed UTF-8 only at body parsing to 400", async () => {
    const req = new Request("http://localhost", { method: "POST", headers: { ...headers, "content-length": "1" }, body: new Uint8Array([255]) });
    expect((await handleProjectImport(db, req, "preview")).status).toBe(400);
  });
  it.each(["23505", "54000"])("maps nested Postgres %s to nonretryable 422", async code => {
    const response = await projectImportResponse(async () => { throw new Error("wrapped", { cause: { code } }); });
    expect(response.status).toBe(422); const result = await response.json(); expect(result.error.retryable).toBe(false);
    if (code === "54000") expect(result.error.message).toBe("A value in the file is too long to store.");
  });
  it("maps a database availability failure to retryable 503", async () => {
    const response = await projectImportResponse(async () => { throw Object.assign(new Error("unavailable"), { code: "ECONNREFUSED" }); });
    expect(response.status).toBe(503); expect(await response.json()).toMatchObject({ error: { code: "IMPORT_UNAVAILABLE", retryable: true } });
  });
  it("does not label a service SyntaxError as malformed input or retryable", async () => {
    const response = await projectImportResponse(async () => { throw new SyntaxError("service bug"); });
    expect(response.status).toBe(500); expect(await response.json()).toMatchObject({ error: { code: "IMPORT_FAILED", retryable: false } });
  });
  it("rejects a declared oversized body with 413 before consuming it", async () => { const req = request("{}", { "content-length": String(IMPORT_BODY_LIMIT + 1) }); expect((await handleProjectImport(db, req, "preview")).status).toBe(413); expect(req.bodyUsed).toBe(false); });
  it("stops a stream exceeding its declared length once its bytes exceed the cap", async () => {
    let cancelled = false;
    const stream = new ReadableStream<Uint8Array>({ start(c) { c.enqueue(new Uint8Array(IMPORT_BODY_LIMIT)); c.enqueue(new Uint8Array(1)); }, cancel() { cancelled = true; } });
    const req = new Request("http://localhost", { method: "POST", headers: { "content-length": "2" }, body: stream, duplex: "half" } as RequestInit);
    await expect(readImportBody(req)).rejects.toMatchObject({ httpStatus: 413 }); expect(cancelled).toBe(true);
  });
  it("accepts an exact-cap request and rejects invalid JSON", async () => {
    expect(await readImportBody(request("{}" + " ".repeat(IMPORT_BODY_LIMIT - 2)))).toEqual({});
    const response = await handleProjectImport(db, request("{"), "preview"); expect(response.status).toBe(400); expect((await response.json()).error.code).toBe("INVALID_REQUEST");
  });
});

it("refuses the million-null transfer before any database query with HTTP 422", async () => {
  const database = vi.fn(() => ({} as import("@/db/client").ScopeSigmaDatabase));
  const content = JSON.stringify({ format: "scopesigma.project-transfer", formatVersion: "1.1", project: { code: "PROBE", name: "Probe" }, tags: Array(1_000_000).fill(null) });
  const response = await handleProjectImport(database, request(JSON.stringify({ content })), "preview");
  expect(response.status).toBe(422); expect(response.headers.get("cache-control")).toBe("no-store");
  expect(await response.text()).toContain("E13:/budget");
});
