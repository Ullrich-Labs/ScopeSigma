import { decimal } from "@/domain/decimal";
import { phaseWorkingDays } from "@/domain/phases/working-days";
import { PHASE_DEMAND_HOURS_PER_WORKING_DAY, resolvePhaseDemandDuration, type PhaseDemandBasis } from "@/domain/resources/demand-context";
import { countLabel } from "@/shared/display-text";

// Eight hourly decimals are enough to recover every stored six-decimal minute value.
export const phaseDurationHourPlaces = 8;

export function phaseDurationHours(minutes: string): string {
  return minutes === "" ? "" : decimal(minutes).div(60).toDecimalPlaces(phaseDurationHourPlaces).toFixed();
}

/** Read-only historical working duration for baselines, refresh previews and legacy conflict views. */
export function phaseDurationLabel(minutes: string | null): string {
  return minutes === null ? "Working duration unknown" : `${phaseDurationHours(minutes)} working hours`;
}

/** Current-state phase duration in working days (Mon–Fri, inclusive), or "—" when a date is missing. */
export function formatPhaseWorkingDays(startDate: string | null, finishDate: string | null): string {
  try {
    const days = phaseWorkingDays(startDate, finishDate);
    return days === null ? "—" : countLabel(days, "working day", "working days");
  } catch {
    return "—";
  }
}

/** Current-state resource demand duration basis shown under demand hours in Scope (D-207). */
export function phaseDemandBasisLabel(phase: PhaseDemandBasis | null): string {
  const resolved = resolvePhaseDemandDuration(phase);
  if (resolved.source === "dates" && resolved.workingDays !== null) {
    return `${countLabel(resolved.workingDays, "working day", "working days")} × ${PHASE_DEMAND_HOURS_PER_WORKING_DAY} h/day`;
  }
  if (resolved.source === "legacy" && resolved.minutes !== null) {
    return `${phaseDurationHours(resolved.minutes)} h (legacy)`;
  }
  return "Set phase dates";
}

export function phaseDurationMinutes(hours: string): string {
  return hours === "" ? "" : decimal(hours).times(60).toDecimalPlaces(6).toFixed();
}

/** An accepted entry must reopen as the same number of hours. */
export function phaseDurationRoundTrips(hours: string, minutes: string): boolean {
  return hours === "" || decimal(phaseDurationHours(minutes)).eq(hours);
}
