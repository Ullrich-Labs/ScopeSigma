import { PUT as uploadLogo } from "@/app/api/admin/company-logo/route";
import { PNG } from "pngjs";
import { readSyntheticRoot, reviseSyntheticRoot } from "@/application/synthetic-root";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { setTimeout as delay } from "node:timers/promises";
import { Pool } from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { afterAll, beforeAll, beforeEach, afterEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { diagnostics } from "@/application/diagnostics";
import { requestActor } from "@/application/request-actor";
import { authorizeProject, authorizeSystemAdmin, localAccess, ProjectAccessGrantService } from "@/application/project-access";
import * as copyWrites from "@/application/project-copy-write";
import { ProjectService } from "@/application/project-service";
import { BaselineService } from "@/application/baseline-service";
import { PlanningService } from "@/application/planning-service";
import { createApprovedLegacyDefinitions } from "@/application/legacy-definitions";
import { ScopeWorkspaceQueries } from "@/application/scope-workspace-queries";
import { ProjectExportService } from "@/application/project-export-service";
import { ProjectImportService } from "@/application/project-import-service";
import { getDatabase, getDatabasePool } from "@/db/client";
import * as schema from "@/db/schema";
import { and, eq } from "drizzle-orm";
import type { JiraEffortPreview } from "@/contracts/jira-logged-effort";
import type { CopyPreview } from "@/contracts/project-copy";
import type { ScopeWorkspace } from "@/contracts/scope-workspace";
import type { TemplateProject } from "@/contracts/project-template";
import { copyFixture } from "@/domain/project-copy/fixtures";
import { transferFixture } from "@/domain/project-transfer/fixtures";
import { newUuidV7 } from "@/shared/uuid";
import { proxy } from "@/proxy";
import { AdminAccess } from "@/application/admin-session";
import { callDatabasePurge, readAdminDirectory } from "@/application/admin-purge-database";
import { ApplicationError } from "@/application/errors";
import { purgeRoleConnection } from "../../../scripts/ops/application-role";
import { projectPurgeTables } from "@/shared/project-purge-tables";
import { startEntraSession, sessionCookie } from "./session";
import { READ_ONLY_POST_ROUTES, allRouteMethods } from "./access-route-fixtures";
import { requireDatabase } from "../../../tests/helpers/database-test";
requireDatabase(["TEST_DATABASE_URL", "APP_TEST_DATABASE_URL"]);

const origin = "http://127.0.0.1:3148";
const tenantId = newUuidV7();

const routes = allRouteMethods();
function routeLevel(path: string, method: string) {
  if (path.startsWith("/api/projects/[projectId]/access")) return "share";
  if (path.startsWith("/api/admin/") && /\/(access|users)(\/|$)/.test(path)) return "admin";
  if (READ_ONLY_POST_ROUTES.has(path)) return "read";
  if (path.startsWith("/api/projects/[projectId]/")) return method === "GET" ? "read" : "write";
  if (path === "/api/health" || path.startsWith("/api/auth/")) return "public";
  if (["/api/admin/projects", "/api/admin/projects/[projectId]/purge", "/api/admin/session", "/api/admin/company-logo",
    "/api/backups/download", "/api/diagnostics/events", "/api/diagnostics/export", "/api/diagnostics/verbose"].includes(path)) return "admin";
  if (["/third-party-notices", "/api/about", "/api/admin/status", "/api/calculators", "/api/calculators/[calculatorId]",
    "/api/projects", "/api/projects/templates", "/api/projects/import/commit", "/api/projects/import/preview", "/api/tour/practice-projects",
    "/api/diagnostics/client-events", "/api/diagnostics/counts", "/api/diagnostics/status"].includes(path)) return "signed-in";
  throw new Error(`Review and classify ${method} ${path}.`);
}

let ownerDb: Pool;
let manager: Awaited<ReturnType<typeof member>>;
let editor: Awaited<ReturnType<typeof member>>;
let viewer: Awaited<ReturnType<typeof member>>;
let stranger: Awaited<ReturnType<typeof member>>;
let admin: Awaited<ReturnType<typeof member>>;
let projectId: string;
let creator: ReturnType<typeof newProject>;
let otherProjectId: string;
let baselineId: string;
let foreignBaselineId: string;
let foreignItemId: string;
let editorGrant: string;
let operator: { userId: string; assurance: "LOCAL_UNVERIFIED" };

function setEnvironment() {
  for (const [key, value] of Object.entries({
    SCOPESIGMA_SIGN_IN: "entra", SCOPESIGMA_PUBLIC_ORIGIN: origin, SCOPESIGMA_ALLOWED_HOSTS: "127.0.0.1",
    SCOPESIGMA_ENTRA_TENANT_ID: tenantId, SCOPESIGMA_ENTRA_CLIENT_ID: newUuidV7(),
    SCOPESIGMA_ENTRA_CLIENT_SECRET: "synthetic-development-secret", DATABASE_URL: process.env.APP_TEST_DATABASE_URL,
    PURGE_DATABASE_URL: purgeRoleConnection(process.env.TEST_DATABASE_URL!),
  })) vi.stubEnv(key, value);
}

function makeRequest(path: string, method = "GET", token?: string, value: unknown = {}, extra: Record<string, string> = {}) {
  const body = JSON.stringify(value);
  return new Request(origin + path, {
    method, headers: { host: new URL(origin).host, ...(token ? { cookie: `${sessionCookie}=${token}` } : {}),
      ...(method === "GET" ? {} : { "Content-Type": "application/json", "Content-Length": String(Buffer.byteLength(body)) }), ...extra },
    ...(method === "GET" ? {} : { body }),
  });
}

async function member(name: string, options: { email?: string; upn?: string; objectId?: string; guest?: boolean } = {}) {
  const db = getDatabase();
  const email = options.email ?? `${name.toLowerCase()}@example.test`;
  const token = await startEntraSession(db, { tenantId, objectId: newUuidV7(), name, email, emailSource: "email", sid: null,
    ...options, invitationAddresses: options.upn ? [email, options.upn] : [email] });
  const actor = await requestActor(db, makeRequest("/", "GET", token));
  return { token, actor, access: { mode: "entra", userId: actor.userId } as const };
}

function newProject(name: string, hidden?: boolean) {
  return { requestId: newUuidV7(), code: `ACCESS-${newUuidV7()}`, name, ...(hidden === undefined ? {} : { hidden }) };
}

const grantService = () => new ProjectAccessGrantService(getDatabase());
const basePath = "/api/projects/[projectId]";

async function waitForBlockedTransaction(pid: number) {
  for (let attempts = 0; attempts < 100; attempts++) {
    const result = await ownerDb.query(
      "select 1 from pg_stat_activity where datname=current_database() and wait_event_type='Lock' and $1 = any(pg_blocking_pids(pid))",
      [pid],
    );
    if (result.rowCount) return true;
    await delay(10);
  }
  return false;
}

async function entry(path: string, method: string, token?: string, body?: unknown,
  params: Record<string, string> = {}, query = "", headers?: Record<string, string>) {
  const route = routes.find(row => row.path === path && row.method === method);
  if (!route) throw new Error(`Missing route ${method} ${path}`);
  const ids = { projectId, baselineId, scopeItemId: foreignItemId, calculatorId: newUuidV7(), ...params };
  const url = path.replace(/\[(\w+)\]/g, (_m, key: keyof typeof ids) => ids[key]) + query;
  const handler = (await import(/* @vite-ignore */ "../../app/" + route.file))[method];
  return handler(makeRequest(url, method, token, body, headers), { params: Promise.resolve(ids) }) as Promise<Response>;
}

beforeAll(async () => {
  setEnvironment();
  ownerDb = new Pool({ connectionString: process.env.TEST_DATABASE_URL });
  [manager, editor, viewer, stranger, admin] = await Promise.all(["Owner", "Editor", "Viewer", "Stranger", "Admin"].map(name => member(name))) as [
    Awaited<ReturnType<typeof member>>, Awaited<ReturnType<typeof member>>, Awaited<ReturnType<typeof member>>,
    Awaited<ReturnType<typeof member>>, Awaited<ReturnType<typeof member>>,
  ];
  const db = getDatabase();
  const service = new ProjectService(db, { access: manager.access });
  operator = { ...await service.ensureLocalUser({ externalKey: "access-fixture-operator", name: "Fixture operator" }), assurance: "LOCAL_UNVERIFIED" };
  creator = newProject("Shared access fixture");
  const created = await entry("/api/projects", "POST", manager.token, {
    requestId: creator.requestId, code: creator.code, name: creator.name,
  });
  expect(created.status).toBe(200);
  const createdProject = await created.json();
  projectId = createdProject.projectId;
  await reviseSyntheticRoot(service, { projectId, requestId: newUuidV7(), actor: manager.actor,
    changeSetId: createdProject.bootstrapChangeSetId, patch: { title: "Shared root" } });
  const other = await service.createProject({ ...newProject("Hidden access fixture", true), actor: manager.actor });
  otherProjectId = other.projectId;
  const item = await reviseSyntheticRoot(service, { projectId: otherProjectId, requestId: newUuidV7(), actor: manager.actor,
    changeSetId: other.bootstrapChangeSetId, patch: { title: "Foreign child" } });
  foreignItemId = item.entityId;
  const baselines = new BaselineService(db);
  baselineId = (await baselines.createBaseline({ projectId, actor: manager.actor, name: "Shared baseline" }, manager.access)).baselineId;
  foreignBaselineId = (await baselines.createBaseline({ projectId: otherProjectId, actor: manager.actor, name: "Foreign baseline" }, manager.access)).baselineId;
  editorGrant = await grantService().grant(manager.access, { projectId, userId: editor.actor.userId, role: "EDITOR" });
  await grantService().grant(manager.access, { projectId, userId: viewer.actor.userId, role: "VIEWER" });
  await grantService().grantAdmin(admin.actor.userId, operator);
  vi.unstubAllEnvs();
}, 30_000);
beforeEach(setEnvironment);
afterEach(() => vi.unstubAllEnvs());
afterAll(async () => { await ownerDb?.end(); await getDatabasePool().end(); });

it("T1/T3/T11: matches every route method to the stranger, Viewer and System admin access matrix", async () => {
  for (const row of routes) {
    const { path, method } = row;
    const level = routeLevel(path, method);
    if (level === "public") continue;
    const concrete = path.replace(/\[\w+\]/g, projectId);
    const label = `${method} ${path}`;
    const unsigned = await proxy(new NextRequest(origin + concrete, { method, headers: { host: new URL(origin).host } }));
    expect(unsigned.status, label).toBe(path.startsWith("/api/") ? 401 : 302);
    if (level === "signed-in") continue;
    const withoutSession = await entry(path, method);
    expect(withoutSession.status, label).toBe(401);
    for (const principal of [stranger, admin]) {
      if (principal === admin && level === "admin") continue;
      const refused = await entry(path, method, principal.token);
      expect(refused.status, label).toBe(level === "admin" ? 403 : 404);
      expect(await refused.json(), label).toMatchObject({ error: { code: level === "admin" ? "ADMIN_REQUIRED" : "PROJECT_NOT_FOUND" } });
    }
    for (const principal of level === "share" ? [editor] : []) expect((await entry(path, method, principal.token)).status, label).toBe(403);
    if (level !== "write" && level !== "share") continue;
    const refused = await entry(path, method, viewer.token);
    expect(refused.status, label).toBe(403);
    expect(await refused.json(), label).toMatchObject({ error: { code: "PROJECT_PERMISSION_DENIED" } });
  }
  expect((await entry(basePath + "/export/jira", "POST", viewer.token, { groups: [] })).status, "/export/jira").toBe(200);
  expect((await entry(basePath + "/export/msproject", "POST", viewer.token, { groups: [], format: "summary" })).status, "/export/msproject").toBe(200);
  for (const suffix of ["/scope", "/export", "/plan", "/baselines", "/editing", "/calculators", "/visibility", "/staffing", "/history"]) {
    expect((await entry(basePath + suffix, "GET", viewer.token)).status, suffix).toBe(200);
  }
  const progress = await entry(basePath + "/progress", "GET", viewer.token, undefined, {}, "?today=2026-11-29");
  expect(progress.status).toBe(200);
  expect(await progress.json()).toMatchObject({ status: "READY", baseline: { id: baselineId } });
});

it("allows System admins to change the logo and only report readers to fetch it", async () => {
  const path = "/api/admin/company-logo";
  const logoPath = basePath + "/baselines/report/logo";
  const png = new PNG({ width: 16, height: 4 });
  png.data.fill(255);
  const body = new Uint8Array(PNG.sync.write(png));
  const upload = (token: string, extra: Record<string, string> = {}) => uploadLogo(new Request(origin + path, {
    method: "PUT", body, headers: { host: new URL(origin).host, origin, cookie: `${sessionCookie}=${token}`, "Content-Type": "text/plain", ...extra },
  }));
  expect((await upload(viewer.token)).status).toBe(403);
  expect((await upload(admin.token, { "X-ScopeSigma-Actor-Key": newUuidV7() })).status).toBe(400);
  expect((await entry(logoPath, "GET", viewer.token)).status).toBe(404);
  const uploaded = await upload(admin.token);
  expect(uploaded.status, await uploaded.clone().text()).toBe(200);
  expect(await uploaded.json()).toMatchObject({ logo: { uploadedBy: "Admin", width: 16, height: 4 } });
  expect((await entry(logoPath, "GET", admin.token)).status).toBe(404);
  expect((await entry(logoPath, "GET", stranger.token)).status).toBe(404);
  const image = await entry(logoPath, "GET", viewer.token);
  expect(image.status).toBe(200);
  expect(image.headers.get("Content-Type")).toBe("image/png");
  expect(image.headers.get("X-Content-Type-Options")).toBe("nosniff");
  expect(image.headers.get("Cache-Control")).toBe("private, no-store");
  expect((await entry(path, "DELETE", admin.token)).status).toBe(200);
  expect((await entry(logoPath, "GET", viewer.token)).status).toBe(404);
});

it("records only selected complete Jira totals under the current sequence and verified editor", async () => {
  const [jiraOwner, jiraEditor, jiraViewer] = await Promise.all([member("JiraOwner"), member("JiraEditor"), member("JiraViewer")]);
  const db = getDatabase();
  const service = new ProjectService(db, { access: jiraOwner.access });
  const { projectId: id, bootstrapChangeSetId: changeSetId } = await service.createProject({
    ...newProject("Synthetic Jira logged effort"), actor: jiraOwner.actor,
  });
  const command = () => ({ requestId: newUuidV7(), projectId: id, changeSetId, actor: jiraOwner.actor });
  const root = await readSyntheticRoot(db, id);
  const add = async (title: string, sortOrder: number, hours: string | null = null) => (
    await service.createWorkPackage({ ...command(), title, parentScopeItemId: root.scopeItemId, sortOrder, actualEffortHours: hours })
  ).entityId;
  const [clean, lower, empty, missing, blocked, other] = [
    await add("Edited", 0), await add("Lower", 1, "9"), await add("Empty", 2, "3"),
    await add("Missing", 3, "4"), await add("Blocked", 4, "8"), await add("Another edit", 5, "1"),
  ];
  await grantService().grant(jiraOwner.access, { projectId: id, userId: jiraEditor.actor.userId, role: "EDITOR" });
  await grantService().grant(jiraOwner.access, { projectId: id, userId: jiraViewer.actor.userId, role: "VIEWER" });
  const content = ["Summary,Issue key,Time Spent,Labels,Labels",
    `Private synthetic summary,S-1,3600,phase-A,wpid-${clean}`,
    `Second phase,S-2,7200,phase-B,wpid-${clean}`, `Lower,S-3,7200,wpid-${lower},`,
    `Empty,S-4,,wpid-${empty},`, `Still clean,S-5,3600,wpid-${blocked},`,
    `Bad time,S-6,1.5,wpid-${blocked},`, `Another edit,S-7,18000,wpid-${other},`,
  ].join("\n");
  const params = { projectId: id };
  const post = (stage: string, body: unknown, token = jiraEditor.token) =>
    entry(basePath + "/jira-logged-effort/" + stage, "POST", token, body, params);
  const preview = async () => {
    const response = await post("preview", { content });
    expect(response.status, await response.clone().text()).toBe(200);
    return await response.json() as JiraEffortPreview;
  };

  expect((await post("preview", { content }, jiraViewer.token)).status).toBe(403);
  const first = await preview();
  expect(first.totals).toMatchObject([{ id: clean, fileHours: "3.000000", issueCount: 2 }, { id: lower, change: "lower" }, { id: other, fileHours: "5.000000", change: "replace" }]);
  expect(first.unchanged).toMatchObject([{ id: empty, recordedHours: "3.000000" }, { id: blocked, recordedHours: "8.000000" }]);
  const commit = { content, fileDigest: first.fileDigest, observedSequence: first.observedSequence,
    requestId: newUuidV7(), changeSetId, selectedIds: [clean, other] };
  expect((await post("commit", commit, jiraViewer.token)).status).toBe(403);
  expect((await post("commit", { ...commit, content: content.replace("7200", "7201") })).status).toBe(409);
  expect((await post("commit", { ...commit, selectedIds: [clean, blocked] })).status).toBe(422);
  expect((await post("commit", { ...commit, selectedIds: [clean, clean] })).status).toBe(422);
  const saved = await post("commit", commit);
  expect(saved.status, await saved.clone().text()).toBe(200);
  expect(await saved.json()).toMatchObject({ committedSequence: first.observedSequence + 1, replayed: false, entityId: changeSetId });
  expect(await (await post("commit", commit)).json()).toMatchObject({ committedSequence: first.observedSequence + 1, replayed: true });
  const stale = await post("commit", { ...commit, requestId: newUuidV7(), selectedIds: [lower] });
  expect(stale.status).toBe(409);
  expect(await stale.json()).toMatchObject({ error: { code: "JIRA_EFFORT_PREVIEW_STALE", message: "The project changed. Preview the Jira file again." } });
  const revised = await preview();
  expect(revised.totals).toMatchObject([{ id: clean, change: "same" }, { id: lower, change: "lower" }, { id: other, change: "same" }]);
  for (const selectedIds of [[], [clean]]) {
    expect((await post("commit", { ...commit, observedSequence: revised.observedSequence, requestId: newUuidV7(), selectedIds })).status).toBe(422);
  }
  expect((await post("commit", { ...commit, observedSequence: revised.observedSequence, requestId: newUuidV7(), selectedIds: [lower] })).status).toBe(200);
  const repeated = await preview();
  expect(repeated.totals.map(row => row.change)).toEqual(["same", "same", "same"]);
  expect(repeated.observedSequence).toBe(first.observedSequence + 2);

  const revisions = await db.select().from(schema.scopeItemRevisions).where(eq(schema.scopeItemRevisions.projectId, id));
  const history = (itemId: string) => revisions.filter(row => row.scopeItemId === itemId).sort((a, b) => a.revisionNumber - b.revisionNumber);
  expect(history(clean).map(row => row.actualEffortHours)).toEqual([null, "3.000000"]);
  expect(history(other).map(row => row.actualEffortHours)).toEqual(["1.000000", "5.000000"]);
  expect([history(clean)[1]?.projectSequence, history(other)[1]?.projectSequence]).toEqual(Array(2).fill(first.observedSequence + 1));
  expect(history(lower).map(row => row.actualEffortHours)).toEqual(["9.000000", "2.000000"]);
  expect([empty, missing, blocked].map(itemId => history(itemId).map(row => row.actualEffortHours))).toEqual([
    ["3.000000"], ["4.000000"], ["8.000000"],
  ]);
  expect(history(clean)[1]).toMatchObject({ createdBy: jiraEditor.actor.userId, actorAssurance: "ENTRA_VERIFIED", changeSetId });
  const receipts = await db.select().from(schema.projectMutationRequests).where(and(
    eq(schema.projectMutationRequests.projectId, id), eq(schema.projectMutationRequests.commandType, "RECORD_JIRA_EFFORT"),
  ));
  expect(receipts).toHaveLength(2);
  expect(receipts.find(row => row.requestId === commit.requestId)?.requestPayloadJson).toEqual({
    actor: jiraEditor.actor, projectId: id, requestId: commit.requestId, changeSetId, observedSequence: first.observedSequence,
    fileDigest: first.fileDigest, selectedIds: [clean, other].sort(),
  });
  const audit = await db.select().from(schema.auditEvents).where(and(
    eq(schema.auditEvents.projectId, id), eq(schema.auditEvents.eventType, "SCOPE_ITEM_REVISED"),
  ));
  expect(audit).toHaveLength(3);
  expect(audit.map(row => row.subjectId)).toEqual(expect.arrayContaining([clean, lower, other]));
  expect(JSON.stringify(audit)).not.toContain("Private synthetic summary");
});

it("T2: responds identically to a missing project and a project without a grant", async () => {
  const path = basePath + "/scope";
  const inaccessible = await entry(path, "GET", stranger.token);
  const missing = await entry(path, "GET", stranger.token, undefined, { projectId: newUuidV7() });
  expect(inaccessible.status).toBe(404);
  expect(missing.status).toBe(404);
  expect([...missing.headers]).toEqual([...inaccessible.headers]);
  expect(await missing.text()).toBe(await inaccessible.text());
});

it("requires source read and target write access for copy preview, commit and replay", async () => {
  const [editor, viewer] = await Promise.all([member("CopyEditor"), member("CopyViewer")]);
  const projects = new ProjectService(getDatabase(), { access: manager.access });
  async function source(name: string, hidden = false) {
    const project = await projects.createProject({ ...newProject(name, hidden), actor: manager.actor });
    const root = await readSyntheticRoot(projects.database, project.projectId);
    return { sourceProjectId: project.projectId, sourceItemId: root.scopeItemId };
  }
  const hidden = await source("Hidden copy source", true);
  const { projectId } = await projects.createProject({ ...newProject("Copy destination"), actor: manager.actor });
  const targetRoot = await readSyntheticRoot(projects.database, projectId);
  const input = { ...await source("Copy source"), targetParentId: targetRoot.scopeItemId };
  const params = { projectId };
  const grants = grantService();
  await grants.grant(manager.access, { projectId, userId: editor.actor.userId, role: "EDITOR" });
  await grants.grant(manager.access, { projectId, userId: viewer.actor.userId, role: "VIEWER" });
  await grants.grant(manager.access, { projectId: input.sourceProjectId, userId: viewer.actor.userId, role: "VIEWER" });
  await grants.grant(manager.access, { projectId: hidden.sourceProjectId, userId: editor.actor.userId, role: "VIEWER" });
  const previewPath = basePath + "/copy/preview", commitPath = basePath + "/copy/commit";
  const preview = await entry(previewPath, "POST", manager.token, input, params);
  expect(preview.status, await preview.clone().text()).toBe(200);
  const { sourceSequence, targetSequence, fingerprint } = await preview.json();
  const command = { ...input, sourceSequence, targetSequence, fingerprint, requestId: newUuidV7(), acknowledgedWarningIds: [] };
  for (const [path, body] of [[previewPath, input], [commitPath, command]] as const) {
    const deniedTarget = await entry(path, "POST", viewer.token, body, params);
    expect(deniedTarget.status).toBe(403);
    expect(await deniedTarget.json()).toMatchObject({ error: { code: "PROJECT_PERMISSION_DENIED" } });
    const missing = await entry(path, "POST", editor.token, { ...body, sourceProjectId: newUuidV7() }, params);
    expect(missing.status).toBe(404);
    const notFound = await missing.text();
    expect(JSON.parse(notFound)).toEqual({ error: { code: "PROJECT_NOT_FOUND", message: "Project was not found.", retryable: false } });
    for (const source of [input, hidden]) {
      const denied = await entry(path, "POST", editor.token, { ...body, ...source }, params);
      expect(denied.status).toBe(404);
      expect([...denied.headers]).toEqual([...missing.headers]);
      expect(await denied.text()).toBe(notFound);
    }
  }
  const sourceGrant = await grants.grant(manager.access, { projectId: input.sourceProjectId, userId: editor.actor.userId, role: "VIEWER" });
  expect((await entry(previewPath, "POST", editor.token, input, params)).status).toBe(200);
  const copied = await entry(commitPath, "POST", editor.token, command, params);
  expect(copied.status, await copied.clone().text()).toBe(200);
  expect(await copied.json()).toMatchObject({ projectId, itemCount: 1, replayed: false });
  expect((await ownerDb.query("select actor_assurance, created_by from scope_item_revisions where project_id=$1 order by project_sequence", [projectId])).rows)
    .toEqual([
      { actor_assurance: "ENTRA_VERIFIED", created_by: manager.actor.userId },
      { actor_assurance: "ENTRA_VERIFIED", created_by: editor.actor.userId },
    ]);
  await grants.revoke(manager.access, { projectId: input.sourceProjectId, grantId: sourceGrant });
  const replay = await entry(commitPath, "POST", editor.token, command, params);
  expect(replay.status).toBe(404);
  expect(await replay.json()).toEqual({ error: { code: "PROJECT_NOT_FOUND", message: "Project was not found.", retryable: false } });
});

it("T4/T5: Editor can edit and create a baseline, and only Owner can change visibility", async () => {
  const edit = await entry(basePath + "/editing", "POST", editor.token, { action: "changeSet.create", code: "EDITOR", reasonCode: "OTHER",
    internalReason: "Editor acceptance", customerExplanation: null, requestId: newUuidV7() });
  expect(edit.status, await edit.clone().text()).toBe(200);
  const { committedSequence } = await edit.json();
  const created = await entry(basePath + "/baselines", "POST", editor.token, { name: "Editor baseline", observedSequence: committedSequence });
  expect(created.status, await created.clone().text()).toBe(200);
  const visibility = { requestId: newUuidV7(), hidden: true, expectedHidden: false };
  expect((await entry(basePath + "/visibility", "POST", editor.token, visibility)).status).toBe(403);
  expect((await entry(basePath + "/visibility", "POST", manager.token, visibility)).status).toBe(200);
});

it("T6: SQL directory filtering preserves hidden state and includes no projects for a stranger or an ungranted admin", async () => {
  const ownerList = await (await entry("/api/projects", "GET", manager.token)).json();
  expect(ownerList).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: projectId, role: "OWNER" }), expect.objectContaining({ id: otherProjectId, role: "OWNER", hidden: true }),
  ]));
  const viewerList = await (await entry("/api/projects", "GET", viewer.token)).json();
  expect(viewerList).toEqual([expect.objectContaining({ id: projectId, role: "VIEWER" })]);
  for (const principal of [stranger, admin]) expect(await (await entry("/api/projects", "GET", principal.token)).json()).toEqual([]);
});

