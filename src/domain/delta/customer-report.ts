import { uniqueLabels } from "@/shared/display-text";
import { classifications, customerLabel, customerMetrics, drivers, estimateWords, humaniseCustomerCode, tagsOverlapNote } from "@/shared/plain-language";
import { vocabularyComparisonLabel } from "@/shared/vocabulary-language";
import type { BaselineComparison, BaselineSummary, DeltaSummary, NumericalDriver, ScopeItemDelta } from "@/contracts/baseline-delta";
import { decimal } from "@/domain/decimal";
import { formatExactHours } from "@/domain/workspace/project-view";
import { branchSide, isBranch, isWorkPackage, retypeMark, workPackageAmounts } from "./branch-rows";

export const customerReportBlockers = {
  unreconciled: "Totals do not match. Do not share this report.",
  trendMismatch: "Could not verify the saved baseline totals. Do not share this report.",
} as const;

export const customerReportRoundingNote = "Figures are rounded to whole hours. A total can differ slightly from the sum of its rows.";

export function formatCustomerHours(value: string): string {
  return formatExactHours(decimal(value).toFixed(0));
}

export function customerChangeDescription(value: string): string | null {
  const amount = decimal(value);
  return !amount.isZero() && amount.abs().lt("0.5")
    ? `less than 1 hour ${amount.isNegative() ? "less" : "more"}`
    : null;
}

export function formatCustomerDelta(value: string): string {
  const amount = decimal(value);
  const sign = amount.isZero() ? "" : amount.isNegative() ? "−" : "+";
  return sign + (customerChangeDescription(value) ? "<1" : formatCustomerHours(amount.abs().toFixed()));
}

export const customerChangeIsZero = (value: string) => decimal(value).isZero();
const nonzero = (value: string) => !customerChangeIsZero(value);
const changed = (item: ScopeItemDelta) => item.classifications.some(value => value !== "UNCHANGED") || item.estimateChanges.length > 0 || nonzero(item.delta);
export const formatReportUtc = (value: string) => new Date(value).toISOString().replace("T", " ").replace(/\.\d{3}Z$/, " UTC");
interface CustomerAmounts { before: string; after: string; delta: string }
interface CustomerSummary extends CustomerAmounts { label: string; workPackageCount: number; depth?: number }
interface CustomerReason extends CustomerAmounts { reference: string; reason: string; explanation: string; internalReason?: string; workPackageCount: number; phaseOnly: boolean }
interface CustomerWorkPackage extends CustomerAmounts { code: string; title: string; branch: string; changes: string; reasons: string }
export interface CustomerReport {
  project: { code: string; name: string }; metric: string; baselineA: { name: string; versionLabel: string | null; createdAt: string }; baselineB: CustomerReport["baselineA"];
  generatedAt: string; totalA: string; totalB: string; delta: string; headline: string; directionNote: string | null; reconciled: boolean;
  warningCount: number; commercial: boolean; notes: string[];
  drivers: CustomerSummary[]; branches: CustomerSummary[]; disciplines: CustomerSummary[]; machines: CustomerSummary[]; tags: CustomerSummary[];
  reasons: CustomerReason[]; structure: Array<{ before: string; after: string; changes: string }>; workPackages: CustomerWorkPackage[];
}
export interface CustomerReportOptions { includeInternalReasons: boolean; branchLevels: 1 | 2 | 3 | "all"; generatedAt: string }

export function customerReportHeadline({ metric, delta, totalA, totalB }: Pick<CustomerReport, "metric" | "delta" | "totalA" | "totalB">): [string, string | null, string] {
  const amount = decimal(delta);
  const range = ` from ${formatCustomerHours(totalA)} h to ${formatCustomerHours(totalB)} h.`;
  return amount.isZero() ? [`${metric}: no change,`, null, range] : [
    `${metric} ${amount.isNegative() ? "decreased" : "increased"} by `,
    customerChangeDescription(delta) ? "less than 1 h" : `${formatCustomerHours(amount.abs().toFixed())} h`,
    "," + range,
  ];
}

