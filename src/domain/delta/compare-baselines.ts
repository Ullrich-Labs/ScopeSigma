import { vocabularyComparisonLabel } from "@/shared/vocabulary-language";
import type {
  AllocationLeg, BaselineComparison, BaselineComponent, BaselineEstimate, BaselineScopeItem,
  BaselineSnapshot, ComparisonMetric, ComponentDelta, DeltaLeg, DeltaSummary, EstimateCause,
  LedgerSide, MetricCategory, NumericalDriver, ResourceLeg, ResourceSummary, ScopeClassification,
} from "@/contracts/baseline-delta";
import type { EffortTotals } from "@/contracts/scope-workspace";
import { phaseDemandHours, resourcePhaseAnnotation } from "@/domain/resources/demand-context";
import { decimal, fixedDecimal } from "@/domain/decimal";
import { branchSide, isBranch, retypeMark } from "./branch-rows";
import { metricCategories } from "@/shared/enumerations";
import { UNASSIGNED_DEPARTMENT } from "@/domain/department";

const zero = "0.000000";
const amount = (value: string) => fixedDecimal(value, 6);
const sum = (values: readonly string[]) => fixedDecimal(values.reduce((total, value) => total.plus(value), decimal("0")), 6);
const difference = (after: string, before: string) => fixedDecimal(decimal(after).minus(before), 6);
const signed = (value: string, side: LedgerSide) => fixedDecimal(decimal(value).times(side === "A" ? -1 : 1), 6);
const key = (...parts: string[]) => JSON.stringify(parts);

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value !== null && typeof value === "object") {
    return `{${Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([name, child]) => `${JSON.stringify(name)}:${canonical(child)}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "undefined";
}

function categories(metric: ComparisonMetric): MetricCategory[] {
  switch (metric) {
    case "EXPECTED_EFFORT": return ["EXPECTED"];
    case "CONTINGENCY": return ["CONTINGENCY"];
    case "EXPECTED_PLUS_CONTINGENCY": return ["EXPECTED", "CONTINGENCY"];
    case "COMMERCIAL_BUFFER": return ["COMMERCIAL_BUFFER"];
    case "QUOTED_EFFORT": return [...metricCategories];
  }
}

/** Select stored totals; no model evaluation or new rounding policy is involved. */
export function storedMetric(totals: EffortTotals, metric: ComparisonMetric): string {
  switch (metric) {
    case "EXPECTED_EFFORT": return amount(totals.expectedEffortHours);
    case "CONTINGENCY": return amount(totals.contingencyHours);
    case "EXPECTED_PLUS_CONTINGENCY": return sum([totals.expectedEffortHours, totals.contingencyHours]);
    case "COMMERCIAL_BUFFER": return amount(totals.commercialBufferHours);
    case "QUOTED_EFFORT": return amount(totals.quotedEffortHours);
  }
}

function invalidQuotedTotal(estimate: BaselineEstimate | null | undefined): boolean {
  return !!estimate && !decimal(estimate.expectedEffortHours).plus(estimate.contingencyHours)
    .plus(estimate.commercialBufferHours).equals(estimate.quotedEffortHours);
}

/** Historical totals remain authoritative; never invent a balancing component. */
function comparisonComponents(estimate: BaselineEstimate | null | undefined, metric: ComparisonMetric, storedQuotedOnly: boolean): BaselineComponent[] {
  if (!estimate) return [];
  if (storedQuotedOnly) return [{ key: "stored_totals/quoted_effort", label: "Stored quoted effort (component breakdown unavailable)",
    category: "QUOTED", hours: estimate.quotedEffortHours, sourceKind: "STORED_TOTAL", isOverridden: false, overrideReason: null, trace: null }];
  return estimate.components.filter(component => categories(metric).includes(component.category));
}