it("T7: create, import and tour install a grant in their project creation transaction", async () => {
  const db = getDatabase(), service = new ProjectImportService(db);
  const content = JSON.stringify(transferFixture());
  const preview = await service.preview({ content, code: "ACCESS-IMPORT" });
  expect(preview.errors).toEqual([]);
  const imported = await entry("/api/projects/import/commit", "POST", manager.token, {
    content, requestId: newUuidV7(), code: preview.project!.code, name: preview.project!.name,
    sha256: preview.sha256, fingerprint: preview.fingerprint, acknowledgedWarningIds: preview.warnings.map(w => w.id),
    changeSet: { reasonCode: "OTHER", internalReason: "Import access fixture" },
  });
  expect(imported.status, await imported.clone().text()).toBe(200);
  const tour = await entry("/api/tour/practice-projects", "POST", manager.token);
  expect(tour.status, await tour.clone().text()).toBe(200);
  for (const id of [projectId, (await imported.json()).projectId, (await tour.json()).projectId]) {
    await expect(authorizeProject(db, manager.access, id, "share")).resolves.toBeUndefined();
    await expect(authorizeProject(db, stranger.access, id, "read")).rejects.toMatchObject({ code: "PROJECT_NOT_FOUND" });
  }
});

it("import preview gives a zero-grant user the same result for unused and inaccessible project codes", async () => {
  const fixture = newProject("Hidden import-code fixture", true);
  const path = "/api/projects/import/preview";
  const input = { content: JSON.stringify(transferFixture()), code: fixture.code };
  const unused = await entry(path, "POST", stranger.token, input);
  expect(unused.status).toBe(200);
  const unusedPreview = await unused.json();
  expect(unusedPreview.errors).toEqual([]);

  await new ProjectService(getDatabase(), { access: manager.access }).createProject({ ...fixture, actor: manager.actor });
  const inaccessible = await entry(path, "POST", stranger.token, input);
  expect(inaccessible.status).toBe(200);
  expect(await inaccessible.json()).toEqual(unusedPreview);
  const granted = await entry(path, "POST", manager.token, input);
  expect((await granted.json()).errors).toContainEqual(expect.objectContaining({ id: "E2:/project/code" }));
});

