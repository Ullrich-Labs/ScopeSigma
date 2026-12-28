import { authorizeProject, mutationAccess, type Access, type ProjectCapability } from "./project-access";
import { assertReceiptMatches, jsonPayload, readBootstrapReceipt, runProjectBootstrap, runProjectWrite, type MutationEntity, type MutationResult } from "./project-write-protocol";
import { createCopyChangeSet } from "./project-copy-write";
import { writeSubtreeRetirement } from "./project-retirement-write";
import { copyTemplateIntoNewProject } from "./project-template-copy";
import type { ProjectMutationOptions } from "./project-lock-timeout";
import { PRODUCT_NAME } from "@/shared/product-name";
import { eligibleForManualEdits } from "@/application/manual-change-set";
import { createApprovedLegacyDefinitions } from "@/application/legacy-definitions";
import { projectCreateBusy } from "@/application/project-creation-lock";
import { insertVocabulary } from "@/application/vocabulary-writes";
import { readProductiveHoursSetting, type StaffingSettingCommand } from "@/application/staffing-setting-service";
import { latestImportedWeek, readWeeklyHoursSetting, serverToday, type WeeklyHoursCloseCommand, type WeeklyHoursSettingCommand } from "@/application/weekly-hours-service";
import { coveredWeekProblem, isoWeek } from "@/domain/progress/weekly-hours";
import { STARTER_DEPARTMENTS, legacyDisciplineKey } from "@/domain/department";
import { normalizeControlledName } from "@/domain/project-vocabulary";
import { alias } from "drizzle-orm/pg-core";
import { and, eq, inArray, sql } from "drizzle-orm";
import { analyzeJiraEffort, type JiraEffortScopeItem } from "@/domain/jira-logged-effort/analyze";
import { jiraEffortNoTotals, type JiraEffortCommit } from "@/contracts/jira-logged-effort";
import { readLoggedEffortUpload } from "./jira-logged-effort-file";
import { replaceScopeRevisions } from "./scope-revision-batch";
import { insertBatched } from "./revision-batches";

import {
  auditEvents,
  changeSets,
  billingPackages,
  departments,
  estimateRevisions,
  estimates,
  projectDimensionValues,
  projectDimensions,
  phaseRevisions,
  phases,
  projectStaffingSettingRevisions,
  projectWeeklyHoursSettingRevisions,
  weeklyHoursSnapshots,
  resourceTypes,
  scopeItemRevisionDimensionValues,
  scopeItemRevisionResourceAssignments,
  scopeItemRevisions,
  scopeItemRevisionTags,
  scopeItems,
  tags,
  users,
} from "@/db/schema";
import type { ScopeSigmaDatabase, ScopeSigmaTransaction } from "@/db/client";
import {
  ApplicationError,
  ConflictError,
  NotFoundError,
  postgresErrorCode,
  ValidationError,
} from "@/application/errors";
import {
  createChangeSetSchema,
  createDimensionSchema,
  createDimensionValueSchema,
  createProjectSchema,
  createScopeItemSchema,
  createTagSchema,
  createDepartmentSchema,
  ensureLocalUserSchema,
  retireScopeSubtreeSchema,
  reviseScopeItemSchema,
  type Actor,
  type CreateChangeSetInput,
  type CreateDimensionInput,
  type CreateDimensionValueInput,
  type CreateProjectInput,
  type CreateScopeItemInput,
  type CreateTagInput,
  type CreateDepartmentInput,
  type EnsureLocalUserInput,
  type RetireScopeSubtreeInput,
  type ReviseScopeItemInput,
} from "@/application/project-command-schemas";
import {
  HierarchyValidationError,
  validateHierarchy,
  type HierarchyNodeState,
} from "@/domain/hierarchy/validate-hierarchy";
import { newUuidV7 } from "@/shared/uuid";
import { decimal } from "@/domain/decimal";
import type { RetiredReason, ScopeNodeType } from "@/shared/enumerations";

export interface MutationIdentity {
  projectId: string;
  requestId: string;
}

export type { MutationEntity, MutationResult } from "./project-write-protocol";

/** Interactive scope edits enforce these requirements; import and copy use their own contracts. */
interface ScopeEditRules { requireDepartment?: boolean; requireContractType?: boolean }

export interface CreateProjectResult {
  projectId: string;
  bootstrapChangeSetId: string;
  committedSequence: number;
  replayed: boolean;
}

interface CurrentScopeRecord extends HierarchyNodeState {
  revisionId: string;
  revisionNumber: number;
  projectSequence: number;
  sortOrder: number;
  outlineCode: string | null;
  title: string;
  description: string | null;
  /** Legacy free text (pre-0032); carried only while no department is set. */
  discipline: string | null;
  departmentId: string | null;
  /** D-222: the item's own billing package assignment; groups and work packages may carry one. */
  billingPackageId: string | null;
  actualEffortHours: string | null;
  completionPercent: string | null;
  contractType: (typeof scopeItemRevisions.$inferSelect)["contractType"];
  statusCode: string | null;
  retiredReason: RetiredReason | null;
}

interface AssociationSelection {
  tagIds: string[];
  dimensionValueIds: string[];
}

interface ResourceAssignmentSelection {
  resourceTypeId: string;
  phaseId: string | null;
  phaseRevisionId: string | null;
  assignmentUnits: string | null;
  sortOrder: number;
}

function jiraEffortScope(item: CurrentScopeRecord): JiraEffortScopeItem {
  return { id: item.id, title: item.title, outlineCode: item.outlineCode, recordedHours: item.actualEffortHours,
    nodeType: item.nodeType, lifecycleState: item.lifecycleState };
}

function staleJiraEffortPreview() {
  return new ApplicationError({ code: "JIRA_EFFORT_PREVIEW_STALE", httpStatus: 409, message: "The project changed. Preview the Jira file again." });
}

function uniqueIds(values: readonly string[]): string[] {
  return [...new Set(values)].sort();
}

export class ProjectService {
  readonly database: ScopeSigmaDatabase;
  readonly lockTimeoutMs: number;

  readonly access?: Access;

  constructor(database: ScopeSigmaDatabase, options?: ProjectMutationOptions) {
    this.access = options?.access;
    this.database = database;
    this.lockTimeoutMs = options?.lockTimeoutMs ?? 2_000;
  }

  async ensureLocalUser(input: EnsureLocalUserInput): Promise<{ userId: string }> {
    const parsed = ensureLocalUserSchema.parse(input);
    const candidateId = newUuidV7();

    // Recovery can seed local actors before applying newer Entra profile migrations.
    await this.database.execute(sql`
      insert into public.users (id, external_key, name, identity_source)
      values (${candidateId}, ${parsed.externalKey}, ${parsed.name}, 'LOCAL')
      on conflict (external_key) do nothing
    `);

    const [user] = await this.database
      .select({ id: users.id })
      .from(users)
      .where(eq(users.externalKey, parsed.externalKey));

    if (!user) {
      throw new Error("Local user upsert did not return a user.");
    }

    return { userId: user.id };
  }

