import type { BaselineSummary, ComparisonMetric } from "@/contracts/baseline-delta";
import type { EffortTotals } from "@/contracts/scope-workspace";
import { decimal, fixedDecimal } from "@/domain/decimal";
import type { ScopeNodeType } from "@/shared/enumerations";
import { customerMetrics } from "@/shared/plain-language";
import { storedMetric } from "./compare-baselines";
import { formatReportUtc } from "./customer-report";
import { reportChartText, type TrendSelection } from "./report-charts";

/**
 * Group trend across saved baselines (#493). Pure: membership is resolved in each baseline's own hierarchy from its
 * stored revisions, groups are identified by stable scope-item id only, and sums use exact decimals.
 */
export const maxTrendGroups = 5;

/** One sealed scope membership of one baseline, with the stored totals of its estimate (work packages only). */
export interface GroupHistoryItem {
  baselineId: string;
  scopeItemId: string;
  nodeType: ScopeNodeType;
  parentId: string | null;
  sortOrder: number;
  code: string | null;
  title: string;
  totals: EffortTotals | null;
}

export interface GroupHistory {
  baselines: readonly BaselineSummary[];
  items: readonly GroupHistoryItem[];
}

export interface GroupOption { id: string; level: 1 | 2; path: string }
export type GroupGap = "MISSING" | "WORK_PACKAGE";
export type GroupCell = { value: string } | { gap: GroupGap };

export interface GroupTrendBaseline {
  name: string;
  versionLabel: string | null;
  date: string;
  savedAt: string;
  selection: TrendSelection;
}

export interface GroupTrendSeries { id: string; label: string; cells: GroupCell[] }

export interface GroupTrend {
  kind: "trend";
  metric: string;
  baselines: GroupTrendBaseline[];
  series: GroupTrendSeries[];
  options: GroupOption[];
  /** Selected ids in display order; equal to series ids. */
  selected: string[];
  explicit: boolean;
  reversed: boolean;
}

export type GroupTrendResult =
  | GroupTrend
  | { kind: "mismatch"; options: GroupOption[]; selected: string[]; explicit: boolean }
  | { kind: "none" }
  | { kind: "invalid" };

export const groupTrendText = {
  heading: "Group values at saved baselines",
  note: (metric: string) => `${metric} per group, in hours. Each group includes the work packages inside it in that baseline. Dates are UTC. Shows one point per saved baseline, oldest first. A gap means the group had no value in that baseline.`,
  title: (metric: string) => `Group values at saved baselines: ${metric}`,
  description: (groups: number, baselines: number, gaps: number) =>
    `${groups} ${groups === 1 ? "group" : "groups"} across ${baselines} saved ${baselines === 1 ? "baseline" : "baselines"}` +
    `${gaps ? `, with ${gaps} ${gaps === 1 ? "gap" : "gaps"}` : ""}. Values and gap reasons are in the table below.`,
  gaps: { MISSING: "Not in this baseline", WORK_PACKAGE: "Work package in this baseline" } satisfies Record<GroupGap, string>,
  pointTitle: (label: string, baseline: string, value: string) => `${label} · ${baseline} · ${value} h`,
  noGroups: "Baseline B has no Level 1 or Level 2 groups.",
  mismatch: reportChartText.mismatchSuppressed,
  choose: "Groups shown",
  add: "Add group",
  addButton: "Add",
  remove: (label: string) => `Remove ${label}`,
  removeShort: "Remove",
  limit: `You can show up to ${maxTrendGroups} groups.`,
  levelPrefix: (level: 1 | 2) => `Level ${level}`,
} as const;

interface BaselineTree {
  items: Map<string, GroupHistoryItem>;
  children: Map<string | null, GroupHistoryItem[]>;
  roots: Set<string>;
}

function tree(items: readonly GroupHistoryItem[]): BaselineTree {
  const map = new Map(items.map(item => [item.scopeItemId, item]));
  const children = new Map<string | null, GroupHistoryItem[]>();
  for (const item of items) children.set(item.parentId, [...(children.get(item.parentId) ?? []), item]);
  for (const list of children.values()) list.sort((a, b) => a.sortOrder - b.sortOrder || a.title.localeCompare(b.title) || a.scopeItemId.localeCompare(b.scopeItemId));
  // The project root is the group without a parent, as in the customer report's branch rules.
  const roots = new Set(items.filter(item => item.nodeType === "GROUP" && item.parentId === null).map(item => item.scopeItemId));
  return { items: map, children, roots };
}

const isTopLevel = (t: BaselineTree, item: GroupHistoryItem) => item.parentId === null ? !t.roots.has(item.scopeItemId) : t.roots.has(item.parentId);

/** Exact sum over the work-package descendants of one node in one baseline. */
function descendantSum(t: BaselineTree, id: string, metric: ComparisonMetric, memo: Map<string, ReturnType<typeof decimal>>, seen = new Set<string>()) {
  const cached = memo.get(id);
  if (cached) return cached;
  let total = decimal("0");
  if (!seen.has(id)) {
    seen.add(id);
    for (const child of t.children.get(id) ?? []) {
      total = total.plus(child.nodeType === "WORK_PACKAGE"
        ? child.totals ? storedMetric(child.totals, metric) : "0"
        : descendantSum(t, child.scopeItemId, metric, memo, seen));
    }
  }
  memo.set(id, total);
  return total;
}

