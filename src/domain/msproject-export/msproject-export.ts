/**
 * MS Project export (D-215 / ADR-113, #937). Pure mapping of one project's scope tree to the rows of the MS Project
 * workbook: one row per group (summary task) and work package (task) in tree order, with the stable scope-item id as
 * the merge key. Retired items keep their row with the caller's "removed" status words, so a merge in MS Project never
 * loses a task. No React, database, clock, network or filesystem.
 */
import { decimal } from "@/domain/decimal";
import type { ContractType, LifecycleState, MetricCategory, ScopeNodeType } from "@/shared/enumerations";

export interface MsProjectScopeItem {
  id: string;
  parentId: string | null;
  sortOrder: number;
  nodeType: ScopeNodeType;
  lifecycleState: LifecycleState;
  title: string;
  /** Display code of the item (outline code); null when unset. */
  code: string | null;
  /** Department/Expertise label (work packages only). */
  department: string | null;
  contractType: ContractType | null;
  /** Expected effort of the work package's current estimate (for retired items its last estimate); null without one. */
  expectedEffortHours: string | null;
  actualEffortHours: string | null;
  completionPercent: string | null;
  /** Phase allocations of that estimate; only EXPECTED allocations with hours define the phase text and dates. */
  allocations: Array<{ phaseId: string; hours: string; metric: MetricCategory | null }>;
}

/** Phases in plan display order. Dates are ISO calendar dates; a phase counts for dates only with both dates set. */
export interface MsProjectPhase { id: string; name: string; startDate: string | null; finishDate: string | null }

export interface MsProjectExportInput {
  items: MsProjectScopeItem[];
  phases: MsProjectPhase[];
  /** Ticked groups; empty exports the whole project. */
  selectedGroupIds: string[];
  /** Status words of retired items, e.g. "Removed in ScopeSigma". */
  removedStatus: string;
}

export const MS_PROJECT_ACTIVE_STATUS = "Active";

export interface MsProjectRow {
  id: string;
  kind: ScopeNodeType;
  /** 1 for the top level of the project (the children of the project root). */
  outlineLevel: number;
  name: string;
  code: string | null;
  department: string | null;
  contractType: ContractType | null;
  /** Phase names of the work package's expected effort in plan order, joined with ", "; null for groups and without phases. */
  phase: string | null;
  /** Expected hours (MS Project Work); null for groups (MS Project rolls them up) and without an estimate. */
  workHours: string | null;
  /** Earliest start / latest finish of the dated phases of the expected effort; null for groups and without dates. */
  start: string | null;
  finish: string | null;
  actualWorkHours: string | null;
  percentComplete: string | null;
  status: string;
}

export interface MsProjectGroupEntry { id: string; parentId: string | null; title: string; depth: number; workPackages: number }

/** The latest revision of one estimate of a work package. */
export interface MsProjectEstimateCandidate { projectSequence: number; lifecycleState: LifecycleState }

/**
 * The one rule for the estimate a work package exports (ADR-113 decision 5). An active work package exports its active
 * estimate. A retired work package exports only the estimate retired in the same retirement (same project sequence, as
 * subtree retirement writes it): an estimate retired earlier, while the package was still active, stays retired.
 */
export function msProjectEstimateFor<T extends MsProjectEstimateCandidate>(
  item: { lifecycleState: LifecycleState; projectSequence: number }, candidates: readonly T[],
): T | null {
  const matching = item.lifecycleState === "ACTIVE"
    ? candidates.filter(candidate => candidate.lifecycleState === "ACTIVE")
    : candidates.filter(candidate => candidate.lifecycleState !== "ACTIVE" && candidate.projectSequence === item.projectSequence);
  return matching.reduce<T | null>((latest, candidate) => !latest || candidate.projectSequence > latest.projectSequence ? candidate : latest, null);
}

export interface MsProjectExportResult {
  rows: MsProjectRow[];
  /** Rows by kind, retired rows, and the expected hours of the active work packages. */
  totals: { groups: number; workPackages: number; removed: number; workHours: string };
}

interface Node { item: MsProjectScopeItem; children: Node[] }

function forest(items: MsProjectScopeItem[]): Node[] {
  const nodes = new Map(items.map(item => [item.id, { item, children: [] as Node[] }]));
  const roots: Node[] = [];
  for (const node of nodes.values()) {
    const parent = node.item.parentId === null ? undefined : nodes.get(node.item.parentId);
    if (parent && parent !== node) parent.children.push(node); else roots.push(node);
  }
  const order = (list: Node[]) => { list.sort((a, b) => a.item.sortOrder - b.item.sortOrder || a.item.id.localeCompare(b.item.id)); list.forEach(node => order(node.children)); };
  order(roots);
  // The parentless group is the project root, not a task: its children are the top level (outline level 1).
  return roots.flatMap(root => root.item.nodeType === "GROUP" && root.item.parentId === null ? root.children : [root]);
}