  async createProject(input: CreateProjectInput): Promise<CreateProjectResult> {
    const parsed = createProjectSchema.parse(input);
    const access = mutationAccess(parsed.actor, this.access);
    const payload = jsonPayload(parsed);
    const replay = async (reader: ScopeSigmaDatabase | ScopeSigmaTransaction) => {
      const receipt = await readBootstrapReceipt(reader, access, parsed.requestId);
      if (!receipt) return null;
      assertReceiptMatches(receipt, "CREATE_PROJECT", payload);
      return this.loadCreatedProjectResult(receipt.projectId, reader);
    };

    const replayed = await replay(this.database);
    if (replayed) return replayed;
    // Global built-in calculator bootstrap (D-130 / ADR-070), not a project mutation.
    try { await createApprovedLegacyDefinitions(this.database, parsed.actor, { lockTimeoutMs: this.lockTimeoutMs }); }
    catch (error) {
      if (postgresErrorCode(error) === "55P03") throw projectCreateBusy();
      if (!(error instanceof ValidationError)) throw error;
      throw new ValidationError(`The project could not be created: the stored built-in calculator definitions do not match this ${PRODUCT_NAME} version. Ask the administrator to check the calculator definitions.`, { ...error.details, cause: "BUILT_IN_CALCULATOR_MISMATCH" });
    }
    return runProjectBootstrap(this.database, {
      code: parsed.code, name: parsed.name, hidden: parsed.hidden, actor: parsed.actor, access,
      requestId: parsed.requestId, commandType: "CREATE_PROJECT", payload, lockTimeoutMs: this.lockTimeoutMs, replay,
    }, async (tx, { projectId, sequence }, template) => {
      // Template creation has one closed COPY Change Set at the first sequence.
      const bootstrapChangeSetId = template
        ? await createCopyChangeSet(tx, projectId, sequence, parsed.actor, "Create project from template.")
        : newUuidV7();
      if (!template) await tx.insert(changeSets).values({
        id: bootstrapChangeSetId,
        projectId,
        createdSequence: sequence,
        code: "BOOTSTRAP",
        reasonCode: "OTHER",
        internalReason: "Create project",
        sourceType: "SYSTEM",
        createdBy: parsed.actor.userId,
        actorAssurance: parsed.actor.assurance,
      });
      await this.insertAuditEvent(tx, {
        projectId,
        projectSequence: sequence,
        changeSetId: bootstrapChangeSetId,
        eventType: "PROJECT_CREATED",
        subjectType: "PROJECT",
        subjectId: projectId,
        subjectRevisionId: null,
        summaryJson: { code: parsed.code, name: parsed.name, hidden: parsed.hidden ?? false,
          ...(parsed.templateProjectId ? { templateProjectId: parsed.templateProjectId } : {}) },
        actor: parsed.actor,
      });
      if (!template) {
        // D-208: every new project without a template starts with the starter Department/Expertise list.
        for (const [sortOrder, name] of STARTER_DEPARTMENTS.entries()) {
          const row = await insertVocabulary(tx, projectId, { type: "DEPARTMENT", values: { name, sortOrder } });
          await this.insertAuditEvent(tx, { projectId, projectSequence: sequence, changeSetId: bootstrapChangeSetId,
            eventType: row.eventType, subjectType: row.subjectType, subjectId: row.id, subjectRevisionId: null, summaryJson: row.summaryJson, actor: parsed.actor });
        }
      }
      if (template) {
        await copyTemplateIntoNewProject(tx, { sourceProject: template, projectId, sequence, changeSetId: bootstrapChangeSetId, actor: parsed.actor });
      } else {
        const root: CurrentScopeRecord = {
          id: newUuidV7(),
          revisionId: newUuidV7(),
          revisionNumber: 1,
          projectSequence: sequence,
          nodeType: "GROUP",
          parentId: null,
          sortOrder: 0,
          outlineCode: null,
          title: parsed.name,
          description: null,
          discipline: null,
          departmentId: null,
          billingPackageId: null,
          actualEffortHours: null,
          completionPercent: null,
          contractType: null,
          statusCode: null,
          lifecycleState: "ACTIVE",
          retiredReason: null,
        };
        await this.insertNewScopeItem(tx, root, projectId, bootstrapChangeSetId, parsed.actor);
        await this.auditScopeCreation(tx, root, projectId, bootstrapChangeSetId, parsed.actor);
      }
      return { projectId, bootstrapChangeSetId, committedSequence: sequence, replayed: false };
    }, async (tx: ScopeSigmaTransaction) => parsed.templateProjectId
      ? authorizeProject(tx, access, parsed.templateProjectId, "read", { visibleOnly: true, templateOnly: true })
      : undefined);
  }

  async createChangeSet(input: CreateChangeSetInput): Promise<MutationResult> {
    const parsed = createChangeSetSchema.parse(input);
    return this.executeProjectMutation(parsed, "CREATE_CHANGE_SET", async (tx, sequence) => {
      const id = newUuidV7();
      await tx.insert(changeSets).values({
        id,
        projectId: parsed.projectId,
        createdSequence: sequence,
        code: parsed.code,
        reasonCode: parsed.reasonCode,
        internalReason: parsed.internalReason,
        customerExplanation: parsed.customerExplanation,
        sourceType: parsed.sourceType,
        sourceReference: parsed.sourceReference,
        createdBy: parsed.actor.userId,
        actorAssurance: parsed.actor.assurance,
      });
      await this.insertAuditEvent(tx, {
        projectId: parsed.projectId,
        projectSequence: sequence,
        changeSetId: id,
        eventType: "CHANGE_SET_CREATED",
        subjectType: "CHANGE_SET",
        subjectId: id,
        subjectRevisionId: null,
        summaryJson: { reasonCode: parsed.reasonCode, internalReason: parsed.internalReason },
        actor: parsed.actor,
      });
      return { entityType: "CHANGE_SET", entityId: id };
    });
  }

  async createTag(input: CreateTagInput): Promise<MutationResult> {
    const parsed = createTagSchema.parse(input);
    return this.executeProjectMutation(parsed, "CREATE_TAG", async (tx, sequence) => {
      await this.requireOpenChangeSet(tx, parsed.projectId, parsed.changeSetId);
      const { id, eventType, subjectType, summaryJson } = await insertVocabulary(tx, parsed.projectId, {
        type: "TAG", values: { category: parsed.category, name: parsed.name },
      });
      await this.insertAuditEvent(tx, { projectId: parsed.projectId, projectSequence: sequence, changeSetId: parsed.changeSetId,
        eventType, subjectType, subjectId: id, subjectRevisionId: null, summaryJson, actor: parsed.actor });
      return { entityType: "TAG", entityId: id };
    });
  }

  /** D-208: one Department/Expertise entry (Project Setup batches use ProjectSetupService). */
  async createDepartment(input: CreateDepartmentInput): Promise<MutationResult> {
    const parsed = createDepartmentSchema.parse(input);
    return this.executeProjectMutation(parsed, "CREATE_DEPARTMENT", async (tx, sequence) => {
      await this.requireOpenChangeSet(tx, parsed.projectId, parsed.changeSetId);
      const existing = await tx.select({ name: departments.name, sortOrder: departments.sortOrder }).from(departments).where(eq(departments.projectId, parsed.projectId));
      if (existing.some(row => normalizeControlledName(row.name) === normalizeControlledName(parsed.name))) {
        throw new ValidationError("This Department/Expertise already exists, including retired entries.", { issues: [{ path: ["name"], message: "This name already exists." }] });
      }
      const { id, eventType, subjectType, summaryJson } = await insertVocabulary(tx, parsed.projectId, {
        type: "DEPARTMENT", values: { name: parsed.name, sortOrder: Math.max(-1, ...existing.map(row => row.sortOrder)) + 1 },
      });
      await this.insertAuditEvent(tx, { projectId: parsed.projectId, projectSequence: sequence, changeSetId: parsed.changeSetId,
        eventType, subjectType, subjectId: id, subjectRevisionId: null, summaryJson, actor: parsed.actor });
      return { entityType: "DEPARTMENT", entityId: id };
    });
  }

  async createDimension(input: CreateDimensionInput): Promise<MutationResult> {
    const parsed = createDimensionSchema.parse(input);
    return this.executeProjectMutation(parsed, "CREATE_DIMENSION", async (tx, sequence) => {
      await this.requireOpenChangeSet(tx, parsed.projectId, parsed.changeSetId);
      const { id, eventType, subjectType, summaryJson } = await insertVocabulary(tx, parsed.projectId, {
        type: "PROJECT_DIMENSION", values: { key: parsed.key, name: parsed.name, isMultiValue: parsed.isMultiValue },
      });
      await this.insertAuditEvent(tx, { projectId: parsed.projectId, projectSequence: sequence, changeSetId: parsed.changeSetId,
        eventType, subjectType, subjectId: id, subjectRevisionId: null, summaryJson, actor: parsed.actor });
      return { entityType: "PROJECT_DIMENSION", entityId: id };
    });
  }

