import { authorizeProject, grantCreatorOwner, lockProjectForWrite, mutationAccess, type Access, type LockedProject, type ProjectCapability } from "./project-access";
import { and, eq, sql, type SQL } from "drizzle-orm";
import { IdempotencyConflictError, postgresErrorCode, ProjectLockTimeoutError, ValidationError } from "@/application/errors";
import type { Actor } from "@/application/project-command-schemas";
import { canonicalJson, lockProjectCode, postgresConstraint, projectCodeExists, projectCreateBusy, requireUnusedProjectCode } from "@/application/project-creation-lock";
import type { ProjectMutationOptions } from "@/application/project-lock-timeout";
import type { ScopeSigmaDatabase, ScopeSigmaTransaction } from "@/db/client";
import { projectMutationRequests, projects } from "@/db/schema";
import { newUuidV7 } from "@/shared/uuid";

/**
 * The project write protocol (AGENTS.md "Project write protocol"; #234, #269, D-173 decision 5).
 *
 * The two entry points below are the only application code that opens a project write
 * transaction, takes the project row lock, checks request-id replay, stamps the sequence,
 * writes the mutation receipt and advances `projects.change_sequence`. Command handlers
 * receive the open transaction and the stamped sequence and write only their own rows.
 * `write-protocol-bypass.test.ts` fails when code outside the allow-listed entry points
 * and handler modules writes project-scoped tables.
 */

export interface MutationEntity {
  entityType: string;
  entityId: string;
}

export interface MutationResult extends MutationEntity {
  committedSequence: number;
  replayed: boolean;
}

export type ProjectMutationReceipt = typeof projectMutationRequests.$inferSelect;

/** Round-trips through JSON so the stored receipt payload equals what a replay recomputes. */
export function jsonPayload(value: unknown): Record<string, unknown> {
  return JSON.parse(JSON.stringify(value)) as Record<string, unknown>;
}

/** A receipt replays only for the same command and the same canonical payload. */
export function assertReceiptMatches(receipt: ProjectMutationReceipt, commandType: string, payload: Record<string, unknown>): void {
  if (receipt.commandType !== commandType || canonicalJson(receipt.requestPayloadJson) !== canonicalJson(payload)) {
    throw new IdempotencyConflictError({ requestId: receipt.requestId, committedCommandType: receipt.commandType, attemptedCommandType: commandType });
  }
}

export interface ProjectWriteRequest {
  projectId: string;
  requestId: string;
  actor: Actor;
  commandType: string;
  /** Stored as the receipt payload and compared canonically on replay. */
  payload: unknown;
  /** Capability checked by the project lock; default "write". */
  capability?: ProjectCapability;
  /** Extra authorization after the project lock and before the receipt read. */
  authorize?: (tx: ScopeSigmaTransaction) => Promise<void>;
  /** Refuse non-ACTIVE projects after the replay check; default true. */
  requireActive?: boolean;
}

export interface ProjectWriteOutcome extends MutationEntity {
  /**
   * Columns changed in the same conditional UPDATE that advances the sequence, guarded by
   * `where` (ADR-049: `hidden` changes only there). Zero matched rows throws `conflict()`.
   */
  projectUpdate?: { set: { hidden: boolean }; where: SQL; conflict: () => Error };
}

export type ProjectWriteHandler = (tx: ScopeSigmaTransaction, sequence: number, project: LockedProject) => Promise<ProjectWriteOutcome>;

/** Steps 1-12 of the project write protocol for an existing project. */
export async function runProjectWrite(
  database: ScopeSigmaDatabase,
  options: ProjectMutationOptions | undefined,
  request: ProjectWriteRequest,
  handler: ProjectWriteHandler,
): Promise<MutationResult> {
  const access = mutationAccess(request.actor, options?.access);
  const payload = jsonPayload(request.payload);
  try {
    return await database.transaction(async tx => {
      await tx.execute(sql`select set_config('lock_timeout', ${`${options?.lockTimeoutMs ?? 2_000}ms`}, true)`);
      const project = await lockProjectForWrite(tx, access, request.projectId, request.capability ?? "write");
      await request.authorize?.(tx);
      const [receipt] = await tx.select().from(projectMutationRequests).where(eq(projectMutationRequests.requestId, request.requestId));
      if (receipt) {
        if (receipt.projectId !== request.projectId) throw new IdempotencyConflictError({ requestId: request.requestId });
        assertReceiptMatches(receipt, request.commandType, payload);
        if (!receipt.resultEntityId || !receipt.resultEntityType) throw new Error("Committed mutation receipt is missing its result entity.");
        return { entityType: receipt.resultEntityType, entityId: receipt.resultEntityId, committedSequence: receipt.committedSequence, replayed: true };
      }
      if ((request.requireActive ?? true) && project.status !== "ACTIVE") {
        throw new ValidationError("Archived projects cannot be mutated.", { projectId: request.projectId });
      }
      const sequence = project.changeSequence + 1;
      const { projectUpdate, ...entity } = await handler(tx, sequence, project);
      await tx.insert(projectMutationRequests).values({
        projectId: request.projectId, requestId: request.requestId, commandType: request.commandType, requestPayloadJson: payload,
        status: "COMMITTED", resultEntityType: entity.entityType, resultEntityId: entity.entityId, committedSequence: sequence,
      });
      const updated = await tx.update(projects)
        .set({ ...projectUpdate?.set, changeSequence: sequence, updatedAt: new Date() })
        .where(and(eq(projects.id, request.projectId), eq(projects.changeSequence, project.changeSequence), projectUpdate?.where))
        .returning({ id: projects.id });
      if (!updated[0]) throw projectUpdate ? projectUpdate.conflict() : new Error("Locked project sequence changed unexpectedly.");
      return { ...entity, committedSequence: sequence, replayed: false };
    }, { isolationLevel: "read committed", accessMode: "read write" });
  } catch (error) {
    if (postgresErrorCode(error) === "55P03") throw new ProjectLockTimeoutError(request.projectId);
    // Different project locks can race for a globally unique request ID.
    // The losing transaction has rolled back before we inspect the winner.
    if (postgresErrorCode(error) === "23505") {
      const [receipt] = await database.select().from(projectMutationRequests).where(eq(projectMutationRequests.requestId, request.requestId));
      if (receipt && receipt.projectId !== request.projectId) throw new IdempotencyConflictError({ requestId: request.requestId });
    }
    throw error;
  }
}

