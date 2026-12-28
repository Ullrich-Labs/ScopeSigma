import type { EditingAllocation, EditingResourceAssignment, EditingScopeValues, EditingSnapshot } from "@/contracts/editing";
import { normalizeDecimalInput } from "./decimal-drafts";

function changedEntries<T extends object>(base: T, draft: T): Partial<T> {
  return Object.fromEntries(
    (Object.keys(draft) as Array<keyof T>)
      .filter(key => JSON.stringify(base[key]) !== JSON.stringify(draft[key]))
      .map(key => [key, draft[key]]),
  ) as Partial<T>;
}

type PhaseRow = EditingResourceAssignment | EditingAllocation;
function association(row: PhaseRow): string {
  return JSON.stringify("resourceTypeId" in row
    ? [row.resourceTypeId, row.phaseId, row.assignmentUnits === null ? null : normalizeDecimalInput(row.assignmentUnits)]
    : [row.allocationTargetKey, row.phaseId, normalizeDecimalInput(row.hours)]);
}

/** Reapply is an explicit new observation of phases for changed associations only. */
export function reapplyPhaseRows<T extends PhaseRow>(original: T[], proposed: T[], phases: EditingSnapshot["phases"]): T[] {
  const current = new Map(phases.filter(phase => phase.isCurrent).map(phase => [phase.id, phase.revisionId]));
  const unchanged = new Set(original.map(association));
  return proposed.map(row => unchanged.has(association(row)) || row.phaseId === null
    ? structuredClone(row)
    : { ...structuredClone(row), phaseRevisionId: current.get(row.phaseId) ?? row.phaseRevisionId });
}

export function reapplyScopeProposal(original: EditingScopeValues, proposed: EditingScopeValues, current: EditingScopeValues, phases: EditingSnapshot["phases"]): EditingScopeValues {
  const patch = changedEntries(original, proposed);
  if (patch.resourceAssignments) patch.resourceAssignments = reapplyPhaseRows(original.resourceAssignments, patch.resourceAssignments, phases);
  return { ...structuredClone(current), ...patch };
}
