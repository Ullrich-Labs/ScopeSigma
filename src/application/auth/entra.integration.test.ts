import { ProjectAccessGrantService } from "@/application/project-access";
import { ProjectService } from "@/application/project-service";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { eq } from "drizzle-orm";
import { Pool } from "pg";
import { startMockEntra } from "../../../tests/support/mock-entra/server";
import { readSignInConfiguration, signInCallbackPath } from "@/config/sign-in";
import { getDatabase, getDatabasePool } from "@/db/client";
import { users, userSessions, changeSets } from "@/db/schema/core";
import { diagnosticActor, requestActor } from "@/application/request-actor";
import { diagnostics } from "@/application/diagnostics";
import { GET as handleCallback } from "@/app/api/auth/callback/microsoft-entra-id/route";
import { POST as createProject } from "@/app/api/projects/route";
import { POST as edit } from "@/app/api/projects/[projectId]/editing/route";
import { POST as baseline } from "@/app/api/projects/[projectId]/baselines/route";
import { POST as preflight } from "@/app/api/projects/[projectId]/baselines/preflight/route";
import { POST as visibility } from "@/app/api/projects/[projectId]/visibility/route";
import { POST as importPreview } from "@/app/api/projects/import/preview/route";
import { POST as importCommit } from "@/app/api/projects/import/commit/route";
import { POST as refreshPreview } from "@/app/api/projects/[projectId]/refresh/preview/route";
import { POST as refreshCommit } from "@/app/api/projects/[projectId]/refresh/commit/route";
import { POST as practice } from "@/app/api/tour/practice-projects/route";
import { POST as calculator } from "@/app/api/calculators/route";
import { POST as backup } from "@/app/api/backups/download/route";
import { POST as verbose } from "@/app/api/diagnostics/verbose/route";
import { POST as clientEvents } from "@/app/api/diagnostics/client-events/route";
import { POST as adminLogin, DELETE as adminLogout } from "@/app/api/admin/session/route";
import { POST as purge } from "@/app/api/admin/projects/[projectId]/purge/route";
import * as adminSession from "@/application/admin-session";
import * as purgeService from "@/application/admin-purge-service";
import { projectPurgeTables } from "@/shared/project-purge-tables";
import { plcCustomerRequest } from "@/domain/calculators/plc-customer-request";
import { ApplicationError } from "@/application/errors";
import { proxy } from "@/proxy";
import { newUuidV7 } from "@/shared/uuid";
import { callbackResponse, signInResponse, signOutResponse } from "./http";
import { openTransaction, sealTransaction, signInCookie } from "./entra";
import { endEntraSessions, sessionCookie } from "./session";
import { requireDatabase } from "../../../tests/helpers/database-test";
requireDatabase(["TEST_DATABASE_URL", "APP_TEST_DATABASE_URL"]);

const origin = "http://127.0.0.1:3148";
const actorHeaders = { "X-ScopeSigma-Actor-Key": "dde59796-ecde-40d5-a561-0d19c0400301", "X-ScopeSigma-Actor-Name": "Unverified" };
let mock: Awaited<ReturnType<typeof startMockEntra>>;
let owner: Pool;
beforeAll(async () => {
  mock = await startMockEntra(origin);
  owner = new Pool({ connectionString: process.env.TEST_DATABASE_URL });
});
beforeEach(() => {
  for (const [key, value] of Object.entries(mock.environment)) vi.stubEnv(key, value);
  vi.stubEnv("DATABASE_URL", process.env.APP_TEST_DATABASE_URL);
  mock.faults.claims = { oid: newUuidV7() };
  mock.faults.signing = undefined;
  mock.faults.authorizeError = false;
});
afterEach(() => vi.unstubAllEnvs());
afterAll(async () => { await Promise.all([mock.stop(), owner.end(), getDatabasePool().end()]); });

const cookiePair = (response: Response, name: string) => response.headers.getSetCookie().find(value => value.startsWith(name + "="))?.split(";")[0];
const location = (response: Response) => response.headers.get("location")!;
const request = (path: string, cookie?: string, extra: RequestInit = {}) =>
  new Request(origin + path, { ...extra, headers: { host: new URL(origin).host, ...(cookie ? { cookie } : {}), ...extra.headers } });