function label(t: BaselineTree, item: GroupHistoryItem): string {
  const parts: string[] = [];
  const seen = new Set<string>();
  for (let node: GroupHistoryItem | undefined = item; node && !t.roots.has(node.scopeItemId) && !seen.has(node.scopeItemId); node = node.parentId ? t.items.get(node.parentId) : undefined) {
    seen.add(node.scopeItemId);
    parts.unshift([node.code, node.title].filter(Boolean).join(" "));
  }
  return parts.join(" / ");
}

/** Level 1 and Level 2 groups of one baseline, depth first in outline order. */
export function groupOptions(items: readonly GroupHistoryItem[]): GroupOption[] {
  const t = tree(items);
  const options: GroupOption[] = [];
  const top = items.filter(item => item.nodeType === "GROUP" && isTopLevel(t, item))
    .sort((a, b) => a.sortOrder - b.sortOrder || a.title.localeCompare(b.title) || a.scopeItemId.localeCompare(b.scopeItemId));
  for (const group of top) {
    options.push({ id: group.scopeItemId, level: 1, path: label(t, group) });
    for (const child of t.children.get(group.scopeItemId) ?? []) {
      if (child.nodeType === "GROUP") options.push({ id: child.scopeItemId, level: 2, path: label(t, child) });
    }
  }
  return options;
}

function cellFor(t: BaselineTree, id: string, metric: ComparisonMetric, memo: Map<string, ReturnType<typeof decimal>>): GroupCell {
  const item = t.items.get(id);
  if (!item) return { gap: "MISSING" };
  if (item.nodeType !== "GROUP") return { gap: "WORK_PACKAGE" };
  return { value: fixedDecimal(descendantSum(t, id, metric, memo), 6) };
}

/** Level 1 group totals plus top-level work packages must equal the baseline's saved total. */
function reconciles(t: BaselineTree, baseline: BaselineSummary, metric: ComparisonMetric, memo: Map<string, ReturnType<typeof decimal>>) {
  let total = decimal("0");
  for (const item of t.items.values()) {
    if (!isTopLevel(t, item)) continue;
    total = total.plus(item.nodeType === "WORK_PACKAGE"
      ? item.totals ? storedMetric(item.totals, metric) : "0"
      : descendantSum(t, item.scopeItemId, metric, memo));
  }
  return total.equals(storedMetric(baseline.totals, metric));
}

/**
 * Resolve the requested group ids against Baseline B. With no request, choose the Level 1 group with the largest
 * absolute A→B change, ties in outline order. Unknown, foreign or non-group ids make the whole request invalid.
 */
export function buildGroupTrend(
  history: GroupHistory,
  metric: ComparisonMetric,
  selected: { a: string; b: string },
  requested: readonly string[] | null,
): GroupTrendResult {
  const byBaseline = new Map<string, GroupHistoryItem[]>();
  for (const item of history.items) byBaseline.set(item.baselineId, [...(byBaseline.get(item.baselineId) ?? []), item]);
  const ordered = [...history.baselines].sort((a, b) => a.snapshotSequence - b.snapshotSequence || a.createdAt.localeCompare(b.createdAt));
  const ai = ordered.findIndex(row => row.id === selected.a);
  const bi = ordered.findIndex(row => row.id === selected.b);
  if (ai < 0 || bi < 0) return { kind: "invalid" };
  const trees = ordered.map(baseline => tree(byBaseline.get(baseline.id) ?? []));
  const memos = ordered.map(() => new Map<string, ReturnType<typeof decimal>>());
  const options = groupOptions(byBaseline.get(selected.b) ?? []);
  const known = new Set(options.map(option => option.id));

  if (requested && (requested.length === 0 || requested.length > maxTrendGroups || new Set(requested).size !== requested.length
    || requested.some(id => !known.has(id)))) return { kind: "invalid" };
  // Every baseline must reconcile, whatever is selected and even when B offers no group (AC5).
  const reconciled = ordered.every((baseline, index) => reconciles(trees[index]!, baseline, metric, memos[index]!));
  if (!options.length) return reconciled ? { kind: "none" } : { kind: "mismatch", options, selected: [], explicit: false };

  const value = (index: number, id: string) => {
    const cell = cellFor(trees[index]!, id, metric, memos[index]!);
    return "value" in cell ? decimal(cell.value) : decimal("0");
  };
  const ids = requested ? [...requested] : [options.filter(option => option.level === 1)
    .map((option, order) => ({ id: option.id, order, change: value(bi, option.id).minus(value(ai, option.id)).abs() }))
    .sort((x, y) => y.change.comparedTo(x.change) || x.order - y.order)[0]?.id ?? options[0]!.id];
  const explicit = requested !== null;

  if (!reconciled) {
    return { kind: "mismatch", options, selected: ids, explicit };
  }
  const paths = new Map(options.map(option => [option.id, option.path]));
  return {
    kind: "trend",
    metric: customerMetrics[metric],
    baselines: ordered.map((baseline, index) => {
      const savedAt = formatReportUtc(baseline.createdAt);
      return { name: baseline.name, versionLabel: baseline.versionLabel, date: savedAt.slice(0, 10), savedAt,
        selection: index === ai ? (index === bi ? "AB" : "A") : index === bi ? "B" : null };
    }),
    series: ids.map(id => ({ id, label: paths.get(id)!, cells: trees.map((t, index) => cellFor(t, id, metric, memos[index]!)) })),
    options,
    selected: ids,
    explicit,
    reversed: ai > bi,
  };
}

/** Query-string form of a selection: comma-separated stable ids. */
export const groupQuery = (ids: readonly string[]) => ids.join(",");