it("T8: pending grants do not count and concurrent demotions keep one active Owner", async () => {
  const service = grantService();
  const [ownerGrant] = (await ownerDb.query<{ id: string }>("select id from project_access_grants where project_id=$1 and user_id=$2 and ended_at is null", [otherProjectId, manager.actor.userId])).rows;
  await service.grant(manager.access, { projectId: otherProjectId, pendingEmail: "pending@example.test", role: "OWNER" });
  await expect(service.revoke(manager.access, { projectId: otherProjectId, grantId: ownerGrant!.id })).rejects.toMatchObject({ code: "LAST_OWNER" });
  const second = await service.grant(manager.access, { projectId: otherProjectId, userId: viewer.actor.userId, role: "OWNER" });
  const outcomes = await Promise.allSettled([
    service.changeRole(manager.access, { projectId: otherProjectId, grantId: ownerGrant!.id, role: "VIEWER" }),
    service.changeRole(viewer.access, { projectId: otherProjectId, grantId: second, role: "VIEWER" }),
  ]);
  expect(outcomes.filter(result => result.status === "fulfilled")).toHaveLength(1);
  expect(outcomes.find(result => result.status === "rejected")).toMatchObject({ reason: { code: "LAST_OWNER", httpStatus: 409 } });
});

it("returns a typed conflict for duplicate active project and System admin grants", async () => {
  const grants = grantService();
  const duplicateGrant = grants.grant(manager.access, { projectId, userId: viewer.actor.userId, role: "EDITOR" });
  await expect(duplicateGrant).rejects.toBeInstanceOf(ApplicationError);
  await expect(duplicateGrant).rejects.toMatchObject({ code: "GRANT_ALREADY_EXISTS", httpStatus: 409 });
  const duplicateAdmin = grants.grantAdmin(admin.actor.userId, operator);
  await expect(duplicateAdmin).rejects.toBeInstanceOf(ApplicationError);
  await expect(duplicateAdmin).rejects.toMatchObject({ code: "GRANT_ALREADY_EXISTS", httpStatus: 409 });
});

