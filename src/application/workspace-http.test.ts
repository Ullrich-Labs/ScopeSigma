import { describe, expect, it } from "vitest";
import { readSequence, workspaceResponse } from "./workspace-http";
describe("Read-only workspace HTTP boundary", () => {
  it("rejects duplicate, fractional, signed, and imprecise sequences", () => {
    for (const query of ["sequence=1&sequence=2", "sequence=1.2", "sequence=-1", "sequence=1x", "sequence=9007199254740992"]) expect(() => readSequence(`http://local/scope?${query}`)).toThrow();
    expect(readSequence("http://local/scope?sequence=0")).toBe(0);
    expect(() => readSequence("http://local/scope", true))
      .toThrow(expect.objectContaining({ code: "INVALID_REQUEST", httpStatus: 400, message: "Provide one committed sequence." }));
    expect(readSequence("http://local/scope")).toBeUndefined();
  });
  it("does not disclose SQL or credentials in database errors", async () => {
    const unexpected = await workspaceResponse(async () => { throw new Error("postgres://user:secret@host SQL dump"); });
    expect([unexpected.status, await unexpected.json()]).toEqual([500, { error: { code: "INTERNAL_ERROR", message: "The request could not be completed. Try again.", retryable: false } }]);
    const result = await workspaceResponse(async () => { throw Object.assign(new Error("postgres://user:secret@host SQL dump"), { code: "ECONNRESET" }); });
    expect(result.status).toBe(503);
    expect(await result.json()).toEqual({
      error: { code: "WORKSPACE_UNAVAILABLE", message: "The workspace is unavailable. Check the database connection and retry.", retryable: true },
    });
    expect(result.headers.get("cache-control")).toBe("no-store");
  });
});