export interface ProjectBootstrapRequest<R> {
  code: string;
  name: string;
  hidden?: boolean;
  actor: Actor;
  access: Access;
  requestId: string;
  commandType: string;
  payload: Record<string, unknown>;
  lockTimeoutMs: number;
  /** Returns the committed result for this request id, or null; throws on a mismatched receipt. */
  replay: (reader: ScopeSigmaDatabase | ScopeSigmaTransaction) => Promise<R | null>;
}

export interface ProjectBootstrapContext {
  projectId: string;
  /** Always 1: the first project sequence. */
  sequence: number;
}

/** The first sequence of a new project, written inside the project-code lock. */
export const BOOTSTRAP_SEQUENCE = 1;

/**
 * Creates a project at its first sequence (create, create from template, transfer import).
 * Inside one transaction: project-code lock, replay, `prepare`, code uniqueness, project
 * row at sequence 0 with its creator grant, the handler's Change Set and contents stamped
 * with sequence 1, then the receipt and the conditional 0 -> 1 sequence update.
 */
export async function runProjectBootstrap<R, P = undefined>(
  database: ScopeSigmaDatabase,
  request: ProjectBootstrapRequest<R>,
  write: (tx: ScopeSigmaTransaction, context: ProjectBootstrapContext, prepared: P) => Promise<R>,
  prepare?: (tx: ScopeSigmaTransaction) => Promise<P>,
): Promise<R> {
  try {
    return await database.transaction(async tx => {
      await lockProjectCode(tx, request.code, request.lockTimeoutMs);
      const replayed = await request.replay(tx);
      if (replayed) return replayed;
      const prepared = (prepare ? await prepare(tx) : undefined) as P;
      await requireUnusedProjectCode(tx, request.code);
      const projectId = newUuidV7(), sequence = BOOTSTRAP_SEQUENCE;
      await tx.insert(projects).values({ id: projectId, code: request.code, name: request.name, status: "ACTIVE", hidden: request.hidden ?? false, changeSequence: sequence - 1, createdBy: request.actor.userId });
      await grantCreatorOwner(tx, request.access, projectId, request.actor);
      const result = await write(tx, { projectId, sequence }, prepared);
      await tx.insert(projectMutationRequests).values({ projectId, requestId: request.requestId, commandType: request.commandType, requestPayloadJson: request.payload,
        status: "COMMITTED", resultEntityType: "PROJECT", resultEntityId: projectId, committedSequence: sequence });
      const updated = await tx.update(projects).set({ changeSequence: sequence })
        .where(and(eq(projects.id, projectId), eq(projects.changeSequence, sequence - 1))).returning({ id: projects.id });
      if (!updated[0]) throw new Error("New project sequence changed before commit.");
      return result;
    }, { isolationLevel: "read committed", accessMode: "read write" });
  } catch (error) {
    if (postgresErrorCode(error) === "55P03") throw projectCreateBusy();
    if (postgresErrorCode(error) === "23505") {
      const constraint = postgresConstraint(error);
      if (constraint === "project_mutation_requests_request_id_unique") {
        const replayed = await request.replay(database);
        if (replayed) return replayed;
      }
      if (constraint === "projects_code_unique") throw projectCodeExists(request.code);
    }
    throw error;
  }
}

/** Reads a receipt for replay after authorizing read access to the project it created. */
export async function readBootstrapReceipt(reader: ScopeSigmaDatabase | ScopeSigmaTransaction, access: Access, requestId: string): Promise<ProjectMutationReceipt | null> {
  const [receipt] = await reader.select().from(projectMutationRequests).where(eq(projectMutationRequests.requestId, requestId)).limit(1);
  if (!receipt) return null;
  await authorizeProject(reader, access, receipt.projectId, "read");
  return receipt;
}
