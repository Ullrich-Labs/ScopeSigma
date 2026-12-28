import Decimal from "decimal.js";
import { significantDecimal } from "@/shared/decimal-text";
import type { EditingAllocation, EditingEstimateValues, EditingModel, EditingSnapshot } from "@/contracts/editing";

export function defaultCalculatorId(snapshot: EditingSnapshot): string {
  const estimates = snapshot.items.flatMap(item => item.estimate ? [item.estimate] : []);
  const latest = Math.max(...estimates.map(estimate => estimate.projectSequence));
  const ids = new Set(estimates.filter(estimate => estimate.projectSequence === latest).map(estimate => estimate.values.modelVersionId));
  const id = ids.size === 1 ? [...ids][0] : undefined;
  return snapshot.models.some(model => model.id === id && model.editable) ? id! : "";
}

export function autoAllocation(snapshot: EditingSnapshot, model?: EditingModel): EditingAllocation | null {
  const targets = model?.allocationTargets.filter(target => target.policy !== "NONE") ?? [];
  const target = targets.find(target => target.policy === "REQUIRED") ?? targets[0];
  const phase = snapshot.phases.find(phase => phase.isCurrent);
  return model?.editable && target && phase ? { allocationTargetKey: target.key, phaseId: phase.id, phaseRevisionId: phase.revisionId, hours: "0", sortOrder: 0 } : null;
}

export function directFollowHours(text: unknown, previous: string): string {
  if (typeof text !== "string" || !/^\d+(?:\.\d+)?$/.test(text)) return previous;
  try { return new Decimal(text).isFinite() && new Decimal(text).gte(0) ? text : previous; } catch { return previous; }
}

export function followPreviewDraft(values: EditingEstimateValues, follow: boolean, expected: string | null): EditingEstimateValues | null {
  if (!follow || values.allocations.length !== 1 || expected === null) return null;
  const row = values.allocations[0]!;
  try {
    if (new Decimal(expected).eq(row.hours)) return null;
    // #925: the preview's stored-precision text ("355.500000") is shown with its significant digits only.
    return { ...values, allocations: [{ ...row, hours: significantDecimal(expected) }] };
  } catch { return null; }
}

export function keepsAllocationFollow(follow: boolean, action: "hours" | "add" | "remove" | "target" | "phase"): boolean {
  return follow && (action === "target" || action === "phase");
}