function indexSnapshot(snapshot: BaselineSnapshot, metric: ComparisonMetric) {
  const items = new Map<string, BaselineScopeItem>();
  const ancestors = new Map<string, string[]>();
  const paths = new Map<string, string>();
  for (const item of snapshot.items) {
    if (items.has(item.id)) throw new Error(`Duplicate stable scope identity ${item.id} in baseline.`);
    if (item.nodeType === "GROUP" && item.estimate) throw new Error("A baseline group cannot own an estimate.");
    if (item.estimate) {
      const keys = new Set(item.estimate.components.map(component => component.key));
      if (keys.size !== item.estimate.components.length) throw new Error("Duplicate component key in a baseline estimate.");
      const componentTotal = sum(item.estimate.components.filter(component => categories(metric).includes(component.category)).map(component => component.hours));
      if (!(metric === "QUOTED_EFFORT" && invalidQuotedTotal(item.estimate))
        && !decimal(componentTotal).equals(storedMetric(item.estimate, metric))) {
        throw new Error(`Stored ${metric} components do not reconcile for work package ${item.id}; no balancing residual is allowed.`);
      }
    }
    items.set(item.id, item);
  }
  for (const item of snapshot.items) {
    const chain: BaselineScopeItem[] = [];
    const seen = new Set<string>();
    let current: BaselineScopeItem | undefined = item;
    while (current) {
      if (seen.has(current.id)) throw new Error("A baseline hierarchy contains a cycle.");
      seen.add(current.id);
      chain.unshift(current);
      if (current.parentId === null) break;
      const parent = items.get(current.parentId);
      if (!parent || parent.nodeType !== "GROUP") throw new Error("A baseline hierarchy must be ancestor-closed through groups.");
      current = parent;
    }
    ancestors.set(item.id, chain.slice(0, -1).map(parent => parent.id));
    paths.set(item.id, chain.map(node => `${node.code ? `${node.code} ` : ""}${node.title}`).join(" / "));
  }
  return { items, ancestors, paths };
}

function inputBasis(estimate: BaselineEstimate): Record<string, unknown> {
  // The approved override is a separate driver, not an additional ordinary-input cause.
  return Object.fromEntries(Object.entries(estimate.inputs).filter(([name]) => name !== "selectedEffortOverride"));
}

function overrideBasis(estimate: BaselineEstimate) {
  return {
    input: estimate.inputs.selectedEffortOverride ?? null,
    summary: estimate.overrideSummary,
    components: estimate.components.filter(component => component.isOverridden).map(component => ({
      key: component.key, reason: component.overrideReason,
      // The legacy override component is a derived adjustment, not the selected
      // override amount. Its movement with ordinary inputs is not an override edit.
      ...(estimate.inputs.selectedEffortOverride ? {} : { hours: amount(component.hours) }),
    })).sort((a, b) => a.key.localeCompare(b.key)),
  };
}

function estimateCauses(a: BaselineEstimate | null | undefined, b: BaselineEstimate | null | undefined): EstimateCause[] {
  if (!a || !b) return [];
  const causes: EstimateCause[] = [];
  if (a.modelVersionId !== b.modelVersionId) causes.push("MODEL_CHANGE");
  if (canonical(a.lookups.map(lookup => lookup.id).sort()) !== canonical(b.lookups.map(lookup => lookup.id).sort())) causes.push("LOOKUP_CHANGE");
  if (canonical(inputBasis(a)) !== canonical(inputBasis(b))) causes.push("INPUT_CHANGE");
  if (canonical(overrideBasis(a)) !== canonical(overrideBasis(b))) causes.push("OVERRIDE_CHANGE");
  return causes;
}

function rounding(component: BaselineComponent | undefined): boolean {
  return component?.trace?.classification === "ROUNDING_ADJUSTMENT"
    || /\/(?:[a-z0-9_]*rounding_adjustment|[a-z0-9_]*serialization_adjustment)$/.test(component?.key ?? "");
}

function driver(a: BaselineScopeItem | undefined, b: BaselineScopeItem | undefined, ca: BaselineComponent | undefined,
  cb: BaselineComponent | undefined, causes: EstimateCause[], delta: string): NumericalDriver {
  if (!a) return "ADDED_SCOPE";
  if (!b) return "REMOVED_SCOPE";
  if (!a.estimate && b.estimate) return "ESTIMATE_ADDED";
  if (a.estimate && !b.estimate) return "ESTIMATE_REMOVED";
  if ((ca ?? cb)?.key === "stored_totals/quoted_effort") return "HISTORICAL_QUOTED_TOTAL";
  if (rounding(ca) || rounding(cb)) return "ROUNDING_ADJUSTMENT";
  if (causes.length > 1) return "COMBINED_ESTIMATE_CHANGE";
  if (causes.length === 1) return causes[0]!;
  return decimal(delta).isZero() ? "UNCHANGED_VALUE" : "STORED_VALUE_CHANGE";
}

