import type { BaselineComparison, BaselineChangeContext, ComponentDelta, DeltaSummary, ScopeItemDelta, ResourceSummary } from "@/contracts/baseline-delta";
import { phaseDurationLabel } from "@/features/editing/phase-duration";
import type { WorkspacePhase } from "@/contracts/scope-workspace";
import { customerLabel } from "@/shared/plain-language";
import { branchSide, isWorkPackage, retypeMark } from "@/domain/delta/branch-rows";
import { allocationLabel, plainLabel, reasonLabel } from "@/shared/plain-language";

export interface SummaryPresentation { label: string; note?: string; search: string; savedState?: number }
/** Index once per comparison; row-object keys keep identical IDs in different groups distinct. */
export function summaryPresentations(comparison: BaselineComparison): Map<DeltaSummary, SummaryPresentation> {
  const tags = new Map(comparison.legs.flatMap(leg => leg.tags.map(tag => [tag.id, tag] as const)));
  const changes = new Map<string, BaselineChangeContext>();
  // Identify each Change Set by its latest save in this comparison, regardless of context order.
  for (const change of comparison.changeContext) {
    const previous = changes.get(change.changeSetId);
    if (!previous || change.sequence > previous.sequence) changes.set(change.changeSetId, change);
  }
  const phaseLegs = new Map(comparison.phaseLedger.legs.map(leg => [leg.id, leg]));
  const result = new Map<DeltaSummary, SummaryPresentation>();
  const add = (row: DeltaSummary, label: string, extra = "", savedState?: number) => result.set(row, { label, note: row.note,
    ...(savedState === undefined ? {} : { savedState }),
    search: [label, savedState === undefined ? "" : `Saved state ${savedState}`, row.note ?? "", row.label, row.id, extra].join(" ") });
  for (const [group, rows] of Object.entries(comparison.summaries)) for (const row of rows) {
    let label = row.label;
    if (group === "drivers") label = plainLabel(row.id);
    const change = group === "changeSets" ? changes.get(row.id) : undefined;
    if (group === "changeSets") {
      if (change) {
        label = `${change.code ?? "Unlabelled Change Set"} · ${reasonLabel(change.reasonCode)}`;
      } else label = "Change Set";
    }
    if (group === "tags") {
      const tag = tags.get(row.id);
      label = tag ? `${customerLabel(tag.category)}: ${tag.name}` : row.label;
    }
    add(row, label, change ? changeContextSearchText(change) : "", change?.code === null ? change.sequence : undefined);
  }
  for (const row of comparison.phaseLedger.summaries) {
    const leg = row.legIds.flatMap(id => phaseLegs.get(id) ? [phaseLegs.get(id)!] : []).at(-1);
    add(row, leg ? `${leg.phaseName} · ${allocationLabel(leg.target)}` : row.label);
  }
  return result;
}
/** Group-side path plus the retype mark, matching the evidence report's hierarchy rows (ADR-055 §5, N8b). */
export const branchLabel = (item: ScopeItemDelta) => `${(branchSide(item) === "after" ? item.afterPath : item.beforePath) ?? ""}${retypeMark(item) ? ` (${retypeMark(item)})` : ""}`;
/** Capitalised retype mark for the structure-changes table, or null. */
export const retypeLabel = (item: ScopeItemDelta) => { const mark = retypeMark(item); return mark ? mark.charAt(0).toUpperCase() + mark.slice(1) : null; };
/** Scope items behind a branch filter in either baseline, including retypes and WPs without estimate legs. */
export function branchScopeIds(legs: BaselineComparison["legs"], branch: string, items: readonly ScopeItemDelta[] = []) {
  const ids = new Set(legs.filter(leg => leg.ancestorIds.includes(branch) || leg.scopeItemId === branch).map(leg => leg.scopeItemId));
  const scopes = new Map(items.map(item => [item.scopeItemId, item]));
  for (const item of items.filter(isWorkPackage)) {
    if (ids.has(item.scopeItemId)) continue;
    for (const side of ["before", "after"] as const) {
      let scope = item[side];
      while (scope) {
        if (scope.id === branch) { ids.add(item.scopeItemId); break; }
        scope = scope.parentId ? scopes.get(scope.parentId)?.[side] ?? null : null;
      }
    }
  }
  return ids;
}
export const summaryLabel = (row: DeltaSummary, comparison: BaselineComparison) => summaryPresentations(comparison).get(row)?.label ?? row.label;

export const scopeSearchText = (item: ScopeItemDelta) => [item.before?.code, item.after?.code, item.before?.title, item.after?.title, item.beforePath, item.afterPath,
  retypeLabel(item), ...item.classifications, ...item.classifications.map(plainLabel), ...item.estimateChanges, ...item.estimateChanges.map(plainLabel)].filter(Boolean).join(" ");
