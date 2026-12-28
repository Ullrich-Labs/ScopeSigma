import { ApplicationError } from "@/application/errors";
import {
  PROJECT_TRANSFER_FORMAT, PROJECT_TRANSFER_VERSION, projectTransferDocumentSchema,
  type ProjectTransferDocument, type TransferEstimate, type TransferGroup, type TransferPhase, type TransferScopeItem,
} from "@/contracts/project-transfer";
import type { HierarchySnapshotItem } from "@/application/hierarchy-queries";

export class ProjectExportError extends ApplicationError {
  constructor(item: string, field: string, reason: string) {
    super({ code: "PROJECT_EXPORT_INVALID", httpStatus: 422,
      message: `Cannot export ${item}: ${field}: ${reason}`, details: { item, field } });
  }
}

export interface ProjectExportSnapshot {
  project: { code: string; name: string; changeSequence: number };
  scope: HierarchySnapshotItem[];
  phases: Array<{
    phaseId: string; parentPhaseId: string | null; sortOrder: number; name: string;
    phaseCode: string | null; externalSource: string | null; externalId: string | null;
    startDate: string | null; finishDate: string | null; workingDurationMinutes: string | null;
    calendarName: string | null; notes: string | null;
    endsWithMilestone: boolean; milestoneLabel: string | null;
  }>;
  resourceTypes: Array<{ id: string; key: string; name: string; lifecycleState?: string }>;
  /** D-208: current names in list order; a work package exports its entry's name as `discipline`. */
  departments?: Array<{ id: string; name: string; lifecycleState?: string }>;
  tags: Array<{ id: string; category: string; name: string; lifecycleState?: string }>;
  dimensions: Array<{ id: string; key: string; name: string; isMultiValue: boolean }>;
  dimensionValues: Array<{ id: string; dimensionId: string; key: string; label: string; lifecycleState?: string }>;
  resources: Array<{ scopeItemRevisionId: string; resourceTypeId: string; phaseId: string | null; assignmentUnits: string | null }>;
  estimates: Array<{
    id: string; scopeItemId: string; model: string; calculatorVersion: string; inputs: Record<string, unknown>;
    expectedEffortHours: string | null; contingencyHours: string; commercialBufferHours: string | null; quotedEffortHours: string | null;
  }>;
  allocations: Array<{ estimateRevisionId: string; phaseId: string; resolvedHours: string }>;
}
export interface ProjectExportMetadata { exportedAt: string; applicationRevision?: string }

const present = (value: unknown) => value !== undefined && value !== null && value !== "";
const ref = (prefix: "p" | "s", id: string) => `${prefix}-${id.toLowerCase()}`;
const compare = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;

/** Exact string arithmetic: never round a stored decimal through a JS number. */
export function canonicalExportDecimal(value: string | null, item: string, field: string): string {
  if (value === null || !/^\d+(?:\.\d+)?$/.test(value)) throw new ProjectExportError(item, field, "Expected a non-negative stored decimal.");
  const [integer, fractional = ""] = value.split(".");
  const fraction = fractional.replace(/0+$/, "");
  return integer!.replace(/^0+(?=\d)/, "") + (fraction ? `.${fraction}` : "");
}

export function exportResourcePercent(value: string, item: string): string {
  const decimal = canonicalExportDecimal(value, item, "resources.percent");
  const [integer, fractional = ""] = decimal.split(".");
  const percent = canonicalExportDecimal(`${integer}${fractional.padEnd(2, "0").slice(0, 2)}${fractional.length > 2 ? `.${fractional.slice(2)}` : ""}`, item, "resources.percent");
  if (!/^(?!0+(?:\.0+)?$)\d{1,7}(?:\.\d{1,2})?$/.test(percent)) {
    throw new ProjectExportError(item, "resources.percent", "FTE × 100 must be positive and representable with at most two decimal places and seven integer digits.");
  }
  return percent;
}

const serviceInputKeys = ["baseHours", "complexity", "experienced", "fteCount", "machineTimeNeeded", "commercialMode", "commercialBufferRate"];
const adminDurationInputKeys = ["hoursPerWeek", "durationWorkingDays", "fteCount", "shareRatio", "commercialMode", "commercialBufferRate"];

