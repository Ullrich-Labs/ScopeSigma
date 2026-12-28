import { afterEach, describe, expect, it, vi } from "vitest";
import { allRouteMethods } from "./auth/access-route-fixtures";
import { diagnostics } from "./diagnostics";
import * as database from "@/db/client";
import { ApplicationError } from "./errors";
import * as signIn from "@/config/sign-in";
import * as entra from "./auth/entra";
import { sessionCookie } from "./auth/session";
import { backupDownloadResponse } from "./backup-download-http";
import { createBackupDownload, createBackupDownloadArchive } from "./backup-download-service";
import { withDiagnostics } from "./diagnostics/http";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import path from "node:path";
import { newUuidV7 } from "@/shared/uuid";
import { BackupOperationalError, createBackup, readVerifiedBackup } from "../../scripts/ops/database-recovery";

// #235 contract: the status, error code and retryability of every browser write route per failure
// scenario, recorded at the base revision before the request guard and error envelope replaced the
// per-route copies. Intended differences from that base: an unexpected error is a non-retryable
// 500 (was a retryable 503), and a declared Content-Length above a reader's limit is refused before
// reading with that reader's 413 code. Entra-only routes answer 404 in local mode. The backup row's
// 500s are the missing database configuration of this test environment, an unexpected failure.
const id = "1b377cb6-3e49-44e5-a084-a5363288bc53";
const actor = { "X-ScopeSigma-Actor-Key": id, "X-ScopeSigma-Actor-Name": "Tester" };
const json = { "Content-Type": "application/json" };
// Every scenario replaces the database: a sentinel shows which requests get past the guard and body checks.
const reached = () => { throw new ApplicationError({ code: "DATABASE_REACHED", httpStatus: 418, message: "Synthetic sentinel." }); };
const scenarios: [string, { headers: Record<string, string>; body: string; database?: () => never }][] = [
  ["crossOrigin", { headers: { ...json, ...actor, Origin: "http://foreign.example" }, body: "{}" }],
  ["notJson", { headers: { "Content-Type": "text/plain", ...actor }, body: "{}" }],
  ["noActor", { headers: json, body: "{}" }],
  ["syntax", { headers: { ...json, ...actor, "Content-Length": "1" }, body: "{" }],
  ["declaredTooLarge", { headers: { ...json, ...actor, "Content-Length": "20971520" }, body: "{}" }],
  ["databaseDown", { headers: { ...json, ...actor }, body: "{}", database: () => { throw Object.assign(new Error("connect ECONNREFUSED private"), { code: "ECONNREFUSED" }); } }],
  ["unexpected", { headers: { ...json, ...actor }, body: "{}", database: () => { throw new TypeError("private programming error"); } }],
];
// Per route: one "<status> <code> <retryable>" entry per scenario, in the order above.
const expected: Record<string, string[]> = {
  "POST /api/admin/projects/[projectId]/access/[grantId]/revoke": ["404 NOT_FOUND false", "404 NOT_FOUND false", "404 NOT_FOUND false", "404 NOT_FOUND false", "404 NOT_FOUND false", "404 NOT_FOUND false", "404 NOT_FOUND false"],
  "POST /api/admin/projects/[projectId]/access/[grantId]/role": ["404 NOT_FOUND false", "404 NOT_FOUND false", "404 NOT_FOUND false", "404 NOT_FOUND false", "404 NOT_FOUND false", "404 NOT_FOUND false", "404 NOT_FOUND false"],
  "POST /api/admin/projects/[projectId]/access": ["404 NOT_FOUND false", "404 NOT_FOUND false", "404 NOT_FOUND false", "404 NOT_FOUND false", "404 NOT_FOUND false", "404 NOT_FOUND false", "404 NOT_FOUND false"],
  "POST /api/admin/projects/[projectId]/purge": ["403 ADMIN_ORIGIN_REJECTED false", "415 ADMIN_JSON_REQUIRED false", "403 ADMIN_DISABLED false", "403 ADMIN_DISABLED false", "403 ADMIN_DISABLED false", "403 ADMIN_DISABLED false", "403 ADMIN_DISABLED false"],
  "PUT /api/admin/company-logo": ["403 ADMIN_REQUIRED false", "403 ADMIN_REQUIRED false", "403 ADMIN_REQUIRED false", "403 ADMIN_REQUIRED false", "403 ADMIN_REQUIRED false", "403 ADMIN_REQUIRED false", "403 ADMIN_REQUIRED false"],
  "DELETE /api/admin/company-logo": ["403 ADMIN_REQUIRED false", "403 ADMIN_REQUIRED false", "403 ADMIN_REQUIRED false", "403 ADMIN_REQUIRED false", "403 ADMIN_REQUIRED false", "403 ADMIN_REQUIRED false", "403 ADMIN_REQUIRED false"],
  "POST /api/admin/session": ["403 ADMIN_ORIGIN_REJECTED false", "415 ADMIN_JSON_REQUIRED false", "400 INVALID_REQUEST false", "400 INVALID_REQUEST false", "413 ADMIN_BODY_TOO_LARGE false", "400 INVALID_REQUEST false", "400 INVALID_REQUEST false"],
  "DELETE /api/admin/session": ["403 ADMIN_ORIGIN_REJECTED false", "415 ADMIN_JSON_REQUIRED false", "403 ADMIN_DISABLED false", "403 ADMIN_DISABLED false", "403 ADMIN_DISABLED false", "403 ADMIN_DISABLED false", "403 ADMIN_DISABLED false"],
  "POST /api/admin/users/[userId]/admin": ["404 NOT_FOUND false", "404 NOT_FOUND false", "404 NOT_FOUND false", "404 NOT_FOUND false", "404 NOT_FOUND false", "404 NOT_FOUND false", "404 NOT_FOUND false"],
  "POST /api/auth/sign-out": ["404 NOT_FOUND false", "404 NOT_FOUND false", "404 NOT_FOUND false", "404 NOT_FOUND false", "404 NOT_FOUND false", "404 NOT_FOUND false", "404 NOT_FOUND false"],
  "POST /api/backups/download": ["403 BACKUP_ORIGIN_REJECTED false", "415 BACKUP_JSON_REQUIRED false", "500 INTERNAL_ERROR false", "400 INVALID_BACKUP_REQUEST false", "413 BACKUP_REQUEST_TOO_LARGE false", "500 INTERNAL_ERROR false", "500 INTERNAL_ERROR false"],
  "POST /api/calculators": ["403 EDITING_ORIGIN_REJECTED false", "415 EDITING_JSON_REQUIRED false", "400 INVALID_ACTOR false", "400 INVALID_REQUEST false", "413 CALCULATOR_TOO_LARGE false", "400 INVALID_REQUEST false", "400 INVALID_REQUEST false"],
  "POST /api/diagnostics/client-events": ["403 INVALID_REQUEST false", "415 INVALID_REQUEST false", "400 INVALID_REQUEST false", "400 INVALID_REQUEST false", "413 INVALID_REQUEST false", "400 INVALID_REQUEST false", "400 INVALID_REQUEST false"],
  "POST /api/diagnostics/verbose": ["403 INVALID_REQUEST false", "415 INVALID_REQUEST false", "400 INVALID_REQUEST false", "400 INVALID_REQUEST false", "413 INVALID_REQUEST false", "400 INVALID_REQUEST false", "400 INVALID_REQUEST false"],
  "POST /api/projects/[projectId]/access/[grantId]/revoke": ["404 NOT_FOUND false", "404 NOT_FOUND false", "404 NOT_FOUND false", "404 NOT_FOUND false", "404 NOT_FOUND false", "404 NOT_FOUND false", "404 NOT_FOUND false"],
  "POST /api/projects/[projectId]/access/[grantId]/role": ["404 NOT_FOUND false", "404 NOT_FOUND false", "404 NOT_FOUND false", "404 NOT_FOUND false", "404 NOT_FOUND false", "404 NOT_FOUND false", "404 NOT_FOUND false"],
  "POST /api/projects/[projectId]/access": ["404 NOT_FOUND false", "404 NOT_FOUND false", "404 NOT_FOUND false", "404 NOT_FOUND false", "404 NOT_FOUND false", "404 NOT_FOUND false", "404 NOT_FOUND false"],
  "POST /api/projects/[projectId]/baselines/preflight": ["403 BASELINE_ORIGIN_REJECTED false", "415 BASELINE_JSON_REQUIRED false", "400 INVALID_ACTOR false", "418 DATABASE_REACHED false", "418 DATABASE_REACHED false", "503 BASELINES_UNAVAILABLE true", "500 INTERNAL_ERROR false"],
  "POST /api/projects/[projectId]/baselines": ["403 BASELINE_ORIGIN_REJECTED false", "415 BASELINE_JSON_REQUIRED false", "400 INVALID_ACTOR false", "400 INVALID_REQUEST false", "413 REQUEST_BODY_TOO_LARGE false", "400 INVALID_REQUEST false", "400 INVALID_REQUEST false"],
  "POST /api/projects/[projectId]/copy/commit": ["403 EDITING_ORIGIN_REJECTED false", "415 EDITING_JSON_REQUIRED false", "400 INVALID_ACTOR false", "400 INVALID_REQUEST false", "413 REQUEST_BODY_TOO_LARGE false", "400 INVALID_REQUEST false", "400 INVALID_REQUEST false"],
  "POST /api/projects/[projectId]/copy/preview": ["403 EDITING_ORIGIN_REJECTED false", "415 EDITING_JSON_REQUIRED false", "400 INVALID_ACTOR false", "400 INVALID_REQUEST false", "413 REQUEST_BODY_TOO_LARGE false", "400 INVALID_REQUEST false", "400 INVALID_REQUEST false"],
  "POST /api/projects/[projectId]/editing": ["403 EDITING_ORIGIN_REJECTED false", "415 EDITING_JSON_REQUIRED false", "400 INVALID_ACTOR false", "400 INVALID_REQUEST false", "400 INVALID_REQUEST false", "400 INVALID_REQUEST false", "400 INVALID_REQUEST false"],
  "POST /api/projects/[projectId]/export/jira": ["403 JIRA_EXPORT_ORIGIN_REJECTED false", "415 JIRA_EXPORT_JSON_REQUIRED false", "400 INVALID_REQUEST false", "400 INVALID_REQUEST false", "413 REQUEST_BODY_TOO_LARGE false", "400 INVALID_REQUEST false", "400 INVALID_REQUEST false"],
  "POST /api/projects/[projectId]/export/msproject": ["403 MS_PROJECT_EXPORT_ORIGIN_REJECTED false", "415 MS_PROJECT_EXPORT_JSON_REQUIRED false", "400 INVALID_REQUEST false", "400 INVALID_REQUEST false", "413 REQUEST_BODY_TOO_LARGE false", "400 INVALID_REQUEST false", "400 INVALID_REQUEST false"],
  "POST /api/projects/[projectId]/jira-logged-effort/commit": ["403 JIRA_EFFORT_ORIGIN_REJECTED false", "415 JIRA_EFFORT_JSON_REQUIRED false", "400 INVALID_ACTOR false", "400 INVALID_REQUEST false", "400 INVALID_REQUEST false", "411 JIRA_EFFORT_LENGTH_REQUIRED false", "411 JIRA_EFFORT_LENGTH_REQUIRED false"],
  "POST /api/projects/[projectId]/jira-logged-effort/preview": ["403 JIRA_EFFORT_ORIGIN_REJECTED false", "415 JIRA_EFFORT_JSON_REQUIRED false", "400 INVALID_ACTOR false", "400 INVALID_REQUEST false", "400 INVALID_REQUEST false", "411 JIRA_EFFORT_LENGTH_REQUIRED false", "411 JIRA_EFFORT_LENGTH_REQUIRED false"],
  "POST /api/projects/[projectId]/refresh/commit": ["403 REFRESH_ORIGIN_REJECTED false", "415 REFRESH_JSON_REQUIRED false", "400 INVALID_ACTOR false", "400 INVALID_REQUEST false", "400 INVALID_REQUEST false", "411 REFRESH_LENGTH_REQUIRED false", "411 REFRESH_LENGTH_REQUIRED false"],
  "POST /api/projects/[projectId]/refresh/preview": ["403 REFRESH_ORIGIN_REJECTED false", "415 REFRESH_JSON_REQUIRED false", "400 INVALID_ACTOR false", "400 INVALID_REQUEST false", "418 DATABASE_REACHED false", "411 REFRESH_LENGTH_REQUIRED false", "411 REFRESH_LENGTH_REQUIRED false"],
  "POST /api/projects/[projectId]/template": ["403 EDITING_ORIGIN_REJECTED false", "415 EDITING_JSON_REQUIRED false", "400 INVALID_ACTOR false", "400 INVALID_REQUEST false", "413 REQUEST_BODY_TOO_LARGE false", "400 INVALID_REQUEST false", "400 INVALID_REQUEST false"],
  "POST /api/projects/[projectId]/visibility": ["403 EDITING_ORIGIN_REJECTED false", "415 EDITING_JSON_REQUIRED false", "400 INVALID_ACTOR false", "400 INVALID_REQUEST false", "413 REQUEST_BODY_TOO_LARGE false", "400 INVALID_REQUEST false", "400 INVALID_REQUEST false"],
  "POST /api/projects/import/commit": ["403 IMPORT_ORIGIN_REJECTED false", "415 IMPORT_JSON_REQUIRED false", "400 INVALID_ACTOR false", "400 INVALID_REQUEST false", "400 INVALID_REQUEST false", "411 IMPORT_LENGTH_REQUIRED false", "411 IMPORT_LENGTH_REQUIRED false"],
  "POST /api/projects/import/preview": ["403 IMPORT_ORIGIN_REJECTED false", "415 IMPORT_JSON_REQUIRED false", "400 INVALID_ACTOR false", "400 INVALID_REQUEST false", "400 INVALID_REQUEST false", "411 IMPORT_LENGTH_REQUIRED false", "411 IMPORT_LENGTH_REQUIRED false"],
  "POST /api/projects": ["403 PROJECT_CREATE_ORIGIN_REJECTED false", "415 PROJECT_CREATE_JSON_REQUIRED false", "400 INVALID_ACTOR false", "400 INVALID_REQUEST false", "413 REQUEST_BODY_TOO_LARGE false", "400 INVALID_REQUEST false", "400 INVALID_REQUEST false"],
  "POST /api/tour/practice-projects": ["403 BASELINE_ORIGIN_REJECTED false", "415 BASELINE_JSON_REQUIRED false", "400 INVALID_ACTOR false", "400 INVALID_REQUEST false", "413 REQUEST_BODY_TOO_LARGE false", "503 BASELINES_UNAVAILABLE true", "500 INTERNAL_ERROR false"],
};