  async createDimensionValue(input: CreateDimensionValueInput): Promise<MutationResult> {
    const parsed = createDimensionValueSchema.parse(input);
    return this.executeProjectMutation(
      parsed,
      "CREATE_DIMENSION_VALUE",
      async (tx, sequence) => {
        await this.requireOpenChangeSet(tx, parsed.projectId, parsed.changeSetId);
        const [dimension] = await tx
          .select({ id: projectDimensions.id })
          .from(projectDimensions)
          .where(
            and(
              eq(projectDimensions.projectId, parsed.projectId),
              eq(projectDimensions.id, parsed.dimensionId),
            ),
          );
        if (!dimension) {
          throw new NotFoundError("Project dimension was not found.", {
            dimensionId: parsed.dimensionId,
          });
        }

        const { id, eventType, subjectType, summaryJson } = await insertVocabulary(tx, parsed.projectId, {
          type: "PROJECT_DIMENSION_VALUE", values: { dimensionId: parsed.dimensionId, key: parsed.key, label: parsed.label, sortOrder: parsed.sortOrder },
        });
        await this.insertAuditEvent(tx, { projectId: parsed.projectId, projectSequence: sequence, changeSetId: parsed.changeSetId,
          eventType, subjectType, subjectId: id, subjectRevisionId: null, summaryJson, actor: parsed.actor });
        return { entityType: "PROJECT_DIMENSION_VALUE", entityId: id };
      },
    );
  }

  async createScopeItem(input: CreateScopeItemInput, options?: ScopeEditRules): Promise<MutationResult> {
    const parsed = createScopeItemSchema.parse(input);
    if (parsed.nodeType === "GROUP" && parsed.actualEffortHours != null) {
      const message = "Only work packages can record actual effort.";
      throw new ValidationError(message, { issues: [{ path: ["actualEffortHours"], message }] });
    }
    if (parsed.nodeType === "GROUP" && parsed.completionPercent != null) {
      const message = "Only work packages can record completion.";
      throw new ValidationError(message, { issues: [{ path: ["completionPercent"], message }] });
    }
    return this.executeProjectMutation(parsed, "CREATE_SCOPE_ITEM", async (tx, sequence) => {
      await this.requireOpenChangeSet(tx, parsed.projectId, parsed.changeSetId);
      const current = await this.loadCurrentScope(tx, parsed.projectId);
      const itemId = newUuidV7();
      const revisionId = newUuidV7();
      const candidate: CurrentScopeRecord = {
        id: itemId,
        revisionId,
        revisionNumber: 1,
        projectSequence: sequence,
        nodeType: parsed.nodeType,
        parentId: parsed.parentScopeItemId,
        sortOrder: parsed.sortOrder,
        outlineCode: parsed.outlineCode ?? null,
        title: parsed.title,
        description: parsed.description ?? null,
        discipline: null,
        departmentId: parsed.nodeType === "WORK_PACKAGE" ? parsed.departmentId ?? null : null,
        billingPackageId: parsed.billingPackageId ?? null,
        actualEffortHours: parsed.actualEffortHours == null ? null : decimal(parsed.actualEffortHours).toFixed(6),
        contractType: parsed.contractType ?? null,
        completionPercent: parsed.completionPercent == null ? null : decimal(parsed.completionPercent).toFixed(2),
        statusCode: parsed.statusCode ?? null,
        lifecycleState: "ACTIVE",
        retiredReason: null,
      };
      this.validateCandidate([...current, candidate]);
      this.validateContractType(candidate, options);
      await this.validateDepartment(tx, parsed.projectId, candidate, null, options);
      await this.validateBillingPackage(tx, parsed.projectId, candidate, null);
      const associations = await this.validateAssociations(tx, parsed.projectId, {
        tagIds: parsed.tagIds,
        dimensionValueIds: parsed.dimensionValueIds,
      });
      const resourceAssignments = await this.validateResourceAssignments(
        tx,
        parsed.projectId,
        parsed.nodeType,
        parsed.resourceAssignments,
        true,
      );

      await this.insertNewScopeItem(tx, candidate, parsed.projectId, parsed.changeSetId, parsed.actor);
      await this.insertAssociations(tx, parsed.projectId, revisionId, associations);
      await this.insertResourceAssignments(
        tx,
        parsed.projectId,
        revisionId,
        resourceAssignments,
      );
      await this.auditScopeCreation(tx, candidate, parsed.projectId, parsed.changeSetId, parsed.actor);
      return { entityType: "SCOPE_ITEM", entityId: itemId };
    });
  }

  async createRoot(
    input: Omit<CreateScopeItemInput, "nodeType" | "parentScopeItemId">,
  ): Promise<MutationResult> {
    return this.createScopeItem({ ...input, nodeType: "GROUP", parentScopeItemId: null });
  }

  async createGroup(
    input: Omit<CreateScopeItemInput, "nodeType">,
  ): Promise<MutationResult> {
    return this.createScopeItem({ ...input, nodeType: "GROUP" });
  }

  async createWorkPackage(
    input: Omit<CreateScopeItemInput, "nodeType">,
  ): Promise<MutationResult> {
    return this.createScopeItem({ ...input, nodeType: "WORK_PACKAGE" });
  }

  async reviseScopeItem(input: ReviseScopeItemInput, options?: ScopeEditRules): Promise<MutationResult> {
    const parsed = reviseScopeItemSchema.parse(input);
    return this.executeProjectMutation(parsed, "REVISE_SCOPE_ITEM", async (tx, sequence) => {
      await this.requireOpenChangeSet(tx, parsed.projectId, parsed.changeSetId);
      const currentState = await this.loadCurrentScope(tx, parsed.projectId);
      const current = currentState.find((item) => item.id === parsed.scopeItemId);
      if (!current) {
        throw new NotFoundError("Scope item was not found.", { scopeItemId: parsed.scopeItemId });
      }
      if (current.revisionId !== parsed.baseRevisionId) {
        throw new ConflictError("The scope item has changed since it was loaded.", {
          scopeItemId: parsed.scopeItemId,
          baseRevisionId: parsed.baseRevisionId,
          currentRevisionId: current.revisionId,
        });
      }
      if (current.lifecycleState === "RETIRED") {
        throw new ValidationError("Retirement is terminal in V0.", {
          scopeItemId: parsed.scopeItemId,
        });
      }

      const revisionId = newUuidV7();
      const candidate: CurrentScopeRecord = {
        ...current,
        revisionId,
        revisionNumber: current.revisionNumber + 1,
        projectSequence: sequence,
        nodeType: parsed.patch.nodeType ?? current.nodeType,
        parentId:
          parsed.patch.parentScopeItemId !== undefined
            ? parsed.patch.parentScopeItemId
            : current.parentId,
        sortOrder: parsed.patch.sortOrder ?? current.sortOrder,
        outlineCode:
          parsed.patch.outlineCode !== undefined ? parsed.patch.outlineCode : current.outlineCode,
        title: parsed.patch.title ?? current.title,
        description:
          parsed.patch.description !== undefined ? parsed.patch.description : current.description,
        departmentId: parsed.patch.departmentId !== undefined ? parsed.patch.departmentId : current.departmentId,
        billingPackageId: parsed.patch.billingPackageId !== undefined ? parsed.patch.billingPackageId : current.billingPackageId,
        actualEffortHours: parsed.patch.actualEffortHours === undefined ? current.actualEffortHours : parsed.patch.actualEffortHours === null ? null : decimal(parsed.patch.actualEffortHours).toFixed(6),
        contractType: parsed.patch.contractType !== undefined ? parsed.patch.contractType
          : parsed.patch.nodeType === "GROUP" ? null : current.contractType,
        completionPercent: parsed.patch.completionPercent === undefined ? current.completionPercent : parsed.patch.completionPercent === null ? null : decimal(parsed.patch.completionPercent).toFixed(2),
        statusCode:
          parsed.patch.statusCode !== undefined ? parsed.patch.statusCode : current.statusCode,
      };
      const candidateState = currentState.map((item) =>
        item.id === candidate.id ? candidate : item,
      );
      this.validateCandidate(candidateState);
      this.validateContractType(candidate, options);
      // D-208: the editor form requires a department; the service blocks clearing it and requires
      // one when an item becomes a work package. An edit that leaves an older, unassigned work
      // package's department untouched still saves.
      await this.validateDepartment(tx, parsed.projectId, candidate, current.departmentId, options,
        parsed.patch.departmentId !== undefined || (parsed.patch.nodeType === "WORK_PACKAGE" && current.nodeType !== "WORK_PACKAGE"),
        current.departmentId === null && current.nodeType === "WORK_PACKAGE" ? current.discipline : null);
      await this.validateBillingPackage(tx, parsed.projectId, candidate, current.billingPackageId);

      const previousAssociations = await this.loadAssociations(
        tx,
        parsed.projectId,
        current.revisionId,
      );
      const associations = await this.validateAssociations(tx, parsed.projectId, {
        tagIds: parsed.patch.tagIds ?? previousAssociations.tagIds,
        dimensionValueIds:
          parsed.patch.dimensionValueIds ?? previousAssociations.dimensionValueIds,
      }, previousAssociations);
      const previousResourceAssignments = await this.loadResourceAssignments(
        tx,
        parsed.projectId,
        current.revisionId,
      );
      const resourceAssignments = await this.validateResourceAssignments(
        tx,
        parsed.projectId,
        candidate.nodeType,
        parsed.patch.resourceAssignments ?? previousResourceAssignments,
        parsed.patch.resourceAssignments !== undefined,
        previousResourceAssignments,
      );

      await this.insertScopeRevision(tx, candidate, parsed.projectId, parsed.changeSetId, parsed.actor);
      await this.insertAssociations(tx, parsed.projectId, revisionId, associations);
      await this.insertResourceAssignments(
        tx,
        parsed.projectId,
        revisionId,
        resourceAssignments,
      );
      const updated = await tx
        .update(scopeItems)
        .set({ currentRevisionId: revisionId, lifecycleState: "ACTIVE" })
        .where(
          and(
            eq(scopeItems.projectId, parsed.projectId),
            eq(scopeItems.id, parsed.scopeItemId),
            eq(scopeItems.currentRevisionId, parsed.baseRevisionId),
          ),
        )
        .returning({ id: scopeItems.id });
      if (!updated[0]) {
        throw new ConflictError("The scope item changed before the revision was committed.", {
          scopeItemId: parsed.scopeItemId,
          baseRevisionId: parsed.baseRevisionId,
        });
      }

      await this.insertAuditEvent(tx, {
        projectId: parsed.projectId,
        projectSequence: sequence,
        changeSetId: parsed.changeSetId,
        eventType: "SCOPE_ITEM_REVISED",
        subjectType: "SCOPE_ITEM",
        subjectId: parsed.scopeItemId,
        subjectRevisionId: revisionId,
        summaryJson: {
          baseRevisionId: parsed.baseRevisionId,
          changedFields: Object.keys(parsed.patch).sort(),
        },
        actor: parsed.actor,
      });
      return { entityType: "SCOPE_ITEM", entityId: parsed.scopeItemId };
    });
  }