/** Field-by-field projection preserves v1 precision and v2's stored inputs alike. */
function estimateInputs(model: string, input: Record<string, unknown>, item: string): Record<string, unknown> {
  const keys = model === "direct_hours"
    ? ["directEffortHours", "commercialMode", "commercialBufferRate", "sourceKind", "sourceFormula"]
    : model === "legacy_psp"
      ? ["workPackageType", "sizeOrDirectHours", "novelty", "integration", "safety", "reusePercent", "overheadHours", "documentationHours", "officeTestingHours", "machineTestingHours", "riskLikelihood", "riskImpact", "commercialMode", "commercialBufferRate", "selectedEffortOverride"]
      : model === "pert" ? ["confidenceLevel", "lines"]
        : model === "service" ? serviceInputKeys
          : model === "admin_duration" ? adminDurationInputKeys : null;
  if (model.startsWith("configured_")) throw new ProjectExportError(item, "estimate.model", "Configured calculators are not supported by project transfer yet. Use a whole-installation backup to preserve their exact definitions and histories.");
  if (!keys) throw new ProjectExportError(item, "estimate.model", `Unsupported stored model ${model}.`);
  const result: Record<string, unknown> = {};
  for (const key of keys) {
    // These two legacy inputs are required even when the stored value is blank.
    if (!present(input[key]) && key !== "workPackageType" && key !== "sizeOrDirectHours") continue;
    if (key === "selectedEffortOverride" && typeof input[key] === "object" && input[key] !== null) {
      const override = input[key] as Record<string, unknown>;
      result[key] = { hours: override.hours, reason: override.reason, sourceFormula: override.sourceFormula ?? null };
    } else result[key] = input[key];
  }
  return result;
}

const MAX_EXPORT_NESTING_DEPTH = 256;

function groupBy<T>(rows: readonly T[], key: (row: T) => string | null): Map<string | null, T[]> {
  const groups = new Map<string | null, T[]>();
  for (const row of rows) {
    const id = key(row), group = groups.get(id) ?? [];
    group.push(row); groups.set(id, group);
  }
  return groups;
}

/** Guard recursion before constructing, validating or serializing either tree. */
function assertSafeDepth<T>(roots: T[], children: Map<string | null, T[]>, id: (row: T) => string, label: (row: T) => string) {
  const pending = roots.map(row => ({ row, depth: 1 })), seen = new Set<string>();
  while (pending.length) {
    const { row, depth } = pending.pop()!;
    if (depth > MAX_EXPORT_NESTING_DEPTH) throw new ProjectExportError(label(row), "children",
      `Nesting depth exceeds what the transfer format can carry (maximum ${MAX_EXPORT_NESTING_DEPTH} levels).`);
    const key = id(row);
    if (seen.has(key)) throw new ProjectExportError(label(row), "children", "The tree contains a cycle or repeated identity.");
    seen.add(key);
    for (const child of children.get(key) ?? []) pending.push({ row: child, depth: depth + 1 });
  }
}