// Route wrappers capture `getDatabase` when their module loads, so one spy per export is installed
// before any route import and stays for the whole file; each case only switches what it does.
let failDatabase: () => never = reached;
vi.spyOn(database, "getDatabase").mockImplementation(() => failDatabase());
vi.spyOn(database, "getDatabasePool").mockImplementation(() => failDatabase());
const readSettings = signIn.readSignInConfiguration;
let signedIn: ReturnType<typeof readSettings> | undefined;
vi.spyOn(signIn, "readSignInConfiguration").mockImplementation(() => signedIn ?? readSettings());
vi.spyOn(entra, "discoverEntra").mockRejectedValue(new Error("synthetic offline provider"));
vi.spyOn(diagnostics, "warn").mockImplementation(() => undefined);
vi.spyOn(diagnostics, "info").mockImplementation(() => undefined);
const logged = vi.spyOn(diagnostics, "error").mockImplementation(() => undefined);
afterEach(() => { failDatabase = reached; signedIn = undefined; logged.mockClear(); });

async function respond(file: string, method: string, scenario: (typeof scenarios)[number][1]) {
  const route = await import(/* @vite-ignore */ "../../src/app/" + file) as Record<string, (request: Request, context: unknown) => Promise<Response>>;
  failDatabase = scenario.database ?? reached;
  const request = new Request("http://localhost/api/contract", { method, headers: { Host: "localhost", ...scenario.headers }, body: scenario.body });
  return route[method]!(request, { params: Promise.resolve({ projectId: id, grantId: id, userId: id }) });
}

