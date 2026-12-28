import { groupBy } from "@/shared/group-by";
import { PROJECT_TRANSFER_LIMITS } from "@/contracts/project-transfer";
import { decimal, fixedDecimal } from "@/domain/decimal";
import { transferIssueCollector, type TransferIssue } from "@/domain/project-transfer/issues";
import { normalizeControlledName, storedTagName } from "@/domain/project-vocabulary";
import type { LifecycleState, ScopeNodeType } from "@/shared/enumerations";

export interface NamedCopyChoice { id: string; name: string; label?: string }
export type CopyChoices = Readonly<Record<string, string | null>>;
export type CopyMapping = { source: NamedCopyChoice } & (
  | { outcome: "matched" | "mapped"; targetId: string }
  | { outcome: "unmatched" | "ambiguous" | "dropped" | "invalid" }
  /** D-208: a department with no match in the target is added to the target list. */
  | { outcome: "added" }
);

export function planVocabularyMappings(source: readonly NamedCopyChoice[], target: readonly NamedCopyChoice[], choices: CopyChoices): CopyMapping[] {
  const byName = groupBy(target, entry => storedTagName(entry.name));
  const targetIds = new Set(target.map(entry => entry.id));
  return source.map(source => {
    const matching = byName.get(storedTagName(source.name)) ?? [];
    const chosen = choices[source.id];
    if (chosen === null) return { source, outcome: matching.length ? "invalid" : "dropped" };
    if (chosen !== undefined) return targetIds.has(chosen)
      ? { source, outcome: "mapped", targetId: chosen }
      : { source, outcome: "invalid" };
    if (matching.length === 1) return { source, outcome: "matched", targetId: matching[0]!.id };
    return { source, outcome: matching.length ? "ambiguous" : "unmatched" };
  });
}

/**
 * D-208 / ADR-109 §1: an unmatched department is added to the target only when its name is free
 * there after trimming and case folding, retired entries and earlier additions included. A clash
 * stays unmatched, so the user maps or drops it; nothing creates a duplicate name.
 */
function addUnmatchedDepartment(targetNames: readonly string[]): (mapping: CopyMapping) => CopyMapping {
  const taken = new Set(targetNames.map(normalizeControlledName));
  return mapping => {
    if (mapping.outcome !== "unmatched") return mapping;
    const key = normalizeControlledName(mapping.source.name);
    if (taken.has(key)) return mapping;
    taken.add(key);
    return { source: mapping.source, outcome: "added" };
  };
}

export interface CopyAllocation {
  allocationTargetKey: string;
  phaseId: string;
  basisType: "HOURS";
  basisValue: string;
  resolvedHours: string;
  sortOrder: number;
}

export interface CopyResource {
  resourceTypeId: string;
  phaseId: string | null;
  assignmentUnits: string | null;
  sortOrder: number;
}

export interface CopyItem {
  id: string;
  revisionId: string;
  parentId: string | null;
  nodeType: ScopeNodeType;
  lifecycleState: LifecycleState;
  sortOrder: number;
  title: string;
  /** D-208: work packages only. */
  departmentId?: string | null;
  /** D-208: set on a planned work package whose department is added to the target. */
  newDepartmentSourceId?: string;
  allocations?: CopyAllocation[];
  requiredAllocationKeys?: string[];
  resources?: CopyResource[];
}

type PlannedItem = Omit<CopyItem, "allocations" | "requiredAllocationKeys" | "resources" | "departmentId"> & {
  departmentId: string | null;
  allocations: CopyAllocation[];
  resources: CopyResource[];
};

interface PlanInput {
  items: CopyItem[];
  sourceItemId: string;
  targetParentId: string | null;
  appendSortOrder: number;
  sourcePhases: NamedCopyChoice[];
  sourceResourceTypes: NamedCopyChoice[];
  targetPhases: NamedCopyChoice[];
  targetResourceTypes: NamedCopyChoice[];
  phaseChoices: CopyChoices;
  resourceChoices: CopyChoices;
  sourceDepartments?: NamedCopyChoice[];
  targetDepartments?: NamedCopyChoice[];
  /** D-208: every target department name, retired included; defaults to `targetDepartments`. */
  targetDepartmentNames?: string[];
  departmentChoices?: CopyChoices;
}