function materialScope(item: BaselineScopeItem) {
  return {
    nodeType: item.nodeType, sortOrder: item.sortOrder, description: item.description, department: item.departmentId ?? item.discipline,
    contractType: item.contractType ?? null, status: item.status, tags: item.tags.map(tag => tag.id).sort(),
    dimensions: item.dimensions.map(dimension => key(dimension.id, dimension.valueId)).sort(),
    resources: item.resources.map(resource => ({
      resourceTypeId: resource.resourceTypeId, assignmentUnits: resource.assignmentUnits === null ? null : amount(resource.assignmentUnits),
      phaseId: resource.phase?.id ?? null,
    })).sort((a, b) => canonical(a).localeCompare(canonical(b))),
  };
}

function scopeClassifications(a: BaselineScopeItem | undefined, b: BaselineScopeItem | undefined): ScopeClassification[] {
  if (!a) return ["ADDED"];
  if (!b) return ["REMOVED"];
  const result: ScopeClassification[] = [];
  if (a.parentId !== b.parentId) result.push("MOVED");
  if (a.title !== b.title) result.push("RENAMED");
  if (a.code !== b.code) result.push("RENUMBERED");
  if (canonical(materialScope(a)) !== canonical(materialScope(b)) || a.estimate?.revisionId !== b.estimate?.revisionId) result.push("MODIFIED");
  return result.length ? result : ["UNCHANGED"];
}

function estimateChanges(a: BaselineEstimate | null | undefined, b: BaselineEstimate | null | undefined): string[] {
  if (!a && !b) return [];
  if (!a) return ["ESTIMATE_ADDED"];
  if (!b) return ["ESTIMATE_REMOVED"];
  const result: string[] = estimateCauses(a, b);
  if (a.id !== b.id) result.push("ESTIMATE_REPLACED");
  const allocations = (estimate: BaselineEstimate) => estimate.allocations.map(allocation => ({
    target: allocation.target, phaseId: allocation.phase.id,
    hours: amount(allocation.hours), basisType: allocation.basisType, basisValue: amount(allocation.basisValue),
  })).sort((x, y) => canonical(x).localeCompare(canonical(y)));
  if (canonical(allocations(a)) !== canonical(allocations(b))) result.push("PHASE_ALLOCATION_CHANGED");
  const aKeys = new Set(a.components.map(component => component.key));
  const bKeys = new Set(b.components.map(component => component.key));
  if (b.components.some(component => !aKeys.has(component.key))) result.push("COMPONENT_ADDED");
  if (a.components.some(component => !bKeys.has(component.key))) result.push("COMPONENT_REMOVED");
  if (b.components.some(component => a.components.some(before => before.key === component.key && !decimal(before.hours).equals(component.hours)))) result.push("COMPONENT_VALUE_CHANGED");
  return result;
}

function summarize(id: string, label: string, legs: readonly { id: string; side: LedgerSide; amount: string; signedAmount: string }[],
  mode: DeltaSummary["mode"] = "ADDITIVE", note?: string): DeltaSummary {
  return { id, label, before: sum(legs.filter(leg => leg.side === "A").map(leg => leg.amount)),
    after: sum(legs.filter(leg => leg.side === "B").map(leg => leg.amount)), delta: sum(legs.map(leg => leg.signedAmount)),
    legIds: legs.map(leg => leg.id), mode, ...(note ? { note } : {}) };
}

function groupLegs(legs: DeltaLeg[], select: (leg: DeltaLeg) => { id: string; label: string }, mode: DeltaSummary["mode"] = "ADDITIVE") {
  const groups = new Map<string, { label: string; legs: DeltaLeg[] }>();
  for (const leg of legs) {
    const group = select(leg);
    if (!groups.has(group.id)) groups.set(group.id, { label: group.label, legs: [] });
    groups.get(group.id)!.legs.push(leg);
  }
  return [...groups].map(([id, group]) => summarize(id, group.label, group.legs, mode));
}