describe("write route contract (#235)", () => {
  const routes = allRouteMethods().filter(row => ["POST", "PUT", "PATCH", "DELETE"].includes(row.method));

  it("covers every write route", () => {
    expect(routes.map(({ method, path }) => `${method} ${path}`).sort()).toEqual(Object.keys(expected).sort());
  });

  it.each(routes.map(row => [`${row.method} ${row.path}`, row] as const))("%s keeps its status, code and retryability", async (key, { file, method }) => {
    const observed: string[] = [];
    for (const [, scenario] of scenarios) {
      const response = await respond(file, method, scenario);
      const text = await response.text();
      const error = (JSON.parse(text) as { error?: { code?: string; retryable?: boolean } }).error;
      expect(text).not.toContain("private");
      expect(response.headers.get("cache-control")).toBe("no-store");
      observed.push(`${response.status} ${error?.code ?? "-"} ${String(error?.retryable ?? "-")}`);
    }
    expect(observed).toEqual(expected[key]);
  });

  it("reports an unexpected error as a non-retryable 500 with an error-level diagnosis event", async () => {
    const response = await respond("api/tour/practice-projects/route.ts", "POST", scenarios.find(([name]) => name === "unexpected")![1]);
    expect([response.status, await response.json()]).toEqual([500, { error: { code: "INTERNAL_ERROR", message: "The request could not be completed. Try again.", retryable: false } }]);
    expect(logged).toHaveBeenCalledWith(expect.objectContaining({ action: "http.request", http_status: 500, outcome: "failed",
      error: expect.objectContaining({ name: "TypeError" }) }));
  });
});