  async commitJiraEffort(input: JiraEffortCommit & MutationIdentity & { actor: Actor }): Promise<MutationResult> {
    const { content, ...proposal } = input;
    const { rows, fileDigest } = readLoggedEffortUpload(content);
    if (fileDigest !== proposal.fileDigest) {
      throw new ConflictError("The file changed. Preview the Jira file again.");
    }
    const { projectId, changeSetId, actor, observedSequence } = proposal;
    // Only the digest and the explicit selection go into the mutation receipt.
    const receipt = { ...proposal, selectedIds: [...proposal.selectedIds].sort() };
    return this.executeProjectMutation(receipt, "RECORD_JIRA_EFFORT", async (tx, sequence) => {
      if (sequence - 1 !== observedSequence) throw staleJiraEffortPreview();
      await this.requireOpenChangeSet(tx, projectId, changeSetId);
      const currentScope = await this.loadCurrentScope(tx, projectId);
      const { totals } = analyzeJiraEffort(rows, currentScope.map(jiraEffortScope));
      const selected = new Set(proposal.selectedIds);
      const changes = new Map(totals.filter(item => item.change !== "same" && selected.has(item.id))
        .map(item => [item.id, item.fileHours]));
      if (changes.size !== proposal.selectedIds.length) throw new ValidationError("Select only work packages with a changed total in the preview.");
      // D-219 / ADR-116 decision 2: while Weekly hours import is on, the commit names its week and writes a snapshot.
      const weekly = await readWeeklyHoursSetting(tx, projectId);
      const coveredWeek = proposal.coveredWeek;
      if (weekly.enabled !== (coveredWeek !== undefined)) {
        throw new ConflictError(weekly.enabled
          ? "Weekly hours import is on for this project. Preview the Jira file again and choose the week it covers."
          : "Weekly hours import is off for this project. Preview the Jira file again.");
      }
      if (coveredWeek !== undefined) {
        const problem = coveredWeekProblem({ weekStart: coveredWeek, latestImportedWeek: await latestImportedWeek(tx, projectId),
          today: serverToday(proposal.timeZone ?? "UTC") });
        if (problem) throw new ValidationError(problem);
      }
      // With the setting on, an import without changed totals still confirms the week (a week without new hours).
      if (!changes.size && coveredWeek === undefined) throw new ValidationError("Select at least one changed total to save.");
      // A file without any total for this project's work packages cannot confirm a week (it would clear the block empty).
      if (!changes.size && !totals.length) throw new ValidationError(jiraEffortNoTotals);

      const candidates = new Map(currentScope.filter(item => changes.has(item.id)).map(item => [item.id, {
        ...item, revisionId: newUuidV7(), revisionNumber: item.revisionNumber + 1,
        projectSequence: sequence, actualEffortHours: changes.get(item.id)!,
      }]));
      this.validateCandidate(currentScope.map(item => candidates.get(item.id) ?? item));
      const revisions = currentScope.flatMap(item => {
        const candidate = candidates.get(item.id);
        return candidate ? [{ scopeItemId: item.id, baseRevisionId: item.revisionId,
          revision: this.scopeRevisionRow(candidate, projectId, changeSetId, actor) }] : [];
      });
      if (revisions.length) {
        await replaceScopeRevisions(tx, projectId, revisions);
        await insertBatched(revisions.map(({ scopeItemId, baseRevisionId, revision }) => ({
          id: newUuidV7(), projectId, projectSequence: sequence, changeSetId, eventType: "SCOPE_ITEM_REVISED",
          subjectType: "SCOPE_ITEM", subjectId: scopeItemId, subjectRevisionId: revision.id,
          summaryJson: { baseRevisionId, changedFields: ["actualEffortHours"], source: "JIRA_LOGGED_EFFORT" },
          createdBy: actor.userId, actorAssurance: actor.assurance,
        })), batch => tx.insert(auditEvents).values(batch));
      }
      if (coveredWeek !== undefined) {
        const snapshotId = newUuidV7();
        await tx.insert(weeklyHoursSnapshots).values({
          id: snapshotId, projectId, projectSequence: sequence, weekStart: coveredWeek, changeSetId,
          createdBy: actor.userId, actorAssurance: actor.assurance,
        });
        await this.insertAuditEvent(tx, {
          projectId, projectSequence: sequence, changeSetId, eventType: "WEEKLY_HOURS_IMPORT_CONFIRMED",
          subjectType: "PROJECT", subjectId: projectId, subjectRevisionId: null,
          summaryJson: { week: isoWeek(coveredWeek).isoLabel, weekStart: coveredWeek, snapshotId, changedTotals: revisions.length }, actor,
        });
      }
      return { entityType: "CHANGE_SET", entityId: changeSetId };
    });
  }

  async moveScopeSubtree(
    input: Omit<ReviseScopeItemInput, "patch"> & {
      parentScopeItemId: string;
      sortOrder: number;
    },
  ): Promise<MutationResult> {
    return this.reviseScopeItem({
      ...input,
      patch: { parentScopeItemId: input.parentScopeItemId, sortOrder: input.sortOrder },
    });
  }

