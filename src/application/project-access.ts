import { and, asc, eq, inArray, isNotNull, isNull, or, sql, type SQL, type SQLWrapper } from "drizzle-orm";
import { z } from "zod";

import { readSignInConfiguration } from "@/config/sign-in";
import { getDatabase, type ScopeSigmaDatabase, type ScopeSigmaTransaction } from "@/db/client";
import { projectAccessGrants, projects, projectTemplateRevisions, systemAdminGrants, users } from "@/db/schema";
import { normalizeAccessAddress } from "@/shared/access-address";
import { newUuidV7 } from "@/shared/uuid";
import { sessionCookie, verifiedSession } from "./auth/session";
import { diagnostics, recordActivationDeferred } from "./diagnostics";
import { noteDiagnosticError } from "./diagnostics/context";
import { ApplicationError, NotFoundError, postgresErrorCode, ProjectLockTimeoutError } from "./errors";
import { classifyHttpError, httpErrorResponse, type HttpErrorPolicy } from "./http-error-envelope";
import type { Actor } from "./project-command-schemas";
import { postgresConstraint } from "./project-creation-lock";
import { projectLockTimeoutSql } from "./project-lock-timeout";
import { signInRequired, signedInRequestActor } from "./request-actor";

export type ProjectCapability = "read" | "write" | "share";
export type Access = { mode: "unprotected-local" } | { mode: "entra"; userId: string };
type EntraAccess = Extract<Access, { mode: "entra" }>;
type GrantAuthority = "owner" | "admin";
export type LockedProject = typeof projects.$inferSelect;
type Database = ScopeSigmaDatabase | ScopeSigmaTransaction;
type ProjectGrant = typeof projectAccessGrants.$inferSelect;
export type ProjectRole = ProjectGrant["role"];

export const localAccess = { mode: "unprotected-local" } as const;

export async function requestAccess(db: ScopeSigmaDatabase | (() => ScopeSigmaDatabase), request: Request): Promise<Access> {
  const settings = readSignInConfiguration();
  if (settings.mode === "unprotected-local") return localAccess;
  const { userId } = await signedInRequestActor(db, request, settings.tenantId);
  return { mode: "entra", userId };
}

export async function pageAccess(db: ScopeSigmaDatabase): Promise<Access> {
  const settings = readSignInConfiguration();
  if (settings.mode === "unprotected-local") return localAccess;
  const { cookies } = await import("next/headers.js");
  const token = (await cookies()).get(sessionCookie)?.value;
  const actor = await verifiedSession(db, token, settings.tenantId);
  if (!actor) throw signInRequired();
  return { mode: "entra", userId: actor.userId };
}

/** Internal callers can use local actors. An Entra mutation must carry the verified HTTP access context. */
export function mutationAccess(actor: Actor, access: Access = localAccess): Access {
  if (actor.assurance === "ENTRA_VERIFIED") {
    if (access.mode !== "entra" || access.userId !== actor.userId) throw signInRequired();
  } else if (access.mode === "entra") {
    throw signInRequired();
  }
  return access;
}

function projectNotFound() {
  return new ApplicationError({ code: "PROJECT_NOT_FOUND", message: "Project was not found.", httpStatus: 404 });
}

function activeGrant(userId: string) {
  return and(eq(projectAccessGrants.projectId, projects.id), eq(projectAccessGrants.userId, userId), isNull(projectAccessGrants.endedAt));
}

export function latestTemplateRevision<T>(column: SQLWrapper): SQL<T | null> {
  const r = projectTemplateRevisions;
  return sql`(select ${column} from ${r} where ${r.projectId} = ${sql`${projects.id}`} order by ${r.projectSequence} desc limit 1)`;
}

export function visibleTemplateProject(): SQL {
  return and(eq(projects.hidden, false), sql`${latestTemplateRevision(projectTemplateRevisions.isTemplate)} is true`)!;
}

const copySourceFields = {
  id: projects.id, code: projects.code, name: projects.name, status: projects.status,
  sequence: projects.changeSequence, isTemplate: sql<boolean>`coalesce(${latestTemplateRevision(projectTemplateRevisions.isTemplate)}, false)`,
};
export type AuthorizedCopySource = Pick<LockedProject, "id" | "code" | "name" | "status"> & {
  sequence: number;
  isTemplate: boolean;
};

