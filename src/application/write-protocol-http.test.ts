import { describe, expect, it } from "vitest";
import { ProjectLockTimeoutError } from "./errors";
import { editingResponse } from "./editing-http";
import { baselineResponse } from "./baseline-http";
import { projectRefreshResponse } from "./project-refresh-http";
import { projectImportResponse } from "./project-import-http";
import { projectCreateResponse } from "./project-create-http";
import { adminResponse } from "./admin-http";

describe("write-protocol HTTP timeout contract", () => {
  it.each([
    ["editing (also visibility)", editingResponse], ["baseline (also preflight)", baselineResponse],
    ["refresh", projectRefreshResponse], ["import", projectImportResponse], ["purge admin", adminResponse],
  ] as const)("%s preserves retryable HTTP 503", async (_, respond) => {
    const response = await respond(async () => { throw new ProjectLockTimeoutError("project"); });
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ error: { code: "PROJECT_LOCK_TIMEOUT", retryable: true } });
    expect(response.headers.get("Cache-Control")).toBe("no-store");
  });
});

describe("N9 connection-loss HTTP contract", () => {
  const failures: Error[] = ["57P01", "08006", "ECONNRESET"].map(code => Object.assign(new Error("private diagnostics"), { code }));
  failures.push(new Error("Connection terminated unexpectedly"), new Error("Connection terminated"),
    new Error("timeout exceeded when trying to connect"),
    new Error("wrapped query with private values", { cause: new Error("Connection terminated unexpectedly") }));
  it.each([
    ["editing / visibility", editingResponse], ["baseline / tour", baselineResponse],
    ["import", projectImportResponse], ["refresh", projectRefreshResponse],
    ["project creation", projectCreateResponse], ["admin", adminResponse],
  ] as const)("%s sanitizes and marks database loss retryable", async (_, respond) => {
    for (const failure of failures) {
      const response = await respond(async () => { throw failure; });
      expect(response.status).toBe(503);
      const body = await response.json();
      expect(body.error.retryable).toBe(true);
      expect(body.error.message).toEqual(expect.any(String));
      expect(JSON.stringify(body)).not.toMatch(/private|stack|terminated/i);
    }
  });
});

describe("N9 unexpected errors stay non-retryable", () => {
  it.each([["import", projectImportResponse, "IMPORT_FAILED"], ["refresh", projectRefreshResponse, "REFRESH_FAILED"]] as const)(
    "%s keeps a programming error as a sanitized 500", async (_, respond, code) => {
      const response = await respond(async () => { throw new TypeError("private detail"); });
      expect(response.status).toBe(500);
      const body = await response.json();
      expect(body.error).toMatchObject({ code, retryable: false });
      expect(JSON.stringify(body)).not.toMatch(/private/);
    });
});