/** Only selects existing ledger values. Identifiers remain local join keys and never enter the report model. */
export function buildCustomerReport(c: BaselineComparison, options: CustomerReportOptions): CustomerReport {
  const legs = new Map(c.legs.map(leg => [leg.id, leg]));
  const count = (ids: string[]) => new Set(ids.flatMap(id => legs.has(id) ? [legs.get(id)!.scopeItemId] : [])).size;
  const amounts = (row: DeltaSummary): CustomerAmounts => ({ before: row.before, after: row.after, delta: row.delta });
  const summary = (row: DeltaSummary, label = row.label): CustomerSummary => ({ ...amounts(row), label, workPackageCount: count(row.legIds) });
  const items = new Map(c.items.map(item => [item.scopeItemId, item]));
  const roots = (side: "before" | "after") => new Set(c.items.filter(item => item[side]?.nodeType === "GROUP" && item[side]?.parentId === null).map(item => item.scopeItemId));
  const rootsA = roots("before"), rootsB = roots("after");
  const branchPath = (id: string | null, side: "before" | "after", seen = new Set<string>()): string => {
    if (!id || seen.has(id) || (side === "before" ? rootsA : rootsB).has(id)) return "";
    seen.add(id);
    const scope = items.get(id)?.[side];
    if (!scope) return "";
    return [branchPath(scope.parentId, side, seen), [scope.code, scope.title].filter(Boolean).join(" ")].filter(Boolean).join(" / ");
  };
  const contexts = [...new Map(c.changeContext.map(change => [change.changeSetId, change])).values()];
  const reason = (change: typeof contexts[number]) => humaniseCustomerCode(change.reasonCode);
  const reference = (change: typeof contexts[number]) => `${change.code ?? "No reference"} · ${reason(change)}`;
  const changedWorkPackages = c.items.filter(isWorkPackage)
    .map(item => {
      const { before, after, delta } = workPackageAmounts(item, item.legIds.map(id => legs.get(id)!));
      return { ...item, beforeAmount: before, afterAmount: after, delta };
    }).filter(changed);
  const workPackages = changedWorkPackages
    .sort((a, b) => decimal(b.delta).abs().comparedTo(decimal(a.delta).abs()) || (a.after?.title ?? a.before!.title).localeCompare(b.after?.title ?? b.before!.title))
    .map(item => {
      const scope = item.after ?? item.before!;
      const ownReasons = new Set(c.changeContext.filter(change => change.scopeItemId === item.scopeItemId).map(change => change.changeSetId));
      return { code: scope.code ?? "—", title: scope.title,
        branch: [item.before ? branchPath(item.before.parentId, "before") || "Project root (no branch)" : null, item.after ? branchPath(item.after.parentId, "after") || "Project root (no branch)" : null]
          .filter((value, index, all): value is string => value !== null && all.indexOf(value) === index).join(" → "),
        changes: uniqueLabels([...item.classifications.filter(value => value !== "UNCHANGED").map(value => classifications[value]), ...item.estimateChanges.map(value => estimateWords[value] ?? humaniseCustomerCode(value))]).join("; ") || "Stored hours changed",
        before: item.beforeAmount, after: item.afterAmount, delta: item.delta,
        reasons: contexts.filter(change => ownReasons.has(change.changeSetId)).map(reference).join("; ") || "No recorded reason" };
    });
  // Branch selection and placement follow branch-rows.ts (ADR-055 §5, N8).
  const branchScope = (item: ScopeItemDelta) => item[branchSide(item)]!;
  const groups = c.items.filter(item => isBranch(item) && !rootsA.has(item.scopeItemId) && !rootsB.has(item.scopeItemId));
  const groupIds = new Set(groups.map(item => item.scopeItemId));
  const children = new Map<string | null, ScopeItemDelta[]>();
  for (const item of groups) {
    const parent = branchScope(item).parentId;
    const key = parent && groupIds.has(parent) ? parent : null;
    children.set(key, [...(children.get(key) ?? []), item]);
  }
  const branches: CustomerSummary[] = [];
  const visited = new Set<string>();
  const visit = (parent: string | null, depth: number) => {
    for (const item of (children.get(parent) ?? []).sort((a, b) => branchScope(a).sortOrder - branchScope(b).sortOrder || branchScope(a).title.localeCompare(branchScope(b).title))) {
      if (visited.has(item.scopeItemId)) continue;
      visited.add(item.scopeItemId);
      if (options.branchLevels !== "all" && depth >= options.branchLevels) continue;
      const marks = [...item.classifications.filter(value => ["MOVED", "RENAMED", "REMOVED"].includes(value)).map(value => classifications[value].toLowerCase()),
        ...(retypeMark(item) ? [retypeMark(item)!] : [])];
      const scope = branchScope(item);
      branches.push({ label: `${[scope.code, scope.title].filter(Boolean).join(" ")}${marks.length ? ` (${marks.join(", ")})` : ""}`, depth,
        before: item.beforeAmount, after: item.afterAmount, delta: item.delta, workPackageCount: count(item.legIds) });
      visit(item.scopeItemId, depth + 1);
    }
  };
  visit(null, 0);
  const notes: string[] = [];
  // The ledger names the stored-total fallback by its component key; added/removed drivers take priority over its driver.
  if (c.components.some(component => component.componentKey === "stored_totals/quoted_effort")) notes.push("Older quoted totals are compared as saved. No breakdown of what caused those changes is available for those work packages.");
  if (c.components.some(component => component.driver === "STORED_VALUE_CHANGE")) notes.push("Some saved values changed without a recorded change to inputs, calculation method, reference values or manual adjustments, so the cause is unknown.");
  const codes = (side: "before" | "after") => {
    const result = new Map<string, Set<string>>();
    for (const item of c.items) { const code = item[side]?.code; if (code) { if (!result.has(code)) result.set(code, new Set()); result.get(code)!.add(item.scopeItemId); } }
    return result;
  };
  const codesA = codes("before"), codesB = codes("after");
  if ([...codesA.values(), ...codesB.values()].some(ids => ids.size > 1) || [...codesA].some(([code, ids]) => codesB.has(code) && [...ids].sort().join() !== [...codesB.get(code)!].sort().join())) notes.push("An outline code is shared by more than one item, or points to different items in the two baselines. Names and locations are shown to tell them apart.");
  if (c.items.some(item => [item.before, item.after].some(scope => scope?.nodeType === "WORK_PACKAGE" && new Set(scope.dimensions.filter(value => value.key.toLowerCase() === "machine").map(value => value.valueId)).size > 1))) notes.push("Work packages with more than one Machine value are counted once in a combined row. Their hours are not split between machines.");
  if (changedWorkPackages.some(item => (["before", "after"] as const).some(side => { const scope = item[side]; return scope && (scope.parentId === null || (side === "before" ? rootsA : rootsB).has(scope.parentId)); }))) notes.push("Changed work packages directly under the project root are not part of any branch.");
  const baseline = (value: BaselineSummary) => ({ name: value.name, versionLabel: value.versionLabel, createdAt: value.createdAt });
  const metric = customerMetrics[c.metric];
  const headline = customerReportHeadline({ ...c, metric }).join("");
  const tagDefinitions = new Map(c.legs.flatMap(leg => leg.tags.map(tag => [tag.id, tag] as const)));
  return { project: { code: c.project.code, name: c.project.name }, metric, baselineA: baseline(c.baselineA), baselineB: baseline(c.baselineB), generatedAt: options.generatedAt, totalA: c.totalA, totalB: c.totalB, delta: c.delta, headline,
    directionNote: c.baselineA.snapshotSequence > c.baselineB.snapshotSequence ? "Baseline A is newer than Baseline B. Changes are shown from A to B, so they appear in reverse." : null,
    reconciled: c.reconciled, warningCount: c.warnings.length, commercial: ["CONTINGENCY", "EXPECTED_PLUS_CONTINGENCY", "COMMERCIAL_BUFFER", "QUOTED_EFFORT"].includes(c.metric), notes,
    drivers: c.summaries.drivers.filter(row => c.components.some(component => component.driver === row.id && nonzero(component.delta))).map(row => summary(row, drivers[row.id as NumericalDriver] ?? humaniseCustomerCode(row.id))), branches,
    disciplines: c.summaries.disciplines.map(row => summary(row)), machines: c.summaries.machines.map(row => summary(row)),
    tags: c.summaries.tags.map(row => {
      const tag = tagDefinitions.get(row.id);
      const label = (text: string | null | undefined) => text == null ? text : tag ? customerLabel(tag.category) + text.slice(tag.category.length) : text;
      return summary(row, row.beforeLabel !== undefined || row.afterLabel !== undefined
        ? vocabularyComparisonLabel(label(row.beforeLabel), label(row.afterLabel), c.baselineA.name) : tag ? `${customerLabel(tag.category)}: ${tag.name}` : "Tag");
    }),
    reasons: c.summaries.changeSets.flatMap(row => {
      const change = contexts.find(change => change.changeSetId === row.id);
      if (!change) return [];
      return [{ ...amounts(row), reference: change.code ?? "No reference", reason: reason(change), explanation: change.customerExplanation ?? "No customer explanation recorded",
        ...(options.includeInternalReasons ? { internalReason: change.internalReason } : {}), workPackageCount: count(row.legIds),
        phaseOnly: c.changeContext.filter(context => context.changeSetId === row.id).every(context => !context.scopeItemId && !!context.phaseId) }];
    }),
    structure: c.items.filter(item => item.classifications.some(value => ["MOVED", "RENAMED", "RENUMBERED"].includes(value))).map(item => ({ before: item.beforePath ?? "Not in baseline", after: item.afterPath ?? "Not in baseline", changes: item.classifications.filter(value => ["MOVED", "RENAMED", "RENUMBERED"].includes(value)).map(value => classifications[value]).join(", ") })), workPackages };
}

