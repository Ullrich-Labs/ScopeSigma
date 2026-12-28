import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as readLogo, PUT as uploadLogo, DELETE as removeLogo } from "@/app/api/admin/company-logo/route";
import { GET as status } from "@/app/api/admin/status/route";
import { POST as login, DELETE as leave } from "@/app/api/admin/session/route";
import { GET as directory } from "@/app/api/admin/projects/route";
import { POST as purge } from "@/app/api/admin/projects/[projectId]/purge/route";
import { AdminAccess } from "@/application/admin-session";
import * as database from "@/db/client";
import * as service from "@/application/admin-purge-service";
import { projectPurgeTables } from "@/shared/project-purge-tables";
import { newUuidV7 } from "@/shared/uuid";
vi.mock("@/config/client-address", () => ({ requestClientKey: (req: Request) => req.headers.get("x-scopesigma-client-address") ?? "unknown" }));
const shared = globalThis as typeof globalThis & { scopeSigmaAdminAccess?: AdminAccess };
const password = "Disposable correct admin password", hash = `scrypt-v1:17:8:1:${Buffer.alloc(16).toString("base64url")}:${Buffer.alloc(32).toString("base64url")}`;
const config = { SCOPESIGMA_ADMIN_PASSWORD_HASH: hash, DATABASE_URL: "postgresql://app:private@synthetic/scopesigma", PURGE_DATABASE_URL: "postgresql://purge:private@synthetic/scopesigma" };
function request(path: string, body?: unknown, token?: string, method = body === undefined ? "GET" : "POST", extra = {}) {
  return new Request(`http://localhost/api/admin/${path}`, { method, headers: { host: "localhost", "Content-Type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}), ...extra }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
}
describe("password/session admin routes", () => {
  let previous: AdminAccess | undefined;
  beforeEach(() => { previous = shared.scopeSigmaAdminAccess; shared.scopeSigmaAdminAccess = new AdminAccess(config, Date.now, async value => value === password); });
  afterEach(() => { shared.scopeSigmaAdminAccess = previous; vi.restoreAllMocks(); });
  it.each([
    [{ SCOPESIGMA_ADMIN_PASSWORD_HASH: "malformed" }, { configured: false, problem: "INVALID_PASSWORD_HASH" }],
    [config, { configured: true }],
  ])("status uses configuration only: %j", async (environment, expected) => {
    shared.scopeSigmaAdminAccess = new AdminAccess(environment);
    expect(await (await status(request("status"))).json()).toEqual(expected);
  });
  it("supports login, directory and DELETE revocation; expired tokens return 401 before DB use", async () => {
    const pool = vi.spyOn(database, "getDatabasePool").mockReturnValue({} as never), read = vi.spyOn(service, "readAdminDirectory").mockResolvedValue({ projects: [], purges: [] });
    for (const token of [undefined, "bad"]) expect((await directory(request("projects", undefined, token))).status).toBe(401);
    expect(pool).not.toHaveBeenCalled();
    const response = await login(request("session", { password })); expect(response.status).toBe(200); const { token } = await response.json();
    expect(response.headers.get("Cache-Control")).toBe("no-store"); expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect((await directory(request("projects", undefined, token))).status).toBe(200); expect(read).toHaveBeenCalledOnce();
    expect((await leave(request("session", {}, token, "DELETE"))).status).toBe(200);
    const expired = await directory(request("projects", undefined, token)); expect(await expired.json()).toMatchObject({ error: { code: "ADMIN_SESSION_EXPIRED" } });
  });
  it("third failure per client and fifth globally return 429; disabled returns 403", async () => {
    for (let index = 0; index < 3; index++) {
      const response = await login(request("session", { password: "Disposable incorrect password" }));
      expect(response.status).toBe(index < 2 ? 401 : 429);
      if (index === 2) expect(response.headers.get("Retry-After")).toBe("900");
    }
    shared.scopeSigmaAdminAccess = new AdminAccess(config, Date.now, async () => false);
    for (let index = 0; index < 5; index++) {
      const response = await login(request("session", { password: "Disposable incorrect password" }, undefined, "POST", { "x-scopesigma-client-address": `192.0.2.${index + 1}` }));
      expect(response.status).toBe(index < 4 ? 401 : 429);
      if (index === 4) expect(response.headers.get("Retry-After")).toBe("900");
    }
    shared.scopeSigmaAdminAccess = new AdminAccess({}); expect((await login(request("session", { password }))).status).toBe(403);
  });
  it("refuses local company logo access without a super-admin session", async () => {
    for (const [route, method] of [[readLogo, "GET"], [uploadLogo, "PUT"], [removeLogo, "DELETE"]] as const) {
      expect((await route(request("company-logo", undefined, undefined, method))).status).toBe(403);
    }
    const expired = await uploadLogo(request("company-logo", undefined, "bad", "PUT"));
    expect(expired.status).toBe(401);
    expect(await expired.json()).toMatchObject({ error: { code: "ADMIN_SESSION_EXPIRED" } });
  });

  it("enforces same-origin JSON on login and Leave", async () => {
    for (const route of [login, leave]) for (const headers of [{ origin: "http://foreign.invalid" }, { "Content-Type": "text/plain" }]) expect((await route(request("session", { password }, undefined, "POST", headers))).status).toBeGreaterThanOrEqual(400);
  });
  it("requires session then named actor before parsing purge inputs or creating a backup", async () => {
    const purging = vi.spyOn(service, "purgeProject"), pool = vi.spyOn(database, "getDatabasePool").mockReturnValue({} as never), connect = vi.spyOn(database, "getDatabase");
    const projectId = newUuidV7(), context = { params: Promise.resolve({ projectId }) };
    expect((await purge(request(`projects/${projectId}/purge`, {}), context)).status).toBe(401); expect(pool).not.toHaveBeenCalled();
    const { token } = await (await login(request("session", { password }))).json();
    for (const headers of [{}, { "X-ScopeSigma-Actor-Key": "invalid", "X-ScopeSigma-Actor-Name": "Author" },
      { "X-ScopeSigma-Actor-Key": newUuidV7(), "X-ScopeSigma-Actor-Name": "%20%20" }]) {
      const response = await purge(request(`projects/${projectId}/purge`, {}, token, "POST", headers), context);
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ error: { code: "INVALID_ACTOR" } });
    }
    expect(connect).not.toHaveBeenCalled(); expect(purging).not.toHaveBeenCalled();
    purging.mockResolvedValue({} as never);
    const input = { confirmCode: "TEST", expected: { changeSequence: 1, rowCounts: Object.fromEntries(projectPurgeTables.map(table => [table, 0])) } };
    expect((await purge(request(`projects/${projectId}/purge`, input, token, "POST", { "X-ScopeSigma-Actor-Key": newUuidV7(), "X-ScopeSigma-Actor-Name": "Route%20author" }), context)).status).toBe(200);
    expect(purging.mock.calls[0]?.[3]).toBeTypeOf("function");
  });
});
