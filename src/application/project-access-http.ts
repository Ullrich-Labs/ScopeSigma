import { z } from "zod";
import { readSignInConfiguration } from "@/config/sign-in";
import { getDatabase } from "@/db/client";
import { editingResponse, validateEditingWriteRequest } from "./editing-http";
import { readJsonBody } from "./json-body";
import { ProjectAccessGrantService, requestAccess } from "./project-access";
import { requestActor, signInRequired } from "./request-actor";

const projectParams = z.object({ projectId: z.uuid() });
const grantParams = projectParams.extend({ grantId: z.uuid() });
const roleInput = z.object({ role: z.enum(["VIEWER", "EDITOR", "OWNER"]) }).strict();
const shareInput = roleInput.extend({ email: z.string() }).strict();
const adminInput = z.object({ grant: z.boolean() }).strict();
type Authority = "owner" | "admin";
type ProjectContext = { params: Promise<{ projectId: string }> };
type GrantContext = { params: Promise<{ projectId: string; grantId: string }> };

function entraSettings() {
  const settings = readSignInConfiguration();
  if (settings.mode !== "entra") throw signInRequired();
  return settings;
}

async function entraAccess(request: Request) {
  const access = await requestAccess(getDatabase, request);
  if (access.mode !== "entra") throw signInRequired();
  return access;
}

export function listAccess(authority: Authority) {
  return (request: Request, { params }: ProjectContext) => editingResponse(async () => {
    const { projectId } = projectParams.parse(await params);
    return new ProjectAccessGrantService(getDatabase()).list(await entraAccess(request), authority, projectId);
  });
}

export function listAccessHistory(authority: Authority) {
  return (request: Request, { params }: ProjectContext) => editingResponse(async () => {
    const { projectId } = projectParams.parse(await params);
    return new ProjectAccessGrantService(getDatabase()).history(await entraAccess(request), authority, projectId);
  });
}

export function shareAccess(authority: Authority) {
  return (request: Request, { params }: ProjectContext) => editingResponse(async () => {
    validateEditingWriteRequest(request);
    const db = getDatabase();
    const { userId } = await requestActor(db, request);
    const { projectId } = projectParams.parse(await params);
    const input = shareInput.parse(await readJsonBody(request));
    return new ProjectAccessGrantService(db).share({ mode: "entra", userId }, authority, { ...input, projectId, tenantId: entraSettings().tenantId });
  });
}

export function changeAccessRole(authority: Authority) {
  return (request: Request, { params }: GrantContext) => editingResponse(async () => {
    validateEditingWriteRequest(request);
    const db = getDatabase();
    const { userId } = await requestActor(db, request);
    const ids = grantParams.parse(await params);
    const input = roleInput.parse(await readJsonBody(request));
    const grantId = await new ProjectAccessGrantService(db).changeRole({ mode: "entra", userId }, { ...ids, ...input }, authority);
    return { grantId };
  });
}

export function revokeAccess(authority: Authority) {
  return (request: Request, { params }: GrantContext) => editingResponse(async () => {
    validateEditingWriteRequest(request);
    const db = getDatabase();
    const { userId } = await requestActor(db, request);
    const ids = grantParams.parse(await params);
    z.strictObject({}).parse(await readJsonBody(request));
    await new ProjectAccessGrantService(db).revoke({ mode: "entra", userId }, ids, authority);
    return { revoked: true };
  });
}

export const listAdminPeople = (request: Request) => editingResponse(async () =>
  new ProjectAccessGrantService(getDatabase()).adminPeople(await entraAccess(request), entraSettings().tenantId));

export const listAdminProjects = (request: Request) => editingResponse(async () =>
  new ProjectAccessGrantService(getDatabase()).adminProjects(await entraAccess(request)));

export const changeAdminAccess = (request: Request, { params }: { params: Promise<{ userId: string }> }) => editingResponse(async () => {
  validateEditingWriteRequest(request);
  const db = getDatabase();
  const actor = await requestActor(db, request);
  const { userId } = z.object({ userId: z.uuid() }).parse(await params);
  const { grant } = adminInput.parse(await readJsonBody(request));
  const service = new ProjectAccessGrantService(db);
  const access = { mode: "entra", userId: actor.userId } as const;
  if (grant) await service.grantAdmin(userId, actor, access, entraSettings().tenantId);
  else await service.revokeAdmin(userId, actor, access, entraSettings().tenantId);
  return { granted: grant };
});
