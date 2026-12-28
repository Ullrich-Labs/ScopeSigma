import type { ContractType } from "@/shared/enumerations";
import { phaseOptionLabels } from "@/domain/phases/option-labels";
import { storedTagName } from "@/domain/project-vocabulary";
import { groupBy } from "@/shared/group-by";
import { and, desc, eq, getTableColumns, inArray, isNull, lte, max, sql } from "drizzle-orm";
import { PROJECT_TRANSFER_LIMITS } from "@/contracts/project-transfer";
import type { CopyItem } from "@/domain/project-copy/plan";
import type { ScopeSigmaTransaction } from "@/db/client";
import * as t from "@/db/schema";
import { NotFoundError, ValidationError } from "./errors";
import { phasesAtSequence } from "./phase-resolution-queries";
import { convertedDepartmentIndex, resolveDepartmentId } from "@/domain/department";

type SourceItem = CopyItem & { description: string | null; discipline: string | null; storedDepartmentId: string | null; contractType: ContractType | null };

function phaseChoices(rows: Awaited<ReturnType<typeof phasesAtSequence>>) {
  const labels = phaseOptionLabels(rows.map(row => ({ id: row.phaseId, revisionId: row.id, isCurrent: true, values: row })), storedTagName);
  return rows.map(row => ({ id: row.phaseId, name: row.name, label: labels.get(row.id)! }));
}

function resourceChoices<T extends { id: string; key: string; name: string }>(rows: T[]) {
  const groups = groupBy(rows, row => storedTagName(row.name));
  return rows.map(row => ({ ...row, label: groups.get(storedTagName(row.name))!.length > 1 ? `${row.name} · ${row.key}` : row.name }));
}

export async function readCopyProject(tx: ScopeSigmaTransaction, projectId: string) {
  const [project] = await tx.select({
    id: t.projects.id, code: t.projects.code, name: t.projects.name,
    hidden: t.projects.hidden, status: t.projects.status, sequence: t.projects.changeSequence,
  }).from(t.projects).where(eq(t.projects.id, projectId));
  if (!project || project.hidden) throw new NotFoundError("Project was not found.", { projectId });
  return project;
}

export async function readCopyRootId(tx: ScopeSigmaTransaction, projectId: string, sequence: number) {
  const { rows: [root] } = await tx.execute<{ id: string }>(sql`
    select r.scope_item_id as id from scope_item_revisions r
    where r.project_id = ${projectId} and r.project_sequence <= ${sequence}
      and r.parent_scope_item_id is null and r.lifecycle_state = 'ACTIVE'
      and not exists (select 1 from scope_item_revisions newer
        where newer.project_id = r.project_id and newer.scope_item_id = r.scope_item_id
          and newer.project_sequence > r.project_sequence and newer.project_sequence <= ${sequence})
  `);
  return root?.id;
}

