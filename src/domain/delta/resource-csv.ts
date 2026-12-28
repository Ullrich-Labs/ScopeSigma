import type { BaselineComparison } from "@/contracts/baseline-delta";
import { csvCell } from "@/domain/workspace/calculation-review";
/** Export exact summaries and every leg, including non-authoritative companions. */
export function renderResourceCsv(c: BaselineComparison): string {
  const rows: unknown[][] = [
    ["Resource / phase", "A mode", "B mode", "A contexts", "B contexts", "A FTE", "B FTE", "A demand h", "A pinning effect h", "Real change h", "B pinning effect h", "B demand h", "Bridge reconciled", "Exact leg IDs"],
    ...c.resourceLedger.summaries.map(s => [s.label, c.baselineA.phaseResolutionMode ?? "LEGACY_PINNED", c.baselineB.phaseResolutionMode ?? "LEGACY_PINNED",
      s.beforePhaseAnnotations.join("; "), s.afterPhaseAnnotations.join("; "), s.beforeUnits, s.afterUnits, s.beforeHours, s.beforePinningEffectHours, s.realChangeHours,
      s.afterPinningEffectHours, s.afterHours, s.bridgeReconciled, s.legIds.join("; ")]),
    [], ["Exact leg", "Side", "Scope revision", "Resource", "Phase", "Mode", "Saved pin", "Effective revision", "Effective context", "FTE", "Demand h", "Companion h", "Pinning effect h"],
    ...c.resourceLedger.legs.map(l => [l.id, l.side, l.scopeRevisionId, l.resourceName, l.phaseName, l.phaseResolutionMode, l.savedPhaseRevisionId, l.phaseRevisionId,
      l.phaseAnnotation, l.assignmentUnits, l.resourceDemandHours, l.companionDemandHours, l.legacyPinningEffectHours]),
  ];
  return "\uFEFF" + rows.map(row => row.map(value => csvCell(String(value ?? "Unknown"))).join(",")).join("\r\n") + "\r\n";
}