// Signed-in (Entra) mode reaches the access checks, the signed-in wrapper and session writes that
// local mode disables. Each write route must answer database loss with a retryable 503 and an
// unexpected error with a non-retryable 500 and an error-level diagnosis event, or reject earlier
// (an empty body fails the schema of calculators, project creation and import commit first).
const publicOrigin = "https://scopesigma.example";
const entraSettings = { mode: "entra", tenantId: id, clientId: id, clientSecret: "synthetic-secret-synthetic-secret-0000", publicOrigin,
  authority: `https://login.example/${id}/v2.0`, issuer: `https://login.example/${id}/v2.0`, allowGuests: false } as const;
const entraScenarios = {
  databaseDown: () => { throw Object.assign(new Error("connect ECONNREFUSED private"), { code: "ECONNREFUSED" }); },
  unexpected: () => { throw new TypeError("private programming error"); },
};
const entraExpected: Record<string, [string, string]> = {
  "POST /api/admin/projects/[projectId]/access/[grantId]/revoke": ["503 ACCESS_UNAVAILABLE true", "500 INTERNAL_ERROR false +event"],
  "POST /api/admin/projects/[projectId]/access/[grantId]/role": ["503 ACCESS_UNAVAILABLE true", "500 INTERNAL_ERROR false +event"],
  "POST /api/admin/projects/[projectId]/access": ["503 ACCESS_UNAVAILABLE true", "500 INTERNAL_ERROR false +event"],
  "POST /api/admin/projects/[projectId]/purge": ["503 ACCESS_UNAVAILABLE true", "500 INTERNAL_ERROR false +event"],
  "PUT /api/admin/company-logo": ["503 ACCESS_UNAVAILABLE true", "500 INTERNAL_ERROR false +event"],
  "DELETE /api/admin/company-logo": ["503 ACCESS_UNAVAILABLE true", "500 INTERNAL_ERROR false +event"],
  "POST /api/admin/session": ["503 ACCESS_UNAVAILABLE true", "500 INTERNAL_ERROR false +event"],
  "DELETE /api/admin/session": ["503 ACCESS_UNAVAILABLE true", "500 INTERNAL_ERROR false +event"],
  "POST /api/admin/users/[userId]/admin": ["503 ACCESS_UNAVAILABLE true", "500 INTERNAL_ERROR false +event"],
  "POST /api/auth/sign-out": ["503 SIGN_IN_UNAVAILABLE true", "500 INTERNAL_ERROR false +event"],
  "POST /api/backups/download": ["503 ACCESS_UNAVAILABLE true", "500 INTERNAL_ERROR false +event"],
  "POST /api/calculators": ["400 INVALID_REQUEST false", "400 INVALID_REQUEST false"],
  "POST /api/diagnostics/client-events": ["503 SIGN_IN_UNAVAILABLE true", "500 INTERNAL_ERROR false +event"],
  "POST /api/diagnostics/verbose": ["503 ACCESS_UNAVAILABLE true", "500 INTERNAL_ERROR false +event"],
  "POST /api/projects/[projectId]/access/[grantId]/revoke": ["503 ACCESS_UNAVAILABLE true", "500 INTERNAL_ERROR false +event"],
  "POST /api/projects/[projectId]/access/[grantId]/role": ["503 ACCESS_UNAVAILABLE true", "500 INTERNAL_ERROR false +event"],
  "POST /api/projects/[projectId]/access": ["503 ACCESS_UNAVAILABLE true", "500 INTERNAL_ERROR false +event"],
  "POST /api/projects/[projectId]/baselines/preflight": ["503 ACCESS_UNAVAILABLE true", "500 INTERNAL_ERROR false +event"],
  "POST /api/projects/[projectId]/baselines": ["503 ACCESS_UNAVAILABLE true", "500 INTERNAL_ERROR false +event"],
  "POST /api/projects/[projectId]/copy/commit": ["503 ACCESS_UNAVAILABLE true", "500 INTERNAL_ERROR false +event"],
  "POST /api/projects/[projectId]/copy/preview": ["503 ACCESS_UNAVAILABLE true", "500 INTERNAL_ERROR false +event"],
  "POST /api/projects/[projectId]/export/jira": ["503 ACCESS_UNAVAILABLE true", "500 INTERNAL_ERROR false +event"],
  "POST /api/projects/[projectId]/export/msproject": ["503 ACCESS_UNAVAILABLE true", "500 INTERNAL_ERROR false +event"],
  "POST /api/projects/[projectId]/editing": ["503 ACCESS_UNAVAILABLE true", "500 INTERNAL_ERROR false +event"],
  "POST /api/projects/[projectId]/jira-logged-effort/commit": ["503 ACCESS_UNAVAILABLE true", "500 INTERNAL_ERROR false +event"],
  "POST /api/projects/[projectId]/jira-logged-effort/preview": ["503 ACCESS_UNAVAILABLE true", "500 INTERNAL_ERROR false +event"],
  "POST /api/projects/[projectId]/refresh/commit": ["503 ACCESS_UNAVAILABLE true", "500 INTERNAL_ERROR false +event"],
  "POST /api/projects/[projectId]/refresh/preview": ["503 ACCESS_UNAVAILABLE true", "500 INTERNAL_ERROR false +event"],
  "POST /api/projects/[projectId]/template": ["503 ACCESS_UNAVAILABLE true", "500 INTERNAL_ERROR false +event"],
  "POST /api/projects/[projectId]/visibility": ["503 ACCESS_UNAVAILABLE true", "500 INTERNAL_ERROR false +event"],
  "POST /api/projects/import/commit": ["400 INVALID_REQUEST false", "400 INVALID_REQUEST false"],
  "POST /api/projects/import/preview": ["503 IMPORT_UNAVAILABLE true", "500 IMPORT_FAILED false +event"],
  "POST /api/projects": ["400 INVALID_REQUEST false", "400 INVALID_REQUEST false"],
  "POST /api/tour/practice-projects": ["503 BASELINES_UNAVAILABLE true", "500 INTERNAL_ERROR false +event"],
};