  async retireScopeSubtree(input: RetireScopeSubtreeInput): Promise<MutationResult> {
    const parsed = retireScopeSubtreeSchema.parse(input);
    return this.executeProjectMutation(parsed, "RETIRE_SCOPE_SUBTREE", async (tx, sequence) => {
      await this.requireOpenChangeSet(tx, parsed.projectId, parsed.changeSetId);
      const currentState = await this.loadCurrentScope(tx, parsed.projectId);
      const root = currentState.find((item) => item.id === parsed.rootScopeItemId);
      if (!root) {
        throw new NotFoundError("Scope subtree root was not found.", {
          rootScopeItemId: parsed.rootScopeItemId,
        });
      }
      if (root.lifecycleState === "RETIRED") {
        throw new ValidationError("Retirement is terminal in V0.", {
          rootScopeItemId: parsed.rootScopeItemId,
        });
      }

      const childrenByParent = new Map<string, string[]>();
      for (const item of currentState) {
        if (!item.parentId) continue;
        const siblings = childrenByParent.get(item.parentId);
        if (siblings) siblings.push(item.id);
        else childrenByParent.set(item.parentId, [item.id]);
      }
      const subtreeIds = new Set<string>([parsed.rootScopeItemId]);
      for (const id of subtreeIds) for (const child of childrenByParent.get(id) ?? []) subtreeIds.add(child);

      const activeTargets = currentState.filter(
        (item) => subtreeIds.has(item.id) && item.lifecycleState === "ACTIVE",
      );
      const expectedBaseIds = new Set(activeTargets.map((item) => item.id));
      const suppliedBaseIds = new Set(Object.keys(parsed.baseRevisionIds));
      if (
        expectedBaseIds.size !== suppliedBaseIds.size ||
        [...expectedBaseIds].some((id) => !suppliedBaseIds.has(id))
      ) {
        throw new ConflictError("Retirement requires base revisions for the complete active subtree.", {
          expectedScopeItemIds: [...expectedBaseIds].sort(),
          suppliedScopeItemIds: [...suppliedBaseIds].sort(),
        });
      }
      for (const item of activeTargets) {
        if (parsed.baseRevisionIds[item.id] !== item.revisionId) {
          throw new ConflictError("A subtree item has changed since it was loaded.", {
            scopeItemId: item.id,
            baseRevisionId: parsed.baseRevisionIds[item.id],
            currentRevisionId: item.revisionId,
          });
        }
      }

      const candidates = new Map<string, CurrentScopeRecord>();
      const activeEstimates = await tx.select({ revision: estimateRevisions }).from(estimates)
        .innerJoin(estimateRevisions, and(
          eq(estimateRevisions.projectId, estimates.projectId),
          eq(estimateRevisions.id, estimates.currentRevisionId),
        ))
        .where(and(eq(estimates.projectId, parsed.projectId),
          eq(estimates.lifecycleState, "ACTIVE"),
          inArray(estimates.scopeItemId, activeTargets.map(item => item.id))));
      const expectedEstimateIds = new Set(activeEstimates.map(({ revision }) => revision.estimateId));
      const suppliedEstimateIds = Object.keys(parsed.baseEstimateRevisionIds);
      if (suppliedEstimateIds.length !== expectedEstimateIds.size
        || suppliedEstimateIds.some(id => !expectedEstimateIds.has(id))) {
        throw new ConflictError("Retirement requires base revisions for every active estimate in the subtree.", {
          expectedEstimateIds: [...expectedEstimateIds].sort(),
          suppliedEstimateIds: suppliedEstimateIds.sort(),
        });
      }
      for (const { revision } of activeEstimates) {
        if (parsed.baseEstimateRevisionIds[revision.estimateId] !== revision.id) {
          throw new ConflictError("A subtree estimate has changed since it was loaded.", {
            estimateId: revision.estimateId,
            baseRevisionId: parsed.baseEstimateRevisionIds[revision.estimateId],
            currentRevisionId: revision.id,
          });
        }
      }
      for (const item of activeTargets) {
        candidates.set(item.id, {
          ...item,
          revisionId: newUuidV7(),
          revisionNumber: item.revisionNumber + 1,
          projectSequence: sequence,
          lifecycleState: "RETIRED",
          retiredReason: parsed.retiredReason,
        });
      }
      this.validateCandidate(
        currentState.map((item) => candidates.get(item.id) ?? item),
      );

      // Retire estimates and their owning scope in one set-based write (#687): the
      // per-entity loop held the project lock ~8.7 s for a 500-item subtree; this
      // takes about 2 s in 26 SQL calls (measurements in tests/f19-budgets.ts).
      await writeSubtreeRetirement(tx, {
        projectId: parsed.projectId, sequence, changeSetId: parsed.changeSetId, actor: parsed.actor,
        rootScopeItemId: parsed.rootScopeItemId, retiredReason: parsed.retiredReason,
        estimates: activeEstimates.map(({ revision }) => revision),
        scope: activeTargets.map(item => ({
          scopeItemId: item.id,
          baseRevisionId: item.revisionId,
          revision: this.scopeRevisionRow(candidates.get(item.id)!, parsed.projectId, parsed.changeSetId, parsed.actor),
        })),
      });

      return { entityType: "SCOPE_ITEM", entityId: parsed.rootScopeItemId };
    });
  }

  /**
   * D-209 / ADR-110: writes one immutable productive-hours revision under the project write protocol, in the person's
   * open Change Set, with an audit event. A stale base revision or a value equal to the current one is refused without writing.
   */
  async setProductiveHours(input: StaffingSettingCommand & { projectId: string; actor: Actor }): Promise<MutationResult> {
    const { projectId, actor, changeSetId } = input;
    return this.executeProjectMutation(input, "SET_STAFFING_SETTING", async (tx, sequence) => {
      await this.requireOpenChangeSet(tx, projectId, changeSetId);
      const current = await readProductiveHoursSetting(tx, projectId);
      const next = decimal(input.productiveHoursPerDay);
      if (current.revisionId !== input.baseRevisionId) {
        throw new ConflictError("Productive hours per FTE day changed since you opened Project setup. Reload and try again.");
      }
      if (next.eq(current.value)) throw new ConflictError("This value is already set. Nothing was saved.");
      const revisionId = newUuidV7();
      await tx.insert(projectStaffingSettingRevisions).values({
        id: revisionId, projectId, projectSequence: sequence, productiveHoursPerDay: next.toFixed(2), changeSetId,
        createdBy: actor.userId, actorAssurance: actor.assurance,
      });
      await this.insertAuditEvent(tx, {
        projectId, projectSequence: sequence, changeSetId, eventType: "PROJECT_STAFFING_SETTING_CHANGED",
        subjectType: "PROJECT", subjectId: projectId, subjectRevisionId: revisionId,
        summaryJson: { from: current.value, to: next.toString() }, actor,
      });
      return { entityType: "PROJECT", entityId: projectId };
    });
  }

  async setWeeklyHoursSetting(input: WeeklyHoursSettingCommand & { projectId: string; actor: Actor }): Promise<MutationResult> {
    const { projectId, actor, changeSetId } = input;
    return this.executeProjectMutation(input, "SET_WEEKLY_HOURS_SETTING", async (tx, sequence) => {
      await this.requireOpenChangeSet(tx, projectId, changeSetId);
      const current = await readWeeklyHoursSetting(tx, projectId);
      if (current.revisionId !== input.baseRevisionId) {
        throw new ConflictError("Weekly hours import changed since you opened Project setup. Reload and try again.");
      }
      if (current.enabled === input.enabled) throw new ConflictError("This value is already set. Nothing was saved.");
      const revisionId = newUuidV7();
      await tx.insert(projectWeeklyHoursSettingRevisions).values({
        id: revisionId, projectId, projectSequence: sequence, enabled: input.enabled, changeSetId,
        createdBy: actor.userId, actorAssurance: actor.assurance,
      });
      await this.insertAuditEvent(tx, {
        projectId, projectSequence: sequence, changeSetId, eventType: "PROJECT_WEEKLY_HOURS_SETTING_CHANGED",
        subjectType: "PROJECT", subjectId: projectId, subjectRevisionId: revisionId,
        summaryJson: { from: current.enabled, to: input.enabled }, actor,
      });
      return { entityType: "PROJECT", entityId: projectId };
    });
  }