const next = (path: string, cookie?: string, method = "GET", headers: Record<string, string> = {}) =>
  new NextRequest(origin + path, { method, headers: { host: new URL(origin).host, ...(cookie ? { cookie } : {}), ...headers } });

async function flow(returnTo = "/") {
  const start = await signInResponse(request(`/api/auth/sign-in?${new URLSearchParams({ returnTo })}`));
  expect(start.status).toBe(302);
  const provider = await fetch(location(start), { redirect: "manual" });
  expect(provider.status).toBe(302);
  const callback = new URL(location(provider));
  const path = callback.pathname + callback.search;
  const cookie = cookiePair(start, signInCookie)!;
  return { start, path, callback, cookie, complete: (value = cookie) => callbackResponse(request(path, value)) };
}
async function signIn() {
  const login = await flow();
  const response = await login.complete();
  expect(response.status).toBe(303);
  return { ...login, response, session: cookiePair(response, sessionCookie)! };
}
async function rejected(response: Response) {
  expect(response.status).toBe(400);
  expect(cookiePair(response, sessionCookie)).toBeUndefined();
  expect(response.headers.getSetCookie()).toEqual([expect.stringContaining("Max-Age=0")]);
  const oid = mock.faults.claims?.oid;
  if (typeof oid === "string") {
    const found = await getDatabase().select().from(users).where(eq(users.entraObjectId, oid));
    if (found.length) throw new Error("Rejected callback persisted a user.");
  }
  return response.status;
}

it("rejects missing and mismatching callback state without creating a user or session", async () => {
  const { callback, cookie } = await flow();
  callback.searchParams.delete("state");
  expect(await rejected(await callbackResponse(request(callback.pathname + callback.search, cookie)))).toBe(400);
  callback.searchParams.set("state", "different-state");
  expect(await rejected(await callbackResponse(request(callback.pathname + callback.search, cookie)))).toBe(400);
});

it("rejects missing and tampered sign-in cookies", async () => {
  const { path, cookie } = await flow();
  expect(await rejected(await callbackResponse(request(path)))).toBe(400);
  const start = signInCookie.length + 1;
  const tampered = cookie.slice(0, start) + (cookie[start] === "A" ? "B" : "A") + cookie.slice(start + 1);
  expect(await rejected(await callbackResponse(request(path, tampered)))).toBe(400);
});

it("rejects a PKCE verifier that differs from the authorization request", async () => {
  const login = await flow();
  const transaction = openTransaction(mock.secret, login.cookie.slice(signInCookie.length + 1))!;
  const cookie = signInCookie + "=" + sealTransaction(mock.secret, { ...transaction, verifier: "a".repeat(43) });
  expect(await rejected(await login.complete(cookie))).toBe(400);
});

it("rejects a replayed authorization code even with the original transaction cookie", async () => {
  const login = await signIn();
  const before = await getDatabase().select().from(userSessions);
  expect((await login.complete()).status).toBe(400);
  expect(await getDatabase().select().from(userSessions)).toHaveLength(before.length);
});

it.each([
  ["nonce mismatch", { nonce: "wrong-nonce" }],
  ["wrong issuer", { iss: "https://issuer.example.test" }],
  ["wrong audience", { aud: "different-application" }],
  ["audience array includes another application", { azp: "7cae15a9-37f1-4e23-aae8-7c19e54c1a8a", aud: ["7cae15a9-37f1-4e23-aae8-7c19e54c1a8a", "other"] }],
  ["wrong tenant", { tid: "26f3dc74-af11-4ff6-a389-c6c57955c49f" }],
  ["missing object ID", { oid: undefined }],
  ["missing tenant ID", { tid: undefined }],
  ["expired token", { exp: 1 }],
  ["wrong token version", { ver: "1.0" }],
  ["missing email and UPN", { email: undefined, preferred_username: undefined }],
])("rejects a verified callback with %s", async (_name, claims) => {
  mock.faults.claims = { ...mock.faults.claims, ...claims };
  expect(await rejected(await (await flow()).complete())).toBe(400);
});