describe("write route contract in signed-in mode (#235)", () => {
  const routes = allRouteMethods().filter(row => ["POST", "PUT", "PATCH", "DELETE"].includes(row.method));

  it.each(routes.map(row => [`${row.method} ${row.path}`, row] as const))("%s maps database loss and unexpected errors through the envelope", async (key, { file, method }) => {
    const route = await import(/* @vite-ignore */ "../../src/app/" + file) as Record<string, (request: Request, context: unknown) => Promise<Response>>;
    const observed: string[] = [];
    for (const failure of Object.values(entraScenarios)) {
      signedIn = entraSettings;
      failDatabase = failure;
      logged.mockClear();
      const request = new Request("http://localhost/api/contract", { method, body: "{}",
        headers: { Host: "localhost", Origin: publicOrigin, ...json, "Content-Length": "2", Cookie: `${sessionCookie}=synthetic-session-token` } });
      const response = await route[method]!(request, { params: Promise.resolve({ projectId: id, grantId: id, userId: id }) });
      const text = await response.text();
      const error = (JSON.parse(text) as { error?: { code?: string; retryable?: boolean } }).error;
      expect(text).not.toContain("private");
      expect(response.headers.get("cache-control")).toBe("no-store");
      // "+event": the request's error-level diagnosis event carries the sanitized unexpected error.
      const event = logged.mock.calls.some(([input]) => input.http_status === 500 && (input.error as { name?: string } | undefined)?.name === "TypeError");
      observed.push(`${response.status} ${error?.code ?? "-"} ${String(error?.retryable ?? "-")}${event ? " +event" : ""}`);
    }
    expect(observed).toEqual(entraExpected[key]);
  });
});