export async function readCopySource(tx: ScopeSigmaTransaction, projectId: string, rootId: string, sequence: number) {
  // Use the same latest-at-sequence rule as export, walking only the chosen branch.
  // A historical child moved elsewhere by S is excluded, even if an older edge matches.
  const { rows: items } = await tx.execute<SourceItem & Record<string, unknown>>(sql`
    with recursive subtree as (
      (select r.* from scope_item_revisions r
       where r.project_id = ${projectId} and r.scope_item_id = ${rootId} and r.project_sequence <= ${sequence}
       order by r.project_sequence desc limit 1)
      union all
      select child.* from subtree parent join scope_item_revisions child
        on child.project_id = parent.project_id and child.parent_scope_item_id = parent.scope_item_id
      where parent.lifecycle_state = 'ACTIVE'
        and child.lifecycle_state = 'ACTIVE' and child.project_sequence <= ${sequence}
        and not exists (select 1 from scope_item_revisions newer
          where newer.project_id = child.project_id and newer.scope_item_id = child.scope_item_id
            and newer.project_sequence > child.project_sequence and newer.project_sequence <= ${sequence})
    )
    select scope_item_id as "id", id as "revisionId", parent_scope_item_id as "parentId",
      node_type as "nodeType", lifecycle_state as "lifecycleState", sort_order as "sortOrder",
      title, description, discipline, department_id as "storedDepartmentId", contract_type as "contractType"
    from subtree
    limit ${PROJECT_TRANSFER_LIMITS.maxScopeItems + 1}
  `);
  if (items.length > PROJECT_TRANSFER_LIMITS.maxScopeItems) throw new ValidationError("This subtree exceeds the copy size limit.");
  items.sort((a, b) => a.sortOrder - b.sortOrder || a.id.localeCompare(b.id));
  const active = items.filter(item => item.lifecycleState === "ACTIVE");
  const itemIds = active.map(item => item.id), revisionIds = active.map(item => item.revisionId);
  // Pass stored JSON evidence through as PostgreSQL text so JavaScript cannot
  // round a JSON number while taking it from one immutable revision to another.
  const latest = tx.selectDistinctOn([t.estimateRevisions.estimateId], {
    ...getTableColumns(t.estimateRevisions),
    inputsJson: sql<string>`${t.estimateRevisions.inputsJson}::text`.as("inputs_json"),
    calculationTraceJson: sql<string>`${t.estimateRevisions.calculationTraceJson}::text`.as("calculation_trace_json"),
    warningsJson: sql<string>`${t.estimateRevisions.warningsJson}::text`.as("warnings_json"),
  }).from(t.estimateRevisions)
    .where(and(eq(t.estimateRevisions.projectId, projectId), inArray(t.estimateRevisions.scopeItemId, itemIds),
      lte(t.estimateRevisions.projectSequence, sequence)))
    .orderBy(t.estimateRevisions.estimateId, desc(t.estimateRevisions.projectSequence)).as("copy_estimates_at_sequence");
  const estimates = await tx.select().from(latest).innerJoin(t.calculationModelVersions, eq(t.calculationModelVersions.id, latest.modelVersionId))
    .where(eq(latest.lifecycleState, "ACTIVE")).orderBy(latest.id);
  const estimateIds = estimates.map(row => row.copy_estimates_at_sequence.id);
  const allocations = await tx.select().from(t.phaseAllocations)
    .where(and(eq(t.phaseAllocations.projectId, projectId), inArray(t.phaseAllocations.estimateRevisionId, estimateIds)))
    .orderBy(t.phaseAllocations.sortOrder, t.phaseAllocations.id);
  const components = await tx.select({
    ...getTableColumns(t.estimateComponents),
    traceJson: sql<string | null>`${t.estimateComponents.traceJson}::text`,
  }).from(t.estimateComponents)
    .where(and(eq(t.estimateComponents.projectId, projectId), inArray(t.estimateComponents.estimateRevisionId, estimateIds)))
    .orderBy(t.estimateComponents.id);
  const lookups = await tx.select().from(t.estimateRevisionLookupVersions)
    .where(and(eq(t.estimateRevisionLookupVersions.projectId, projectId), inArray(t.estimateRevisionLookupVersions.estimateRevisionId, estimateIds)))
    .orderBy(t.estimateRevisionLookupVersions.estimateRevisionId, t.estimateRevisionLookupVersions.lookupSetVersionId);
  const resources = await tx.select().from(t.scopeItemRevisionResourceAssignments)
    .where(and(eq(t.scopeItemRevisionResourceAssignments.projectId, projectId), inArray(t.scopeItemRevisionResourceAssignments.scopeItemRevisionId, revisionIds)))
    .orderBy(t.scopeItemRevisionResourceAssignments.sortOrder, t.scopeItemRevisionResourceAssignments.id);

  const tagRevisions = tx.selectDistinctOn([t.tagRevisions.entryId]).from(t.tagRevisions)
    .where(and(eq(t.tagRevisions.projectId, projectId), lte(t.tagRevisions.changeSequence, sequence)))
    .orderBy(t.tagRevisions.entryId, desc(t.tagRevisions.changeSequence)).as("copy_source_tags");
  const tagLinks = await tx.select({
    scopeItemRevisionId: t.scopeItemRevisionTags.scopeItemRevisionId, id: t.tags.id, category: t.tags.category,
    name: sql<string>`coalesce(${tagRevisions.name}, ${t.tags.originalName})`,
  }).from(t.scopeItemRevisionTags)
    .innerJoin(t.tags, and(eq(t.tags.projectId, projectId), eq(t.tags.id, t.scopeItemRevisionTags.tagId)))
    .leftJoin(tagRevisions, eq(tagRevisions.entryId, t.tags.id))
    .where(and(eq(t.scopeItemRevisionTags.projectId, projectId), inArray(t.scopeItemRevisionTags.scopeItemRevisionId, revisionIds)))
    .orderBy(t.scopeItemRevisionTags.scopeItemRevisionId, t.tags.id);

  const valueRevisions = tx.selectDistinctOn([t.projectDimensionValueRevisions.entryId]).from(t.projectDimensionValueRevisions)
    .where(and(eq(t.projectDimensionValueRevisions.projectId, projectId), lte(t.projectDimensionValueRevisions.changeSequence, sequence)))
    .orderBy(t.projectDimensionValueRevisions.entryId, desc(t.projectDimensionValueRevisions.changeSequence)).as("copy_source_values");
  const dimensionLinks = await tx.select({
    scopeItemRevisionId: t.scopeItemRevisionDimensionValues.scopeItemRevisionId, id: t.projectDimensionValues.id,
    key: t.projectDimensionValues.key, label: sql<string>`coalesce(${valueRevisions.label}, ${t.projectDimensionValues.originalLabel})`,
    dimensionKey: t.projectDimensions.key, dimensionName: t.projectDimensions.name,
    isMultiValue: t.projectDimensions.isMultiValue,
  }).from(t.scopeItemRevisionDimensionValues)
    .innerJoin(t.projectDimensions, and(eq(t.projectDimensions.projectId, projectId), eq(t.projectDimensions.id, t.scopeItemRevisionDimensionValues.dimensionId)))
    .innerJoin(t.projectDimensionValues, and(eq(t.projectDimensionValues.projectId, projectId), eq(t.projectDimensionValues.id, t.scopeItemRevisionDimensionValues.valueId)))
    .leftJoin(valueRevisions, eq(valueRevisions.entryId, t.projectDimensionValues.id))
    .where(and(eq(t.scopeItemRevisionDimensionValues.projectId, projectId), inArray(t.scopeItemRevisionDimensionValues.scopeItemRevisionId, revisionIds)))
    .orderBy(t.scopeItemRevisionDimensionValues.scopeItemRevisionId, t.projectDimensionValues.id);

  const resourceTypeIds = [...new Set(resources.map(row => row.resourceTypeId))];
  const typeRevisions = tx.selectDistinctOn([t.resourceTypeRevisions.entryId]).from(t.resourceTypeRevisions)
    .where(and(eq(t.resourceTypeRevisions.projectId, projectId), inArray(t.resourceTypeRevisions.entryId, resourceTypeIds),
      lte(t.resourceTypeRevisions.changeSequence, sequence)))
    .orderBy(t.resourceTypeRevisions.entryId, desc(t.resourceTypeRevisions.changeSequence)).as("copy_source_resources");
  const resourceTypes = await tx.select({
    id: t.resourceTypes.id, key: t.resourceTypes.key, sortOrder: t.resourceTypes.sortOrder, name: sql<string>`coalesce(${typeRevisions.name}, ${t.resourceTypes.originalName})`,
  }).from(t.resourceTypes).leftJoin(typeRevisions, eq(typeRevisions.entryId, t.resourceTypes.id))
    .where(and(eq(t.resourceTypes.projectId, projectId), inArray(t.resourceTypes.id, resourceTypeIds))).orderBy(t.resourceTypes.id);
  // D-208: departments as of S, resolved like every other read (older revisions via converted_from).
  const departmentRows = await tx.select({ id: t.departments.id, convertedFrom: t.departments.convertedFrom, sortOrder: t.departments.sortOrder, originalName: t.departments.originalName })
    .from(t.departments).where(eq(t.departments.projectId, projectId)).orderBy(t.departments.sortOrder, t.departments.id);
  const converted = convertedDepartmentIndex(departmentRows);
  for (const item of items) item.departmentId = resolveDepartmentId({ nodeType: item.nodeType, departmentId: item.storedDepartmentId, discipline: item.discipline }, converted);
  const usedDepartments = new Set(items.flatMap(item => item.departmentId ? [item.departmentId] : []));
  const departmentRevisions = usedDepartments.size ? await tx.selectDistinctOn([t.departmentRevisions.entryId], { entryId: t.departmentRevisions.entryId, name: t.departmentRevisions.name })
    .from(t.departmentRevisions).where(and(eq(t.departmentRevisions.projectId, projectId), inArray(t.departmentRevisions.entryId, [...usedDepartments]),
      lte(t.departmentRevisions.changeSequence, sequence))).orderBy(t.departmentRevisions.entryId, desc(t.departmentRevisions.changeSequence)) : [];
  const departmentNames = new Map(departmentRevisions.map(row => [row.entryId, row.name]));
  const departments = departmentRows.filter(row => usedDepartments.has(row.id))
    .map(row => ({ id: row.id, name: departmentNames.get(row.id) ?? row.originalName, sortOrder: row.sortOrder }));
  const phaseIds = new Set([...allocations.map(row => row.phaseId), ...resources.map(row => row.phaseId)]);
  const phases = phaseIds.size ? phaseChoices(await phasesAtSequence(tx, projectId, sequence)).filter(row => phaseIds.has(row.id)) : [];

  // At READ COMMITTED a purge can commit between these reads. Check visibility again
  // before returning any evidence. All other source content above is immutable at S.
  await readCopyProject(tx, projectId);

  const estimateByItem = new Map(estimates.map(row => [row.copy_estimates_at_sequence.scopeItemId, row]));
  const allocationsByEstimate = groupBy(allocations, row => row.estimateRevisionId);
  const resourcesByItem = groupBy(resources, row => row.scopeItemRevisionId);
  for (const item of items) {
    const estimate = estimateByItem.get(item.id);
    item.resources = resourcesByItem.get(item.revisionId);
    if (estimate) {
      item.allocations = allocationsByEstimate.get(estimate.copy_estimates_at_sequence.id);
      item.requiredAllocationKeys = estimate.calculation_model_versions.componentManifestJson.allocationTargets
        .filter(target => target.policy === "REQUIRED").map(target => target.key);
    }
  }
  return { items, estimates: estimates.map(row => row.copy_estimates_at_sequence), components, lookups, tagLinks, dimensionLinks, resourceTypes: resourceChoices(resourceTypes), departments, phases };
}