export type CustomerCell = string | number | { hours: string; signed?: boolean };
export const customerTableTitles = {
  drivers: "Change by type", structure: "Moved, renamed and renumbered items", reasons: "Recorded reasons",
  branches: "Branches", disciplines: "Departments/Expertise", machines: "Machines", tags: "Tags", workPackages: "Changed work packages",
} as const;
export interface CustomerTable {
  id: keyof typeof customerTableTitles;
  title: string;
  note: string;
  headings: string[];
  numericColumns: readonly number[];
  abbreviatedCountColumn?: number;
  rows: CustomerCell[][];
}
export function customerReportTables(report: CustomerReport): CustomerTable[] {
  const hours = (value: string, signed = false): CustomerCell => ({ hours: value, signed });
  const table = (id: CustomerTable["id"], note: string, headings: string[], numericColumns: readonly number[], rows: CustomerCell[][]): CustomerTable =>
    ({ id, title: customerTableTitles[id], note, headings, numericColumns, rows });
  const summary = (id: "branches" | "disciplines" | "machines" | "tags", note: string, levels = false): CustomerTable => ({
    ...table(id, note, [customerTableTitles[id], ...(levels ? ["Level"] : []), "A h", "B h", "Change h", "Work packages (A or B)"],
      levels ? [1, 2, 3, 4, 5] : [1, 2, 3, 4],
      report[id].map(row => [`${"　".repeat(row.depth ?? 0)}${row.label}`, ...(levels ? [(row.depth ?? 0) + 1] : []),
        hours(row.before), hours(row.after), hours(row.delta, true), row.workPackageCount])),
    abbreviatedCountColumn: levels ? 5 : 4,
  });
  const net = formatCustomerDelta(report.delta);
  return [
    table("drivers", `Before rounding, these rows add up to the total change of ${net} h. A change type appears if at least one work package changed, even when changes cancel out to 0. A work package can be counted in more than one row.`,
      ["Change", "Change h", "Work packages"], [1, 2], report.drivers.map(row => [row.label, hours(row.delta, true), row.workPackageCount])),
    table("structure", "Moving an item changes branch totals, not the project total. If its estimate also changed, only the estimate change affects the project total.",
      ["Before", "After", "What changed"], [], report.structure.map(row => [row.before, row.after, row.changes])),
    table("reasons", "Net change of the work packages in or under the items this change touched, from all causes, not only this change. Several reasons can cover the same work, so do not add these rows up.",
      ["Reference / reason", "Explanation", "Work packages", "Net change h"], [2, 3],
      report.reasons.map(row => [`${row.reference} · ${row.reason}`, `${row.explanation}${row.internalReason !== undefined ? `\nInternal reason: ${row.internalReason}` : ""}${row.phaseOnly ? "\nNo effect on work-package hours" : ""}`, row.workPackageCount, hours(row.delta, true)])),
    summary("branches", "Each branch includes its sub-branches, so do not add rows together. Level 1 sits directly under the project.", true),
    summary("disciplines", `Before rounding, these rows add up to the total change of ${net} h. If an item's Department/Expertise changed, it appears under both the old and new values.`),
    summary("machines", `Before rounding, these rows add up to the total change of ${net} h. If an item's Machine changed, it appears under both the old and new values.`),
    ...(report.tags.length ? [summary("tags", tagsOverlapNote)] : []),
    table("workPackages", "Sorted by the largest change in hours first (up or down), then edits that did not change hours. The reasons listed here are for changes made to that work package itself.",
      ["Code / title", "Branch", "What changed / recorded reasons", "A h", "B h", "Change h"], [3, 4, 5],
      report.workPackages.map(row => [`${row.code} · ${row.title}`, row.branch, `${row.changes}\nReason: ${row.reasons}`, hours(row.before), hours(row.after), hours(row.delta, true)])),
  ];
}