const active = (item: MsProjectScopeItem) => item.lifecycleState === "ACTIVE";
/** Database decimals carry their column scale ("24.000000"); the file carries the exact value without trailing zeros. */
const exact = (value: string | null) => value === null ? null : decimal(value).toFixed();

/** Active groups in tree order for the selection dialog, with their active work package counts. */
export function msProjectGroupTree(items: MsProjectScopeItem[]): { groups: MsProjectGroupEntry[]; ungroupedWorkPackages: number } {
  const top = forest(items.filter(active));
  const groups: MsProjectGroupEntry[] = [];
  const count = (node: Node): number => node.children.reduce((sum, child) => sum + (child.item.nodeType === "WORK_PACKAGE" ? 1 : count(child)), 0);
  const visit = (node: Node, depth: number) => {
    if (node.item.nodeType !== "GROUP") return;
    groups.push({ id: node.item.id, parentId: node.item.parentId, title: node.item.title, depth, workPackages: count(node) });
    node.children.forEach(child => visit(child, depth + 1));
  };
  top.forEach(node => visit(node, 0));
  return { groups, ungroupedWorkPackages: top.filter(node => node.item.nodeType === "WORK_PACKAGE").length };
}

function phaseFacts(item: MsProjectScopeItem, phases: MsProjectPhase[]) {
  const used = new Set(item.allocations.filter(allocation => allocation.metric === "EXPECTED" && !decimal(allocation.hours).isZero()).map(allocation => allocation.phaseId));
  const ordered = phases.filter(phase => used.has(phase.id));
  const dated = ordered.filter(phase => phase.startDate && phase.finishDate);
  return {
    phase: ordered.length ? ordered.map(phase => phase.name).join(", ") : null,
    start: dated.length ? dated.map(phase => phase.startDate!).sort()[0]! : null,
    finish: dated.length ? dated.map(phase => phase.finishDate!).sort().at(-1)! : null,
  };
}

export function buildMsProjectExport(input: MsProjectExportInput): MsProjectExportResult {
  const top = forest(input.items);
  const selected = new Set(input.selectedGroupIds);
  const whole = selected.size === 0;
  const hasSelectedBelow = new Map<string, boolean>();
  const below = (node: Node): boolean => {
    const known = hasSelectedBelow.get(node.item.id);
    if (known !== undefined) return known;
    const result = node.children.some(child => selected.has(child.item.id) || below(child));
    hasSelectedBelow.set(node.item.id, result);
    return result;
  };
  const rows: MsProjectRow[] = [];
  let workHours = decimal("0");
  const emit = (node: Node, level: number, included: boolean) => {
    const { item } = node;
    const group = item.nodeType === "GROUP";
    const facts = group ? { phase: null, start: null, finish: null } : phaseFacts(item, input.phases);
    if (!group && active(item) && item.expectedEffortHours !== null) workHours = workHours.plus(item.expectedEffortHours);
    rows.push({
      id: item.id, kind: item.nodeType, outlineLevel: level, name: item.title, code: item.code,
      department: group ? null : item.department, contractType: group ? null : item.contractType, ...facts,
      workHours: group ? null : exact(item.expectedEffortHours),
      actualWorkHours: group ? null : exact(item.actualEffortHours),
      percentComplete: group ? null : exact(item.completionPercent),
      status: active(item) ? MS_PROJECT_ACTIVE_STATUS : input.removedStatus,
    });
    for (const child of node.children) visit(child, level + 1, included);
  };
  const visit = (node: Node, level: number, parentIncluded: boolean) => {
    const included = parentIncluded || selected.has(node.item.id);
    // A work package is exported only inside an included group (or with the whole project).
    if (included) emit(node, level, true);
    else if (node.item.nodeType === "GROUP" && below(node)) emit(node, level, false);
  };
  top.forEach(node => visit(node, 1, whole));
  return {
    rows,
    totals: {
      groups: rows.filter(row => row.kind === "GROUP").length,
      workPackages: rows.filter(row => row.kind === "WORK_PACKAGE").length,
      removed: rows.filter(row => row.status !== MS_PROJECT_ACTIVE_STATUS).length,
      workHours: workHours.toFixed(),
    },
  };
}