describe("sign-out request guard in signed-in mode (#235)", () => {
  it.each([
    ["no Origin", { "Content-Type": "application/json" }, "403 SIGN_OUT_ORIGIN_REJECTED false"],
    ["a foreign Origin", { Origin: "https://foreign.example", "Content-Type": "application/json" }, "403 SIGN_OUT_ORIGIN_REJECTED false"],
    ["a cross-site fetch", { Origin: publicOrigin, "Sec-Fetch-Site": "cross-site", "Content-Type": "application/json" }, "403 SIGN_OUT_ORIGIN_REJECTED false"],
    ["a non-JSON body", { Origin: publicOrigin, "Content-Type": "text/plain" }, "415 SIGN_OUT_JSON_REQUIRED false"],
  ] as const)("refuses %s before touching the session", async (_, headers, expectedResult) => {
    signedIn = entraSettings;
    failDatabase = entraScenarios.unexpected;
    const { POST: signOut } = await import("@/app/api/auth/sign-out/route");
    const response = await signOut(new Request("http://localhost/api/auth/sign-out", { method: "POST", body: "{}", headers: { Host: "localhost", ...headers } }));
    const error = (await response.json() as { error: { code: string; retryable: boolean } }).error;
    expect([`${response.status} ${error.code} ${String(error.retryable)}`, response.headers.get("cache-control")]).toEqual([expectedResult, "no-store"]);
  });
});