it.each(["absent", "matches issuer"])("signs in a member without acct or sid when idp is %s", async idp => {
  mock.faults.claims = { ...mock.faults.claims, acct: undefined, sid: undefined };
  if (idp === "matches issuer") mock.faults.claims.idp = `${mock.authority}/${mock.tenantId}/v2.0`;
  const { session } = await signIn();
  expect(await requestActor(getDatabase(), request("/", session))).toMatchObject({ assurance: "ENTRA_VERIFIED" });
});

it.each([
  ["acct=1", { acct: 1 }],
  ["a guest UPN with a home email as preferred username", {
    acct: undefined, upn: "guest_example.test#EXT#@tenant.example.test",
    preferred_username: "guest@example.test", email: "guest@example.test",
  }],
  ["a guest marker in preferred_username", { acct: undefined, preferred_username: "guest_example.test#ext#@tenant.example.test" }],
  ["a guest marker in email", { acct: undefined, email: "guest_example.test#Ext#@tenant.example.test" }],
  ["an identity provider other than the token issuer", {
    acct: undefined, preferred_username: "guest@example.test", email: "guest@example.test",
    idp: "https://sts.windows.net/26f3dc74-af11-4ff6-a389-c6c57955c49f/",
  }],
])("rejects %s with a dedicated response and a diagnostic without identity or credentials", async (_name, claims) => {
  mock.faults.claims = { ...mock.faults.claims, ...claims };
  const { callback, path, cookie } = await flow();
  const requestId = newUuidV7();
  const response = await handleCallback(request(path, cookie, { headers: { "X-Request-Id": requestId } }));
  expect(response.status).toBe(403);
  expect(await response.json()).toMatchObject({ error: { code: "ENTRA_GUEST_REJECTED" } });
  expect(response.headers.getSetCookie()).toEqual([expect.stringContaining("Max-Age=0")]);
  expect(await getDatabase().select().from(users).where(eq(users.entraObjectId, mock.faults.claims!.oid as string))).toEqual([]);
  await diagnostics.flush();
  const logged = await owner.query("select to_jsonb(events) as event from diagnostic_events events where request_id = $1 and action = 'auth.guest_rejected'", [requestId]);
  expect(logged.rows).toEqual([{ event: expect.objectContaining({ outcome: "rejected", actor_key: null, actor_name: null }) }]);
  for (const secret of [callback.searchParams.get("code")!, cookie, mock.secret, "example.test"]) {
    expect(JSON.stringify(logged.rows)).not.toContain(secret);
  }
});

it("signs in a guest when guest access is explicitly enabled", async () => {
  vi.stubEnv("SCOPESIGMA_ENTRA_ALLOW_GUESTS", "true");
  mock.faults.claims!.acct = 1;
  expect((await signIn()).session).toBeDefined();
});

it.each(["none", "HS256", "unknown-kid"] as const)("rejects an ID token with %s signing", async signing => {
  mock.faults.signing = signing;
  expect(await rejected(await (await flow()).complete())).toBe(400);
});

it("handles provider-declared callback errors without falling back to local attribution", async () => {
  mock.faults.authorizeError = true;
  const response = await (await flow()).complete();
  expect(response.status).toBe(303);
  expect(location(response)).toContain("/sign-in?error=provider");
  expect(cookiePair(response, sessionCookie)).toBeUndefined();
  expect((await proxy(next("/api/projects", undefined, "POST", actorHeaders))).status).toBe(401);
});

it("returns 503 on provider outage and keeps local-header writes closed", async () => {
  vi.stubEnv("SCOPESIGMA_ENTRA_AUTHORITY", "http://127.0.0.1:1");
  expect((await signInResponse(request("/api/auth/sign-in"))).status).toBe(503);
  expect((await proxy(next("/api/projects", undefined, "POST", actorHeaders))).status).toBe(401);
});

