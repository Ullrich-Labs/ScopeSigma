import { contractTypeLabels, contractTypes } from "@/shared/enumerations";
import type { EffortTotals, ScopeWorkspace, WorkspaceItem } from "@/contracts/scope-workspace";
import { calculatePureGroupRollups } from "@/domain/rollups/calculate-rollups";
import { aggregateFteDemand } from "@/domain/resources/aggregate-fte";
import { resolvePhaseDemandDuration } from "@/domain/resources/demand-context";
import { decimal, fixedDecimal } from "@/domain/decimal";
import { significantDecimal } from "@/shared/decimal-text";
import { vocabularyChoiceLabel } from "@/shared/vocabulary-language";

/**
 * Client-side view filters (D-137 / ADR-075 §6–§7). `search` is free text; every column filter is a set of selected
 * tokens, ORed within the filter and ANDed across filters, search and the Estimates calculator profile. An empty
 * array means "not filtered". Filters match leaf work packages only; groups appear as ancestors of matches.
 */
export const assignmentFilterKeys = ["machine", "feature", "discipline", "contractType", "resource", "phase", "status"] as const;
export const filterKeys = [...assignmentFilterKeys, "validation", "estimate"] as const;
export type AssignmentFilterKey = typeof assignmentFilterKeys[number];
export type FilterKey = typeof filterKeys[number];
export type WorkspaceFilters = { search: string } & { readonly [K in FilterKey]: readonly string[] };
export const emptyFilters: WorkspaceFilters = { search: "", machine: [], feature: [], discipline: [], contractType: [], resource: [], phase: [], status: [], validation: [], estimate: [] };
/** The token that selects work packages without any value; offered by assignment and classification filters. */
export const UNASSIGNED = "unassigned";
export const valueToken = (value: string) => `value:${value}`;
/** True when any column filter or a non-blank search narrows the rows. Empty arrays never count. */
export function hasColumnFilters(filters: WorkspaceFilters) { return filterKeys.some(key => filters[key].length > 0); }
export function isFiltered(filters: WorkspaceFilters) { return filters.search.trim() !== "" || hasColumnFilters(filters); }
export function hasNonPhaseFilters(filters: WorkspaceFilters) {
  return filters.search.trim() !== "" || filterKeys.some(key => key !== "phase" && filters[key].length > 0);
}

export interface PhaseFilterSummary {
  /** Selected stable phase IDs from `value:<id>` tokens. Non-empty whenever phase sharing is active. */
  readonly phaseIds: readonly string[];
  /** Display names resolved from the project's phases (falls back to ID if stale). */
  readonly phaseNames: readonly string[];
  /** True when `unassigned` is also selected alongside specific phases. */
  readonly includeUnassigned: boolean;
  /** Short restriction wording for headings and tiles, e.g. "in MRR" or "in 2 phases". */
  readonly label: string;
}

/**
 * Summarizes the active phase restriction for hours sharing (#1038). Returns null when no specific
 * phase (`value:<id>`) is selected (unfiltered or `unassigned` only).
 */
export function phaseFilterSummary(items: readonly WorkspaceItem[], selected: readonly string[]): PhaseFilterSummary | null {
  const phaseIds = selected.filter(token => token.startsWith("value:")).map(token => token.slice(6));
  if (!phaseIds.length) return null;
  const includeUnassigned = selected.includes(UNASSIGNED);
  const namesById = new Map<string, string>();
  for (const item of items) {
    for (const phase of phaseValues(item)) if (!namesById.has(phase.id)) namesById.set(phase.id, phase.name);
  }
  const phaseNames = phaseIds.map(id => namesById.get(id) ?? id);
  const base = phaseIds.length === 1 ? (namesById.get(phaseIds[0]!) ?? "1 phase") : `${phaseIds.length} phases`;
  const label = includeUnassigned ? `in ${base} + Unassigned` : `in ${base}`;
  return { phaseIds, phaseNames, includeUnassigned, label };
}

export type PhaseRowMatch = "allocated" | "unassigned" | "resource-only" | "no-estimate";

