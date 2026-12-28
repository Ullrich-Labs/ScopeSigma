import type { BaselineComparison, DeltaSummary } from "@/contracts/baseline-delta";
import { isWorkPackage } from "./branch-rows";

const cell = (value: string | number | null) => String(value ?? "—")
  .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
  .replaceAll("!", "\\!").replaceAll("|", "\\|").replace(/[\r\n]+/g, " ");
const row = (values: Array<string | number | null>) => `| ${values.map(cell).join(" | ")} |`;

function summaries(title: string, rows: DeltaSummary[]): string[] {
  return [`## ${title}`, "", row(["Summary", "A h", "B h", "Delta h", "Mode", "Exact ledger leg IDs"]),
    "| --- | ---: | ---: | ---: | --- | --- |",
    ...rows.map(summary => row([summary.label, summary.before, summary.after, summary.delta, summary.mode, summary.legIds.join("; ")])), ""];
}

/** A factual export from the same comparison and ledger used by the UI. This is not a backup. */
export function renderBaselineReport(comparison: BaselineComparison): string {
  const c = comparison;
  return [
    `# Baseline / Delta Report — ${cell(c.project.code)} ${cell(c.project.name)}`, "",
    "This report contains immutable baseline facts and exact signed contributions. It is a report, not a database backup.", "",
    `Project identity: ${c.project.id}`, `Metric: ${c.metric}`, "",
    row(["Baseline", "Name / version", "Identity", "Snapshot sequence", "Created", "Recorded name / phase resolution", "Stored metric h"]),
    "| --- | --- | --- | ---: | --- | --- | ---: |",
    ...([c.baselineA, c.baselineB] as const).map((baseline, index) => row([index === 0 ? "A" : "B",
      `${baseline.name} / ${baseline.versionLabel ?? "—"}`, baseline.id, baseline.snapshotSequence, baseline.createdAt,
      `${baseline.actorName} / ${baseline.phaseResolutionMode ?? "LEGACY_PINNED"}`, index === 0 ? c.totalA : c.totalB])), "",
    "## Exact reconciliation", "",
    `Stored B ${c.totalB} h − stored A ${c.totalA} h = ${c.delta} h.`,
    `Sum of signed component legs = ${c.ledgerTotal} h. Reconciliation: ${c.reconciled ? "PASS" : "FAIL"}.`,
    "Each A leg is negative; each B leg is positive. Values come from exact stored revisions. No estimate is recalculated for this comparison.", "",
    ...summaries("Exclusive numerical drivers", c.summaries.drivers),
    "Concurrent model, lookup, input, and override changes are labels, not invented causal amounts. Combined changes belong to one numerical driver.", "",
    ...summaries("Hierarchy branches", c.summaries.hierarchy),
    "Nested branches overlap. Each branch independently reconciles to its listed legs; do not add parent and child totals. Moves route old values to old branches and new values to new branches.", "",
    ...summaries("Departments/Expertise", c.summaries.disciplines),
    ...summaries("Machines", c.summaries.machines),
    ...summaries("Calculator profiles", c.summaries.profiles),
    ...summaries("Tags — NON_ADDITIVE", c.summaries.tags),
    "Tags can overlap. These filtered values cannot be added into the project total or described as removable savings.", "",
    ...summaries("Change Sets — descriptive, NON_ADDITIVE", c.summaries.changeSets),
    "Several intervening Change Sets may describe the same paired contribution. Their values are not independent causal amounts.", "",
    ...c.summaries.changeSets.map(summary => `- ${cell(summary.label)}: ${cell(summary.note ?? "")}`), "",
    "## Scope identity and structural changes", "",
    row(["Stable identity", "Type", "Classifications", "A code/path", "B code/path", "A h", "B h", "Delta h", "Estimate changes"]),
    "| --- | --- | --- | --- | --- | ---: | ---: | ---: | --- |",
    ...c.items.map(item => row([item.scopeItemId,
      item.before && item.after && item.before.nodeType !== item.after.nodeType ? `${item.before.nodeType} → ${item.after.nodeType}` : item.nodeType,
      item.classifications.join(", "), item.beforePath, item.afterPath,
      item.beforeAmount, item.afterAmount, item.delta, item.estimateChanges.join(", ")])), "",
    "## Paired component changes", "",
    row(["Work package", "Component key", "Label", "Classification", "A h", "B h", "Delta h", "Exclusive driver", "Concurrent labels", "Ledger leg IDs"]),
    "| --- | --- | --- | --- | ---: | ---: | ---: | --- | --- | --- |",
    ...c.components.map(component => row([component.scopeItemId, component.componentKey, component.label, component.classification,
      component.before, component.after, component.delta, component.driver, component.causes.join(", "), component.legIds.join("; ")])), "",
    "## Stored estimate basis", "",
    "Both sides show the model, lookup versions, override, and validated inputs owned by the exact baseline estimate revision. Missing estimates remain explicit.", "",
    row(["Side", "Stable work package / path", "Estimate revision", "Model / version / identity", "Lookup names / versions / identities", "Override summary", "Validated input JSON"]),
    "| --- | --- | --- | --- | --- | --- | --- |",
    ...c.items.filter(item => isWorkPackage(item) && (item.before?.estimate || item.after?.estimate)).flatMap(item =>
      (["A", "B"] as const).map(side => {
        const scope = side === "A" ? item.before : item.after;
        const estimate = scope?.estimate;
        const path = side === "A" ? item.beforePath : item.afterPath;
        return row([side, `${item.scopeItemId} / ${path ?? "Absent"}`, estimate?.revisionId ?? (scope?.nodeType === "GROUP" ? "No estimate (group in this baseline)" : "No estimate"),
          estimate ? `${estimate.modelName} / ${estimate.modelVersion} / ${estimate.modelVersionId}` : null,
          estimate ? estimate.lookups.map(lookup => `${lookup.name} / ${lookup.version} / ${lookup.id}`).join("; ") || "None" : null,
          estimate ? estimate.overrideSummary ?? "None" : null, estimate ? JSON.stringify(estimate.inputs) : null]);
      })), "",
    "## Canonical effort ledger", "",
    row(["Leg ID", "Side", "Stable work package", "Scope revision", "Estimate identity", "Estimate revision", "Component", "Category", "Code", "Path", "Stored h", "Signed h"]),
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | ---: | ---: |",
    ...c.legs.map(leg => row([leg.id, leg.side, leg.scopeItemId, leg.scopeRevisionId, leg.estimateId, leg.estimateRevisionId,
      leg.componentKey, leg.category, leg.code, leg.path, leg.amount, leg.signedAmount])), "",
    "## Phase revision changes", "",
    row(["Stable phase", "Classification", "A name", "A revision", "B name", "B revision"]),
    "| --- | --- | --- | --- | --- | --- |",
    ...c.phaseChanges.map(phase => row([phase.phaseId, phase.classification, phase.before?.name ?? null,
      phase.before?.revisionId ?? null, phase.after?.name ?? null, phase.after?.revisionId ?? null])), "",
    ...summaries("Separate phase allocation ledger", c.phaseLedger.summaries),
    c.phaseLedger.reason ?? "", "",
    row(["Leg ID", "Side", "Work package", "Estimate revision", "Target", "Phase", "Effective phase revision", "Stored h", "Signed h", "Saved phase revision", "Mode", "Effective context"]),
    "| --- | --- | --- | --- | --- | --- | --- | ---: | ---: | --- | --- | --- |",
    ...c.phaseLedger.legs.map(leg => row([leg.id, leg.side, leg.scopeItemId, leg.estimateRevisionId, leg.target,
      `${leg.phaseName} (${leg.phaseId})`, leg.phaseRevisionId, leg.amount, leg.signedAmount, leg.savedPhaseRevisionId, leg.phaseResolutionMode, leg.phaseAnnotation])), "",
    "## Separate resource demand ledger", "", c.resourceLedger.note, "",
    row(["Resource / phase", "A FTE", "B FTE", "Delta FTE", "A demand h", "B demand h", "Delta demand h", "Ledger leg IDs"]),
    "| --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |",
    ...c.resourceLedger.summaries.map(summary => row([summary.label, summary.beforeUnits, summary.afterUnits, summary.deltaUnits,
      summary.beforeHours ?? "Unknown", summary.afterHours ?? "Unknown", summary.deltaHours ?? "Unknown", summary.legIds.join("; ")])), "",
    "### Legacy pinning effect bridge (non-authoritative companions)", "",
    "L_A + E_A + (C_B − C_A) − E_B = L_B. Pre-A pinning effects do not identify an interval Change Set.", "",
    row(["Resource / phase", "A context", "B context", "L_A h", "E_A h", "Real change h", "E_B h", "L_B h", "Reconciled"]),
    "| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | --- |",
    ...c.resourceLedger.summaries.map(s => row([s.label, s.beforePhaseAnnotations.join("; "), s.afterPhaseAnnotations.join("; "), s.beforeHours,
      s.beforePinningEffectHours, s.realChangeHours, s.afterPinningEffectHours, s.afterHours, s.bridgeReconciled === null ? "Unknown" : s.bridgeReconciled ? "PASS" : "FAIL"])), "",
    row(["Leg ID", "Side", "Work package", "Scope revision", "Resource", "Phase", "Effective phase revision", "Signed FTE", "Signed demand h", "Mode", "Saved pin", "Effective context", "Companion h", "Legacy pinning effect h"]),
    "| --- | --- | --- | --- | --- | --- | --- | ---: | ---: | --- | --- | --- | ---: | ---: |",
    ...c.resourceLedger.legs.map(leg => row([leg.id, leg.side, leg.scopeItemId, leg.scopeRevisionId, `${leg.resourceName} (${leg.resourceTypeId})`,
      leg.phaseName, leg.phaseRevisionId, leg.signedAssignmentUnits ?? "Qualitative", leg.signedResourceDemandHours ?? "Unknown", leg.phaseResolutionMode, leg.savedPhaseRevisionId, leg.phaseAnnotation, leg.companionDemandHours, leg.legacyPinningEffectHours])), "",
    "## Change context", "",
    row(["Sequence", "Change Set", "Reason", "Explanation", "Source", "Reference", "Affected scope / phase"]),
    "| ---: | --- | --- | --- | --- | --- | --- |",
    ...c.changeContext.map(change => row([change.sequence, `${change.code ?? ""} (${change.changeSetId})`, change.reasonCode,
      change.customerExplanation ?? change.internalReason, change.sourceType, change.sourceReference, change.scopeItemId ?? change.phaseId])), "",
    "## Warnings", "", ...(c.warnings.length ? c.warnings.map(warning => `- ${cell(warning)}`) : ["None."]), "",
  ].join("\n");
}
