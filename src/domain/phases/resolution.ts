import type { WorkspacePhase } from "@/contracts/scope-workspace";

export type BaselinePhaseResolutionMode = "LEGACY_PINNED" | "CAPTURED_PHASE";
export type PhaseResolutionContext =
  | { mode: "WORKING" | "CAPTURED_PHASE"; phases: ReadonlyMap<string, WorkspacePhase> }
  | { mode: "LEGACY_PINNED"; revisions: ReadonlyMap<string, WorkspacePhase> };

/** Saved pins are evidence. Only the explicit context decides their interpretation. */
export function resolvePhase(context: PhaseResolutionContext, phaseId: string, savedRevisionId: string): WorkspacePhase {
  const phase = context.mode === "LEGACY_PINNED" ? context.revisions.get(savedRevisionId) : context.phases.get(phaseId);
  if (!phase || phase.id !== phaseId) throw new Error(`Phase resolution integrity error: missing phase ${phaseId} in ${context.mode} context.`);
  return phase;
}

export function phaseResolutionLabel(mode: BaselinePhaseResolutionMode | undefined): string {
  return mode === "CAPTURED_PHASE" ? "Phases follow current version" : "Captured before phase-follow (saved phase versions)";
}