  /**
   * Close a week with the hours entered by hand (D-223, #1042): the same immutable weekly snapshot as the Jira import
   * (ADR-116 decisions 2 and 3), fixing the recorded totals as they stand, in its own Change Set and project sequence.
   */
  async closeWeeklyHoursWeek(input: WeeklyHoursCloseCommand & { projectId: string; actor: Actor }): Promise<MutationResult> {
    const { projectId, actor, weekStart } = input;
    return this.executeProjectMutation(input, "CLOSE_WEEKLY_HOURS_WEEK", async (tx, sequence) => {
      const weekly = await readWeeklyHoursSetting(tx, projectId);
      if (!weekly.enabled) throw new ConflictError("Weekly hours import is off for this project. Reload the page.");
      const latest = await latestImportedWeek(tx, projectId);
      // Write protocol step 5: the dialog's view of the latest recorded week is the base; a change returns 409 unwritten.
      if (latest !== input.expectedLatestImportedWeek) throw new ConflictError("Another week was recorded meanwhile. Open the dialog again to see the current weeks.");
      const problem = coveredWeekProblem({ weekStart, latestImportedWeek: latest, today: serverToday(input.timeZone ?? "UTC") });
      if (problem) throw new ValidationError(problem);
      // D-223: the closure is its own Change Set, created closed with this sequence (as for project visibility).
      const changeSetId = newUuidV7();
      await tx.insert(changeSets).values({ id: changeSetId, projectId, createdSequence: sequence, sourceType: "SYSTEM", reasonCode: "OTHER",
        internalReason: `Week ${isoWeek(weekStart).label.replace(/^W0?/, "")} closed by hand`, createdBy: actor.userId, actorAssurance: actor.assurance,
        createdAt: sql`transaction_timestamp()`, closedAt: sql`transaction_timestamp()` });
      const snapshotId = newUuidV7();
      await tx.insert(weeklyHoursSnapshots).values({
        id: snapshotId, projectId, projectSequence: sequence, weekStart, changeSetId,
        createdBy: actor.userId, actorAssurance: actor.assurance,
      });
      await this.insertAuditEvent(tx, {
        projectId, projectSequence: sequence, changeSetId, eventType: "WEEKLY_HOURS_WEEK_CLOSED",
        subjectType: "PROJECT", subjectId: projectId, subjectRevisionId: null,
        summaryJson: { week: isoWeek(weekStart).isoLabel, weekStart, snapshotId, source: "MANUAL" }, actor,
      });
      return { entityType: "PROJECT", entityId: projectId };
    });
  }

  async runProjectMutation(
    input: MutationIdentity & { actor: Actor },
    commandType: string,
    handler: (tx: ScopeSigmaTransaction, sequence: number) => Promise<MutationEntity>,
    options?: { authorize?: (tx: ScopeSigmaTransaction) => Promise<void>; capability?: ProjectCapability },
  ): Promise<MutationResult> {
    return this.executeProjectMutation(input, commandType, handler, options);
  }

  async assertOpenChangeSet(
    tx: ScopeSigmaTransaction,
    projectId: string,
    changeSetId: string,
  ): Promise<void> {
    return this.requireOpenChangeSet(tx, projectId, changeSetId);
  }

  async recordAuditEvent(
    tx: ScopeSigmaTransaction,
    input: {
      projectId: string;
      projectSequence: number;
      changeSetId: string;
      eventType: string;
      subjectType: string;
      subjectId: string;
      subjectRevisionId: string | null;
      summaryJson: Record<string, unknown>;
      actor: Actor;
    },
  ): Promise<void> {
    return this.insertAuditEvent(tx, input);
  }

  private async executeProjectMutation(
    input: MutationIdentity & { actor: Actor },
    commandType: string,
    handler: (tx: ScopeSigmaTransaction, sequence: number) => Promise<MutationEntity>,
    options?: { authorize?: (tx: ScopeSigmaTransaction) => Promise<void>; capability?: ProjectCapability },
  ): Promise<MutationResult> {
    return runProjectWrite(this.database, { lockTimeoutMs: this.lockTimeoutMs, access: this.access }, {
      projectId: input.projectId, requestId: input.requestId, actor: input.actor, commandType, payload: input,
      capability: options?.capability, authorize: options?.authorize,
    }, (tx, sequence) => handler(tx, sequence));
  }

  private async loadCreatedProjectResult(
    projectId: string,
    database: ScopeSigmaDatabase | ScopeSigmaTransaction = this.database,
  ): Promise<CreateProjectResult> {
    const [changeSet] = await database
      .select({ id: changeSets.id, createdSequence: changeSets.createdSequence })
      .from(changeSets)
      .where(
        and(
          eq(changeSets.projectId, projectId),
          eq(changeSets.createdSequence, 1),
        ),
      );
    if (!changeSet) {
      throw new Error("Created project is missing its bootstrap Change Set.");
    }
    return {
      projectId,
      bootstrapChangeSetId: changeSet.id,
      committedSequence: 1,
      replayed: true,
    };
  }

  private async requireOpenChangeSet(
    tx: ScopeSigmaTransaction,
    projectId: string,
    changeSetId: string,
  ): Promise<void> {
    const [changeSet] = await tx
      .select({ id: changeSets.id, eligible: eligibleForManualEdits() })
      .from(changeSets)
      .where(and(eq(changeSets.projectId, projectId), eq(changeSets.id, changeSetId)));
    if (!changeSet) {
      throw new NotFoundError("Change Set was not found in the project.", { changeSetId });
    }
    if (!changeSet.eligible) {
      throw new ValidationError("Closed Change Sets cannot receive mutations. Select or create another Change Set.", { changeSetId });
    }
  }

  private async loadCurrentScope(
    tx: ScopeSigmaTransaction,
    projectId: string,
  ): Promise<CurrentScopeRecord[]> {
    const rows = await tx
      .select({
        id: scopeItems.id,
        revisionId: scopeItemRevisions.id,
        revisionNumber: scopeItemRevisions.revisionNumber,
        projectSequence: scopeItemRevisions.projectSequence,
        nodeType: scopeItemRevisions.nodeType,
        parentId: scopeItemRevisions.parentScopeItemId,
        sortOrder: scopeItemRevisions.sortOrder,
        outlineCode: scopeItemRevisions.outlineCode,
        title: scopeItemRevisions.title,
        description: scopeItemRevisions.description,
        discipline: scopeItemRevisions.discipline,
        departmentId: scopeItemRevisions.departmentId,
        billingPackageId: scopeItemRevisions.billingPackageId,
        actualEffortHours: scopeItemRevisions.actualEffortHours,
        completionPercent: scopeItemRevisions.completionPercent,
        contractType: scopeItemRevisions.contractType,
        statusCode: scopeItemRevisions.statusCode,
        lifecycleState: scopeItemRevisions.lifecycleState,
        retiredReason: scopeItemRevisions.retiredReason,
      })
      .from(scopeItems)
      .innerJoin(
        scopeItemRevisions,
        and(
          eq(scopeItemRevisions.projectId, scopeItems.projectId),
          eq(scopeItemRevisions.id, scopeItems.currentRevisionId),
        ),
      )
      .where(eq(scopeItems.projectId, projectId));
    return rows;
  }

  /**
   * D-222 / ADR-118 decision 4: an assignment names a billing package of this project; a new or changed assignment
   * needs an active one, while keeping an assignment to a package retired since stays valid.
   */
  private async validateBillingPackage(tx: ScopeSigmaTransaction, projectId: string, candidate: CurrentScopeRecord, previousId: string | null) {
    if (candidate.billingPackageId === null || candidate.billingPackageId === previousId) return;
    const [entry] = await tx.select({ lifecycleState: billingPackages.lifecycleState }).from(billingPackages)
      .where(and(eq(billingPackages.projectId, projectId), eq(billingPackages.id, candidate.billingPackageId)));
    const message = !entry ? "Choose a billing package of this project." : entry.lifecycleState !== "ACTIVE" ? "This billing package is retired. Choose an active one." : null;
    if (message) throw new ValidationError(message, { issues: [{ path: ["billingPackageId"], message }] });
  }

  private validateContractType(candidate: CurrentScopeRecord, options?: ScopeEditRules) {
    const message = candidate.nodeType === "GROUP" && candidate.contractType !== null
      ? "Only work packages can have a contract type."
      : candidate.nodeType === "WORK_PACKAGE" && options?.requireContractType && candidate.contractType === null
        ? "Choose a contract type." : null;
    if (message) throw new ValidationError(message, { issues: [{ path: ["contractType"], message }] });
  }