it("T9/T10: a writer waiting on the project lock rechecks before a write or replay", async () => {
  const command = { action: "changeSet.create", code: "BEFORE-REVOKE", reasonCode: "OTHER",
    internalReason: "Committed before revoke", customerExplanation: null, requestId: newUuidV7() };
  expect((await entry(basePath + "/editing", "POST", editor.token, command)).status).toBe(200);
  const before = (await ownerDb.query("select change_sequence from projects where id=$1", [projectId])).rows[0];
  const writer = { ...command, code: "AFTER-REVOKE", requestId: newUuidV7() };
  const lock = await ownerDb.connect();
  let pending: Promise<Response> | undefined;
  try {
    await lock.query("begin");
    const pid = (await lock.query<{ pid: number }>("select pg_backend_pid() as pid")).rows[0]!.pid;
    await lock.query("select id from projects where id=$1 for update", [projectId]);
    await lock.query("update project_access_grants set ended_at=transaction_timestamp(), ended_by=$2, end_reason='REVOKED' where id=$1", [editorGrant, manager.actor.userId]);
    pending = entry(basePath + "/editing", "POST", editor.token, writer);
    expect(await waitForBlockedTransaction(pid)).toBe(true);
    await lock.query("commit");
    expect((await pending).status).toBe(404);
    expect((await entry(basePath + "/editing", "POST", editor.token, command)).status).toBe(404);
    expect((await ownerDb.query("select change_sequence from projects where id=$1", [projectId])).rows[0]).toEqual(before);
    expect((await ownerDb.query("select 1 from project_mutation_requests where request_id=$1", [writer.requestId])).rowCount).toBe(0);
  } finally {
    await lock.query("rollback");
    lock.release();
    await pending;
  }
});

it("refuses refresh and visibility replays after the committing Owner loses access", async () => {
  const db = getDatabase(), owner = await member("Delegate");
  const importer = new ProjectImportService(db);
  const sourceContent = JSON.stringify(transferFixture());
  const imported = await importer.preview({ content: sourceContent, code: "ACCESS-REPLAY" });
  const changeSet = { reasonCode: "OTHER" as const, internalReason: "Replay access fixture" };
  const { projectId: target } = await importer.commit({
    content: sourceContent, requestId: newUuidV7(), code: imported.project!.code, name: imported.project!.name,
    sha256: imported.sha256, fingerprint: imported.fingerprint, acknowledgedWarningIds: imported.warnings.map(w => w.id),
    actor: manager.actor, changeSet,
  }, manager.access);
  const grantId = await grantService().grant(manager.access, { projectId: target, userId: owner.actor.userId, role: "OWNER" });
  const params = { projectId: target };

  const { document } = await new ProjectExportService(db).export(target);
  document.scope!.title = "Refreshed root";
  const content = JSON.stringify(document);
  const response = await entry(basePath + "/refresh/preview", "POST", owner.token, { content }, params);
  expect(response.status, await response.clone().text()).toBe(200);
  const preview = await response.json();
  expect(preview.errors).toEqual([]);
  const refresh = { content, requestId: newUuidV7(), sha256: preview.sha256, fingerprint: preview.fingerprint,
    observedSequence: preview.observedSequence, resolutions: preview.resolutions,
    acknowledgedWarningIds: preview.warnings.map((warning: { id: string }) => warning.id), changeSet };
  const visibility = { requestId: newUuidV7(), hidden: true, expectedHidden: false };
  const commands = [[basePath + "/refresh/commit", refresh], [basePath + "/visibility", visibility]] as const;
  for (const [path, command] of commands) {
    const applied = await entry(path, "POST", owner.token, command, params);
    expect(applied.status, await applied.clone().text()).toBe(200);
    const replay = await entry(path, "POST", owner.token, command, params);
    expect(replay.status, await replay.clone().text()).toBe(200);
    expect(await replay.json()).toMatchObject({ replayed: true });
  }
  await grantService().revoke(manager.access, { projectId: target, grantId });
  for (const [path, command] of commands) {
    const denied = await entry(path, "POST", owner.token, command, params);
    expect(denied.status).toBe(404);
    expect(await denied.json()).toEqual({ error: { code: "PROJECT_NOT_FOUND", message: "Project was not found.", retryable: false } });
  }
});

it("T12: only System admin reaches events, diagnostic export, verbose and full backup", async () => {
  for (const [path, method, body] of [
    ["/api/diagnostics/events", "GET", undefined], ["/api/diagnostics/export", "GET", undefined],
    ["/api/diagnostics/verbose", "POST", { on: false }], ["/api/backups/download", "POST", {}],
  ] as const) {
    expect((await entry(path, method, manager.token, body)).status).toBe(403);
    const allowed = await entry(path, method, admin.token, body);
    if (!allowed.ok) throw new Error(`${path} returned ${allowed.status}: ${await allowed.text()}`);
    await allowed.body?.cancel();
    expect(allowed.status).toBe(200);
  }
}, 30_000);

it("T13: System admin still needs a password session to see the directory or purge", async () => {
  const state = globalThis as typeof globalThis & { scopeSigmaAdminAccess?: AdminAccess };
  const prior = state.scopeSigmaAdminAccess;
  const password = "An isolated fixture password";
  // The password verifier is injected only in this test to avoid expending work on scrypt.
  state.scopeSigmaAdminAccess = new AdminAccess({ ...process.env,
    SCOPESIGMA_ADMIN_PASSWORD_HASH: `scrypt-v1:17:8:1:${Buffer.alloc(16).toString("base64url")}:${Buffer.alloc(32).toString("base64url")}`,
  }, Date.now, async candidate => candidate === password);
  try {
    const body = { confirmCode: creator.code, expected: { changeSequence: 1, rowCounts: Object.fromEntries(projectPurgeTables.map(table => [table, 0])) } };
    expect((await entry("/api/admin/projects", "GET", admin.token)).status).toBe(401);
    expect((await entry("/api/admin/projects/[projectId]/purge", "POST", admin.token, body)).status).toBe(401);
    expect((await entry("/api/admin/projects/[projectId]/purge", "POST", manager.token, body)).status).toBe(403);
    const session = await entry("/api/admin/session", "POST", admin.token, { password });
    expect(session.status, await session.clone().text()).toBe(200);
    const { token } = await session.json();
    const directory = await entry("/api/admin/projects", "GET", admin.token, undefined, {}, "", { authorization: `Bearer ${token}` });
    expect(directory.status).toBe(200);
    expect((await directory.json()).projects).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: otherProjectId, hidden: true, baselines: [] }),
    ]));
  } finally { state.scopeSigmaAdminAccess = prior; }
});

it("refuses purge when the System admin is revoked during the project lock wait", async () => {
  const principal = await member("PurgeAdmin");
  await grantService().grantAdmin(principal.actor.userId, operator);
  const { projectId: target } = await new ProjectService(getDatabase(), { access: manager.access }).createProject({
    ...newProject("Purge lock fixture", true), actor: manager.actor,
  });
  const project = (await readAdminDirectory(getDatabasePool(), principal.access)).projects.find(project => project.id === target)!;
  const purgeId = newUuidV7();
  const purgePool = new Pool({ connectionString: purgeRoleConnection(process.env.TEST_DATABASE_URL!) });
  const lock = await ownerDb.connect();
  let pending: Promise<unknown> | undefined;
  try {
    await lock.query("begin");
    const { pid } = (await lock.query<{ pid: number }>("select pg_backend_pid() as pid")).rows[0]!;
    await lock.query("select id from projects where id=$1 for update", [target]);
    pending = callDatabasePurge(purgePool, [
      purgeId, target, project.code, project.changeSequence, project.rowCounts,
      `scopesigma-2026-10-31T12-00-00-000Z-${newUuidV7()}.dump`, 100, "a".repeat(64), principal.actor.userId, "SYNTHETIC",
    ], () => authorizeSystemAdmin(getDatabase(), principal.access), { lockTimeoutMs: 5_000 }).catch((error: unknown) => error);
    expect(await waitForBlockedTransaction(pid)).toBe(true);
    await grantService().revokeAdmin(principal.actor.userId, operator);
    await lock.query("commit");
    expect(await pending).toMatchObject({ code: "P1009", rollbackConfirmed: true });
    expect((await ownerDb.query("select 1 from projects where id=$1", [target])).rowCount).toBe(1);
    expect((await ownerDb.query("select 1 from admin_project_purges where id=$1", [purgeId])).rowCount).toBe(0);
    const allowed = await callDatabasePurge(purgePool, [
      newUuidV7(), target, project.code, project.changeSequence, project.rowCounts,
      `scopesigma-2026-10-31T12-00-00-000Z-${newUuidV7()}.dump`, 100, "a".repeat(64), admin.actor.userId, "SYNTHETIC",
    ]);
    expect(allowed).toEqual(project.rowCounts);
  } finally {
    await lock.query("rollback");
    lock.release();
    await pending;
    await purgePool.end();
  }
});