export function authorizeProject(db: Database, access: Access, projectId: string, cap: "read",
  options: { visibleOnly: true; templateOnly?: boolean }): Promise<AuthorizedCopySource>;
export function authorizeProject(db: Database, access: Access, projectId: string, cap: ProjectCapability): Promise<void>;
export async function authorizeProject(db: Database, access: Access, projectId: string, cap: ProjectCapability,
  options?: { visibleOnly: true; templateOnly?: boolean }): Promise<AuthorizedCopySource | void> {
  if (access.mode === "unprotected-local" && !options) return;
  const [project] = await db.select({
    ...copySourceFields,
    ...(access.mode === "entra" ? { role: visibleProjectRole(access) } : {}),
  }).from(projects).where(and(eq(projects.id, projectId),
    options?.templateOnly ? visibleTemplateProject() : undefined,
    options && !options.templateOnly ? eq(projects.hidden, false) : undefined,
    visibleProjectsWhere(access),
  ));
  if (!project) throw projectNotFound();
  if ((cap === "write" && project.role === "VIEWER") || (cap === "share" && project.role !== "OWNER")) {
    throw new ApplicationError({ code: "PROJECT_PERMISSION_DENIED", httpStatus: 403,
      message: cap === "share" ? "Owner access is required." : "Viewer access is read-only." });
  }
  if (options) {
    const { role: _role, ...source } = project;
    void _role;
    return source;
  }
}

/** Call first inside the write transaction, after setting lock_timeout and before reading any receipt.
 * A copy rechecks source read access separately, without locking the source. */
export async function lockProjectForWrite(tx: ScopeSigmaTransaction, access: Access, projectId: string, cap: ProjectCapability): Promise<LockedProject> {
  const [project] = await tx.select().from(projects).where(eq(projects.id, projectId)).for("update");
  if (!project) {
    if (access.mode === "entra") throw projectNotFound();
    throw new NotFoundError("Project was not found.", { projectId });
  }
  await authorizeProject(tx, access, projectId, cap);
  return project;
}

/** Pin a baseline preflight to the observed project sequence after its write pre-check. */
export async function lockProjectForPreflight(tx: ScopeSigmaTransaction, projectId: string) {
  const [project] = await tx.select({ id: projects.id, changeSequence: projects.changeSequence })
    .from(projects).where(eq(projects.id, projectId)).for("share");
  if (!project) throw new NotFoundError("Project was not found.", { projectId });
  return project;
}

export function visibleProjectsWhere(access: Access): SQL | undefined {
  if (access.mode === "entra") {
    return or(sql`exists (select 1 from ${projectAccessGrants} where ${activeGrant(access.userId)})`, visibleTemplateProject());
  }
}

export function visibleProjectRole(access: Extract<Access, { mode: "entra" }>): SQL<ProjectRole> {
  return sql`coalesce((select ${projectAccessGrants.role} from ${projectAccessGrants} where ${activeGrant(access.userId)}), 'VIEWER')`;
}

/**
 * Sharing changes of one project for Project history (#760, D-199): rows (type, key, at, actor_id, payload) with the
 * same event semantics as the Share dialog's access history. Invited addresses are never included. Read-only.
 */
export function projectGrantTimeline(projectId: string, filter: { person: string | null; from: string | null; to: string | null }): SQL {
  const { person, from, to } = filter;
  const window = (column: SQL) => sql`${person ? sql`and ${column} = ${person}::uuid` : sql``}`;
  return sql`
    select 'SHARING'::text, 'g:' || g.id::text || ':start', g.granted_at, g.granted_by,
      jsonb_build_object('id', g.id, 'role', g.role, 'recipient', recipient.name,
        'change', case when prior.end_reason = 'ACTIVATED' then 'activated' when prior.end_reason = 'ROLE_CHANGED' then 'changed'
          when g.granted_assurance = 'LOCAL_UNVERIFIED' then 'cutover' else 'granted' end)
    from ${projectAccessGrants} g
    left join ${users} recipient on recipient.id = g.user_id
    left join ${projectAccessGrants} prior on prior.project_id = g.project_id and prior.id = g.replaces_grant_id
    where g.project_id = ${projectId}::uuid ${window(sql`g.granted_by`)}
      ${from ? sql`and g.granted_at >= ${from}::timestamptz` : sql``}
      ${to ? sql`and g.granted_at < ${to}::timestamptz` : sql``}
    union all
    select 'SHARING'::text, 'g:' || g.id::text || ':end', g.ended_at, g.ended_by,
      jsonb_build_object('id', g.id, 'role', g.role, 'recipient', recipient.name,
        'change', case g.end_reason when 'SUPERSEDED' then 'superseded' else 'removed' end)
    from ${projectAccessGrants} g left join ${users} recipient on recipient.id = g.user_id
    where g.project_id = ${projectId}::uuid and g.end_reason in ('REVOKED', 'SUPERSEDED') ${window(sql`g.ended_by`)}
      ${from ? sql`and g.ended_at >= ${from}::timestamptz` : sql``}
      ${to ? sql`and g.ended_at < ${to}::timestamptz` : sql``}`;
}

