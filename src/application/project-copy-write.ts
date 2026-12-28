import { eq, sql } from "drizzle-orm";
import type { ScopeSigmaTransaction } from "@/db/client";
import * as t from "@/db/schema";
import { tagKey } from "@/domain/project-refresh/units";
import { copyValueKey, type planCopyVocabulary } from "@/domain/project-copy/vocabulary";
import type { planCopy } from "@/domain/project-copy/plan";
import { normalizeControlledName, storedTagName } from "@/domain/project-vocabulary";
import { newUuidV7 } from "@/shared/uuid";
import type { Actor } from "./project-command-schemas";
import type { AuthorizedCopySource } from "./project-access";
import type { CopySource, CopyTarget } from "./project-copy-queries";
import { refreshBatches } from "./project-refresh-batch";
import { ValidationError } from "./errors";

function batch<T>(rows: readonly T[], write: (batch: T[]) => PromiseLike<unknown>) {
  return refreshBatches(rows, write, 100);
}

export async function createCopyChangeSet(tx: ScopeSigmaTransaction, projectId: string, sequence: number, actor: Actor, internalReason = "Copy scope from another project.") {
  const changeSetId = newUuidV7();
  await tx.insert(t.changeSets).values({
    id: changeSetId, projectId, code: "COPY", reasonCode: "STRUCTURAL_REORGANISATION",
    createdSequence: sequence, internalReason,
    sourceType: "MANUAL", createdBy: actor.userId, actorAssurance: actor.assurance,
    createdAt: sql`transaction_timestamp()`, closedAt: sql`transaction_timestamp()`,
  });

  return changeSetId;
}