it("T14: child IDs from a different project use the same project not-found response", async () => {
  for (const [path, params, query] of [
    [basePath + "/baselines/[baselineId]", { baselineId: foreignBaselineId }, ""],
    [basePath + "/progress", {}, `?today=2026-11-29&baselineId=${foreignBaselineId}`],
    [basePath + "/scope/[scopeItemId]", { scopeItemId: foreignItemId }, "?sequence=2"],
  ] as const) {
    const result = await entry(path, "GET", manager.token, undefined, params, query);
    expect(result.status).toBe(404);
    expect(await result.json()).toEqual({ error: { code: "PROJECT_NOT_FOUND", message: "Project was not found.", retryable: false } });
  }
});

it("projects saved phase dates and the last recorded actual and completion of a retired package", async () => {
  const db = getDatabase();
  const service = new ProjectService(db, { access: manager.access });
  const planning = new PlanningService(db, { access: manager.access });
  const actor = manager.actor;
  const project = await service.createProject({ ...newProject("Progress fixture"), actor });
  const command = () => ({ projectId: project.projectId, requestId: newUuidV7(), changeSetId: project.bootstrapChangeSetId, actor });
  const root = await reviseSyntheticRoot(service, { ...command(), patch: { title: "Root" } });
  const item = await service.createWorkPackage({ ...command(), title: "Package", parentScopeItemId: root.entityId,
    sortOrder: 0, actualEffortHours: "10", completionPercent: "25" });
  const phase = await planning.createPhase({ ...command(), parentPhaseId: null, name: "Build", sortOrder: 0,
    startDate: "2026-01-01", finishDate: "2026-01-03", workingDurationMinutes: null });
  const [savedPhase] = await db.select({ revisionId: schema.phases.currentRevisionId }).from(schema.phases)
    .where(eq(schema.phases.id, phase.entityId));
  const [savedItem] = await db.select({ revisionId: schema.scopeItems.currentRevisionId }).from(schema.scopeItems)
    .where(eq(schema.scopeItems.id, item.entityId));
  const definitions = await createApprovedLegacyDefinitions(db, actor);
  const estimate = await planning.createCalculatedEstimate({
    ...command(), scopeItemId: item.entityId, modelVersionId: definitions.modelVersionIds.directHours,
    inputsJson: { directEffortHours: "100", commercialMode: "FIXED", commercialBufferRate: "0", sourceFormula: null, sourceKind: "DIRECT" },
    lookupSetVersionIds: [], allocations: [{ allocationTargetKey: "direct_hours/direct_effort", phaseId: phase.entityId,
      phaseRevisionId: savedPhase!.revisionId!, basisType: "HOURS", basisValue: "100", resolvedHours: "100", sortOrder: 0 }],
  });
  await new BaselineService(db).createBaseline({ projectId: project.projectId, actor, name: "Original plan" }, manager.access);
  await planning.revisePhase({ ...command(), phaseId: phase.entityId, baseRevisionId: savedPhase!.revisionId!,
    patch: { finishDate: "2026-01-10" } });
  await service.reviseScopeItem({ ...command(), scopeItemId: item.entityId, baseRevisionId: savedItem!.revisionId!,
    patch: { actualEffortHours: "40", completionPercent: "50" } });
  const [savedEstimate] = await db.select({ revisionId: schema.estimates.currentRevisionId }).from(schema.estimates)
    .where(eq(schema.estimates.id, estimate.entityId));
  const [initial, recorded] = await db.select({ id: schema.scopeItemRevisions.id, at: schema.scopeItemRevisions.createdAt })
    .from(schema.scopeItemRevisions).where(eq(schema.scopeItemRevisions.scopeItemId, item.entityId))
    .orderBy(schema.scopeItemRevisions.projectSequence);
  await planning.retireEstimate({ ...command(), estimateId: estimate.entityId, baseRevisionId: savedEstimate!.revisionId!, retiredReason: "SCOPE_REMOVED" });
  await service.retireScopeSubtree({ ...command(), rootScopeItemId: item.entityId,
    baseRevisionIds: { [item.entityId]: recorded!.id }, retiredReason: "SCOPE_REMOVED" });

  const localDate = new Intl.DateTimeFormat("sv-SE", { timeZone: "Pacific/Kiritimati", dateStyle: "short" });
  const today = localDate.format(recorded!.at);
  const firstDate = localDate.format(initial!.at);
  const params = { projectId: project.projectId };
  const result = await entry(basePath + "/progress", "GET", manager.token, undefined, params,
    `?today=${today}&timeZone=Pacific%2FKiritimati`);
  expect(result.status).toBe(200);
  const response = await result.json();
  expect(response).toMatchObject({ status: "READY", figures: {
    phases: [{ finishDate: "2026-01-03", plannedHours: "100", spentHours: "40", completedHours: "50" }],
    // Forecast at finish = hours spent + remaining effort over the current work packages (D-222 / ADR-118 decisions 6 and 8):
    // the package and its estimate are retired, so it has no remaining effort and the forecast is its 40 h spent.
    totals: { plannedHours: "100", spentHours: "40", completedHours: "50", forecastAtFinishHours: "40" },
  } });
  expect(response.figures.series.spent).toEqual([
    ...(firstDate === today ? [] : [{ date: firstDate, hours: "10" }]), { date: today, hours: "40" },
  ]);
  expect(response.figures.series.completed).toEqual([
    ...(firstDate === today ? [] : [{ date: firstDate, hours: "25" }]), { date: today, hours: "50" },
  ]);
});

it("T16: local creation, reads and writes issue no grant-table queries", async () => {
  const pool = getDatabasePool();
  const queries: string[] = [];
  const db = drizzle({ client: pool, schema, logger: { logQuery(query) { queries.push(query); } } });
  const service = new ProjectService(db);
  const created = await service.createProject({ ...newProject("Local fixture"), actor: operator });
  expect((await new ScopeWorkspaceQueries(db).projects(localAccess)).some(row => row.id === created.projectId)).toBe(true);
  await service.createChangeSet({ projectId: created.projectId, actor: operator, requestId: newUuidV7(), code: "LOCAL",
    reasonCode: "OTHER", internalReason: "Local access fixture", sourceType: "MANUAL" });
  expect(queries.join("\n")).not.toMatch(/project_access_grants|system_admin_grants/);
  expect((await ownerDb.query("select 1 from project_access_grants where project_id=$1", [created.projectId])).rowCount).toBe(0);
});

it("T19: grant history only accepts a first end stamp and application-role DELETE is denied", async () => {
  const id = await grantService().grant(manager.access, { projectId, userId: stranger.actor.userId, role: "VIEWER" });
  await expect(ownerDb.query("update project_access_grants set role='OWNER' where id=$1", [id])).rejects.toMatchObject({ code: "55000" });
  await expect(getDatabasePool().query("delete from project_access_grants where id=$1", [id])).rejects.toMatchObject({ code: "42501" });
  await grantService().revoke(manager.access, { projectId, grantId: id });
  await expect(ownerDb.query("update project_access_grants set ended_at=now() where id=$1", [id])).rejects.toMatchObject({ code: "55000" });
});

it("A1/A2: sends existing accounts active grants and unknown addresses pending grants", async () => {
  const recipient = await member("Recipient");
  const path = basePath + "/access";
  for (const [email, role] of [[" RECIPIENT@example.test ", "EDITOR"], ["future@example.test", "VIEWER"]]) {
    const result = await entry(path, "POST", manager.token, { email, role });
    expect(result.status, await result.clone().text()).toBe(200);
  }
  const list = await entry(path, "GET", manager.token);
  expect(await list.json()).toEqual(expect.arrayContaining([
    expect.objectContaining({ userId: recipient.actor.userId, email: "recipient@example.test", role: "EDITOR" }),
    expect.objectContaining({ userId: null, email: "future@example.test", role: "VIEWER" }),
  ]));
});

async function sharingProject() {
  return new ProjectService(getDatabase(), { access: manager.access }).createProject({ ...newProject("Sharing fixture"), actor: manager.actor });
}

const projectAccessPath = basePath + "/access";
const adminProjectAccessPath = "/api/admin/projects/[projectId]/access";

async function invite(projectId: string, email: string, role = "VIEWER") {
  const response = await entry(projectAccessPath, "POST", manager.token, { email, role }, { projectId });
  expect(response.status, await response.clone().text()).toBe(200);
  return (await response.json()).grantId as string;
}

it("A3/A4: refuses invalid, duplicate and ambiguous addresses without choosing an account", async () => {
  const { projectId } = await sharingProject();
  await member("Matched");
  await member("CrossClaim", { upn: "ambiguous@example.test" });
  await member("OtherClaim", { email: "ambiguous@example.test" });
  await invite(projectId, "matched@example.test");
  await invite(projectId, " futu\u0301re@example.test ");
  for (const [email, status, code] of [
    ["a@b,c@d", 400, "INVALID_ACCESS_ADDRESS"],
    ["MaTched@example.test", 409, "GRANT_EXISTS"],
    ["FUTÚRE@example.test", 409, "INVITATION_EXISTS"],
    ["ambiguous@example.test", 409, "AMBIGUOUS_RECIPIENT"],
  ] as const) {
    const response = await entry(projectAccessPath, "POST", manager.token, { email, role: "OWNER" }, { projectId });
    expect(response.status).toBe(status);
    expect(await response.json()).toMatchObject({ error: { code } });
  }
});