/** People who granted or ended access to one project, as a single-column select for Project history. */
export function projectGrantActors(projectId: string): SQL {
  return sql`select granted_by from ${projectAccessGrants} where project_id = ${projectId}::uuid
    union select ended_by from ${projectAccessGrants} where project_id = ${projectId}::uuid and end_reason in ('REVOKED', 'SUPERSEDED')`;
}

export async function hasSystemAdminGrant(db: Database, userId: string) {
  const [grant] = await db.select({ id: systemAdminGrants.id }).from(systemAdminGrants)
    .where(and(eq(systemAdminGrants.userId, userId), isNull(systemAdminGrants.endedAt)));
  return !!grant;
}

export async function authorizeSystemAdmin(db: Database, access: Access): Promise<void> {
  if (access.mode === "unprotected-local") return;
  if (!await hasSystemAdminGrant(db, access.userId)) {
    throw new ApplicationError({ code: "ADMIN_REQUIRED", httpStatus: 403, message: "System admin access is required." });
  }
}

/** Access checks use the one error envelope (#235): database loss is a retryable 503, anything unexpected a 500. */
const accessErrors: HttpErrorPolicy = { details: false,
  unavailable: { code: "ACCESS_UNAVAILABLE", message: "Access could not be checked. Retry the request." } };
function accessErrorResponse(error: unknown, project = false) {
  noteDiagnosticError(error);
  const failure = classifyHttpError(error, accessErrors);
  return httpErrorResponse(project && failure.httpStatus === 404 ? projectNotFound() : failure, accessErrors);
}

export function withProjectAccess<P extends { projectId: string }>(
  cap: ProjectCapability,
  handler: (request: Request, context: { params: Promise<P>; projectId: string; access: Access; db: ScopeSigmaDatabase }) => Promise<Response>,
  database = getDatabase,
  mode?: "entra-only",
) {
  return async (request: Request, { params }: { params: Promise<P> }): Promise<Response> => {
    let access: Access = localAccess;
    let projectId: string;
    try {
      if (readSignInConfiguration().mode === "entra") {
        access = await requestAccess(database, request);
      } else if (mode === "entra-only") {
        return accessFeatureNotFound();
      }
      projectId = (await params).projectId;
      if (access.mode === "entra") {
        if (!z.uuid().safeParse(projectId).success) throw projectNotFound();
        await authorizeProject(database(), access, projectId, cap);
      }
    } catch (error) {
      return accessErrorResponse(error, true);
    }
    const response = await handler(request, { params, projectId, access, get db() { return database(); } });
    if (access.mode === "entra" && response.status === 404 && mode !== "entra-only") return accessErrorResponse(projectNotFound(), true);
    return response;
  };
}

function accessFeatureNotFound() {
  return accessErrorResponse(new NotFoundError("Not found."));
}

export function withSystemAdmin<A extends unknown[]>(
  handler: (request: Request, ...args: A) => Promise<Response>,
  database = getDatabase,
  mode?: "entra-only",
) {
  return async (request: Request, ...args: A): Promise<Response> => {
    try {
      if (readSignInConfiguration().mode === "entra") {
        const access = await requestAccess(database, request);
        await authorizeSystemAdmin(database(), access);
      } else if (mode === "entra-only") {
        return accessFeatureNotFound();
      }
    } catch (error) {
      return accessErrorResponse(error);
    }
    return handler(request, ...args);
  };
}