export const componentSearchText = (row: ComponentDelta) => [row.label, row.componentKey, row.classification, plainLabel(row.classification), row.driver, plainLabel(row.driver), ...row.causes, ...row.causes.map(plainLabel)].join(" ");
export const changeContextSearchText = (row: BaselineChangeContext) => [row.code, row.reasonCode, reasonLabel(row.reasonCode), row.sourceType, plainLabel(row.sourceType), row.internalReason, row.customerExplanation, row.sourceReference].filter(Boolean).join(" ");

export const resourceSearchText = (row: ResourceSummary, label: string, annotations: ReadonlyMap<string, PhaseAnnotationLabels> = new Map()) => [label, row.label, ...row.beforePhaseAnnotations, ...row.afterPhaseAnnotations, ...[...row.beforePhaseAnnotations, ...row.afterPhaseAnnotations].map(text => annotations.get(text)?.label ?? text)].join(" ");

/** Linear in rows and their legs; display labels never alter export labels or row boundaries. */
export function resourceLabels(comparison: Pick<BaselineComparison, "resourceLedger">): Map<string, string> {
  const legs = new Map(comparison.resourceLedger.legs.map(leg => [leg.id, leg]));
  const buckets = new Map<string, Array<{ id: string; sides: Set<string> }>>();
  const contexts = new Map<string, { phases: Set<string | null>; resources: Set<string>; revisions: Set<string | null> }>();
  for (const row of comparison.resourceLedger.summaries) {
    const rowLegs = row.legIds.flatMap(id => legs.get(id) ? [legs.get(id)!] : []);
    const last = rowLegs.at(-1);
    const label = last ? `${last.resourceName} · ${last.phaseName ?? "No phase"}` : "Resource · No phase";
    if (!buckets.has(label)) { buckets.set(label, []); contexts.set(label, { phases: new Set(), resources: new Set(), revisions: new Set() }); }
    buckets.get(label)!.push({ id: row.id, sides: new Set(rowLegs.map(leg => leg.side)) });
    const context = contexts.get(label)!;
    for (const leg of rowLegs) { context.phases.add(leg.phaseId); context.resources.add(leg.resourceTypeId); context.revisions.add(leg.phaseRevisionId); }
  }
  const result = new Map<string, string>();
  for (const [label, rows] of buckets) {
    const context = contexts.get(label)!;
    const changed = context.phases.size === 1 && context.resources.size === 1 && context.revisions.size > 1;
    rows.forEach((row, index) => {
      const side = row.sides.size === 1 ? `; baseline ${[...row.sides][0]}` : "";
      result.set(row.id, rows.length === 1 ? label : `${label} (${changed ? "phase changed between baselines" : "separate resource or phase"}${side}; row ${index + 1})`);
    });
  }
  return result;
}
export const resourceDemandNote = "Resource FTE and resource hours are separate from estimate hours. Phases that follow each other do not mean people work at the same time. Resource hours need phase dates (or a saved duration) to calculate. Needs without an FTE percentage are left out of numeric totals.";


interface PhaseAnnotationLabels {
  label: string;
  technical: string;
}

function phaseAnnotationLabel(phase: WorkspacePhase): PhaseAnnotationLabels {
  const label = `${phase.name} · ${phaseDurationLabel(phase.workingDurationMinutes)} · ${phase.startDate ?? "No start date"} → ${phase.finishDate ?? "No finish date"}`;
  return { label, technical: `${label} · Phase revision ${phase.revisionNumber}` };
}
/** Resolve exact saved phases from structured data; never rewrite a name within annotation text. */
export function phaseAnnotationLabels(comparison: BaselineComparison): Map<string, PhaseAnnotationLabels> {
  const phases = new Map<string, WorkspacePhase>();
  const add = (phase: WorkspacePhase | null) => { if (phase) phases.set(phase.revisionId, phase); };
  for (const change of comparison.phaseChanges) { add(change.before); add(change.after); }
  for (const change of comparison.items) for (const item of [change.before, change.after]) if (item) {
    for (const resource of item.resources) add(resource.phase);
    for (const allocation of item.estimate?.allocations ?? []) add(allocation.phase);
  }
  const labels = new Map<string, PhaseAnnotationLabels>();
  for (const leg of [...comparison.phaseLedger.legs, ...comparison.resourceLedger.legs]) {
    const phase = leg.phaseRevisionId ? phases.get(leg.phaseRevisionId) : undefined;
    if (phase) labels.set(leg.phaseAnnotation, phaseAnnotationLabel(phase));
  }
  return labels;
}