it("A5/A6/A7: concurrent matching sign-ins activate the highest role once per project and supersede other invitations", async () => {
  const first = await sharingProject();
  const second = await sharingProject();
  const third = await sharingProject();
  const objectId = newUuidV7();
  const options = { objectId, email: "peña@example.test", upn: "directory-upn@example.test" };
  const emailGrant = await invite(first.projectId, " PEN\u0303A@example.test ", "VIEWER");
  const upnGrant = await invite(first.projectId, options.upn, "EDITOR");
  const otherGrant = await invite(second.projectId, options.email, "VIEWER");
  const existing = await member("Activation member", { objectId, email: "previous@example.test" });
  const existingGrant = await invite(third.projectId, "previous@example.test");
  const superseded = await invite(third.projectId, options.email, "OWNER");

  const [actor] = await Promise.all([member("Activation member", options), member("Activation member", options)]);
  await member("Activation member", options);
  const directory = await entry("/api/projects", "GET", actor.token);
  expect(await directory.json()).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: first.projectId, role: "EDITOR" }),
    expect.objectContaining({ id: second.projectId, role: "VIEWER" }),
    expect.objectContaining({ id: third.projectId, role: "VIEWER" }),
  ]));
  const result = await ownerDb.query(`select id, user_id, role, replaces_grant_id, granted_by, granted_assurance, ended_by, end_reason
    from project_access_grants where id = any($1) or replaces_grant_id = any($1)`, [[emailGrant, upnGrant, otherGrant, existingGrant, superseded]]);
  expect(result.rows).toHaveLength(7);
  expect(result.rows).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: emailGrant, end_reason: "SUPERSEDED", ended_by: existing.actor.userId }),
    expect.objectContaining({ id: upnGrant, end_reason: "ACTIVATED", ended_by: existing.actor.userId }),
    expect.objectContaining({ id: otherGrant, end_reason: "ACTIVATED", ended_by: existing.actor.userId }),
    expect.objectContaining({ id: superseded, end_reason: "SUPERSEDED", ended_by: existing.actor.userId }),
    expect.objectContaining({ id: existingGrant, end_reason: null, role: "VIEWER" }),
    expect.objectContaining({ replaces_grant_id: upnGrant, granted_by: manager.actor.userId, granted_assurance: "ENTRA_VERIFIED", role: "EDITOR", end_reason: null }),
  ]));
  const history = await entry(projectAccessPath + "/history", "GET", manager.token, undefined, { projectId: first.projectId });
  expect(history.status, await history.clone().text()).toBe(200);
  const events = await history.json();
  expect(events[0]).toMatchObject({ kind: "activated", person: "Activation member", role: "EDITOR" });
  expect(events).toEqual(expect.arrayContaining([expect.objectContaining({ kind: "granted", person: options.upn, pending: true, actor: "Owner" })]));
  const stale = await entry(projectAccessPath + "/[grantId]/revoke", "POST", manager.token, {}, { projectId: first.projectId, grantId: upnGrant });
  expect(stale.status).toBe(404);
  expect(await stale.json()).toMatchObject({ error: { code: "GRANT_CHANGED" } });
});

it("A5–A7/A17: guests do not activate, revoke wins before activation, timeout defers privately and retries", async () => {
  const { projectId } = await sharingProject();
  const revoked = await invite(projectId, "revoked-before@example.test");
  const revoke = await entry(projectAccessPath + "/[grantId]/revoke", "POST", manager.token, {}, { projectId, grantId: revoked });
  expect(revoke.status).toBe(200);
  const refused = await member("Revoked before sign-in", { email: "revoked-before@example.test" });
  expect((await entry(basePath + "/scope", "GET", refused.token, undefined, { projectId })).status).toBe(404);

  const email = "private-activation@example.test";
  const guest = await invite(projectId, email);
  const guestAccount = await member("Activation Guest", { email, guest: true });
  expect((await entry(basePath + "/scope", "GET", guestAccount.token, undefined, { projectId })).status).toBe(404);
  const options = { objectId: newUuidV7(), email: "deferred@example.test" };
  const pending = await invite(projectId, options.email);
  const lock = await ownerDb.connect();
  try {
    await lock.query("begin");
    await lock.query("select id from projects where id=$1 for update", [projectId]);
    const deferred = await member("Private name", options);
    expect((await entry(basePath + "/scope", "GET", deferred.token, undefined, { projectId })).status).toBe(404);
  } finally { await lock.query("rollback"); lock.release(); }
  await vi.waitFor(async () => {
    await diagnostics.flush();
    const logged = await ownerDb.query("select error_code, actor_name, actor_key, message from diagnostic_events where subject_project_id=$1 and action='auth.access_activation'", [projectId]);
    expect(logged.rows).toEqual([{
      error_code: "ACCESS_ACTIVATION_DEFERRED", actor_name: null, actor_key: null,
      message: "Pending access activation will retry on the next sign-in.",
    }]);
  }, { timeout: 12_000, interval: 100 });
  const retried = await member("Private name", options);
  expect((await entry(basePath + "/scope", "GET", retried.token, undefined, { projectId })).status).toBe(200);
  const { rows } = await ownerDb.query("select id,end_reason from project_access_grants where id=any($1)", [[guest, pending]]);
  expect(rows).toEqual(expect.arrayContaining([{ id: guest, end_reason: null }, { id: pending, end_reason: "ACTIVATED" }]));
}, 30_000);

it("A8–A10/A12/A14: admin access is explicit, role changes replace grants and owners can remove themselves", async () => {
  const { projectId } = await sharingProject();
  const params = { projectId };
  expect((await entry(basePath + "/scope", "GET", admin.token, undefined, params)).status).toBe(404);
  const directory = await entry("/api/admin/access", "GET", admin.token);
  expect(directory.status, await directory.clone().text()).toBe(200);
  expect(await directory.json()).toEqual(expect.arrayContaining([expect.objectContaining({ id: projectId, owners: ["Owner"], people: 1 })]));
  const list = await entry(adminProjectAccessPath, "GET", admin.token, undefined, params);
  const [owner] = await list.json();
  const last = await entry(projectAccessPath + "/[grantId]/revoke", "POST", manager.token, {}, { ...params, grantId: owner.id });
  expect(last.status).toBe(409);
  expect(await last.json()).toMatchObject({ error: { code: "LAST_OWNER" } });
  const selfGrant = await entry(adminProjectAccessPath, "POST", admin.token, { email: "admin@example.test", role: "EDITOR" }, params);
  expect(selfGrant.status, await selfGrant.clone().text()).toBe(200);
  const { grantId } = await selfGrant.json();
  const role = await entry(adminProjectAccessPath + "/[grantId]/role", "POST", admin.token, { role: "OWNER" }, { ...params, grantId });
  expect(role.status, await role.clone().text()).toBe(200);
  const revoked = await entry(projectAccessPath + "/[grantId]/revoke", "POST", manager.token, {}, { ...params, grantId: owner.id });
  expect(revoked.status).toBe(200);
  expect((await entry(basePath + "/scope", "GET", manager.token, undefined, params)).status).toBe(404);
  expect((await entry(basePath + "/scope", "GET", admin.token, undefined, params)).status).toBe(200);
  const { rows } = await ownerDb.query("select id,replaces_grant_id,granted_by,ended_by,end_reason from project_access_grants where project_id=$1", [projectId]);
  expect(rows).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: grantId, granted_by: admin.actor.userId, ended_by: admin.actor.userId, end_reason: "ROLE_CHANGED" }),
    expect.objectContaining({ replaces_grant_id: grantId, granted_by: admin.actor.userId, end_reason: null }),
    expect.objectContaining({ id: owner.id, ended_by: manager.actor.userId, end_reason: "REVOKED" }),
  ]));
});

const execute = promisify(execFile);
function cli(script: "access-cutover" | "access-admin", args: string[], env: Record<string, string | undefined> = {}) {
  return execute(process.execPath, ["--import", "tsx", `scripts/ops/${script}.ts`, "--", ...args], {
    timeout: 30_000,
    env: { ...process.env, LOCAL_ACTOR_ID: "access-cli-operator", LOCAL_ACTOR_NAME: "Cutover operator", ...env },
  });
}

it("A13: HTTP preserves the last admin, CLI can revoke and recover it", async () => {
  const path = "/api/admin/users/[userId]/admin";
  const userId = admin.actor.userId;
  const last = await entry(path, "POST", admin.token, { grant: false }, { userId });
  expect(last.status).toBe(409);
  expect(await last.json()).toMatchObject({ error: { code: "LAST_ADMIN" } });
  await cli("access-admin", ["--revoke", "--email", "admin@example.test"]);
  expect((await entry("/api/admin/users", "GET", admin.token)).status).toBe(403);
  await cli("access-admin", ["--grant", "--email", "admin@example.test"]);
  const directory = await entry("/api/admin/users", "GET", admin.token);
  expect(await directory.json()).toEqual(expect.arrayContaining([expect.objectContaining({ id: userId, isSystemAdmin: true })]));
}, 40_000);

it("A15: cutover dry run writes nothing, apply covers every ownerless status and preserves the history tables", async () => {
  const bootstrap = await member("Go live", { upn: "go-live-upn@example.test" });
  const local = new ProjectService(getDatabase());
  const archived = await local.createProject({ ...newProject("Archived cutover", true), actor: operator });
  const active = await local.createProject({ ...newProject("Active cutover", true), actor: operator });
  await ownerDb.query("update projects set status='ARCHIVED', change_sequence=change_sequence+1 where id=$1", [archived.projectId]);
  const preexisting = await entry(adminProjectAccessPath, "POST", admin.token,
    { role: "EDITOR", email: "go-live-upn@example.test" }, { projectId: active.projectId });
  expect(preexisting.status).toBe(200);
  const inspect = () => ownerDb.query(`select
    (select md5(string_agg(to_jsonb(p)::text, ',' order by id)) from projects p) as projects,
    (select md5(string_agg(to_jsonb(c)::text, ',' order by id)) from change_sets c) as changes,
    (select md5(string_agg(to_jsonb(s)::text, ',' order by id)) from scope_item_revisions s) as revisions,
    (select md5(string_agg(to_jsonb(b)::text, ',' order by id)) from baselines b) as baselines`);
  const before = (await inspect()).rows;
  const countGrants = () => ownerDb.query("select (select count(*) from project_access_grants) as project, (select count(*) from system_admin_grants) as admin, (select count(*) from users) as people");
  const initial = (await countGrants()).rows;
  const flags = ["--admin-email", " GO-LIVE-UPN@example.test "];
  const dry = await cli("access-cutover", flags);
  expect(dry.stdout).toContain("Dry run for Go live.");
  expect(dry.stdout).toContain("Will add a System admin grant.");
  expect((await countGrants()).rows).toEqual(initial);
  const apply = await cli("access-cutover", [...flags, "--apply"]);
  expect(apply.stdout).toContain("Projects without an Owner: 0");
  expect((await inspect()).rows).toEqual(before);
  const directory = await entry("/api/projects", "GET", bootstrap.token);
  const result = await directory.json();
  expect(result).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: archived.projectId, role: "OWNER", status: "ARCHIVED", hidden: true }),
    expect.objectContaining({ id: active.projectId, role: "OWNER", hidden: true }),
  ]));
  expect(result).not.toEqual(expect.arrayContaining([expect.objectContaining({ id: projectId })]));
  const { rows } = await ownerDb.query(`select g.granted_assurance, u.name
    from project_access_grants g join users u on u.id=g.granted_by where g.project_id=any($1) and g.ended_at is null`, [[archived.projectId, active.projectId]]);
  expect(rows).toEqual(Array.from({ length: 2 }, () => ({ granted_assurance: "LOCAL_UNVERIFIED", name: "Cutover operator" })));
  const history = await entry(projectAccessPath + "/history", "GET", bootstrap.token, undefined, { projectId: active.projectId });
  expect(await history.json()).toMatchObject([
    { kind: "cutover", person: "Go live", role: "OWNER" },
    { kind: "granted", person: "Go live", role: "EDITOR" },
  ]);
  expect((await cli("access-cutover", [...flags, "--apply"])).stdout).toContain("Owner grants added: 0.");
  await expect(cli("access-cutover", ["--admin-email", "missing@example.test"])).rejects.toMatchObject({ code: 2, stderr: expect.stringContaining("Sign in once") });
  await expect(cli("access-cutover", flags, { LOCAL_ACTOR_ID: "" })).rejects.toMatchObject({ code: 2, stderr: expect.stringContaining("LOCAL_ACTOR_ID") });
}, 60_000);