function departmentEntries(snapshot: BaselineSnapshot) {
  return snapshot.vocabulary?.departments ?? snapshot.items.flatMap(item => item.departmentId && item.discipline ? [{ id: item.departmentId, name: item.discipline }] : []);
}
function isDepartmentId(a: BaselineSnapshot, b: BaselineSnapshot, id: string) {
  return [a, b].some(snapshot => departmentEntries(snapshot).some(row => row.id === id));
}
function vocabularyLabel(snapshot: BaselineSnapshot, kind: "tags" | "machines" | "resources" | "departments", id: string): string | null {
  if (kind === "departments") return departmentEntries(snapshot).find(row => row.id === id)?.name ?? null;
  if (kind === "tags") {
    const tag = (snapshot.vocabulary?.tags ?? snapshot.items.flatMap(item => item.tags)).find(row => row.id === id);
    return tag ? `${tag.category}: ${tag.name}` : null;
  }
  if (kind === "machines") {
    if (id === "UNASSIGNED") return "Unassigned machine";
    const ids = JSON.parse(id) as string[];
    const values = snapshot.vocabulary?.dimensionValues ?? snapshot.items.flatMap(item => item.dimensions.map(value => ({ id: value.valueId, label: value.label })));
    const labels = ids.map(id => values.find(row => row.id === id)?.label);
    return labels.every(label => label !== undefined) ? labels.join(" + ") : null;
  }
  const [resourceId, phaseId] = JSON.parse(id) as string[];
  const resource = (snapshot.vocabulary?.resourceTypes ?? snapshot.items.flatMap(item => item.resources.map(row => ({ id: row.resourceTypeId, name: row.name })))).find(row => row.id === resourceId);
  const saved = snapshot.items.flatMap(item => item.resources).filter(row => row.resourceTypeId === resourceId && (row.phase?.id ?? "UNASSIGNED") === phaseId).at(-1);
  const phase = saved ? saved.phase : snapshot.phases.find(row => row.id === phaseId);
  if (phaseId !== "UNASSIGNED" && !phase) return null;
  return resource ? `${resource.name} · ${phase?.name ?? "No phase"}` : null;
}
function vocabularySummaryLabels(a: BaselineSnapshot, b: BaselineSnapshot, kind: "tags" | "machines" | "resources" | "departments", id: string) {
  const beforeLabel = vocabularyLabel(a, kind, id), afterLabel = vocabularyLabel(b, kind, id);
  return { beforeLabel, afterLabel, label: vocabularyComparisonLabel(beforeLabel, afterLabel, a.baseline.name) };
}

function phaseLedger(a: BaselineSnapshot, b: BaselineSnapshot, metric: ComparisonMetric): BaselineComparison["phaseLedger"] {
  if (metric === "COMMERCIAL_BUFFER" || metric === "QUOTED_EFFORT") {
    return { available: false, reason: "Commercial buffer has no phase allocation in V0. Select expected effort or contingency to compare allocated hours.", legs: [], summaries: [] };
  }
  const legs: AllocationLeg[] = [];
  for (const [snapshot, side] of [[a, "A"], [b, "B"]] as const) {
    for (const item of snapshot.items) {
      for (const allocation of item.estimate?.allocations ?? []) {
        if (!categories(metric).includes(allocation.category)) continue;
        legs.push({ savedPhaseRevisionId: allocation.savedPhaseRevisionId ?? allocation.phase.revisionId, phaseResolutionMode: snapshot.baseline.phaseResolutionMode ?? "LEGACY_PINNED", phaseAnnotation: resourcePhaseAnnotation(allocation.phase), id: key(side, item.id, allocation.target, allocation.phase.id), side, scopeItemId: item.id,
          estimateRevisionId: item.estimate!.revisionId, target: allocation.target, phaseId: allocation.phase.id,
          phaseRevisionId: allocation.phase.revisionId, phaseName: allocation.phase.name,
          amount: amount(allocation.hours), signedAmount: signed(allocation.hours, side) });
      }
    }
  }
  const groups = new Map<string, AllocationLeg[]>();
  for (const leg of legs) {
    const id = key(leg.phaseId, leg.target);
    const rows = groups.get(id);
    if (rows) rows.push(leg); else groups.set(id, [leg]);
  }
  return { available: true, reason: "Only stored allocations are shown. Unallocated effort is not assigned to an invented phase; target totals must not be added across overlapping targets.", legs,
    summaries: [...groups].map(([id, rows]) => summarize(id, `${rows.at(-1)!.phaseName} · ${rows[0]!.target}`, rows)) };
}