describe("backup preparation failures (#235)", () => {
  const request = () => new Request("http://localhost/api/backups/download", { method: "POST", body: "{}", headers: { Host: "localhost", ...json } });
  it("keeps operational preparation failures retryable and answers a programming error with a non-retryable 500", async () => {
    const operational = await backupDownloadResponse(request(), async () => { throw Object.assign(new Error("private pg_dump failed"), { code: "ENOSPC" }); });
    expect([operational.status, operational.headers.get("retry-after"), (await operational.json()).error]).toEqual([503, "10", expect.objectContaining({ code: "BACKUP_UNAVAILABLE", retryable: true })]);
    // Node's argument-validation error carries a string code but is a defect (round 3 reproduction).
    for (const nodeDefect of [Object.assign(new TypeError("private invalid argument"), { code: "ERR_INVALID_ARG_TYPE" }), Object.assign(new Error("private"), { code: "ERR_INVALID_STATE" }), Object.assign(new Error("private"), { code: "ENOENT" }), Object.assign(new Error("private"), { code: "42P01" })]) {
      const download = withDiagnostics("/api/backups/download", (incoming: Request) => backupDownloadResponse(incoming, async () => { throw nodeDefect; }));
      logged.mockClear();
      const response = await download(request());
      expect([response.status, response.headers.get("retry-after"), (await response.json()).error]).toEqual([500, null, expect.objectContaining({ code: "INTERNAL_ERROR", retryable: false })]);
      expect(logged).toHaveBeenCalledWith(expect.objectContaining({ action: "http.request", http_status: 500, error: expect.objectContaining({ name: nodeDefect.name }) }));
    }
    const defect = await backupDownloadResponse(request(), async () => { throw new TypeError("private programming error"); });
    const text = await defect.text();
    expect([defect.status, defect.headers.get("retry-after"), JSON.parse(text).error]).toEqual([500, null, { code: "INTERNAL_ERROR", message: "The request could not be completed. Try again.", retryable: false }]);
    expect(text).not.toContain("private");
  });

  it("answers a packaging defect inside the real preparation service with a 500 and a diagnosis event", async () => {
    const root = path.resolve(".tmp/write-route-contract");
    await mkdir(root, { recursive: true });
    const directory = await mkdtemp(path.join(root, "backup-"));
    const dumpPath = path.join(directory, `scopesigma-2026-10-03T12-00-00-000Z-${newUuidV7()}.dump`), metadataPath = `${dumpPath}.json`;
    await writeFile(dumpPath, "PGDMP synthetic"); await writeFile(metadataPath, "{}");
    const prepare = () => createBackupDownload({ DATABASE_URL: "postgresql://synthetic:synthetic@postgres/synthetic", BACKUP_DIRECTORY: directory }, {
      capture: async () => ({ dumpPath, metadataPath }) as Awaited<ReturnType<typeof createBackup>>,
      verify: async () => ({ backup: { filename: path.basename(dumpPath) }, createdAt: "2026-10-03T12:00:00.000Z" }) as Awaited<ReturnType<typeof readVerifiedBackup>>,
      archive: async () => { throw new TypeError("private programming error"); },
    });
    const download = withDiagnostics("/api/backups/download", (request: Request) => backupDownloadResponse(request, prepare));
    const response = await download(request());
    const text = await response.text();
    expect([response.status, response.headers.get("retry-after"), JSON.parse(text).error]).toEqual([500, null, { code: "INTERNAL_ERROR", message: "The request could not be completed. Try again.", retryable: false }]);
    expect(text).not.toContain("private");
    expect(logged).toHaveBeenCalledWith(expect.objectContaining({ action: "http.request", http_status: 500, error: expect.objectContaining({ name: "TypeError" }) }));
    const operational = await backupDownloadResponse(request(), () => createBackupDownload({ DATABASE_URL: "postgresql://synthetic:synthetic@postgres/synthetic", BACKUP_DIRECTORY: directory }, {
      capture: async () => { throw new BackupOperationalError("private pg_dump failed (exit 1)"); }, verify: readVerifiedBackup, archive: createBackupDownloadArchive }));
    expect([operational.status, (await operational.json()).error]).toEqual([503, expect.objectContaining({ code: "BACKUP_UNAVAILABLE", retryable: true })]);
  });
});