it("sets exact cookie flags and replaces a pre-existing token", async () => {
  const { start, cookie, path } = await flow("/admin");
  const transaction = start.headers.getSetCookie()[0]!;
  expect(transaction).toContain("Max-Age=600");
  const old = sessionCookie + "=" + "t".repeat(43);
  const response = await callbackResponse(request(path, cookie + "; " + old));
  expect(response.status).toBe(303);
  expect(location(response)).toBe(origin + "/admin");
  expect(cookiePair(response, sessionCookie)).not.toBe(old);
  for (const value of [transaction, ...response.headers.getSetCookie()]) {
    expect(value).toContain("Path=/; ");
    expect(value).toContain("Secure");
    expect(value).toContain("HttpOnly");
    expect(value).toContain("SameSite=lax");
    expect(value).not.toContain("Domain=");

  }
  expect(cookiePair(response, sessionCookie)).not.toBeUndefined();
  expect(response.headers.getSetCookie().find(value => value.startsWith(sessionCookie))).not.toMatch(/Max-Age=|Expires=/);
});

it("refuses unknown and tampered opaque tokens", async () => {
  const { session } = await signIn();
  for (const cookie of [sessionCookie + "=" + "x".repeat(43), session + "x"]) {
    expect((await proxy(next("/api/projects", cookie))).status).toBe(401);
  }
});

it.each(["idle", "absolute"])("refuses a session after %s expiry", async expiry => {
  const { session } = await signIn();
  const actor = await requestActor(getDatabase(), request("/", session));
  await owner.query(expiry === "idle"
    ? "update user_sessions set last_seen_at = now() - interval '4 hours 1 second' where user_id = $1"
    : "update user_sessions set absolute_expires_at = now() - interval '1 second' where user_id = $1", [actor.userId]);
  expect((await proxy(next("/api/projects", session))).status).toBe(401);
});

it("rejects a prior session when the configured tenant changes", async () => {
  const { session } = await signIn();
  vi.stubEnv("SCOPESIGMA_ENTRA_TENANT_ID", newUuidV7());
  expect((await proxy(next("/api/projects", session))).status).toBe(401);
});

it("signs out, clears the cookie, and prevents subsequent use of the ended token", async () => {
  const { session } = await signIn();
  const actor = await requestActor(getDatabase(), request("/", session));
  const logout = await signOutResponse(request("/api/auth/sign-out", session,
    { method: "POST", headers: { origin, "Content-Type": "application/json" }, body: "{}" }));
  expect(logout.status).toBe(200);
  expect(logout.headers.getSetCookie()).toEqual([expect.stringContaining("Max-Age=0")]);
  expect(new URL((await logout.json()).endSessionUrl).searchParams.get("post_logout_redirect_uri")).toBe(origin + "/signed-out");
  const [ended] = await getDatabase().select().from(userSessions).where(eq(userSessions.userId, actor.userId));
  expect(ended).toMatchObject({ endReason: "SIGNED_OUT", endedAt: expect.any(Date) });
  expect((await proxy(next("/api/projects", session))).status).toBe(401);
});

it("revokes sessions with the provider's front-channel SID", async () => {
  mock.faults.claims!.sid = "unique-front-channel-sid";
  const { session } = await signIn();
  const actor = await requestActor(getDatabase(), request("/", session));
  const config = readSignInConfiguration();
  if (config.mode !== "entra") throw new Error("Expected Entra");
  await endEntraSessions(getDatabase(), config.tenantId, "unique-front-channel-sid");
  expect((await proxy(next("/api/projects", session))).status).toBe(401);
  expect((await getDatabase().select().from(userSessions).where(eq(userSessions.userId, actor.userId)))[0]?.endReason)
    .toBe("FRONT_CHANNEL");
});

it("permits activity on an active session and keeps its end state and last activity immutable once ended", async () => {
  const { session } = await signIn();
  const { userId } = await requestActor(getDatabase(), request("/", session));
  const db = getDatabase();
  const [original] = await db.select().from(userSessions).where(eq(userSessions.userId, userId));
  const row = eq(userSessions.id, original!.id);
  const lastSeenAt = new Date(original!.lastSeenAt.getTime() + 1_000);
  const endedAt = new Date(lastSeenAt.getTime() + 1_000);
  await db.update(userSessions).set({ lastSeenAt }).where(row);
  await db.update(userSessions).set({ endedAt, endReason: "SIGNED_OUT" }).where(row);
  for (const change of [
    { lastSeenAt: endedAt }, { endedAt: null, endReason: null },
    { endedAt: new Date(endedAt.getTime() + 1_000) }, { endReason: "FRONT_CHANNEL" },
  ] as const) {
    await expect(db.update(userSessions).set(change).where(row)).rejects.toMatchObject({ cause: { code: "55000" } });
  }
  expect(await db.select().from(userSessions).where(row)).toEqual([
    expect.objectContaining({ lastSeenAt, endedAt, endReason: "SIGNED_OUT" }),
  ]);
  expect((await proxy(next("/api/projects", session))).status).toBe(401);
});