function resourceLedger(a: BaselineSnapshot, b: BaselineSnapshot): BaselineComparison["resourceLedger"] {
  const legs: ResourceLeg[] = [];
  for (const [snapshot, side] of [[a, "A"], [b, "B"]] as const) {
    for (const item of snapshot.items) {
      for (const [index, resource] of item.resources.entries()) {
        const mode = snapshot.baseline.phaseResolutionMode ?? "LEGACY_PINNED";
        const captured = resource.phase ? snapshot.phases.find(phase => phase.id === resource.phase!.id) : null;
        if (resource.phase && !captured) throw new Error("Phase resolution integrity error: missing captured phase membership.");
        const companion = mode === "LEGACY_PINNED" ? phaseDemandHours(resource.assignmentUnits, captured ?? null) : resource.resourceDemandHours;
        legs.push({ phaseResolutionMode: mode, savedPhaseRevisionId: resource.savedPhaseRevisionId ?? resource.phase?.revisionId ?? null,
          phaseAnnotation: resourcePhaseAnnotation(resource.phase), companionDemandHours: companion,
          legacyPinningEffectHours: resource.assignmentUnits === null ? null : companion === null || resource.resourceDemandHours === null ? null : difference(companion, resource.resourceDemandHours),
id: key(side, item.id, resource.resourceTypeId, resource.phase?.id ?? "", String(index)), side,
          scopeItemId: item.id, scopeRevisionId: item.revisionId, resourceTypeId: resource.resourceTypeId,
          resourceName: resource.name, phaseId: resource.phase?.id ?? null, phaseRevisionId: resource.phase?.revisionId ?? null,
          phaseName: resource.phase?.name ?? null, assignmentUnits: resource.assignmentUnits,
          signedAssignmentUnits: resource.assignmentUnits === null ? null : signed(resource.assignmentUnits, side),
          resourceDemandHours: resource.resourceDemandHours,
          signedResourceDemandHours: resource.resourceDemandHours === null ? null : signed(resource.resourceDemandHours, side) });
      }
    }
  }
  const groups = new Map<string, ResourceLeg[]>();
  for (const leg of legs) {
    const id = key(leg.resourceTypeId, leg.phaseId ?? "UNASSIGNED");
    const rows = groups.get(id);
    if (rows) rows.push(leg); else groups.set(id, [leg]);
  }
  const summaries: ResourceSummary[] = [...groups].map(([id, rows]) => {
    const units = (side: LedgerSide) => sum(rows.filter(leg => leg.side === side).map(leg => leg.assignmentUnits ?? "0"));
    const hours = (side: LedgerSide, field: "resourceDemandHours" | "companionDemandHours" = "resourceDemandHours") => {
      const quantitative = rows.filter(leg => leg.side === side && leg.assignmentUnits !== null);
      return quantitative.some(leg => leg[field] === null) ? null : sum(quantitative.map(leg => leg[field]!));
    };
    const beforeHours = hours("A");
    const afterHours = hours("B");
    const beforeCompanionHours = hours("A", "companionDemandHours"), afterCompanionHours = hours("B", "companionDemandHours");
    const diff = (after: string | null, before: string | null) => after === null || before === null ? null : difference(after, before);
    const beforePinningEffectHours = diff(beforeCompanionHours, beforeHours), afterPinningEffectHours = diff(afterCompanionHours, afterHours);
    const realChangeHours = diff(afterCompanionHours, beforeCompanionHours);
    return { id, ...vocabularySummaryLabels(a, b, "resources", id),
      beforePhaseAnnotations: [...new Set(rows.filter(leg => leg.side === "A").map(leg => leg.phaseAnnotation))],
      afterPhaseAnnotations: [...new Set(rows.filter(leg => leg.side === "B").map(leg => leg.phaseAnnotation))],
      beforeCompanionHours, afterCompanionHours, beforePinningEffectHours, afterPinningEffectHours, realChangeHours,
      bridgeReconciled: beforeHours === null || afterHours === null || beforePinningEffectHours === null || afterPinningEffectHours === null || realChangeHours === null ? null
        : decimal(beforeHours).plus(beforePinningEffectHours).plus(realChangeHours).minus(afterPinningEffectHours).equals(afterHours),
      beforeUnits: units("A"), afterUnits: units("B"), deltaUnits: difference(units("B"), units("A")),
      beforeHours, afterHours, deltaHours: beforeHours === null || afterHours === null ? null : difference(afterHours, beforeHours),
      qualitativeCount: rows.filter(leg => leg.assignmentUnits === null).length, legIds: rows.map(leg => leg.id) };
  });
  return { legs, summaries, note: "FTE assignment units and duration-derived resource hours are separate from engineering effort. Sequential phases are not simultaneous headcount. Missing authoritative duration is unknown; qualitative requirements are excluded from numeric totals." };
}