/**
 * Exact expected-effort hours a work package contributes under an active phase filter (#1038).
 * Allocations to selected phases are summed with exact decimals. A work package matched only through
 * a resource assignment contributes "0.000000" (`resource-only`). When `unassigned` is selected
 * alongside phases, an item with no allocation or resource phases contributes its expected effort.
 */
export function workPackagePhaseShare(item: WorkspaceItem, phaseFilter: PhaseFilterSummary): {
  expectedEffortHours: string | null; phaseMatch: PhaseRowMatch;
} {
  if (!item.estimate) return { expectedEffortHours: null, phaseMatch: "no-estimate" };
  const selectedSet = new Set(phaseFilter.phaseIds);
  const matchingAllocations = item.estimate.allocations.filter(allocation => selectedSet.has(allocation.phase.id));
  if (matchingAllocations.length > 0) {
    const sum = matchingAllocations.reduce((total, allocation) => total.plus(allocation.hours), decimal("0"));
    return { expectedEffortHours: fixedDecimal(sum, 6), phaseMatch: "allocated" };
  }
  if (phaseFilter.includeUnassigned && phaseValues(item).length === 0) {
    return { expectedEffortHours: fixedDecimal(decimal(item.estimate.expectedEffortHours), 6), phaseMatch: "unassigned" };
  }
  return { expectedEffortHours: "0.000000", phaseMatch: "resource-only" };
}

export function isFeatureTag(tag: WorkspaceItem["tags"][number]) { return /^(FEATURE|MVP|legacy_mvp)$/i.test(tag.category); }
export function machineValues(item: WorkspaceItem) { return item.dimensions.filter(value => value.key.toUpperCase() === "MACHINE"); }
export function phaseValues(item: WorkspaceItem) {
  return [...(item.estimate?.allocations.map(allocation => allocation.phase) ?? []), ...item.resources.flatMap(resource => resource.phase ? [resource.phase] : [])];
}
const normalize = (value: string) => value.normalize("NFKC").toLocaleLowerCase();
/** The stable values a work package holds for an assignment or classification filter. */
function assignmentValues(item: WorkspaceItem, key: AssignmentFilterKey): string[] {
  switch (key) {
    case "machine": return machineValues(item).map(value => value.valueId);
    case "feature": return item.tags.filter(isFeatureTag).map(tag => tag.id);
    case "discipline": return item.discipline ? [item.discipline] : [];
    case "contractType": return item.contractType ? [item.contractType] : [];
    case "resource": return [...new Set(item.resources.map(resource => resource.resourceTypeId))];
    // Allocation phases and resource phases (the Phases cell shows allocation phases only).
    case "phase": return [...new Set(phaseValues(item).map(phase => phase.id))];
    case "status": return item.status ? [item.status] : [];
  }
}
function tokenMatches(item: WorkspaceItem, key: FilterKey, token: string): boolean {
  if (key === "validation") return token === "missing" ? !item.estimate : token === "warnings" ? !!item.estimate?.warnings.length : token === "ready" ? !!item.estimate && !item.estimate.warnings.length : false;
  // Every V0 estimate is a direct leaf estimate (D-008), whatever its calculator, including Legacy PSP.
  if (key === "estimate") return token === "none" ? !item.estimate : token === "direct" ? !!item.estimate : false;
  const values = assignmentValues(item, key);
  return token === UNASSIGNED ? !values.length : token.startsWith("value:") && values.includes(token.slice(6));
}
/** OR within one filter; an empty selection matches everything. */
export function matchesFilter(item: WorkspaceItem, key: FilterKey, selected: readonly string[]) {
  return !selected.length || selected.some(token => tokenMatches(item, key, token));
}

export interface FilterChoice { token: string; label: string }
export type FilterOptions = { readonly [K in FilterKey]: readonly FilterChoice[] };
const byLabel = (values: Array<{ value: string; label: string }>): FilterChoice[] =>
  [...new Map(values.map(value => [value.value, value])).values()].sort((a, b) => a.label.localeCompare(b.label)).map(value => ({ token: valueToken(value.value), label: value.label }));
