import type { WorkspacePhase } from "@/contracts/scope-workspace";
import { decimal, fixedDecimal } from "@/domain/decimal";
import { phaseWorkingDays } from "@/domain/phases/working-days";

/** Productive hours per Mon–Fri working day used for phase-date resource demand (D-207). */
export const PHASE_DEMAND_HOURS_PER_WORKING_DAY = "7.1";

export type PhaseDemandSource = "dates" | "legacy" | "none";

export interface PhaseDemandDuration {
  /** Effective duration in minutes (exact decimal string), or null when neither dates nor stored duration exist. */
  minutes: string | null;
  /** Whether the duration came from phase dates, legacy stored working_duration_minutes, or neither. */
  source: PhaseDemandSource;
  /** Inclusive Mon–Fri working days when source === "dates". */
  workingDays: number | null;
}

export type PhaseDemandBasis = Pick<WorkspacePhase, "startDate" | "finishDate" | "workingDurationMinutes">;

/**
 * Resolves a phase's effective resource-demand duration (D-207):
 * 1. Both start and end dates set (valid, end >= start): Mon–Fri working days × 7.1 h/day.
 * 2. Undated legacy phase with stored workingDurationMinutes: read-only fallback to stored value.
 * 3. Neither: null (UI prompts to set phase dates).
 */
export function resolvePhaseDemandDuration(phase: PhaseDemandBasis | null): PhaseDemandDuration {
  if (!phase) return { minutes: null, source: "none", workingDays: null };
  if (phase.startDate && phase.finishDate) {
    try {
      const days = phaseWorkingDays(phase.startDate, phase.finishDate);
      if (days !== null) {
        return {
          minutes: decimal(String(days)).times(PHASE_DEMAND_HOURS_PER_WORKING_DAY).times(60).toFixed(),
          source: "dates",
          workingDays: days,
        };
      }
    } catch {
      // Fall through to legacy fallback if dates are invalid.
    }
  }
  if (phase.workingDurationMinutes !== null) {
    return { minutes: phase.workingDurationMinutes, source: "legacy", workingDays: null };
  }
  return { minutes: null, source: "none", workingDays: null };
}

export function demandHours(units: string | null, minutes: string | null): string | null {
  return units === null || minutes === null ? null : fixedDecimal(decimal(units).times(minutes).dividedBy(60), 6);
}

/**
 * Computes resource demand hours for a phase assignment (D-207):
 * working days × 7.1 h/day × FTE when phase dates are set; legacy stored working_duration_minutes fallback when undated; null otherwise.
 */
export function phaseDemandHours(units: string | null, phase: PhaseDemandBasis | null): string | null {
  if (units === null || !phase) return null;
  const resolved = resolvePhaseDemandDuration(phase);
  if (resolved.source === "dates" && resolved.workingDays !== null) {
    return fixedDecimal(decimal(units).times(resolved.workingDays).times(PHASE_DEMAND_HOURS_PER_WORKING_DAY), 6);
  }
  return demandHours(units, resolved.minutes);
}

export function resourcePhaseAnnotation(phase: WorkspacePhase | null): string {
  return phase ? `${phase.name} · r${phase.revisionNumber} · ${phase.workingDurationMinutes ?? "Unknown"} working min · ${phase.startDate ?? "Undated"} → ${phase.finishDate ?? "Undated"}` : "No phase · Qualitative";
}