export async function readCopyTarget(tx: ScopeSigmaTransaction, projectId: string, parentId: string | null, sequence: number) {
  const parentFilter = parentId === null ? isNull(t.scopeItemRevisions.parentScopeItemId) : eq(t.scopeItemRevisions.parentScopeItemId, parentId);
  const current = and(
    eq(t.scopeItems.currentRevisionId, t.scopeItemRevisions.id),
    eq(t.scopeItems.projectId, t.scopeItemRevisions.projectId),
  );
  const [parent] = parentId === null ? [] : await tx.select({ id: t.scopeItems.id }).from(t.scopeItems)
    .innerJoin(t.scopeItemRevisions, current)
    .where(and(eq(t.scopeItems.projectId, projectId), eq(t.scopeItems.id, parentId),
      eq(t.scopeItems.lifecycleState, "ACTIVE"), eq(t.scopeItemRevisions.nodeType, "GROUP")));
  if (parentId !== null && !parent) throw new ValidationError("Choose an active group in the target project.");
  const [sibling] = await tx.select({ order: max(t.scopeItemRevisions.sortOrder) }).from(t.scopeItemRevisions)
    .innerJoin(t.scopeItems, current)
    .where(and(eq(t.scopeItemRevisions.projectId, projectId), parentFilter, eq(t.scopeItems.lifecycleState, "ACTIVE")));

  if (parentId === null && sibling?.order != null) {
    throw new ValidationError("This project already has a scope root. Choose a target group.");
  }

  const phases = await phasesAtSequence(tx, projectId, sequence);
  const resourceTypes = await tx.select({ id: t.resourceTypes.id, key: t.resourceTypes.key, name: t.resourceTypes.name }).from(t.resourceTypes)
    .where(and(eq(t.resourceTypes.projectId, projectId), eq(t.resourceTypes.lifecycleState, "ACTIVE"))).orderBy(t.resourceTypes.id);
  // D-208: active entries are mapping choices; every name, retired included, blocks an added duplicate.
  const departmentRows = await tx.select({ id: t.departments.id, name: t.departments.name, lifecycleState: t.departments.lifecycleState }).from(t.departments)
    .where(eq(t.departments.projectId, projectId)).orderBy(t.departments.sortOrder, t.departments.id);
  const departments = departmentRows.filter(row => row.lifecycleState === "ACTIVE").map(({ id, name }) => ({ id, name }));
  const departmentNames = departmentRows.map(row => row.name);
  const projectTags = await tx.select().from(t.tags).where(eq(t.tags.projectId, projectId)).orderBy(t.tags.id);
  const dimensions = await tx.select().from(t.projectDimensions).where(eq(t.projectDimensions.projectId, projectId)).orderBy(t.projectDimensions.id);
  const values = await tx.select().from(t.projectDimensionValues).where(eq(t.projectDimensionValues.projectId, projectId)).orderBy(t.projectDimensionValues.id);
  return { appendSortOrder: (sibling?.order ?? -1) + 1, phases, phaseChoices: phaseChoices(phases), resourceTypes: resourceChoices(resourceTypes), departments, departmentNames, tags: projectTags, dimensions, values };
}

export type CopySource = Awaited<ReturnType<typeof readCopySource>>;
export type CopyTarget = Awaited<ReturnType<typeof readCopyTarget>>;