/** Pure projection. No database, calculator, environment or clock is consulted. */
export function mapProjectExport(snapshot: ProjectExportSnapshot, metadata: ProjectExportMetadata): ProjectTransferDocument {
  const phaseOrder = new Map<string, number>();
  const phaseIds = new Set(snapshot.phases.map(row => row.phaseId));
  const phaseChildren = groupBy(snapshot.phases, row => row.parentPhaseId);
  for (const phase of snapshot.phases) {
    if (phase.parentPhaseId !== null && !phaseIds.has(phase.parentPhaseId)) throw new ProjectExportError(phase.name, "parentPhaseId", "Missing parent phase.");
  }
  const active = snapshot.scope.filter(row => row.lifecycleState === "ACTIVE");
  const scopeIds = new Set(active.map(row => row.scopeItemId));
  const childrenByParent = groupBy(active, row => row.parentScopeItemId);
  for (const item of active) {
    if (item.parentScopeItemId !== null && !scopeIds.has(item.parentScopeItemId)) throw new ProjectExportError(item.title, "parentScopeItemId", "Missing active parent.");
  }
  const roots = childrenByParent.get(null) ?? [];
  if (active.length && (roots.length !== 1 || roots[0]!.nodeType !== "GROUP")) throw new ProjectExportError("scope", "root", "Expected a single active root GROUP.");
  assertSafeDepth(phaseChildren.get(null) ?? [], phaseChildren, row => row.phaseId, row => row.name);
  assertSafeDepth(roots, childrenByParent, row => row.scopeItemId, row => row.title);

  // Build associations once. Grouping keeps snapshot order; selected vocabulary is
  // sorted by its original rank instead of scanning every definition for every item.
  const resourcesByRevision = groupBy(snapshot.resources, row => row.scopeItemRevisionId);
  const allocationsByRevision = groupBy(snapshot.allocations, row => row.estimateRevisionId);
  const resourceTypesById = new Map(snapshot.resourceTypes.map(row => [row.id, row]));
  const departmentsById = new Map((snapshot.departments ?? []).map(row => [row.id, row]));
  const tagsById = new Map(snapshot.tags.map((row, order) => [row.id, { order, value: { category: row.category, name: row.name } }]));
  const valuesByDimension = groupBy(snapshot.dimensionValues, row => row.dimensionId);
  const dimensionValuesById = new Map<string, { order: number; dimensionId: string; value: { dimension: string; value: string } }>();
  const dimensions = snapshot.dimensions.map(dimension => ({ key: dimension.key, name: dimension.name, isMultiValue: dimension.isMultiValue,
    values: (valuesByDimension.get(dimension.id) ?? []).map(value => {
      dimensionValuesById.set(value.id, { order: dimensionValuesById.size, dimensionId: dimension.id, value: { dimension: dimension.key, value: value.key } });
      return { key: value.key, label: value.label, ...(value.lifecycleState === "RETIRED" ? { retired: true as const } : {}) };
    }) }));
  const mapPhases = (parent: string | null): TransferPhase[] => (phaseChildren.get(parent) ?? [])
    .sort((a, b) => a.sortOrder - b.sortOrder || compare(a.phaseId, b.phaseId)).map(phase => {
      phaseOrder.set(phase.phaseId, phaseOrder.size);
      const children = mapPhases(phase.phaseId);
      return { ref: ref("p", phase.phaseId), name: phase.name,
        ...(present(phase.phaseCode) ? { phaseCode: phase.phaseCode } : {}),
        ...(present(phase.externalSource) ? { externalSource: phase.externalSource } : {}),
        ...(present(phase.externalId) ? { externalId: phase.externalId } : {}),
        ...(present(phase.startDate) ? { startDate: phase.startDate } : {}),
        ...(present(phase.finishDate) ? { finishDate: phase.finishDate } : {}),
        ...(present(phase.workingDurationMinutes) ? { workingDurationMinutes: canonicalExportDecimal(phase.workingDurationMinutes, phase.name, "workingDurationMinutes") } : {}),
        ...(present(phase.calendarName) ? { calendarName: phase.calendarName } : {}),
        ...(present(phase.notes) ? { notes: phase.notes } : {}),
        ...(phase.endsWithMilestone ? { endsWithMilestone: true } : {}),
        ...(phase.milestoneLabel ? { milestoneLabel: phase.milestoneLabel } : {}),
        ...(children.length ? { children } : {}) };
    });
  const phases = mapPhases(null);
  if (phaseOrder.size !== snapshot.phases.length) throw new ProjectExportError("phase tree", "children", "Not all current phases are reachable from a root.");
  const phaseRef = (id: string, item: string) => {
    if (!phaseOrder.has(id)) throw new ProjectExportError(item, "phase", `Missing current phase ${id}.`);
    return ref("p", id);
  };
  const estimates = new Map(snapshot.estimates.map(row => [row.scopeItemId, row]));
  let visited = 0;
  const mapScope = (row: typeof active[number]): TransferScopeItem => {
    visited++;
    const item = `${row.title} (${ref("s", row.scopeItemId)})`;
    const tags = row.tagIds.map(id => {
      const tag = tagsById.get(id);
      if (!tag) throw new ProjectExportError(item, "tags", "Missing vocabulary entry.");
      return tag;
    }).sort((a, b) => a.order - b.order).map(tag => tag.value);
    if (new Set(row.tagIds).size !== tags.length) throw new ProjectExportError(item, "tags", "Repeated vocabulary entry.");
    const values = row.dimensionValues.map(selected => {
      const value = dimensionValuesById.get(selected.valueId);
      if (!value || value.dimensionId !== selected.dimensionId) throw new ProjectExportError(item, "dimensionValues", "Missing vocabulary entry.");
      return value;
    }).sort((a, b) => a.order - b.order).map(value => value.value);
    if (new Set(row.dimensionValues.map(value => value.valueId)).size !== values.length) throw new ProjectExportError(item, "dimensionValues", "Repeated vocabulary entry.");
    const departmentName = (id: string, owner: string) => {
      const department = departmentsById.get(id);
      if (!department) throw new ProjectExportError(owner, "discipline", "Missing Department/Expertise entry.");
      return department.name;
    };
    const base = { ref: ref("s", row.scopeItemId), title: row.title,
      ...(present(row.outlineCode) ? { outlineCode: row.outlineCode } : {}),
      ...(present(row.description) ? { description: row.description } : {}),
      ...(row.departmentId ? { discipline: departmentName(row.departmentId, item) } : {}),
      ...(row.nodeType === "WORK_PACKAGE" ? { actualEffortHours: row.actualEffortHours === null ? null : canonicalExportDecimal(row.actualEffortHours, item, "actualEffortHours") } : {}),
      ...(row.nodeType === "WORK_PACKAGE" ? { contractType: row.contractType, completionPercent: row.completionPercent === null ? null : canonicalExportDecimal(row.completionPercent, item, "completionPercent") } : {}),
      ...(present(row.statusCode) ? { statusCode: row.statusCode } : {}),
      ...(tags.length ? { tags } : {}), ...(values.length ? { dimensionValues: values } : {}) };
    const children = (childrenByParent.get(row.scopeItemId) ?? []).sort((a, b) => a.sortOrder - b.sortOrder || compare(a.scopeItemId, b.scopeItemId));
    const assignments = resourcesByRevision.get(row.revisionId) ?? [];
    const stored = estimates.get(row.scopeItemId);
    if (row.nodeType === "GROUP") {
      if (stored || assignments.length) throw new ProjectExportError(item, "type", "A group cannot own an active estimate or resources.");
      return { ...base, type: "GROUP", ...(children.length ? { children: children.map(mapScope) } : {}) };
    }
    if (children.length) throw new ProjectExportError(item, "children", "A work package must be a leaf.");
    const resources = assignments.map(assignment => {
      const type = resourceTypesById.get(assignment.resourceTypeId);
      if (!type) throw new ProjectExportError(item, "resources.resourceType", "Missing vocabulary entry.");
      return { resourceType: type.key,
        ...(assignment.phaseId !== null ? { phase: phaseRef(assignment.phaseId, item) } : {}),
        ...(assignment.assignmentUnits !== null ? { percent: exportResourcePercent(assignment.assignmentUnits, item) } : {}) };
    });
    const estimate = stored ? {
      model: stored.model, inputs: estimateInputs(stored.model, stored.inputs, item), calculatorVersion: stored.calculatorVersion,
      phaseAllocation: { mode: "HOURS", rows: (allocationsByRevision.get(stored.id) ?? [])
        // Snapshot rows arrive in stored sort order; import rebuilds sort order from file order.
        .map(allocation => ({ phase: phaseRef(allocation.phaseId, item), value: canonicalExportDecimal(allocation.resolvedHours, item, "estimate.phaseAllocation.rows.value") })) },
      calculated: {
        expectedEffortHours: canonicalExportDecimal(stored.expectedEffortHours, item, "estimate.calculated.expectedEffortHours"),
        contingencyHours: canonicalExportDecimal(stored.contingencyHours, item, "estimate.calculated.contingencyHours"),
        commercialBufferHours: canonicalExportDecimal(stored.commercialBufferHours, item, "estimate.calculated.commercialBufferHours"),
        quotedEffortHours: canonicalExportDecimal(stored.quotedEffortHours, item, "estimate.calculated.quotedEffortHours"),
      },
    } as TransferEstimate : undefined;
    return { ...base, type: "WORK_PACKAGE", ...(resources.length ? { resources } : {}), ...(estimate ? { estimate } : {}) };
  };
  const scope = roots[0] ? mapScope(roots[0]) as TransferGroup : undefined;
  if (visited !== active.length) throw new ProjectExportError("scope tree", "children", "Not all active items are reachable from the root.");
  const document: ProjectTransferDocument = {
    format: PROJECT_TRANSFER_FORMAT, formatVersion: PROJECT_TRANSFER_VERSION,
    // Frozen export format value, not the product name (#70); renaming needs a both-values migration.
    source: { kind: "EXPORT", application: "ScopeSigma", ...(metadata.applicationRevision ? { applicationRevision: metadata.applicationRevision } : {}),
      exportedAt: metadata.exportedAt, projectCode: snapshot.project.code, changeSequence: snapshot.project.changeSequence },
    project: { code: snapshot.project.code, name: snapshot.project.name },
    ...(snapshot.departments?.length ? { departments: snapshot.departments.map(({ name, lifecycleState }) => ({ name, ...(lifecycleState === "RETIRED" ? { retired: true as const } : {}) })) } : {}),
    ...(snapshot.resourceTypes.length ? { resourceTypes: snapshot.resourceTypes.map(({ key, name, lifecycleState }) => ({ key, name, ...(lifecycleState === "RETIRED" ? { retired: true as const } : {}) })) } : {}),
    ...(snapshot.tags.length ? { tags: snapshot.tags.map(({ category, name, lifecycleState }) => ({ category, name, ...(lifecycleState === "RETIRED" ? { retired: true as const } : {}) })) } : {}),
    ...(dimensions.length ? { dimensions } : {}),
    ...(phases.length ? { phases } : {}), ...(scope ? { scope } : {}),
  };
  const parsed = projectTransferDocumentSchema.safeParse(document);
  if (!parsed.success) {
    const issue = parsed.error.issues[0]!;
    let owner = "project", current: unknown = document;
    // Inspect the final object too: a refinement can fail on a phase/resource itself.
    for (let index = 0; index <= issue.path.length; index++) {
      if (current && typeof current === "object") {
        const object = current as Record<string, unknown>;
        if (typeof object.ref === "string") owner = `${object.title ?? object.name ?? "item"} (${object.ref})`;
        else if (typeof object.key === "string") owner = object.key;
        current = object[String(issue.path[index])];
      }
    }
    throw new ProjectExportError(owner, issue.path.join("."), issue.message);
  }
  return parsed.data;
}