export async function grantCreatorOwner(tx: ScopeSigmaTransaction, access: Access, projectId: string, actor: Actor): Promise<void> {
  if (mutationAccess(actor, access).mode === "unprotected-local") return;
  await tx.insert(projectAccessGrants).values({
    id: newUuidV7(), projectId, userId: actor.userId, role: "OWNER", grantedBy: actor.userId, grantedAssurance: actor.assurance,
  });
}

type GrantRecipient = { userId: string; pendingEmail?: never } | { userId?: never; pendingEmail: string };
type ProjectGrantInput = GrantRecipient & { projectId: string; role: ProjectRole };
type GrantChange = { projectId: string; grantId: string };

const directoryUser = { id: users.id, name: users.name, email: users.email, upn: users.upn };
const activeProjectGrant = (projectId: string) => and(eq(projectAccessGrants.projectId, projectId), isNull(projectAccessGrants.endedAt));
const activeUserOwner = and(eq(projectAccessGrants.role, "OWNER"), isNotNull(projectAccessGrants.userId));
const activeAdmin = isNull(systemAdminGrants.endedAt);
const tenantUser = (tenantId: string) => and(eq(users.identitySource, "ENTRA"), eq(users.entraTenantId, tenantId));
const rolePriority = { OWNER: 3, EDITOR: 2, VIEWER: 1 } as const;

function conflict(code: string, message: string) {
  return new ApplicationError({ code, message, httpStatus: 409 });
}

function grantChanged() {
  return new ApplicationError({ code: "GRANT_CHANGED", message: "Access changed in the meantime.", httpStatus: 404 });
}

function assertMatchAddress(input: string) {
  const address = normalizeAccessAddress(input);
  if (!address) throw new ApplicationError({ code: "INVALID_ACCESS_ADDRESS", message: "Enter one email address, like name@example.com.", httpStatus: 400 });
  return address;
}

export async function resolveAccessRecipient(db: Database, tenantId: string, address: string) {
  const [user, duplicate] = await db.select(directoryUser).from(users)
    .where(and(tenantUser(tenantId), or(eq(users.email, address), eq(users.upn, address)))).limit(2);
  if (duplicate) throw conflict("AMBIGUOUS_RECIPIENT", "This address belongs to more than one account. Ask an admin to resolve it.");
  return user;
}

function userGrantExists(name: string) {
  return conflict("GRANT_EXISTS", `${name} already has access. Change their role in the list.`);
}

function pendingGrantExists(address: string) {
  return conflict("INVITATION_EXISTS", `An invitation for ${address} is already pending.`);
}

function activeOwnerExists(db: Database, projectId: string | SQL) {
  return db.select({ id: projectAccessGrants.id }).from(projectAccessGrants)
    .where(and(activeUserOwner, isNull(projectAccessGrants.endedAt), eq(projectAccessGrants.projectId, projectId))).limit(1);
}

async function lockGrantProject(tx: ScopeSigmaTransaction, projectId: string, access?: EntraAccess, authority?: GrantAuthority) {
  await tx.execute(projectLockTimeoutSql());
  await lockProjectForWrite(tx, authority === "owner" ? access! : localAccess, projectId, "share");
  if (authority === "admin") await lockSystemAdmins(tx, access);
}