it("rejects legacy headers with a valid session and returns 401 without a session", async () => {
  const { session } = await signIn();
  await expect(requestActor(getDatabase(), request("/", session, { headers: actorHeaders })))
    .rejects.toMatchObject({ code: "LOCAL_ACTOR_REJECTED", httpStatus: 400 });
  await expect(requestActor(getDatabase(), request("/", undefined, { headers: actorHeaders })))
    .rejects.toMatchObject({ code: "SIGN_IN_REQUIRED", httpStatus: 401 });
});

it("records a project's Change Set with the verified session user and assurance", async () => {
  const { session } = await signIn();
  const actor = await requestActor(getDatabase(), request("/", session));
  const data = { name: "Synthetic Entra project", code: "ENTRA-TICKET599", requestId: newUuidV7() };
  const created = await createProject(request("/api/projects", session,
    { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) }));
  expect(created.status).toBe(200);
  const { projectId } = await created.json();
  expect(await getDatabase().select().from(changeSets).where(eq(changeSets.projectId, projectId)))
    .toEqual([expect.objectContaining({ createdBy: actor.userId, actorAssurance: "ENTRA_VERIFIED" })]);
});

it("resolves the signed-in actor on every write route, including previews and operational requests", async () => {
  const { session } = await signIn();
  const db = getDatabase();
  const actor = await requestActor(db, request("/", session));
  const access = { mode: "entra", userId: actor.userId } as const;
  const { projectId: id } = await new ProjectService(db, { access }).createProject({
    requestId: newUuidV7(), actor, code: "SEED-ENTRA-BOUNDARY", name: "Synthetic access fixture",
  });
  await new ProjectAccessGrantService(db).grantAdmin(actor.userId, {
    ...await new ProjectService(db).ensureLocalUser({ externalKey: "entra-access-test-operator", name: "Synthetic operator" }),
    assurance: "LOCAL_UNVERIFIED",
  });
  const project = `/api/projects/${id}`;
  const context = { params: Promise.resolve({ projectId: id }) };
  const transfer = { requestId: newUuidV7(), content: "{}", sha256: "0".repeat(64), fingerprint: "0".repeat(64),
    acknowledgedWarningIds: [], changeSet: { reasonCode: "OTHER", internalReason: "Synthetic attribution verification" } };
  const rows = Object.fromEntries(projectPurgeTables.map(table => [table, 0]));
  const routes = [
    ["/api/projects", createProject, { code: "ENTRA-BOUNDARY", name: "Synthetic boundary", requestId: newUuidV7() }],
    [project + "/editing", edit, { action: "changeSet.create", requestId: newUuidV7(), code: "TEST",
      reasonCode: "OTHER", internalReason: "Synthetic boundary", customerExplanation: null }],
    [project + "/baselines", baseline, { name: "Synthetic baseline", observedSequence: 0 }],
    [project + "/baselines/preflight", preflight, {}],
    [project + "/visibility", visibility, { requestId: newUuidV7(), hidden: true, expectedHidden: false }],
    ["/api/projects/import/preview", importPreview, { content: "{}" }],
    ["/api/projects/import/commit", importCommit, { ...transfer, code: "SYNTHETIC", name: "Synthetic import" }],
    [project + "/refresh/preview", refreshPreview, { content: "{}" }],
    [project + "/refresh/commit", refreshCommit, { ...transfer, observedSequence: 0, resolutions: {} }],
    ["/api/tour/practice-projects", practice, {}],
    ["/api/calculators", calculator, { action: "create", requestId: newUuidV7(), version: "1", definition: plcCustomerRequest }],
    ["/api/backups/download", backup, { invalidBody: true }],
    ["/api/diagnostics/client-events", clientEvents, {}],
    ["/api/diagnostics/verbose", verbose, { on: false }],
    ["/api/admin/session", adminLogin, {}],
    ["/api/admin/session", adminLogout, {}, "DELETE"],
    [`/api/admin/projects/${id}/purge`, purge, { confirmCode: "SYNTHETIC", expected: { changeSequence: 0, rowCounts: rows } }],
  ] as const;
  const adminLease = vi.spyOn(adminSession, "requireAdminSession").mockReturnValue({
    assertValid: () => {}, complete: () => {}, revoke: () => {},
  });
  const purgeBoundary = vi.spyOn(purgeService, "purgeProject").mockImplementation(async (_pool, _id, _body, _check, resolveActor) => {
    const supplied = await resolveActor();
    if (supplied.userId !== actor.userId) throw new Error("Purge did not receive the signed-in user.");
    throw new ApplicationError({ code: "FIXTURE_STOP", message: "Synthetic purge boundary.", httpStatus: 409 });
  });
  try {
    for (const [path, handle, body, method = "POST"] of routes) {
      const unauthenticated = await proxy(next(path, undefined, method, actorHeaders));
      expect(unauthenticated.status, path).toBe(401);
      const spoofed = await proxy(next(path, session, method, actorHeaders));
      expect(spoofed.status, path).toBe(400);
      expect(await spoofed.json(), path).toMatchObject({ error: { code: "LOCAL_ACTOR_REJECTED" } });
      const json = JSON.stringify(body);
      const signedIn = request(path, session, { method, headers: {
        "Content-Type": "application/json", "Content-Length": String(Buffer.byteLength(json)),
      }, body: json });
      await handle(signedIn, context);
      expect(diagnosticActor(signedIn), path).toMatchObject({ actor_key: actor.userId, actor_name: "Synthetic Entra Member" });
    }
  } finally {
    adminLease.mockRestore();
    purgeBoundary.mockRestore();
  }
});