  /**
   * D-208: a department belongs to this project and only to a work package; a retired entry is
   * never newly chosen. The editor requires one when it creates or edits a work package (a pure
   * move keeps a missing value, so older items can still be rearranged).
   */
  private async validateDepartment(tx: ScopeSigmaTransaction, projectId: string, candidate: CurrentScopeRecord,
    previousId: string | null, options: ScopeEditRules | undefined, edited = true, legacyText: string | null = null): Promise<void> {
    const fail = (message: string): never => { throw new ValidationError(message, { issues: [{ path: ["departmentId"], message }] }); };
    if (candidate.departmentId === null) {
      if (options?.requireDepartment && edited && candidate.nodeType === "WORK_PACKAGE" && candidate.lifecycleState === "ACTIVE") fail("Choose a Department/Expertise.");
      return;
    }
    if (candidate.nodeType !== "WORK_PACKAGE") fail("Only work packages have a Department/Expertise. Clear it before changing this item to a group.");
    const [department] = await tx.select({ lifecycleState: departments.lifecycleState, convertedFrom: departments.convertedFrom }).from(departments)
      .where(and(eq(departments.projectId, projectId), eq(departments.id, candidate.departmentId)));
    if (!department) fail("Choose a Department/Expertise from this project.");
    // A retired entry may stay on an item that already uses it, including through its converted text.
    const kept = candidate.departmentId === previousId || (department!.convertedFrom !== null && department!.convertedFrom === legacyDisciplineKey(legacyText));
    if (department!.lifecycleState === "RETIRED" && !kept) fail("This Department/Expertise is retired. Choose an active one.");
  }

  private validateCandidate(nodes: readonly CurrentScopeRecord[]): void {
    if (nodes.some(node => node.nodeType === "GROUP" && node.actualEffortHours != null)) {
      const message = "Clear the actual effort before changing this work package to a group.";
      throw new ValidationError(message, { issues: [{ path: ["actualEffortHours"], message }] });
    }
    if (nodes.some(node => node.nodeType === "GROUP" && node.completionPercent != null)) {
      const message = "Clear the completion before changing this work package to a group.";
      throw new ValidationError(message, { issues: [{ path: ["completionPercent"], message }] });
    }
    try {
      validateHierarchy(nodes);
    } catch (error) {
      if (error instanceof HierarchyValidationError) {
        throw new ValidationError(error.message, { hierarchyCode: error.code });
      }
      throw error;
    }
  }

  private async validateAssociations(
    tx: ScopeSigmaTransaction,
    projectId: string,
    selection: AssociationSelection,
    previous: AssociationSelection = { tagIds: [], dimensionValueIds: [] },
  ): Promise<AssociationSelection> {
    const tagIds = uniqueIds(selection.tagIds);
    const dimensionValueIds = uniqueIds(selection.dimensionValueIds);

    if (tagIds.length > 0) {
      const foundTags = await tx
        .select({ id: tags.id, lifecycleState: tags.lifecycleState })
        .from(tags)
        .where(and(eq(tags.projectId, projectId), inArray(tags.id, tagIds)));
      for (const row of foundTags) if (row.lifecycleState === "RETIRED" && !previous.tagIds.includes(row.id)) {
        throw new ValidationError("Retired tags cannot be newly assigned.", { issues: [{ path: ["tagIds", tagIds.indexOf(row.id)], message: "Choose an active tag." }] });
      }
      if (foundTags.length !== tagIds.length) {
        throw new ValidationError("One or more tags do not belong to the project.", {
          tagIds,
        });
      }
    }

    if (dimensionValueIds.length > 0) {
      const foundValues = await tx
        .select({
          id: projectDimensionValues.id,
          dimensionId: projectDimensionValues.dimensionId,
          lifecycleState: projectDimensionValues.lifecycleState,
          isMultiValue: projectDimensions.isMultiValue,
        })
        .from(projectDimensionValues)
        .innerJoin(
          projectDimensions,
          and(
            eq(projectDimensions.projectId, projectDimensionValues.projectId),
            eq(projectDimensions.id, projectDimensionValues.dimensionId),
          ),
        )
        .where(
          and(
            eq(projectDimensionValues.projectId, projectId),
            inArray(projectDimensionValues.id, dimensionValueIds),
          ),
        );
      if (foundValues.length !== dimensionValueIds.length) {
        throw new ValidationError("One or more dimension values do not belong to the project.", {
          dimensionValueIds,
        });
      }
      const counts = new Map<string, number>();
      for (const value of foundValues) {
        if (value.lifecycleState === "RETIRED" && !previous.dimensionValueIds.includes(value.id)) throw new ValidationError("Retired values cannot be newly assigned.", { issues: [{ path: ["dimensionValueIds", dimensionValueIds.indexOf(value.id)], message: "Choose an active value." }] });
        counts.set(value.dimensionId, (counts.get(value.dimensionId) ?? 0) + 1);
        if (!value.isMultiValue && (counts.get(value.dimensionId) ?? 0) > 1) {
          throw new ValidationError("A single-value dimension has several selected values.", {
            dimensionId: value.dimensionId,
          });
        }
      }
    }

    return { tagIds, dimensionValueIds };
  }

  private async loadAssociations(
    tx: ScopeSigmaTransaction,
    projectId: string,
    revisionId: string,
  ): Promise<AssociationSelection> {
    const tagRows = await tx
      .select({ id: scopeItemRevisionTags.tagId })
      .from(scopeItemRevisionTags)
      .where(
        and(
          eq(scopeItemRevisionTags.projectId, projectId),
          eq(scopeItemRevisionTags.scopeItemRevisionId, revisionId),
        ),
      );
    const dimensionRows = await tx
      .select({ id: scopeItemRevisionDimensionValues.valueId })
      .from(scopeItemRevisionDimensionValues)
      .where(
        and(
          eq(scopeItemRevisionDimensionValues.projectId, projectId),
          eq(scopeItemRevisionDimensionValues.scopeItemRevisionId, revisionId),
        ),
      );
    return {
      tagIds: tagRows.map((row) => row.id).sort(),
      dimensionValueIds: dimensionRows.map((row) => row.id).sort(),
    };
  }

  private async validateResourceAssignments(
    tx: ScopeSigmaTransaction,
    projectId: string,
    nodeType: ScopeNodeType,
    assignments: readonly ResourceAssignmentSelection[],
    requireCurrentPhaseRevision: boolean,
    previousAssignments: readonly ResourceAssignmentSelection[] = [],
  ): Promise<ResourceAssignmentSelection[]> {
    if (nodeType !== "WORK_PACKAGE" && assignments.length > 0) {
      throw new ValidationError("Only WORK_PACKAGE revisions may own resource assignments.");
    }
    const duplicateKeys = new Set<string>();
    const seen = new Set<string>();
    for (const assignment of assignments) {
      const assignmentKey = `${assignment.resourceTypeId}:${assignment.phaseId ?? "QUALITATIVE"}`;
      if (seen.has(assignmentKey)) {
        duplicateKeys.add(assignmentKey);
      }
      seen.add(assignmentKey);
    }
    if (duplicateKeys.size > 0) {
      throw new ValidationError("Resource type/phase assignments must be unique per revision.", {
        duplicateKeys: [...duplicateKeys].sort(),
      });
    }

    const resourceTypeIds = uniqueIds(assignments.map((assignment) => assignment.resourceTypeId));
    if (resourceTypeIds.length > 0) {
      const knownResourceTypes = await tx
        .select({ id: resourceTypes.id, lifecycleState: resourceTypes.lifecycleState })
        .from(resourceTypes)
        .where(
          and(
            eq(resourceTypes.projectId, projectId),
            inArray(resourceTypes.id, resourceTypeIds),
          ),
        );
      for (const row of knownResourceTypes) if (row.lifecycleState === "RETIRED" && !previousAssignments.some(prior => prior.resourceTypeId === row.id)) {
        throw new ValidationError("Retired resource types cannot be newly assigned.", { issues: [{ path: ["resourceAssignments", assignments.findIndex(value => value.resourceTypeId === row.id), "resourceTypeId"], message: "Choose an active resource type." }] });
      }
      if (knownResourceTypes.length !== resourceTypeIds.length) {
        throw new ValidationError("Every resource assignment must use a type from this project.");
      }
    }

    const phaseReferences = assignments.filter(
      (assignment): assignment is ResourceAssignmentSelection & {
        phaseId: string;
        phaseRevisionId: string;
      } => assignment.phaseId !== null && assignment.phaseRevisionId !== null,
    );
    const phaseRevisionIds = uniqueIds(
      phaseReferences.map((assignment) => assignment.phaseRevisionId),
    );
    if (phaseRevisionIds.length > 0) {
      const currentPhase = alias(phaseRevisions, "assignment_current_phase");
      const knownPhases = await tx
        .select({
          phaseId: phaseRevisions.phaseId,
          phaseRevisionId: phaseRevisions.id,
          currentRevisionId: phases.currentRevisionId,
          lifecycleState: currentPhase.lifecycleState,
        })
        .from(phaseRevisions)
        .innerJoin(
          phases,
          and(eq(phases.projectId, phaseRevisions.projectId), eq(phases.id, phaseRevisions.phaseId)),
        )
        .innerJoin(currentPhase, and(eq(currentPhase.projectId, phases.projectId), eq(currentPhase.id, phases.currentRevisionId)))
        .where(
          and(
            eq(phaseRevisions.projectId, projectId),
            inArray(phaseRevisions.id, phaseRevisionIds),
          ),
        );
      const byRevisionId = new Map(knownPhases.map((phase) => [phase.phaseRevisionId, phase]));
      for (const reference of phaseReferences) {
        const phase = byRevisionId.get(reference.phaseRevisionId);
        const previousMatch = previousAssignments.find(previous => previous.resourceTypeId === reference.resourceTypeId
          && previous.phaseId === reference.phaseId
          && (previous.assignmentUnits === null || reference.assignmentUnits === null
            ? previous.assignmentUnits === reference.assignmentUnits
            : decimal(previous.assignmentUnits).eq(decimal(reference.assignmentUnits))));
        if (
          !phase ||
          phase.phaseId !== reference.phaseId
        ) {
          throw new ValidationError(
            "A resource assignment must pin the matching phase revision from this project.",
            {
              phaseId: reference.phaseId,
              phaseRevisionId: reference.phaseRevisionId,
              requireCurrentPhaseRevision,
            },
          );
        }
        if (phase.lifecycleState === "RETIRED" || (requireCurrentPhaseRevision && !previousMatch && phase.currentRevisionId !== reference.phaseRevisionId)) {
          throw new ConflictError("The phase context changed. Reload before changing this resource assignment.", { phaseId: reference.phaseId, phaseRevisionId: reference.phaseRevisionId, currentRevisionId: phase.currentRevisionId });
        }
      }
    }
    return assignments.map(assignment => {
      const previous = previousAssignments.find(prior => prior.resourceTypeId === assignment.resourceTypeId && prior.phaseId === assignment.phaseId
        && (prior.assignmentUnits === null || assignment.assignmentUnits === null ? prior.assignmentUnits === assignment.assignmentUnits : decimal(prior.assignmentUnits).eq(assignment.assignmentUnits)));
      return { ...assignment, phaseRevisionId: previous ? previous.phaseRevisionId : assignment.phaseRevisionId };
    });
  }