/** One signed component ledger is the only numerical source for every effort summary. */
export function compareBaselines(a: BaselineSnapshot, b: BaselineSnapshot, metric: ComparisonMetric = "EXPECTED_EFFORT"): BaselineComparison {
  if (a.project.id !== b.project.id || a.baseline.projectId !== a.project.id || b.baseline.projectId !== b.project.id) {
    throw new Error("Baselines must belong to the same project.");
  }
  const ai = indexSnapshot(a, metric);
  const bi = indexSnapshot(b, metric);
  const lower = Math.min(a.baseline.snapshotSequence, b.baseline.snapshotSequence);
  const upper = Math.max(a.baseline.snapshotSequence, b.baseline.snapshotSequence);
  const changeContext = [...new Map([...a.changes, ...b.changes].filter(change => change.sequence > lower && change.sequence <= upper)
    .map(change => [key(change.changeSetId, String(change.sequence), change.scopeItemId ?? "", change.phaseId ?? ""), change])).values()];
  const contextByItem = new Map<string, Set<string>>();
  for (const change of changeContext) {
    if (change.scopeItemId) {
      if (!contextByItem.has(change.scopeItemId)) contextByItem.set(change.scopeItemId, new Set());
      contextByItem.get(change.scopeItemId)!.add(change.changeSetId);
    }
  }
  const legs: DeltaLeg[] = [];
  const components: ComponentDelta[] = [];
  const warnings: string[] = [];
  for (const id of new Set([...ai.items.keys(), ...bi.items.keys()])) {
    const before = ai.items.get(id);
    const after = bi.items.get(id);
    if (before?.nodeType !== "WORK_PACKAGE" && after?.nodeType !== "WORK_PACKAGE") continue;
    const storedQuotedOnly = metric === "QUOTED_EFFORT" && (invalidQuotedTotal(before?.estimate) || invalidQuotedTotal(after?.estimate));
    if (storedQuotedOnly) {
      for (const [item, snapshot] of [[before, a], [after, b]] as const) {
        if (invalidQuotedTotal(item?.estimate)) warnings.push(`Baseline ${snapshot.baseline.name}, work package ${item!.code ?? id}, estimate revision ${item!.estimate!.revisionId}: stored quoted effort does not equal expected effort plus contingency plus commercial buffer. This work package is compared using stored quoted totals on both sides; component breakdown and cause attribution are unavailable. Historical rows are unchanged.`);
      }
    }
    const ac = new Map(comparisonComponents(before?.estimate, metric, storedQuotedOnly).map(component => [component.key, component]));
    const bc = new Map(comparisonComponents(after?.estimate, metric, storedQuotedOnly).map(component => [component.key, component]));
    const causes = storedQuotedOnly ? [] : estimateCauses(before?.estimate, after?.estimate);
    for (const componentKey of new Set([...ac.keys(), ...bc.keys()])) {
      const ca = ac.get(componentKey);
      const cb = bc.get(componentKey);
      const pairId = key(id, componentKey);
      const pairLegs: DeltaLeg[] = [];
      for (const [item, component, index, side] of [[before, ca, ai, "A"], [after, cb, bi, "B"]] as const) {
        if (!item?.estimate || !component) continue;
        const machines = item.dimensions.filter(dimension => dimension.key.toLowerCase() === "machine").sort((x, y) => x.valueId.localeCompare(y.valueId));
        if (machines.length > 1) warnings.push(`Work package ${item.code ?? item.id} has multiple Machine values. Its complete amount is shown once in a combined Machine bucket; no allocation between machines is implied.`);
        const leg: DeltaLeg = { id: key(side, id, componentKey), pairId, side, scopeItemId: id, scopeRevisionId: item.revisionId,
          estimateId: item.estimate.id, estimateRevisionId: item.estimate.revisionId, componentKey, componentLabel: component.label,
          category: component.category, amount: amount(component.hours), signedAmount: signed(component.hours, side), code: item.code,
          title: item.title, path: index.paths.get(id)!, ancestorIds: index.ancestors.get(id)!, departmentId: item.departmentId ?? null, discipline: item.discipline,
          machine: machines.length ? { id: key(...machines.map(machine => machine.valueId)), label: machines.map(machine => machine.label).join(" + ") } : null,
          tags: item.tags, modelFamilyKey: item.estimate.modelFamilyKey, modelName: item.estimate.modelName,
          changeSetIds: [...new Set([id, ...(ai.ancestors.get(id) ?? []), ...(bi.ancestors.get(id) ?? [])]
            .flatMap(scopeId => [...(contextByItem.get(scopeId) ?? [])]))] };
        legs.push(leg); pairLegs.push(leg);
      }
      const beforeAmount = ca ? amount(ca.hours) : zero;
      const afterAmount = cb ? amount(cb.hours) : zero;
      const delta = difference(afterAmount, beforeAmount);
      const numericalDriver = driver(before, after, ca, cb, causes, delta);
      if (numericalDriver === "STORED_VALUE_CHANGE") warnings.push(`Stored component ${componentKey} changed for ${after?.code ?? before?.code ?? id} without a model, lookup, input, or override difference; inspect its immutable revisions.`);
      components.push({ id: pairId, scopeItemId: id, componentKey, label: (cb ?? ca)!.label, before: beforeAmount, after: afterAmount,
        delta, classification: !ca ? "ADDED" : !cb ? "REMOVED" : decimal(delta).isZero() ? "UNCHANGED" : "VALUE_CHANGED",
        driver: numericalDriver, causes, legIds: pairLegs.map(leg => leg.id) });
    }
  }
  const totalA = sum(a.items.flatMap(item => item.estimate ? [storedMetric(item.estimate, metric)] : []));
  const totalB = sum(b.items.flatMap(item => item.estimate ? [storedMetric(item.estimate, metric)] : []));
  const delta = difference(totalB, totalA);
  const ledgerTotal = sum(legs.map(leg => leg.signedAmount));
  if (!decimal(totalA).equals(storedMetric(a.baseline.totals, metric)) || !decimal(totalB).equals(storedMetric(b.baseline.totals, metric))) {
    throw new Error("Baseline summary totals do not match exact estimate membership.");
  }
  const legsByScope = new Map<string, DeltaLeg[]>();
  for (const leg of legs) {
    for (const scopeId of [leg.scopeItemId, ...leg.ancestorIds]) {
      if (!legsByScope.has(scopeId)) legsByScope.set(scopeId, []);
      legsByScope.get(scopeId)!.push(leg);
    }
  }
  const items = [...new Set([...ai.items.keys(), ...bi.items.keys()])].map(scopeItemId => {
    const before = ai.items.get(scopeItemId);
    const after = bi.items.get(scopeItemId);
    const nodeType = (after ?? before)!.nodeType;
    const itemLegs = legsByScope.get(scopeItemId) ?? [];
    const totals = summarize(scopeItemId, (after ?? before)!.title, itemLegs);
    return { scopeItemId, nodeType, before: before ?? null, after: after ?? null,
      beforePath: ai.paths.get(scopeItemId) ?? null, afterPath: bi.paths.get(scopeItemId) ?? null,
      classifications: scopeClassifications(before, after), estimateChanges: estimateChanges(before?.estimate, after?.estimate),
      beforeAmount: totals.before, afterAmount: totals.after, delta: totals.delta, legIds: totals.legIds };
  });
  const byPair = new Map(components.map(component => [component.id, component]));
  const drivers = groupLegs(legs, leg => ({ id: byPair.get(leg.pairId)!.driver, label: byPair.get(leg.pairId)!.driver.replaceAll("_", " ") }))
    .sort((x, y) => decimal(y.delta).abs().comparedTo(decimal(x.delta).abs()));
  const tagDefinitions = new Map(legs.flatMap(leg => leg.tags.map(tag => [tag.id, tag] as const)));
  const changeSets = [...new Map(changeContext.map(change => [change.changeSetId, change])).values()].map(change => summarize(
    change.changeSetId, `${change.code ?? change.changeSetId} · ${change.reasonCode}`, legs.filter(leg => leg.changeSetIds.includes(change.changeSetId)),
    "NON_ADDITIVE", change.customerExplanation ?? change.internalReason));
  const codeMembers = (snapshot: BaselineSnapshot) => {
    const codes = new Map<string, string[]>();
    for (const item of snapshot.items) {
      if (item.code) codes.set(item.code, [...(codes.get(item.code) ?? []), item.id].sort());
    }
    return codes;
  };
  const codesA = codeMembers(a);
  const codesB = codeMembers(b);
  for (const code of new Set([...codesA.keys(), ...codesB.keys()])) {
    const membersA = codesA.get(code) ?? [];
    const membersB = codesB.get(code) ?? [];
    if (membersA.length > 1 || membersB.length > 1) warnings.push(`Code ${code} is ambiguous because it labels multiple stable scope items in a baseline. Use stable identity and full paths.`);
    if (membersA.length && membersB.length && canonical(membersA) !== canonical(membersB)) {
      warnings.push(`Code ${code} identifies different stable scope in A and B. Code-based comparison is unsafe; use the stable identity and both paths.`);
    }
  }
  const phasesA = new Map(a.phases.map(phase => [phase.id, phase]));
  const phasesB = new Map(b.phases.map(phase => [phase.id, phase]));
  return {
    project: b.project, baselineA: a.baseline, baselineB: b.baseline, metric, totalA, totalB, delta, ledgerTotal,
    reconciled: decimal(delta).equals(ledgerTotal), legs, components, items,
    summaries: {
      // A node that is a group on either side is a branch, named by its group-side path (ADR-055 §5, N8b).
      hierarchy: items.filter(isBranch).map(item => ({ id: item.scopeItemId,
        label: `${(branchSide(item) === "after" ? item.afterPath : item.beforePath)!}${retypeMark(item) ? ` (${retypeMark(item)})` : ""}`, before: item.beforeAmount, after: item.afterAmount, delta: item.delta,
        legIds: item.legIds, mode: "ADDITIVE", note: retypeMark(item)
          ? "This branch is a group in one baseline and a work package in the other: the group side includes its descendants, the other side is the work package's own estimate. Nested branch totals overlap and must not be added together."
          : "Each branch includes its descendants; nested branch totals overlap and must not be added together." })),
      drivers, disciplines: groupLegs(legs, leg => ({ id: leg.departmentId ?? leg.discipline ?? "UNASSIGNED", label: leg.discipline ?? UNASSIGNED_DEPARTMENT }))
        .map(row => (row.id === "UNASSIGNED" || !isDepartmentId(a, b, row.id) ? row : { ...row, ...vocabularySummaryLabels(a, b, "departments", row.id) })),
      machines: groupLegs(legs, leg => ({ id: leg.machine?.id ?? "UNASSIGNED", label: leg.machine?.label ?? "Unassigned machine" })).map(row => ({ ...row, ...vocabularySummaryLabels(a, b, "machines", row.id) })),
      tags: [...tagDefinitions].map(([id, tag]) => ({ ...summarize(id, `${tag.category}: ${tag.name}`, legs.filter(leg => leg.tags.some(row => row.id === id)), "NON_ADDITIVE", "Tags overlap. This is a filtered view, not an additive share or removable saving."), ...vocabularySummaryLabels(a, b, "tags", id) })),
      profiles: groupLegs(legs, leg => ({ id: leg.modelFamilyKey, label: leg.modelName })), changeSets,
    },
    phaseLedger: phaseLedger(a, b, metric), resourceLedger: resourceLedger(a, b),
    phaseChanges: [...new Set([...phasesA.keys(), ...phasesB.keys()])].map(phaseId => ({ phaseId,
      before: phasesA.get(phaseId) ?? null, after: phasesB.get(phaseId) ?? null,
      classification: !phasesA.has(phaseId) ? "ADDED" : !phasesB.has(phaseId) ? "REMOVED" : phasesA.get(phaseId)!.revisionId === phasesB.get(phaseId)!.revisionId ? "UNCHANGED" : "MODIFIED" })),
    changeContext, warnings: [...new Set(warnings)],
  };
}