it("upserts one user on concurrent first sign-ins and normalizes the email and UPN fallback", async () => {
  const [first, second] = await Promise.all([signIn(), signIn()]);
  expect(first.session).not.toBe(second.session);
  const db = getDatabase();
  const oid = mock.faults.claims!.oid as string;
  expect(await db.select().from(users).where(eq(users.entraObjectId, oid)))
    .toEqual([expect.objectContaining({ email: "member@example.test", emailSource: "email" })]);
  mock.faults.claims = { oid, email: undefined, name: "Changed display name" };
  await signIn();
  expect(await db.select().from(users).where(eq(users.entraObjectId, oid)))
    .toEqual([expect.objectContaining({ email: "upn@example.test", emailSource: "upn", name: "Synthetic Entra Member" })]);
});

it.each([
  ["empty", ""],
  ["null", null],
  ["whitespace", "   "],
])("#626 falls back to preferred_username when the UPN claim is %s", async (_kind, upn) => {
  const oid = newUuidV7();
  mock.faults.claims = { oid, email: undefined, upn, preferred_username: "Fallback@Example.test" };
  await signIn();
  const [profile] = await getDatabase().select().from(users).where(eq(users.entraObjectId, oid));
  expect(profile).toMatchObject({ email: "fallback@example.test", emailSource: "upn", upn: "fallback@example.test" });
});