/**
 * The checklist values of every filter: all values held by the project's leaf work packages (including used
 * retired choices, D-113), missing-value options for assignment and classification filters, and the fixed
 * Validation and Estimate states. They never depend on the other filters (no cascading).
 */
export function filterOptions(items: readonly WorkspaceItem[]): FilterOptions {
  const leaves = items.filter(item => item.nodeType === "WORK_PACKAGE");
  const unassigned = { token: UNASSIGNED, label: "Unassigned" };
  return {
    machine: [unassigned, ...byLabel(leaves.flatMap(item => machineValues(item).map(value => ({ value: value.valueId, label: vocabularyChoiceLabel(value.label, value.lifecycleState) }))))],
    feature: [unassigned, ...byLabel(leaves.flatMap(item => item.tags.filter(isFeatureTag).map(tag => ({ value: tag.id, label: vocabularyChoiceLabel(tag.name, tag.lifecycleState) }))))],
    discipline: [unassigned, ...byLabel(leaves.flatMap(item => item.discipline ? [{ value: item.discipline, label: item.discipline }] : []))],
    contractType: [{ token: UNASSIGNED, label: "Not set" }, ...contractTypes.map(value => ({ token: valueToken(value), label: contractTypeLabels[value] }))],
    resource: [unassigned, ...byLabel(leaves.flatMap(item => item.resources.map(resource => ({ value: resource.resourceTypeId, label: vocabularyChoiceLabel(resource.name, resource.lifecycleState) }))))],
    phase: [unassigned, ...byLabel(leaves.flatMap(item => phaseValues(item).map(phase => ({ value: phase.id, label: phase.name }))))],
    status: [unassigned, ...byLabel(leaves.flatMap(item => item.status ? [{ value: item.status, label: item.status }] : []))],
    validation: [{ token: "ready", label: "Ready" }, { token: "missing", label: "No estimate" }, { token: "warnings", label: "Warnings" }],
    estimate: [{ token: "none", label: "None" }, { token: "direct", label: "Direct" }],
  };
}
/**
 * The stored selection for a checklist's checked tokens: every offered value checked means "not filtered" and is
 * stored as the empty array, whatever stale tokens are also checked, so a value that appears later is not hidden.
 * Otherwise checked tokens keep the offered order and selected tokens no longer offered (stale) follow. Nothing
 * checked is not a valid selection (Apply is disabled).
 */
export function checklistSelection(checked: readonly string[], offered: readonly FilterChoice[]): readonly string[] | null {
  if (!checked.length) return null;
  const set = new Set(checked);
  if (offered.every(choice => set.has(choice.token))) return [];
  return [...offered.filter(choice => set.has(choice.token)).map(choice => choice.token), ...checked.filter(token => !offered.some(choice => choice.token === token))];
}
/** Selected tokens that the checklist no longer offers, for example after a refresh removed the last use of a value. */
export function staleTokens(selected: readonly string[], offered: readonly FilterChoice[]) {
  return selected.filter(token => !offered.some(choice => choice.token === token));
}

export interface WorkspaceIndex {
  byId: Map<string, WorkspaceItem>;
  children: Map<string | null, WorkspaceItem[]>;
  paths: Map<string, string>;
  groups: string[];
}
export function indexWorkspace(items: WorkspaceItem[]): WorkspaceIndex {
  const byId = new Map(items.map(item => [item.id, item]));
  const children = new Map<string | null, WorkspaceItem[]>();
  for (const item of items) {
    const siblings = children.get(item.parentId) ?? [];
    siblings.push(item); children.set(item.parentId, siblings);
  }
  for (const siblings of children.values()) siblings.sort((a, b) => a.sortOrder - b.sortOrder || a.id.localeCompare(b.id));
  const paths = new Map<string, string>();
  const pathFor = (item: WorkspaceItem): string => {
    const cached = paths.get(item.id);
    if (cached !== undefined) return cached;
    const parent = item.parentId ? byId.get(item.parentId) : undefined;
    const path = `${parent ? pathFor(parent) + " / " : ""}${item.code ? item.code + " " : ""}${item.title}`;
    paths.set(item.id, path); return path;
  };
  for (const item of items) pathFor(item);
  return { byId, children, paths, groups: items.filter(item => item.nodeType === "GROUP").map(item => item.id) };
}