export async function writeProjectCopy(tx: ScopeSigmaTransaction, input: {
  projectId: string;
  sequence: number;
  actor: Actor;
  sourceProject: AuthorizedCopySource;
  changeSetId?: string;
  source: CopySource;
  target: CopyTarget;
  plan: ReturnType<typeof planCopy>;
  vocabulary: ReturnType<typeof planCopyVocabulary>;
  acknowledgedWarningIds: string[];
}) {
  const { projectId, sequence, actor, sourceProject, source, target, plan, vocabulary } = input;
  const changeSetId = input.changeSetId ?? await createCopyChangeSet(tx, projectId, sequence, actor);
  const stamp = { projectId, projectSequence: sequence, changeSetId, createdBy: actor.userId, actorAssurance: actor.assurance };

  const tags = vocabulary.tags.map(row => ({ ...row, id: newUuidV7(), projectId, normalizedName: storedTagName(row.name), originalName: row.name }));
  const dimensions = vocabulary.dimensions.map(row => ({ ...row, id: newUuidV7(), projectId }));
  const dimensionIds = new Map([...target.dimensions, ...dimensions].map(row => [row.key, row.id]));
  const values = vocabulary.values.map(({ dimensionKey, ...row }) => ({
    ...row, id: newUuidV7(), projectId, dimensionId: dimensionIds.get(dimensionKey)!, originalLabel: row.label,
  }));
  await batch(tags, rows => tx.insert(t.tags).values(rows));
  await batch(dimensions, rows => tx.insert(t.projectDimensions).values(rows));
  await batch(values, rows => tx.insert(t.projectDimensionValues).values(rows));
  const tagIds = new Map([...target.tags, ...tags].map(row => [tagKey(row), row.id]));
  const dimensionsById = new Map([...dimensionIds].map(([key, id]) => [id, key]));
  const valueIds = new Map([...target.values, ...values].map(row => [
    copyValueKey({ dimensionKey: dimensionsById.get(row.dimensionId)!, key: row.key }), row.id,
  ]));

  // D-208: departments with no match in the target are added to its list, in source order.
  const maxSort = (await tx.select({ maxSort: sql<number>`coalesce(max(${t.departments.sortOrder}), -1)`.mapWith(Number) }).from(t.departments).where(eq(t.departments.projectId, projectId)))[0]?.maxSort ?? -1;
  const addedDepartments = plan.departmentMappings.flatMap(mapping => mapping.outcome === "added" ? [mapping.source] : [])
    .map((department, index) => ({ sourceId: department.id, row: { id: newUuidV7(), projectId, name: department.name.trim(), originalName: department.name.trim(), sortOrder: maxSort + 1 + index } }));
  // ADR-109 §1: names stay unique per project after trimming and case folding, retired entries included.
  if (addedDepartments.length) {
    const taken = new Set((await tx.select({ name: t.departments.name }).from(t.departments).where(eq(t.departments.projectId, projectId))).map(row => normalizeControlledName(row.name)));
    for (const { row } of addedDepartments) {
      const key = normalizeControlledName(row.name);
      if (taken.has(key)) throw new ValidationError(`Department/Expertise "${row.name}" already exists in the target project. Preview the copy again and choose a mapping.`);
      taken.add(key);
    }
  }
  await batch(addedDepartments.map(entry => entry.row), rows => tx.insert(t.departments).values(rows));
  if (addedDepartments.length) await tx.insert(t.auditEvents).values(addedDepartments.map(({ row }) => ({ ...stamp, id: newUuidV7(), eventType: "DEPARTMENT_CREATED",
    subjectType: "DEPARTMENT", subjectId: row.id, subjectRevisionId: null, summaryJson: { name: row.name } })));
  const addedDepartmentIds = new Map(addedDepartments.map(entry => [entry.sourceId, entry.row.id]));

  const scope = plan.items.map(item => ({ item, id: newUuidV7(), revisionId: newUuidV7() }));
  const copied = new Map(scope.map(row => [row.item.id, row]));
  const sourceItems = new Map(source.items.map(row => [row.id, row]));
  const root = scope[0]!;
  await batch(scope.map(row => ({ id: row.id, projectId, currentRevisionId: row.revisionId })), rows => tx.insert(t.scopeItems).values(rows));
  await batch(scope.map(row => {
    const { item, revisionId, id } = row;
    const original = sourceItems.get(item.id)!;
    return {
      ...stamp, id: revisionId, scopeItemId: id, revisionNumber: 1, lifecycleState: "ACTIVE" as const,
      nodeType: item.nodeType, title: item.title, description: original.description, contractType: original.contractType,
      // D-208: work packages carry the mapped department; legacy group text is copied unchanged.
      discipline: item.nodeType === "GROUP" ? original.discipline : null,
      departmentId: item.newDepartmentSourceId ? addedDepartmentIds.get(item.newDepartmentSourceId)! : item.departmentId ?? null,
      sortOrder: item.sortOrder, parentScopeItemId: row === root ? item.parentId : copied.get(item.parentId!)!.id,
    };
  }), rows => tx.insert(t.scopeItemRevisions).values(rows));
  await batch(scope.map(row => ({
    projectId, scopeItemId: row.id, changeSetId, sourceProjectId: sourceProject.id,
    sourceScopeItemId: row.item.id, sourceRevisionId: row.item.revisionId, sourceSequence: sourceProject.sequence,
    sourceProjectCode: sourceProject.code, sourceProjectName: sourceProject.name,
  })), rows => tx.insert(t.scopeItemCopyProvenance).values(rows));

  const revisionIds = new Map(scope.map(row => [row.item.revisionId, row.revisionId]));
  await batch(source.tagLinks.map(row => ({
    projectId, scopeItemRevisionId: revisionIds.get(row.scopeItemRevisionId)!, tagId: tagIds.get(tagKey(row))!,
  })), rows => tx.insert(t.scopeItemRevisionTags).values(rows));
  await batch(source.dimensionLinks.map(row => ({
    projectId, scopeItemRevisionId: revisionIds.get(row.scopeItemRevisionId)!,
    dimensionId: dimensionIds.get(row.dimensionKey)!, valueId: valueIds.get(copyValueKey(row))!,
  })), rows => tx.insert(t.scopeItemRevisionDimensionValues).values(rows));

  const targetPhaseRevisions = new Map(target.phases.map(row => [row.phaseId, row.id]));
  await batch(scope.flatMap(row => row.item.resources.map(resource => ({
    ...resource, id: newUuidV7(), projectId, scopeItemRevisionId: row.revisionId,
    phaseRevisionId: resource.phaseId === null ? null : targetPhaseRevisions.get(resource.phaseId)!,
  }))), rows => tx.insert(t.scopeItemRevisionResourceAssignments).values(rows));

  const estimates = source.estimates.map(original => ({
    original, id: newUuidV7(), revisionId: newUuidV7(), scope: copied.get(original.scopeItemId)!,
  }));
  const estimateRevisionIds = new Map(estimates.map(row => [row.original.id, row.revisionId]));
  await batch(estimates.map(row => ({
    id: row.id, projectId, scopeItemId: row.scope.id, currentRevisionId: row.revisionId,
  })), rows => tx.insert(t.estimates).values(rows));
  await batch(estimates.map(({ original, id, revisionId, scope }) => ({
    ...original, ...stamp, id: revisionId, estimateId: id, revisionNumber: 1, scopeItemId: scope.id, createdAt: undefined,
    inputsJson: sql`${original.inputsJson}::jsonb`,
    calculationTraceJson: sql`${original.calculationTraceJson}::jsonb`,
    warningsJson: sql`${original.warningsJson}::jsonb`,
  })), rows => tx.insert(t.estimateRevisions).values(rows));
  await batch(source.components.map(row => ({
    ...row, projectId, id: newUuidV7(), estimateRevisionId: estimateRevisionIds.get(row.estimateRevisionId)!,
    traceJson: row.traceJson === null ? null : sql`${row.traceJson}::jsonb`,
  })), rows => tx.insert(t.estimateComponents).values(rows));
  await batch(source.lookups.map(row => ({
    ...row, projectId, estimateRevisionId: estimateRevisionIds.get(row.estimateRevisionId)!,
  })), rows => tx.insert(t.estimateRevisionLookupVersions).values(rows));
  await batch(estimates.flatMap(row => row.scope.item.allocations.map(allocation => ({
    ...allocation, id: newUuidV7(), projectId, estimateRevisionId: row.revisionId,
    phaseRevisionId: targetPhaseRevisions.get(allocation.phaseId)!,
  }))), rows => tx.insert(t.phaseAllocations).values(rows));

  await tx.insert(t.auditEvents).values({
    ...stamp, id: newUuidV7(), eventType: "SCOPE_COPIED", subjectType: "SCOPE_ITEM",
    subjectId: root.id, subjectRevisionId: root.revisionId,
    summaryJson: { itemCount: scope.length, estimateCount: estimates.length, sourceProjectId: sourceProject.id,
      sourceScopeItemId: root.item.id, sourceSequence: sourceProject.sequence, acknowledgedWarningIds: input.acknowledgedWarningIds,
      tagsAdded: tags.length, dimensionsAdded: dimensions.length, dimensionValuesAdded: values.length, departmentsAdded: addedDepartments.length },
  });
  return { changeSetId, scopeItemId: root.id, itemCount: scope.length };
}