it("A16: the access routes and both commands are unavailable in local mode", async () => {
  vi.stubEnv("SCOPESIGMA_SIGN_IN", "unprotected-local");
  for (const key of Object.keys(process.env).filter(key => key.startsWith("SCOPESIGMA_ENTRA_") || key === "SCOPESIGMA_PUBLIC_ORIGIN")) {
    vi.stubEnv(key, undefined);
  }
  const connect = vi.spyOn(getDatabasePool(), "connect");
  try {
    for (const route of routes.filter(row => row.path.includes("/access") || row.path.startsWith("/api/admin/users"))) {
      const result = await entry(route.path, route.method, undefined, {}, { grantId: newUuidV7(), userId: newUuidV7() });
      expect(result.status, route.path).toBe(404);
      expect(result.headers.get("Cache-Control")).toBe("no-store");
    }
    expect(connect).not.toHaveBeenCalled();
  } finally { connect.mockRestore(); }
  const error = { code: 2, stderr: expect.stringContaining("Sign-in mode is unprotected-local; nothing to cut over.") };
  await expect(cli("access-cutover", ["--admin-email", "admin@example.test"])).rejects.toMatchObject(error);
  await expect(cli("access-admin", ["--grant", "--email", "admin@example.test"])).rejects.toMatchObject(error);
}, 60_000);

it("#601 bounds activation across locked projects and retries the remaining invitations on sign-in", async () => {
  const options = { objectId: newUuidV7(), email: "activation-budget@example.test" };
  const ids: string[] = [];
  for (let index = 0; index < 4; index++) ids.push((await sharingProject()).projectId);
  ids.sort();
  for (const projectId of ids) await invite(projectId, options.email);
  const lock = await ownerDb.connect();
  try {
    await lock.query("begin");
    await lock.query("select id from projects where id=any($1) for update", [ids.slice(0, 3)]);
    const started = performance.now();
    const signedIn = await member("Budget member", options);
    expect(performance.now() - started).toBeLessThan(5_500);
    expect(await (await entry("/api/projects", "GET", signedIn.token)).json()).toEqual([]);
    const remaining = await ownerDb.query("select count(*)::int as count from project_access_grants where pending_email=$1 and ended_at is null", [options.email]);
    expect(remaining.rows[0]?.count).toBe(4);
  } finally {
    await lock.query("rollback");
    lock.release();
  }
  const retried = await member("Budget member", options);
  expect(await (await entry("/api/projects", "GET", retried.token)).json()).toHaveLength(4);
}, 20_000);

it("#601 revokes the active replacement after activation wins over a stale revoke", async () => {
  const { projectId } = await sharingProject();
  const email = "activate-before-revoke@example.test";
  const invitation = await invite(projectId, email);
  const recipient = await member("Activation before revoke", { email });
  const revoke = (grantId: string) => entry(projectAccessPath + "/[grantId]/revoke", "POST", manager.token, {}, { projectId, grantId });
  const stale = await revoke(invitation);
  expect(stale.status).toBe(404);
  expect(await stale.json()).toMatchObject({ error: { code: "GRANT_CHANGED" } });
  const active = await grantService().list(manager.access, "owner", projectId);
  const replacement = active.find(row => row.userId === recipient.actor.userId)!;
  expect((await revoke(replacement.id)).status).toBe(200);
  expect((await entry(basePath + "/scope", "GET", recipient.token, undefined, { projectId })).status).toBe(404);
});

it("records Owner-only template settings, grants implicit read, and revokes it on unflag or hide", async () => {
  const source = await (await entry("/api/projects", "POST", manager.token, newProject("Template settings"))).json();
  const params = { projectId: source.projectId as string };
  const setting = basePath + "/template", scope = basePath + "/scope";
  const mark = { requestId: newUuidV7(), isTemplate: true, baseRevisionId: null };
  await grantService().grant(manager.access, { ...params, userId: editor.actor.userId, role: "EDITOR" });
  expect((await entry(setting, "POST", editor.token, mark, params)).status).toBe(403);
  const response = await entry(setting, "POST", manager.token, mark, params);
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ committedSequence: 2, replayed: false });
  expect((await entry(scope, "GET", stranger.token, undefined, params)).status).toBe(200);
  expect((await entry(basePath + "/copy/preview", "POST", stranger.token, {}, params)).status).toBe(403);
  await expect(authorizeProject(getDatabase(), editor.access, params.projectId, "write")).resolves.toBeUndefined();
  const listed = await (await entry("/api/projects", "GET", stranger.token)).json();
  expect(listed).toContainEqual(expect.objectContaining({ id: params.projectId, isTemplate: true, role: "VIEWER" }));
  const hide = await entry(basePath + "/visibility", "POST", manager.token,
    { requestId: newUuidV7(), hidden: true, expectedHidden: false }, params);
  expect(hide.status).toBe(200);
  expect((await entry(scope, "GET", stranger.token, undefined, params)).status).toBe(404);
  expect((await entry(scope, "GET", editor.token, undefined, params)).status).toBe(200);
  const ownerList = await (await entry("/api/projects", "GET", manager.token)).json();
  const revision = ownerList.find((row: { id: string }) => row.id === params.projectId).templateRevisionId as string;
  const unmark = { requestId: newUuidV7(), isTemplate: false, baseRevisionId: revision };
  expect((await entry(setting, "POST", manager.token, { ...unmark, baseRevisionId: null }, params)).status).toBe(409);
  expect((await entry(setting, "POST", manager.token, unmark, params)).status).toBe(200);
  expect(await (await entry(setting, "POST", manager.token, unmark, params)).json()).toMatchObject({ committedSequence: 4, replayed: true });
  const history = await ownerDb.query(
    "select r.id, r.is_template, c.created_sequence::int as sequence, a.event_type from project_template_revisions r join change_sets c on c.id = r.change_set_id join audit_events a on a.subject_revision_id = r.id where r.project_id=$1 order by r.project_sequence",
    [params.projectId],
  );
  expect(history.rows).toEqual([
    { id: revision, is_template: true, sequence: 2, event_type: "PROJECT_TEMPLATE_CHANGED" },
    { id: expect.any(String), is_template: false, sequence: 4, event_type: "PROJECT_TEMPLATE_CHANGED" },
  ]);
  await expect(ownerDb.query("update project_template_revisions set is_template=false where id=$1", [revision])).rejects.toMatchObject({ code: "55000" });
});

it("keeps implicit template access separate from pending, active and revoked sharing grants", async () => {
  const { projectId } = await sharingProject();
  const params = { projectId };
  const setting = basePath + "/template";
  const mark = await entry(setting, "POST", manager.token,
    { requestId: newUuidV7(), isTemplate: true, baseRevisionId: null }, params);
  expect(mark.status).toBe(200);
  const email = "template-invitation@example.test";
  const invitation = await invite(projectId, email, "EDITOR");
  const list = (path: string, token: string) => entry(path, "GET", token, undefined, params);
  const projectFor = async (token: string) => {
    const directory = await (await entry("/api/projects", "GET", token)).json() as { id: string; role: string; templateRevisionId: string | null }[];
    return directory.find(project => project.id === projectId);
  };
  expect((await projectFor(stranger.token))?.role).toBe("VIEWER");
  expect((await list(projectAccessPath, stranger.token)).status).toBe(403);
  expect((await list(projectAccessPath + "/history", stranger.token)).status).toBe(403);
  expect((await list(adminProjectAccessPath, stranger.token)).status).toBe(403);
  const pending = [expect.objectContaining({ userId: manager.actor.userId, role: "OWNER" }),
    expect.objectContaining({ id: invitation, email, userId: null, role: "EDITOR" })];
  for (const response of [await list(projectAccessPath, manager.token), await list(adminProjectAccessPath, admin.token)]) {
    expect(response.status).toBe(200);
    const grants = await response.json();
    expect(grants).toHaveLength(pending.length);
    expect(grants).toEqual(expect.arrayContaining(pending));
  }

  const recipient = await member("Template invitee", { email });
  expect((await projectFor(recipient.token))?.role).toBe("EDITOR");
  expect((await list(projectAccessPath, recipient.token)).status).toBe(403);
  const active = await grantService().list(manager.access, "owner", projectId);
  const activated = active.find(row => row.userId === recipient.actor.userId)!;
  const revoke = await entry(projectAccessPath + "/[grantId]/revoke", "POST", manager.token, {}, { ...params, grantId: activated.id });
  expect(revoke.status).toBe(200);
  expect((await projectFor(recipient.token))?.role).toBe("VIEWER");
  const baseRevisionId = (await projectFor(manager.token))?.templateRevisionId;
  const unmark = await entry(setting, "POST", manager.token, { requestId: newUuidV7(), isTemplate: false, baseRevisionId }, params);
  expect(unmark.status).toBe(200);
  expect(await projectFor(recipient.token)).toBeUndefined();
});