it.each([
  ["empty", "", false],
  ["null", null, false],
  ["whitespace", "   ", false],
  ["guest", null, true],
])("#626 preserves invitation eligibility on sign-in with %s claims", async (_kind, upn, guest) => {
  const { session } = await signIn();
  const db = getDatabase();
  const actor = await requestActor(db, request("/", session));
  const access = { mode: "entra", userId: actor.userId } as const;
  const { projectId } = await new ProjectService(db, { access }).createProject({
    requestId: newUuidV7(), code: `INVITATION-${newUuidV7()}`, name: "Invitation claim fixture", actor,
  });
  const grants = new ProjectAccessGrantService(db);
  const suffix = newUuidV7();
  const email = `invited-email-${suffix}@example.test`;
  const preferred = `invited-upn-${suffix}@example.test`;
  const emailGrant = await grants.grant(access, { projectId, pendingEmail: email, role: "VIEWER" });
  const upnGrant = await grants.grant(access, { projectId, pendingEmail: preferred, role: "EDITOR" });

  if (guest) vi.stubEnv("SCOPESIGMA_ENTRA_ALLOW_GUESTS", "true");
  const oid = newUuidV7();
  mock.faults.claims = { oid, email, upn: guest ? preferred : upn, preferred_username: preferred, acct: guest ? 1 : 0 };
  await signIn();
  const [profile] = await db.select().from(users).where(eq(users.entraObjectId, oid));
  expect(profile).toMatchObject({ email, emailSource: "email", upn: preferred });
  const rows = await grants.list(access, "owner", projectId);
  expect(rows.find(row => row.id === upnGrant)).toMatchObject({ email: preferred, userId: null, role: "EDITOR" });
  const emailRow = guest ? rows.find(row => row.id === emailGrant) : rows.find(row => row.userId === profile!.id);
  expect(emailRow).toMatchObject({ email, userId: guest ? null : profile!.id, role: "VIEWER" });
});

it("#626 rejects a non-empty UPN containing a format character without falling back to preferred_username", async () => {
  mock.faults.claims = { ...mock.faults.claims, email: undefined, upn: "ali\u200Bas@example.test", preferred_username: "valid@example.test" };
  expect(await rejected(await (await flow()).complete())).toBe(400);
});

it("keeps callback codes, cookies and provider secrets out of responses and diagnostic logs", async () => {
  const login = await flow();
  const code = login.callback.searchParams.get("code")!;
  const requestId = newUuidV7();
  const stdout = vi.spyOn(process.stdout, "write");
  try {
    const response = await handleCallback(request(signInCallbackPath + "?code=" + code, login.cookie, {
      headers: { "X-Request-Id": requestId },
    }));
    expect(response.status).toBe(400);
    expect(response.headers.get("referrer-policy")).toBe("no-referrer");
    await diagnostics.flush();
    const stored = await owner.query("select to_jsonb(events) as event from diagnostic_events events where request_id = $1", [requestId]);
    const emitted = stdout.mock.calls.map(([chunk]) => String(chunk)).find(line => line.includes(requestId));
    expect(emitted).toBeDefined();
    expect(stored.rows).toEqual([{ event: expect.objectContaining({ http_route: signInCallbackPath, http_status: 400 }) }]);
    for (const output of [await response.text(), emitted, JSON.stringify(stored.rows)]) {
      for (const secret of [code, mock.secret, login.cookie.split("=")[1]!]) expect(output).not.toContain(secret);
    }
  } finally {
    stdout.mockRestore();
  }
});

it("#601 uses the explicit UPN when email is absent and ignores a different preferred username", async () => {
  const { session } = await signIn();
  const db = getDatabase();
  const actor = await requestActor(db, request("/", session));
  const access = { mode: "entra", userId: actor.userId } as const;
  const { projectId } = await new ProjectService(db, { access }).createProject({
    requestId: newUuidV7(), code: "EXPLICIT-UPN", name: "Explicit UPN fixture", actor,
  });
  const grants = new ProjectAccessGrantService(db);
  await grants.grant(access, { projectId, pendingEmail: "alias@example.test", role: "OWNER" });
  await grants.grant(access, { projectId, pendingEmail: "explicit-upn@example.test", role: "VIEWER" });

  const oid = newUuidV7();
  mock.faults.claims = { oid, email: undefined, upn: "explicit-upn@example.test", preferred_username: "alias@example.test" };
  const recipient = await signIn();
  const user = await requestActor(db, request("/", recipient.session));
  const [profile] = await db.select().from(users).where(eq(users.id, user.userId));
  expect(profile).toMatchObject({ email: "explicit-upn@example.test", emailSource: "upn", upn: "explicit-upn@example.test" });
  expect(await grants.list(access, "owner", projectId)).toEqual(expect.arrayContaining([
    expect.objectContaining({ email: "alias@example.test", userId: null, role: "OWNER" }),
    expect.objectContaining({ userId: user.userId, role: "VIEWER" }),
  ]));
});