export interface DailyRow {
  actual: { hours: string; recorded: number; missing: number };
  item: WorkspaceItem; depth: number; totals: EffortTotals; missing: number; warnings: number; workPackages: number;
  /** Present on work-package rows when a phase filter restricts hours to selected phases (#1038). */
  phaseMatch?: PhaseRowMatch;
}
export function deriveWorkspace(workspace: ScopeWorkspace, index: WorkspaceIndex, filters: WorkspaceFilters, expandedIds: readonly string[], profile?: string) {
  const search = normalize(filters.search.trim());
  const workPackages = workspace.items.filter(item => item.nodeType === "WORK_PACKAGE");
  const matching = workPackages.filter(item =>
    (!profile || item.estimate?.modelFamilyKey === profile)
    &&
    (!search || normalize(index.paths.get(item.id)!).includes(search))
    && filterKeys.every(key => matchesFilter(item, key, filters[key])),
  );
  const filtered = !!profile || isFiltered(filters);
  const phaseFilter = phaseFilterSummary(workspace.items, filters.phase);
  const included = new Set<string>(filtered ? [] : workspace.items.map(item => item.id));
  const counts = new Map<string, { missing: number; warnings: number; workPackages: number }>();
  const actuals = new Map<string, { hours: string; recorded: number; missing: number }>();
  const phaseMatches = new Map<string, PhaseRowMatch>();
  const phaseShares = new Map<string, string>();
  for (const item of matching) {
    if (phaseFilter) {
      const share = workPackagePhaseShare(item, phaseFilter);
      phaseMatches.set(item.id, share.phaseMatch);
      if (share.expectedEffortHours !== null) phaseShares.set(item.id, share.expectedEffortHours);
    }
    let cursor: WorkspaceItem | undefined = item;
    while (cursor) {
      included.add(cursor.id);
      if (!phaseFilter || cursor.id === item.id) {
        const actual = actuals.get(cursor.id) ?? { hours: "0", recorded: 0, missing: 0 };
        if (item.actualEffortHours != null) { actual.hours = decimal(actual.hours).plus(item.actualEffortHours).toFixed(); actual.recorded++; } else actual.missing++;
        actuals.set(cursor.id, actual);
      }
      const count = counts.get(cursor.id) ?? { missing: 0, warnings: 0, workPackages: 0 };
      count.workPackages++; count.missing += item.estimate ? 0 : 1; count.warnings += item.estimate?.warnings.length ? 1 : 0;
      counts.set(cursor.id, count);
      cursor = cursor.parentId ? index.byId.get(cursor.parentId) : undefined;
    }
  }
  const values = calculatePureGroupRollups(workspace.items.map(item => ({ id: item.id, parentId: item.parentId, nodeType: item.nodeType, lifecycleState: "ACTIVE" })),
    matching.flatMap(item => {
      if (!item.estimate) return [];
      if (!phaseFilter) return [{ scopeItemId: item.id, ...item.estimate }];
      return [{
        scopeItemId: item.id,
        expectedEffortHours: phaseShares.get(item.id) ?? "0.000000",
        // Un-split metrics (contingency, commercial buffer, quoted) are never summed into phase totals (#1038).
        contingencyHours: "0.000000",
        commercialBufferHours: "0.000000",
        quotedEffortHours: "0.000000",
      }];
    }));
  const totals = new Map(values.map(value => [value.scopeItemId, value]));
  const expanded = new Set(expandedIds);
  const rows: DailyRow[] = [];
  const visit = (parentId: string | null, depth: number) => {
    for (const item of index.children.get(parentId) ?? []) {
      if (!included.has(item.id)) continue;
      const rolled = totals.get(item.id)!;
      // Under a phase filter, work packages retain their whole-work-package values for un-split metrics
      // while group rows and summary totals only roll up phase-allocated expected effort (#1038).
      const rowTotals: EffortTotals = phaseFilter && item.nodeType === "WORK_PACKAGE" && item.estimate
        ? {
          expectedEffortHours: rolled.expectedEffortHours,
          contingencyHours: item.estimate.contingencyHours,
          commercialBufferHours: item.estimate.commercialBufferHours,
          quotedEffortHours: item.estimate.quotedEffortHours,
        }
        : rolled;
      const phaseMatch = phaseMatches.get(item.id);
      rows.push({
        item, depth,
        actual: actuals.get(item.id) ?? { hours: "0", recorded: 0, missing: 0 },
        totals: rowTotals,
        ...(counts.get(item.id) ?? { missing: 0, warnings: 0, workPackages: 0 }),
        ...(phaseMatch ? { phaseMatch } : {}),
      });
      if (expanded.has(item.id)) visit(item.id, depth + 1);
    }
  };
  visit(null, 0);
  const root = workspace.items.find(item => item.parentId === null);
  const missing = matching.filter(item => !item.estimate).length;
  const selectedPhaseSet = phaseFilter ? new Set(phaseFilter.phaseIds) : null;
  const fteBuckets = aggregateFteDemand(matching.flatMap(item => item.resources
    .filter(resource => !selectedPhaseSet || (resource.phase !== null && selectedPhaseSet.has(resource.phase.id)))
    .map(resource => ({
      resourceTypeId: resource.resourceTypeId, phaseId: resource.phase?.id ?? null,
      phaseRevisionId: resource.phase?.revisionId ?? null, assignmentUnits: resource.assignmentUnits,
      workingDurationMinutes: resolvePhaseDemandDuration(resource.phase).minutes,
    }))));
  return { rows, matching, filtered, phaseFilter, missing, workPackageCount: workPackages.length,
    totals: root ? totals.get(root.id)! : { expectedEffortHours: "0.000000", contingencyHours: "0.000000", commercialBufferHours: "0.000000", quotedEffortHours: "0.000000" }, fteBuckets };
}