  private async loadResourceAssignments(
    tx: ScopeSigmaTransaction,
    projectId: string,
    scopeItemRevisionId: string,
  ): Promise<ResourceAssignmentSelection[]> {
    return tx
      .select({
        resourceTypeId: scopeItemRevisionResourceAssignments.resourceTypeId,
        phaseId: scopeItemRevisionResourceAssignments.phaseId,
        phaseRevisionId: scopeItemRevisionResourceAssignments.phaseRevisionId,
        assignmentUnits: scopeItemRevisionResourceAssignments.assignmentUnits,
        sortOrder: scopeItemRevisionResourceAssignments.sortOrder,
      })
      .from(scopeItemRevisionResourceAssignments)
      .where(
        and(
          eq(scopeItemRevisionResourceAssignments.projectId, projectId),
          eq(
            scopeItemRevisionResourceAssignments.scopeItemRevisionId,
            scopeItemRevisionId,
          ),
        ),
      );
  }

  private async insertResourceAssignments(
    tx: ScopeSigmaTransaction,
    projectId: string,
    scopeItemRevisionId: string,
    assignments: readonly ResourceAssignmentSelection[],
  ): Promise<void> {
    if (assignments.length === 0) {
      return;
    }
    await tx.insert(scopeItemRevisionResourceAssignments).values(
      assignments.map((assignment) => ({
        id: newUuidV7(),
        projectId,
        scopeItemRevisionId,
        ...assignment,
      })),
    );
  }

  private async insertAssociations(
    tx: ScopeSigmaTransaction,
    projectId: string,
    revisionId: string,
    selection: AssociationSelection,
  ): Promise<void> {
    if (selection.tagIds.length > 0) {
      await tx.insert(scopeItemRevisionTags).values(
        selection.tagIds.map((tagId) => ({
          projectId,
          scopeItemRevisionId: revisionId,
          tagId,
        })),
      );
    }
    if (selection.dimensionValueIds.length > 0) {
      const values = await tx
        .select({ id: projectDimensionValues.id, dimensionId: projectDimensionValues.dimensionId })
        .from(projectDimensionValues)
        .where(
          and(
            eq(projectDimensionValues.projectId, projectId),
            inArray(projectDimensionValues.id, selection.dimensionValueIds),
          ),
        );
      await tx.insert(scopeItemRevisionDimensionValues).values(
        values.map((value) => ({
          projectId,
          scopeItemRevisionId: revisionId,
          dimensionId: value.dimensionId,
          valueId: value.id,
        })),
      );
    }
  }

  private async insertNewScopeItem(
    tx: ScopeSigmaTransaction,
    item: CurrentScopeRecord,
    projectId: string,
    changeSetId: string,
    actor: Actor,
  ): Promise<void> {
    await tx.insert(scopeItems).values({
      id: item.id,
      projectId,
      currentRevisionId: item.revisionId,
      lifecycleState: item.lifecycleState,
    });
    await this.insertScopeRevision(tx, item, projectId, changeSetId, actor);
  }

  private async auditScopeCreation(
    tx: ScopeSigmaTransaction,
    item: CurrentScopeRecord,
    projectId: string,
    changeSetId: string,
    actor: Actor,
  ): Promise<void> {
    await this.insertAuditEvent(tx, {
      projectId,
      projectSequence: item.projectSequence,
      changeSetId,
      eventType: "SCOPE_ITEM_CREATED",
      subjectType: "SCOPE_ITEM",
      subjectId: item.id,
      subjectRevisionId: item.revisionId,
      summaryJson: { nodeType: item.nodeType, title: item.title },
      actor,
    });
  }

  private async insertScopeRevision(
    tx: ScopeSigmaTransaction,
    item: CurrentScopeRecord,
    projectId: string,
    changeSetId: string,
    actor: Actor,
  ): Promise<void> {
    await tx.insert(scopeItemRevisions).values(this.scopeRevisionRow(item, projectId, changeSetId, actor));
  }

  private scopeRevisionRow(item: CurrentScopeRecord, projectId: string, changeSetId: string, actor: Actor) {
    return {
      id: item.revisionId,
      projectId,
      scopeItemId: item.id,
      revisionNumber: item.revisionNumber,
      projectSequence: item.projectSequence,
      nodeType: item.nodeType,
      parentScopeItemId: item.parentId,
      sortOrder: item.sortOrder,
      outlineCode: item.outlineCode,
      title: item.title,
      description: item.description,
      // D-208: work packages store only the entry id; groups carry their legacy text forward unchanged.
      discipline: item.nodeType === "GROUP" ? item.discipline : null,
      departmentId: item.departmentId,
      billingPackageId: item.billingPackageId,
      actualEffortHours: item.actualEffortHours,
      completionPercent: item.completionPercent,
      contractType: item.contractType,
      statusCode: item.statusCode,
      lifecycleState: item.lifecycleState,
      retiredReason: item.retiredReason,
      changeSetId,
      createdBy: actor.userId,
      actorAssurance: actor.assurance,
    };
  }

  private async insertAuditEvent(
    tx: ScopeSigmaTransaction,
    event: {
      projectId: string;
      projectSequence: number;
      changeSetId: string;
      eventType: string;
      subjectType: string;
      subjectId: string;
      subjectRevisionId: string | null;
      summaryJson: Record<string, unknown>;
      actor: Actor;
    },
  ): Promise<void> {
    await tx.insert(auditEvents).values({
      id: newUuidV7(),
      projectId: event.projectId,
      projectSequence: event.projectSequence,
      changeSetId: event.changeSetId,
      eventType: event.eventType,
      subjectType: event.subjectType,
      subjectId: event.subjectId,
      subjectRevisionId: event.subjectRevisionId,
      summaryJson: event.summaryJson,
      createdBy: event.actor.userId,
      actorAssurance: event.actor.assurance,
    });
  }
}
