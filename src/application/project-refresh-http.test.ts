import { describe, expect, it, vi } from "vitest";
import { handleProjectRefresh, projectRefreshResponse } from "./project-refresh-http";
import { IMPORT_BODY_LIMIT } from "./project-import-http";
import { newUuidV7 } from "@/shared/uuid";
const projectId = newUuidV7();
const headers = { "content-type": "application/json", "X-ScopeSigma-Actor-Key": newUuidV7(), "X-ScopeSigma-Actor-Name": "Refresh%20tester" };
const db = vi.fn(() => { throw new Error("Database must not be used"); });
function request(body = "{}", extra = {}) { return new Request(`http://localhost/api/projects/${projectId}/refresh/preview`, { method: "POST", headers: { ...headers, "content-length": String(Buffer.byteLength(body)), ...extra }, body }); }
describe("project refresh HTTP boundary", () => {
  it.each(["preview", "commit"] as const)("requires named actor, JSON and same origin for %s", async command => {
    for (const [extra, status] of [[{ "X-ScopeSigma-Actor-Key": "" }, 400], [{ "content-type": "text/plain" }, 415], [{ origin: "http://elsewhere" }, 403]] as const) expect((await handleProjectRefresh(db, request("{}", extra), projectId, command)).status).toBe(status);
    expect(db).not.toHaveBeenCalled();
  });
  it.each(["preview", "commit"] as const)("requires known Content-Length for %s", async command => {
    const req = request(); req.headers.delete("content-length"); const response = await handleProjectRefresh(db, req, projectId, command);
    expect(response.status).toBe(411); expect(await response.json()).toMatchObject({ error: { code: "REFRESH_LENGTH_REQUIRED" } }); expect(req.bodyUsed).toBe(false);
  });
  it("rejects an oversized declared body before reading", async () => {
    const req = request("{}", { "content-length": String(IMPORT_BODY_LIMIT + 1) }), response = await handleProjectRefresh(db, req, projectId, "preview");
    expect(response.status).toBe(413); expect(await response.json()).toMatchObject({ error: { code: "REFRESH_BODY_TOO_LARGE" } }); expect(req.bodyUsed).toBe(false);
  });
  it("rejects malformed UTF-8/JSON at the body boundary", async () => {
    const req = new Request("http://localhost", { method: "POST", headers: { ...headers, "content-length": "1" }, body: new Uint8Array([255]) });
    expect((await handleProjectRefresh(db, req, projectId, "preview")).status).toBe(400);
    expect((await handleProjectRefresh(db, request("{"), projectId, "preview")).status).toBe(400);
  });
  it.each([
    ["22003", "The proposed values conflict with the project rules."],
    ["54000", "A value in the file is too long to store."],
  ])("maps Postgres %s to 422", async (code, message) => {
    const response = await projectRefreshResponse(async () => { throw new Error("wrapped", { cause: { code } }); });
    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({ error: { code: "VALIDATION_FAILED", retryable: false, message: expect.stringContaining(message) } });
  });
  it("maps a database availability failure to retryable 503", async () => {
    const response = await projectRefreshResponse(async () => { throw Object.assign(new Error("unavailable"), { code: "53300" }); });
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ error: { code: "REFRESH_UNAVAILABLE", retryable: true } });
  });
  it("maps an unexpected service SyntaxError to 500", async () => {
    const response = await projectRefreshResponse(async () => { throw new SyntaxError("bug"); }); expect(response.status).toBe(500); expect(await response.json()).toMatchObject({ error: { code: "REFRESH_FAILED", retryable: false } });
  });
});

it("refuses the million-null refresh before any database query with HTTP 422", async () => {
  const database = vi.fn(() => ({} as import("@/db/client").ScopeSigmaDatabase));
  const content = JSON.stringify({ format: "scopesigma.project-transfer", formatVersion: "1.1", project: { code: "PROBE", name: "Probe" }, tags: Array(1_000_000).fill(null) });
  const response = await handleProjectRefresh(database, request(JSON.stringify({ content })), projectId, "preview");
  expect(response.status).toBe(422); expect(response.headers.get("cache-control")).toBe("no-store");
  expect(await response.text()).toContain("E13:/budget");
});

it.each(["wide-phases", "truncated-schema"] as const)("refuses %s before refresh presentation or database reads", kind => {
  const raw = kind === "wide-phases" ? { phases: Array(2_000_000).fill(null) } : { tags: Array(49_999).fill(null) };
  const content = JSON.stringify({ format: "scopesigma.project-transfer", formatVersion: "1.1", project: { code: "PROBE", name: "Probe" }, ...raw });
  const database = vi.fn(() => ({} as import("@/db/client").ScopeSigmaDatabase));
  return handleProjectRefresh(database, request(JSON.stringify({ content })), projectId, "preview").then(async response => {
    const text = await response.text();
    expect(response.status).toBe(422); expect(text).toContain("E13:");
    expect(text).toContain(kind === "wide-phases" ? "File exceeds its transfer size limits." : "too many problems to list");
  });
});