/** Hours rounded to `places` (half up), then without trailing zeros (#925): "12.04" → "12", "1552.36" → "1 552.4". */
export function formatHours(value: string, places = 1): string {
  const [whole, fraction] = significantDecimal(decimal(value).toFixed(places)).split(".");
  return whole!.replace(/\B(?=(\d{3})+(?!\d))/g, " ") + (fraction ? `.${fraction}` : "");
}
/** Exact display only: Decimal removes insignificant zeros without rounding or float conversion. */
export function formatExactHours(value: string, grouped = true): string {
  const amount = decimal(value);
  const [whole, fraction] = (amount.isZero() ? "0" : amount.toFixed()).split(".");
  return (grouped ? whole!.replace(/\B(?=(\d{3})+(?!\d))/g, " ") : whole!) + (fraction ? `.${fraction}` : "");
}
/** Staffing totals (#988): next 0.5 h up (CEIL, never understates), always one decimal; never used for stored values. */
export function formatHalfHours(value: string): string {
  const halves = decimal(value).times(2).toDecimalPlaces(0, 2).div(2);
  const [whole, fraction] = (halves.isZero() ? "0" : halves.toFixed(1)).split(".");
  return whole!.replace(/\B(?=(\d{3})+(?!\d))/g, " ") + "." + (fraction ?? "0");
}
/** Exact display of a completion percentage (no unit): the same exact rule as hours, named for what it shows. */
export function formatExactPercent(value: string): string { return formatExactHours(value); }
/** Dialog hours: exact, never rounded, without trailing zeros (#925; formerly padded to two places). */
export function formatHoursDisplay(value: string, grouped = true): string { return formatExactHours(value, grouped); }
export function formatUnits(value: string): string { return decimal(value).toDecimalPlaces(4).toString(); }
export function formatPercent(value: string): string { return decimal(value).times(100).toDecimalPlaces(2).toString() + "%"; }