const noun = (count: number, singular: string) => `${count} ${singular}${count === 1 ? "" : "s"}`;

export function planCopy(input: PlanInput) {
  const result = { errors: [] as TransferIssue[], warnings: [] as TransferIssue[], truncatedIssueCount: 0 };
  const issue = transferIssueCollector(result);
  const root = input.items.find(item => item.id === input.sourceItemId);
  if (root?.lifecycleState !== "ACTIVE") issue("E_COPY_SOURCE", "/source", "Choose an active item to copy.");
  if (root?.nodeType === "WORK_PACKAGE" && input.targetParentId === null) {
    issue("E_COPY_PARENT", "/targetParentId", "Choose a target group for the work package.");
  }
  if (input.appendSortOrder > 2_147_483_647) issue("E_COPY_ORDER", "/targetParentId", "There is no room to append another item. Choose a different group.");

  const children = groupBy(input.items, item => item.parentId);
  const queue = root ? [root] : [];
  const active: CopyItem[] = [];
  for (const item of queue) {
    if (item.lifecycleState === "RETIRED") continue;
    active.push(item);
    if (active.length > PROJECT_TRANSFER_LIMITS.maxScopeItems) {
      issue("E13", "/source", "This subtree exceeds the copy size limit.");
      break;
    }
    for (const child of children.get(item.id) ?? []) queue.push(child);
  }
  const phaseIds = new Set(active.flatMap(item => [
    ...(item.allocations ?? []).map(row => row.phaseId),
    ...(item.resources ?? []).flatMap(row => row.phaseId === null ? [] : [row.phaseId]),
  ]));
  const resourceTypeIds = new Set(active.flatMap(item => (item.resources ?? []).map(row => row.resourceTypeId)));
  const phaseMappings = planVocabularyMappings(input.sourcePhases.filter(row => phaseIds.has(row.id)), input.targetPhases, input.phaseChoices);
  const resourceMappings = planVocabularyMappings(input.sourceResourceTypes.filter(row => resourceTypeIds.has(row.id)), input.targetResourceTypes, input.resourceChoices);
  const departmentIds = new Set(active.flatMap(item => item.nodeType === "WORK_PACKAGE" && item.departmentId ? [item.departmentId] : []));
  const departmentChoices = input.departmentChoices ?? {};
  const departmentMappings = planVocabularyMappings((input.sourceDepartments ?? []).filter(row => departmentIds.has(row.id)), input.targetDepartments ?? [], departmentChoices)
    .map(addUnmatchedDepartment(input.targetDepartmentNames ?? (input.targetDepartments ?? []).map(row => row.name)));
  const departmentMap = new Map(departmentMappings.map(mapping => [mapping.source.id, mapping]));
  const phaseMap = new Map(phaseMappings.map(mapping => [mapping.source.id, mapping]));
  const resourceMap = new Map(resourceMappings.map(mapping => [mapping.source.id, mapping]));
  if (Object.keys(input.phaseChoices).some(id => !phaseMap.has(id)) || Object.keys(input.resourceChoices).some(id => !resourceMap.has(id))
    || Object.keys(departmentChoices).some(id => !departmentMap.has(id))) {
    issue("E_COPY_MAPPING", "/mappings", "Choose mappings for phases, resource types and departments used by the copied items.");
  }
  const unresolved = phaseMap.size !== phaseIds.size || resourceMap.size !== resourceTypeIds.size || departmentMap.size !== departmentIds.size
    || [...phaseMappings, ...resourceMappings, ...departmentMappings].some(mapping => mapping.outcome === "ambiguous" || mapping.outcome === "unmatched" || mapping.outcome === "invalid");
  let droppedAllocations = 0;
  let droppedHours = decimal("0");
  let affectedEstimates = 0;
  let incompleteEstimates = 0;
  let droppedByPhase = 0;
  let droppedByType = 0;
  let droppedDepartments = 0;

  const items: PlannedItem[] = active.map(item => {
    const allocations = new Map<string, CopyAllocation>();
    let lostAllocation = false;
    let lostRequiredHours = false;
    for (const row of item.allocations ?? []) {
      const mapping = phaseMap.get(row.phaseId);
      if (mapping?.outcome === "dropped") {
        droppedAllocations++;
        lostAllocation = true;
        const hours = decimal(row.resolvedHours);
        droppedHours = droppedHours.plus(hours);
        if (!hours.isZero() && item.requiredAllocationKeys?.includes(row.allocationTargetKey)) lostRequiredHours = true;
      }
      if (!mapping || !("targetId" in mapping)) continue;
      const key = JSON.stringify([row.allocationTargetKey, mapping.targetId]);
      const existing = allocations.get(key);
      allocations.set(key, existing ? {
        ...existing, basisValue: fixedDecimal(decimal(existing.basisValue).plus(row.basisValue), 6),
        resolvedHours: fixedDecimal(decimal(existing.resolvedHours).plus(row.resolvedHours), 6),
      } : { ...row, phaseId: mapping.targetId });
    }
    if (lostAllocation) affectedEstimates++;
    if (lostRequiredHours) incompleteEstimates++;

    const resources: CopyResource[] = [];
    const assignments = new Set<string>();
    for (const row of item.resources ?? []) {
      const type = resourceMap.get(row.resourceTypeId);
      const phase = row.phaseId === null ? null : phaseMap.get(row.phaseId);
      if (type?.outcome === "dropped") droppedByType++;
      else if (phase?.outcome === "dropped") droppedByPhase++;
      if (!type || !("targetId" in type) || (phase !== null && (!phase || !("targetId" in phase)))) continue;
      const phaseId = phase === null ? null : phase.targetId;
      const key = JSON.stringify([type.targetId, phaseId]);
      if (assignments.has(key)) issue("E_COPY_RESOURCE_COLLISION", "/mappings", `“${item.title}” would have duplicate resource assignments. Choose different phase or resource type mappings.`, item.id);
      assignments.add(key);
      resources.push({ ...row, phaseId, resourceTypeId: type.targetId });
    }

    const department = item.nodeType === "WORK_PACKAGE" && item.departmentId ? departmentMap.get(item.departmentId) : undefined;
    if (department?.outcome === "dropped") droppedDepartments++;
    const departmentId = department && "targetId" in department ? department.targetId : null;
    const newDepartmentSourceId = department?.outcome === "added" ? department.source.id : undefined;
    return { id: item.id, revisionId: item.revisionId, nodeType: item.nodeType, lifecycleState: item.lifecycleState, title: item.title, departmentId,
      ...(newDepartmentSourceId ? { newDepartmentSourceId } : {}),
      parentId: item.id === input.sourceItemId ? input.targetParentId : item.parentId,
      sortOrder: item.id === input.sourceItemId ? input.appendSortOrder : item.sortOrder,
      allocations: [...allocations.values()], resources };
  });

  if (phaseMappings.some(row => row.outcome === "dropped")) {
    issue("W_COPY_PHASES", "/mappings/phases",
      `Dropping phases removes ${noun(droppedAllocations, "allocation row")} (${droppedHours.toFixed()} h) from ${noun(affectedEstimates, "estimate")} and ${noun(droppedByPhase, "resource assignment")}.`);
  }
  if (incompleteEstimates) issue("W_COPY_BASELINE", "/mappings/phases", `${noun(incompleteEstimates, "copied estimate")} ${incompleteEstimates === 1 ? "needs its" : "need their"} required allocation hours restored before the next baseline.`);
  if (resourceMappings.some(row => row.outcome === "dropped")) {
    issue("W_COPY_RESOURCE_TYPES", "/mappings/resourceTypes", `Dropping resource types removes ${noun(droppedByType, "resource assignment")}.`);
  }
  if (departmentMappings.some(row => row.outcome === "dropped")) {
    issue("W_COPY_DEPARTMENTS", "/mappings/departments", `Dropping departments leaves ${noun(droppedDepartments, "work package")} without a Department/Expertise. Choose one when you next edit them.`);
  }
  return { ...result, items, phaseMappings, resourceMappings, departmentMappings, unresolved };
}
