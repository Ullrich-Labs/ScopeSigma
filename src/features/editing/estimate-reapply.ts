import { replaceEqualDeep } from "@tanstack/react-query";
import type { EditingEstimateValues, EditingSnapshot } from "@/contracts/editing";
import { normalizeDecimalInput } from "./decimal-drafts";
import { reapplyPhaseRows } from "./phase-reapply";

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function pertLinesSignature(value: unknown) {
  if (!Array.isArray(value)) return undefined;
  return JSON.stringify(value.map(line => {
    if (!record(line)) return line;
    return [typeof line.label === "string" ? line.label.trim() : line.label,
      ...[line.optimisticHours, line.mostLikelyHours, line.pessimisticHours]
        .map(hours => typeof hours === "string" ? normalizeDecimalInput(hours.trim()) : hours)];
  }));
}

function reapplyInputs(original: Record<string, unknown>, proposed: Record<string, unknown>, current: Record<string, unknown>) {
  const next = structuredClone(current);
  for (const key of new Set([...Object.keys(original), ...Object.keys(proposed)])) {
    if (JSON.stringify(original[key]) === JSON.stringify(proposed[key])) continue;
    if (key === "lines" && Array.isArray(proposed[key]) && pertLinesSignature(original[key]) === pertLinesSignature(proposed[key])) continue;
    if (!(key in proposed)) {
      delete next[key];
      continue;
    }
    if (key === "selectedEffortOverride" && record(original[key]) && record(proposed[key])) {
      if (!record(current[key])) {
        throw new Error("Someone removed the saved override while you were editing. Click Reload current, then turn the override back on if you still need it.");
      }
      next[key] = reapplyInputs(original[key], proposed[key], current[key]);
    } else {
      next[key] = structuredClone(proposed[key]);
    }
  }
  return next;
}

/** Used only after the user deliberately chooses reapply; never saves a mutation. */
export function reapplyEstimateProposal(original: EditingEstimateValues, proposed: EditingEstimateValues, current: EditingEstimateValues, phases: EditingSnapshot["phases"] = []): EditingEstimateValues {
  const next = structuredClone(current);
  const modelChanged = proposed.modelVersionId !== original.modelVersionId;
  if (modelChanged) {
    // Structural equality ignores JSON object key order, while retaining array order.
    if (current.modelVersionId !== original.modelVersionId || replaceEqualDeep(original.inputsJson, current.inputsJson) !== original.inputsJson) {
      throw new Error("Someone changed this estimate's calculator or inputs while you were editing. Your draft is still here: copy your changes, click Reload current, and choose the calculator again.");
    }
    // An explicit calculator replacement must carry its complete matching inputs
    // and lookup references, even if a subset happened to match the original.
    next.modelVersionId = proposed.modelVersionId;
    next.lookupSetVersionIds = [...proposed.lookupSetVersionIds];
    next.inputsJson = structuredClone(proposed.inputsJson);
  } else {
    if (current.modelVersionId !== original.modelVersionId) {
      throw new Error("Someone changed this estimate's calculator while you were editing. Click Reload current, choose the calculator you want, and re-enter your inputs.");
    }
    const originalLines = pertLinesSignature(original.inputsJson.lines);
    const proposedLines = pertLinesSignature(proposed.inputsJson.lines);
    const currentLines = pertLinesSignature(current.inputsJson.lines);
    if (proposedLines !== originalLines && currentLines !== originalLines && proposedLines !== currentLines) {
      throw new Error("Both you and someone else edited the PERT lines. Your draft is still here: copy your changes, click Reload current, and enter them again.");
    }
    next.inputsJson = reapplyInputs(original.inputsJson, proposed.inputsJson, current.inputsJson);
    if (JSON.stringify(original.lookupSetVersionIds) !== JSON.stringify(proposed.lookupSetVersionIds)) next.lookupSetVersionIds = [...proposed.lookupSetVersionIds];
  }
  // Allocation rows are a reviewed set, rather than independently merged values.
  if (JSON.stringify(original.allocations) !== JSON.stringify(proposed.allocations)) next.allocations = reapplyPhaseRows(original.allocations, proposed.allocations, phases);
  return next;
}