async function lockSystemAdmins(tx: ScopeSigmaTransaction, access?: EntraAccess) {
  await tx.execute(projectLockTimeoutSql());
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended('system_admin_grants', 0))`);
  if (access) await authorizeSystemAdmin(tx, access);
}

function grantEndStamp(userId: string, endReason: string) {
  return { endedAt: sql`transaction_timestamp()`, endedBy: userId, endReason };
}

export class ProjectAccessGrantService {
  constructor(readonly database: ScopeSigmaDatabase) {}

  async grant(access: EntraAccess, input: ProjectGrantInput) {
    return this.changeProjectGrants(access, "owner", input.projectId, async tx => {
      const id = newUuidV7();
      await tx.insert(projectAccessGrants).values({
        id, projectId: input.projectId, role: input.role, userId: input.userId,
        pendingEmail: input.pendingEmail === undefined ? undefined : assertMatchAddress(input.pendingEmail),
        grantedBy: access.userId, grantedAssurance: "ENTRA_VERIFIED",
      });
      return id;
    });
  }

  async share(access: EntraAccess, authority: GrantAuthority, input: { projectId: string; tenantId: string; email: string; role: ProjectRole }) {
    const address = assertMatchAddress(input.email);
    return this.changeProjectGrants(access, authority, input.projectId, async tx => {
      const recipient = await resolveAccessRecipient(tx, input.tenantId, address);
      const [invitation] = await tx.select({ id: projectAccessGrants.id }).from(projectAccessGrants)
        .where(and(activeProjectGrant(input.projectId), eq(projectAccessGrants.pendingEmail, address)));
      if (invitation) throw pendingGrantExists(address);
      const duplicate = recipient ? userGrantExists(recipient.name) : pendingGrantExists(address);
      if (recipient) {
        const [saved] = await tx.select({ id: projectAccessGrants.id }).from(projectAccessGrants)
          .where(and(activeProjectGrant(input.projectId), eq(projectAccessGrants.userId, recipient.id)));
        if (saved) throw duplicate;
      }
      const grantId = newUuidV7();
      try {
        await tx.insert(projectAccessGrants).values({
          id: grantId, projectId: input.projectId, role: input.role, userId: recipient?.id ?? null,
          pendingEmail: recipient ? null : address, grantedBy: access.userId, grantedAssurance: "ENTRA_VERIFIED",
        });
      } catch (error) {
        const uniqueIndex = recipient ? "project_grants_active_user_unique" : "project_grants_pending_email_unique";
        if (postgresErrorCode(error) === "23505" && postgresConstraint(error) === uniqueIndex) throw duplicate;
        throw error;
      }
      return { grantId, userId: recipient?.id ?? null, name: recipient?.name ?? null, email: address, role: input.role };
    });
  }

  async changeRole(access: EntraAccess, input: GrantChange & { role: ProjectRole }, authority: GrantAuthority = "owner") {
    return this.changeProjectGrants(access, authority, input.projectId, async tx => {
      const [current] = await tx.select().from(projectAccessGrants)
        .where(and(activeProjectGrant(input.projectId), eq(projectAccessGrants.id, input.grantId)));
      if (!current) throw grantChanged();
      if (current.role === input.role) return current.id;
      await this.endProjectGrant(tx, access, input, "ROLE_CHANGED");
      const id = newUuidV7();
      await tx.insert(projectAccessGrants).values({
        id, projectId: current.projectId, userId: current.userId, pendingEmail: current.pendingEmail,
        role: input.role, replacesGrantId: current.id, grantedBy: access.userId, grantedAssurance: "ENTRA_VERIFIED",
      });
      return id;
    });
  }

  async revoke(access: EntraAccess, input: GrantChange, authority: GrantAuthority = "owner") {
    await this.changeProjectGrants(access, authority, input.projectId, tx => this.endProjectGrant(tx, access, input, "REVOKED"));
  }

  private async changeProjectGrants<T>(access: EntraAccess, authority: GrantAuthority, projectId: string, change: (tx: ScopeSigmaTransaction) => Promise<T>) {
    await this.authorizeGrantDirectory(this.database, access, authority, projectId);
    try {
      return await this.database.transaction(async tx => {
        await lockGrantProject(tx, projectId, access, authority);
        return change(tx);
      }, { isolationLevel: "read committed" });
    } catch (error) {
      const code = postgresErrorCode(error);
      if (code === "55P03") throw new ProjectLockTimeoutError(projectId);
      const constraint = postgresConstraint(error);
      if (code === "23505" && (constraint === "project_grants_active_user_unique" || constraint === "project_grants_pending_email_unique")) {
        throw new ApplicationError({ code: "GRANT_ALREADY_EXISTS", httpStatus: 409, message: "This recipient already has an active project grant." });
      }
      throw error;
    }
  }

  private async endProjectGrant(tx: ScopeSigmaTransaction, access: EntraAccess, input: GrantChange, reason: "REVOKED" | "ROLE_CHANGED") {
    const [grant] = await tx.update(projectAccessGrants).set(grantEndStamp(access.userId, reason))
      .where(and(activeProjectGrant(input.projectId), eq(projectAccessGrants.id, input.grantId))).returning();
    if (!grant) throw grantChanged();
    if (grant.role === "OWNER" && grant.userId && !(await activeOwnerExists(tx, input.projectId))[0]) {
      throw conflict("LAST_OWNER", "A project must keep at least one Owner.");
    }
  }

  private async authorizeGrantDirectory(db: Database, access: EntraAccess, authority: GrantAuthority, projectId: string) {
    if (authority === "owner") return authorizeProject(db, access, projectId, "share");
    await authorizeSystemAdmin(db, access);
    const [project] = await db.select({ id: projects.id }).from(projects).where(eq(projects.id, projectId));
    if (!project) throw projectNotFound();
  }

  async list(access: EntraAccess, authority: GrantAuthority, projectId: string) {
    return this.database.transaction(async tx => {
      await this.authorizeGrantDirectory(tx, access, authority, projectId);
      return tx.select({ id: projectAccessGrants.id, role: projectAccessGrants.role, userId: projectAccessGrants.userId,
        name: users.name, email: sql<string | null>`coalesce(${users.email}, ${projectAccessGrants.pendingEmail})` })
        .from(projectAccessGrants).leftJoin(users, eq(projectAccessGrants.userId, users.id))
        .where(activeProjectGrant(projectId)).orderBy(asc(projectAccessGrants.role), asc(users.name), asc(projectAccessGrants.pendingEmail), asc(projectAccessGrants.id));
    }, { isolationLevel: "repeatable read", accessMode: "read only" });
  }

  async history(access: EntraAccess, authority: GrantAuthority, projectId: string) {
    return this.database.transaction(async tx => {
      await this.authorizeGrantDirectory(tx, access, authority, projectId);
      const { rows } = await tx.execute<{
        id: string; at: string; actor: string; person: string; role: ProjectRole; kind: string; pending: boolean;
      }>(sql`
        with grants as (select * from ${projectAccessGrants} where project_id = ${projectId})
        select event.* from (
          select g.id || ':grant' as id, g.granted_at as at, actor.name as actor,
            coalesce(recipient.name, g.pending_email) as person, g.role,
            case when prior.end_reason = 'ACTIVATED' then 'activated'
                 when prior.end_reason = 'ROLE_CHANGED' then 'changed'
                 when g.granted_assurance = 'LOCAL_UNVERIFIED' then 'cutover' else 'granted' end as kind,
            g.user_id is null as pending
          from grants g
          join users actor on actor.id = g.granted_by
          left join users recipient on recipient.id = g.user_id
          left join grants prior on prior.id = g.replaces_grant_id
          union all
          select g.id || ':end', g.ended_at, actor.name, coalesce(recipient.name, g.pending_email), g.role,
            case g.end_reason when 'SUPERSEDED' then 'superseded' else 'removed' end, g.user_id is null
          from grants g
          join users actor on actor.id = g.ended_by
          left join users recipient on recipient.id = g.user_id
          where g.end_reason in ('REVOKED', 'SUPERSEDED')
        ) event order by event.at desc, event.id desc limit 50
      `);
      return rows;
    }, { isolationLevel: "repeatable read", accessMode: "read only" });
  }

  /** An operator actor can bootstrap installation admins. HTTP callers must pass verified admin access. */
  async grantAdmin(userId: string, actor: Actor, access?: EntraAccess, tenantId?: string) {
    return this.changeAdminGrant(userId, actor, access, tenantId, async tx => {
      const id = newUuidV7();
      try {
        await tx.insert(systemAdminGrants).values({ id, userId, grantedBy: actor.userId, grantedAssurance: actor.assurance });
      } catch (error) {
        if (postgresErrorCode(error) === "23505" && postgresConstraint(error) === "system_admin_grants_active_user_unique") {
          throw conflict("GRANT_ALREADY_EXISTS", "This recipient already has an active System admin grant.");
        }
        throw error;
      }
      return id;
    });
  }

  async revokeAdmin(userId: string, actor: Actor, access?: EntraAccess, tenantId?: string) {
    return this.changeAdminGrant(userId, actor, access, tenantId, async tx => {
      const [grant] = await tx.update(systemAdminGrants).set(grantEndStamp(actor.userId, "REVOKED"))
        .where(and(eq(systemAdminGrants.userId, userId), activeAdmin)).returning({ id: systemAdminGrants.id });
      if (!grant) throw grantChanged();
      if (access) {
        const [remaining] = await tx.select({ id: systemAdminGrants.id }).from(systemAdminGrants)
          .innerJoin(users, eq(users.id, systemAdminGrants.userId)).where(and(activeAdmin, tenantUser(tenantId!))).limit(1);
        if (!remaining) throw conflict("LAST_ADMIN", "The installation must keep at least one System admin.");
      }
    });
  }

  private async changeAdminGrant<T>(userId: string, actor: Actor, access: EntraAccess | undefined, tenantId: string | undefined,
    change: (tx: ScopeSigmaTransaction) => Promise<T>) {
    mutationAccess(actor, access);
    return this.database.transaction(async tx => {
      await lockSystemAdmins(tx, access);
      const [recipient] = await tx.select({ id: users.id }).from(users)
        .where(and(eq(users.id, userId), tenantId ? tenantUser(tenantId) : eq(users.identitySource, "ENTRA")));
      if (!recipient) throw new NotFoundError("Person was not found.");
      return change(tx);
    }, { isolationLevel: "read committed" });
  }

  async adminPeople(access: EntraAccess, tenantId: string) {
    return this.database.transaction(async tx => {
      await authorizeSystemAdmin(tx, access);
      return tx.select({ ...directoryUser, lastSignedInAt: users.lastSignedInAt,
        isSystemAdmin: sql<boolean>`${systemAdminGrants.id} is not null` })
        .from(users)
        .leftJoin(systemAdminGrants, and(eq(systemAdminGrants.userId, users.id), activeAdmin))
        .where(tenantUser(tenantId)).orderBy(asc(users.name), asc(users.id));
    }, { isolationLevel: "repeatable read", accessMode: "read only" });
  }

  async adminProjects(access: EntraAccess) {
    return this.database.transaction(async tx => {
      await authorizeSystemAdmin(tx, access);
      return tx.select({ id: projects.id, code: projects.code, name: projects.name, hidden: projects.hidden, status: projects.status,
        owners: sql<string[]>`coalesce(array_agg(${users.name} order by ${users.name}) filter (where ${activeUserOwner}), array[]::text[])`,
        people: sql<number>`count(${projectAccessGrants.userId})::integer`,
        pending: sql<number>`count(${projectAccessGrants.pendingEmail})::integer`,
      }).from(projects)
        .leftJoin(projectAccessGrants, and(eq(projectAccessGrants.projectId, projects.id), isNull(projectAccessGrants.endedAt)))
        .leftJoin(users, eq(projectAccessGrants.userId, users.id))
        .groupBy(projects.id).orderBy(asc(projects.code));
    }, { isolationLevel: "repeatable read", accessMode: "read only" });
  }
}

export async function systemAdminPageAllowed() {
  if (readSignInConfiguration().mode === "unprotected-local") return true;
  try {
    const db = getDatabase();
    await authorizeSystemAdmin(db, await pageAccess(db));
    return true;
  } catch (error) {
    if (error instanceof ApplicationError && [401, 403].includes(error.httpStatus)) return false;
    throw error;
  }
}

/** Purge counts include every persisted grant, regardless of sign-in mode. */
export async function countProjectGrantRows(client: Pick<import("pg").PoolClient, "query">, projectId: string) {
  const { rows } = await client.query<{ count: string }>(
    "select count(*) as count from public.project_access_grants where project_id = $1", [projectId],
  );
  return Number(rows[0]!.count);
}

export async function projectsWithoutOwners(client: Pick<import("pg").Client, "query">) {
  const { rows } = await client.query<{ id: string; count: string }>(`
    select p.id, count(*) over () as count from public.projects p
    where p.status = 'ACTIVE' and not exists (
      select 1 from public.project_access_grants g
      where g.project_id = p.id and g.role = 'OWNER' and g.user_id is not null and g.ended_at is null
    )
    order by p.id limit 50
  `);
  return { count: Number(rows[0]?.count ?? 0), ids: rows.map(row => row.id) };
}

/** Called after the verified identity and session have committed. Each project can be retried independently. */
export async function activatePendingGrants(db: ScopeSigmaDatabase, user: { id: string; tenantId: string }, addresses: readonly string[], deadline: number) {
  // PostgreSQL bounds an in-flight transaction even if the HTTP callback has already returned.
  const setBudget = async (tx: ScopeSigmaTransaction) => {
    const remaining = Math.floor(deadline - performance.now());
    if (remaining < 1) throw new Error("Access activation budget exhausted.");
    await tx.execute(sql`select set_config('transaction_timeout', ${`${remaining}ms`}, true)`);
  };
  const normalized = [...new Set(addresses.map(normalizeAccessAddress).filter((value): value is string => value !== undefined))];
  if (!normalized.length || performance.now() >= deadline) return;
  const eligible = and(isNull(projectAccessGrants.endedAt), inArray(projectAccessGrants.pendingEmail, normalized));
  const candidates = await db.transaction(async tx => {
    await setBudget(tx);
    return tx.selectDistinct({ id: projectAccessGrants.projectId }).from(projectAccessGrants)
      .where(eligible).orderBy(asc(projectAccessGrants.projectId));
  }, { accessMode: "read only" });
  for (const { id: projectId } of candidates) {
    if (performance.now() >= deadline) return;
    try {
      await db.transaction(async tx => {
        await setBudget(tx);
        await lockGrantProject(tx, projectId);
        const pending = await tx.select().from(projectAccessGrants)
          .where(and(activeProjectGrant(projectId), eligible)).orderBy(asc(projectAccessGrants.id));
        const matched = [];
        for (const grant of pending) {
          const recipient = await resolveAccessRecipient(tx, user.tenantId, grant.pendingEmail!);
          if (recipient?.id === user.id) matched.push(grant);
        }
        if (!matched.length) return;
        matched.sort((a, b) => rolePriority[b.role] - rolePriority[a.role]);
        const [existing] = await tx.select({ id: projectAccessGrants.id }).from(projectAccessGrants)
          .where(and(activeProjectGrant(projectId), eq(projectAccessGrants.userId, user.id)));
        const winner = existing ? undefined : matched[0];
        for (const grant of matched) {
          await tx.update(projectAccessGrants).set(grantEndStamp(user.id, grant === winner ? "ACTIVATED" : "SUPERSEDED"))
            .where(eq(projectAccessGrants.id, grant.id));
        }
        if (winner) {
          await tx.insert(projectAccessGrants).values({
            id: newUuidV7(), projectId, userId: user.id, role: winner.role,
            grantedBy: winner.grantedBy, grantedAssurance: winner.grantedAssurance, replacesGrantId: winner.id,
          });
        }
      }, { isolationLevel: "read committed" });
    } catch (error) {
      if (error instanceof ApplicationError && error.code === "AMBIGUOUS_RECIPIENT") {
        diagnostics.debug({ action: "auth.access_ambiguous", outcome: "conflict", subject_project_id: projectId });
      } else if (performance.now() < deadline) {
        recordActivationDeferred(projectId);
      }
    }
  }
}

export async function planAccessCutover(db: ScopeSigmaDatabase, userId: string) {
  const [[admin], ownerless, [total]] = await Promise.all([
    db.select({ id: systemAdminGrants.id }).from(systemAdminGrants).where(and(activeAdmin, eq(systemAdminGrants.userId, userId))),
    db.select({ id: projects.id }).from(projects).where(sql`not exists (${activeOwnerExists(db, sql`"projects"."id"`)})`)
      .orderBy(asc(projects.id)),
    db.select({ count: sql<number>`count(*)::integer` }).from(projects),
  ]);
  return { addAdmin: !admin, ownerless: ownerless.map(row => row.id), skipped: total!.count - ownerless.length };
}

export async function applyOwnerCutover(db: ScopeSigmaDatabase, userId: string, actor: Actor, projectIds: readonly string[]) {
  const failed: string[] = [];
  let added = 0;
  for (const projectId of projectIds) {
    try {
      const inserted = await db.transaction(async tx => {
        await lockGrantProject(tx, projectId);
        if ((await activeOwnerExists(tx, projectId))[0]) return false;
        const [existing] = await tx.select().from(projectAccessGrants)
          .where(and(activeProjectGrant(projectId), eq(projectAccessGrants.userId, userId)));
        if (existing) {
          await tx.update(projectAccessGrants).set(grantEndStamp(actor.userId, "OWNER_REASSIGNED"))
            .where(eq(projectAccessGrants.id, existing.id));
        }
        await tx.insert(projectAccessGrants).values({
          id: newUuidV7(), projectId, userId, role: "OWNER", grantedBy: actor.userId,
          grantedAssurance: actor.assurance, replacesGrantId: existing?.id,
        });
        return true;
      }, { isolationLevel: "read committed" });
      if (inserted) added++;
    } catch {
      failed.push(projectId);
    }
  }
  return { added, failed };
}