it("lists current top-level template groups and creates an independent project using the current copy engine", async () => {
  const fixture = copyFixture(newProject("Clone source").code);
  const root = fixture.scope!;
  root.children = [{ type: "GROUP", ref: "assembly", title: "Assembly", children: root.children }];
  const engineering = fixture.phases![0]!;
  fixture.phases = [{ ref: "delivery", name: "Delivery", children: [engineering] }, fixture.phases![1]!];
  const db = getDatabase();
  const content = JSON.stringify(fixture);
  const preview = await new ProjectImportService(db).preview({ content });
  expect(preview.errors).toEqual([]);
  const imported = await entry("/api/projects/import/commit", "POST", manager.token, {
    content, ...fixture.project, requestId: newUuidV7(), sha256: preview.sha256, fingerprint: preview.fingerprint,
    acknowledgedWarningIds: preview.warnings.map(warning => warning.id),
    changeSet: { reasonCode: "OTHER", internalReason: "Import template fixture" },
  });
  expect(imported.status).toBe(200);
  const { projectId: sourceId } = await imported.json() as { projectId: string };
  const params = { projectId: sourceId };
  const setting = basePath + "/template";
  const mark = await entry(setting, "POST", manager.token, { requestId: newUuidV7(), isTemplate: true, baseRevisionId: null }, params);
  expect(mark.status).toBe(200);
  expect((await entry("/api/projects/templates", "GET")).status).toBe(401);
  const library = await (await entry("/api/projects/templates", "GET", stranger.token)).json() as TemplateProject[];
  expect(library).toEqual([{ id: sourceId, ...fixture.project, groups: [{ id: expect.any(String), title: "Assembly" }] }]);
  const templateGroup = library[0]!.groups[0]!;
  const sourceScope = await (await entry(basePath + "/scope", "GET", stranger.token, undefined, params)).json() as ScopeWorkspace;
  const leaf = sourceScope.items.find(item => item.nodeType === "WORK_PACKAGE")!;
  const service = new ProjectService(db, { access: manager.access });
  const change = await service.createChangeSet({ ...params, actor: manager.actor, requestId: newUuidV7(),
    reasonCode: "OTHER", internalReason: "Update current template scope", sourceType: "MANUAL" });
  await service.reviseScopeItem({ ...params, scopeItemId: leaf.id, baseRevisionId: leaf.revisionId,
    changeSetId: change.entityId, requestId: newUuidV7(), actor: manager.actor, patch: { title: "Current assembly work", contractType: "EFFORT_BASED" } });
  const command = { ...newProject("Clone"), templateProjectId: sourceId };
  const created = await entry("/api/projects", "POST", stranger.token, command);
  expect(created.status, await created.clone().text()).toBe(200);
  const result = await created.json() as { projectId: string };
  expect(result).toMatchObject({ committedSequence: 1, replayed: false });
  expect(await (await entry("/api/projects", "POST", stranger.token, command)).json()).toMatchObject({ ...result, replayed: true });
  const target = { projectId: result.projectId };
  const directory = await (await entry("/api/projects", "GET", stranger.token)).json();
  expect(directory).toContainEqual(expect.objectContaining({ id: target.projectId, role: "OWNER", isTemplate: false }));
  expect((await entry(basePath + "/scope", "GET", manager.token, undefined, target)).status).toBe(404);
  const copied = await (await entry(basePath + "/scope", "GET", stranger.token, undefined, target)).json() as ScopeWorkspace;
  expect(copied.items.map(item => item.title)).toEqual(["Source scope", "Assembly", "Current assembly work"]);
  const copiedRoots = copied.items.filter(item => item.parentId === null);
  expect(copiedRoots).toEqual([expect.objectContaining({ title: root.title, nodeType: "GROUP", projectSequence: 1 })]);
  const copiedLeaf = copied.items.find(item => item.nodeType === "WORK_PACKAGE")!;
  expect(copiedLeaf.contractType).toBe("EFFORT_BASED");
  expect(copiedLeaf.estimate).toMatchObject({ expectedEffortHours: "10.000000" });
  expect(copiedLeaf.estimate?.allocations.map(row => row.phase.name)).toEqual(["Engineering", "Fabrication"]);
  expect(copiedLeaf.resources.map(row => row.name).sort()).toEqual(["Field technicians", "Software"]);
  const copiedPhases = await db.select().from(schema.phaseRevisions).where(eq(schema.phaseRevisions.projectId, target.projectId));
  const copiedEngineering = copiedPhases.find(phase => phase.name === "Engineering")!;
  expect(copiedEngineering.parentPhaseId).toBe(copiedPhases.find(phase => phase.name === "Delivery")!.phaseId);
  expect(copiedLeaf.estimate?.allocations[0]?.phase.id).toBe(copiedEngineering.phaseId);
  expect(copiedEngineering.phaseId).not.toBe(leaf.estimate?.allocations[0]?.phase.id);
  const provenance = await db.select().from(schema.scopeItemCopyProvenance)
    .where(and(eq(schema.scopeItemCopyProvenance.projectId, target.projectId), eq(schema.scopeItemCopyProvenance.scopeItemId, copiedLeaf.id)));
  expect(provenance[0]).toMatchObject({ sourceProjectId: sourceId, sourceScopeItemId: leaf.id, sourceSequence: change.committedSequence + 1 });

  const copyInput = { fromTemplateLibrary: true, sourceProjectId: sourceId, sourceItemId: templateGroup.id,
    targetParentId: copied.items.find(item => item.parentId === null)!.id };
  const previewRoute = basePath + "/copy/preview", commitRoute = basePath + "/copy/commit";
  const first = await entry(previewRoute, "POST", stranger.token, copyInput, target);
  expect(first.status).toBe(200);
  const firstPreview = await first.json() as CopyPreview;
  const insertedCommand = (value: CopyPreview) => ({
    ...copyInput, requestId: newUuidV7(), sourceSequence: value.sourceSequence, targetSequence: value.targetSequence,
    fingerprint: value.fingerprint, acknowledgedWarningIds: [],
  });
  expect(firstPreview.canCommit).toBe(true);
  await service.reviseScopeItem({ ...params, scopeItemId: templateGroup.id,
    baseRevisionId: sourceScope.items.find(item => item.id === templateGroup.id)!.revisionId,
    changeSetId: change.entityId, requestId: newUuidV7(), actor: manager.actor, patch: { title: "Current assembly" } });
  const stale = await entry(commitRoute, "POST", stranger.token, insertedCommand(firstPreview), target);
  expect(stale.status).toBe(409);
  expect(await stale.json()).toMatchObject({ error: { code: "COPY_PREVIEW_STALE" } });
  const latest = await (await entry(previewRoute, "POST", stranger.token, copyInput, target)).json() as CopyPreview;
  expect((await entry(commitRoute, "POST", stranger.token, insertedCommand(latest), target)).status).toBe(200);
  const sourceEntry = (await (await entry("/api/projects", "GET", manager.token)).json()).find((row: { id: string }) => row.id === sourceId);
  expect((await entry(setting, "POST", manager.token, { requestId: newUuidV7(),
    isTemplate: false, baseRevisionId: sourceEntry.templateRevisionId }, params)).status).toBe(200);
  expect(await (await entry("/api/projects/templates", "GET", stranger.token)).json()).toEqual([]);
  expect((await entry(previewRoute, "POST", stranger.token, copyInput, target)).status).toBe(404);
  const rejected = { ...newProject("Unavailable template"), templateProjectId: sourceId };
  expect((await entry("/api/projects", "POST", stranger.token, rejected)).status).toBe(404);
  expect((await ownerDb.query("select 1 from projects where code = $1", [rejected.code])).rowCount).toBe(0);
});

it("rolls back the project, Owner grant, Change Set and provenance when a template copy fails after writing scope", async () => {
  const db = getDatabase();
  const owner = new ProjectService(db, { access: manager.access });
  const source = await owner.createProject({ ...newProject("Template rollback source"), actor: manager.actor });
  const marked = await entry(basePath + "/template", "POST", manager.token,
    { requestId: newUuidV7(), isTemplate: true, baseRevisionId: null }, { projectId: source.projectId });
  expect(marked.status).toBe(200);

  const copy = copyWrites.writeProjectCopy;
  let written: { projectId: string; changeSetId: string } | undefined;
  const failAfterCopy = vi.spyOn(copyWrites, "writeProjectCopy").mockImplementationOnce(async (tx, input) => {
    const result = await copy(tx, input);
    written = { changeSetId: result.changeSetId, projectId: input.projectId };
    throw new Error("Injected failure after copy provenance");
  });
  const command = { ...newProject("Rolled-back clone"), templateProjectId: source.projectId, actor: stranger.actor };
  try {
    await expect(new ProjectService(db, { access: stranger.access }).createProject(command))
      .rejects.toThrow("Injected failure after copy provenance");
  } finally { failAfterCopy.mockRestore(); }
  expect(written).toBeDefined();
  const { projectId, changeSetId } = written!;
  expect(await db.select({ id: schema.projects.id }).from(schema.projects).where(eq(schema.projects.code, command.code))).toEqual([]);
  expect(await db.select({ id: schema.projectAccessGrants.id }).from(schema.projectAccessGrants).where(eq(schema.projectAccessGrants.projectId, projectId))).toEqual([]);
  expect(await db.select({ id: schema.changeSets.id }).from(schema.changeSets).where(eq(schema.changeSets.id, changeSetId))).toEqual([]);
  expect(await db.select({ id: schema.scopeItemCopyProvenance.scopeItemId }).from(schema.scopeItemCopyProvenance)
    .where(eq(schema.scopeItemCopyProvenance.projectId, projectId))).toEqual([]);
});
