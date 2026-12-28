import { endDateFromWorkingDays, phaseWorkingDays } from "@/domain/phases/working-days";

export type PhaseDurationDriver = "endDate" | "duration";

export interface PhaseDurationLinkState {
  durationText: string;
  lastEdited: PhaseDurationDriver;
  /** Increments when external date changes or rebases recompute durationText so NumericInput clears rejected text. */
  syncKey: number;
}

export interface PhaseDateLinkResult {
  state: PhaseDurationLinkState;
  startDate: string | null;
  finishDate: string | null;
}

function derivedDurationText(startDate: string | null, finishDate: string | null): string {
  if (!startDate || !finishDate) return "";
  try {
    return String(phaseWorkingDays(startDate, finishDate));
  } catch {
    return "";
  }
}

export function initialDurationLink(
  startDate: string | null,
  finishDate: string | null,
  syncKey = 0,
): PhaseDurationLinkState {
  return {
    durationText: derivedDurationText(startDate, finishDate),
    lastEdited: "endDate",
    syncKey,
  };
}

export function onStartDateEdited(
  state: PhaseDurationLinkState,
  finishDate: string | null,
  nextStartDate: string | null,
): PhaseDateLinkResult {
  if (!nextStartDate) {
    if (state.lastEdited === "duration") {
      return { state, startDate: null, finishDate };
    }
    return {
      state: { durationText: "", lastEdited: "endDate", syncKey: state.syncKey + 1 },
      startDate: null,
      finishDate,
    };
  }
  if (state.lastEdited === "duration") {
    if (state.durationText === "") {
      return { state, startDate: nextStartDate, finishDate: null };
    }
    if (/^\d+$/.test(state.durationText)) {
      const days = Number(state.durationText);
      if (Number.isSafeInteger(days) && days >= 1) {
        try {
          return {
            state,
            startDate: nextStartDate,
            finishDate: endDateFromWorkingDays(nextStartDate, days),
          };
        } catch {
          return { state, startDate: nextStartDate, finishDate };
        }
      }
    }
    return { state, startDate: nextStartDate, finishDate };
  }
  return {
    state: {
      durationText: derivedDurationText(nextStartDate, finishDate),
      lastEdited: "endDate",
      syncKey: state.syncKey + 1,
    },
    startDate: nextStartDate,
    finishDate,
  };
}

export function onEndDateEdited(
  state: PhaseDurationLinkState,
  startDate: string | null,
  nextFinishDate: string | null,
): PhaseDateLinkResult {
  return {
    state: {
      durationText: derivedDurationText(startDate, nextFinishDate),
      lastEdited: "endDate",
      syncKey: state.syncKey + 1,
    },
    startDate,
    finishDate: nextFinishDate,
  };
}

export function onDurationEdited(
  state: PhaseDurationLinkState,
  startDate: string | null,
  finishDate: string | null,
  nextText: string,
): PhaseDateLinkResult {
  const nextState: PhaseDurationLinkState = {
    durationText: nextText,
    lastEdited: "duration",
    syncKey: state.syncKey,
  };
  if (nextText === "") {
    return { state: nextState, startDate, finishDate: null };
  }
  if (!startDate || !/^\d+$/.test(nextText)) {
    return { state: nextState, startDate, finishDate };
  }
  const days = Number(nextText);
  if (!Number.isSafeInteger(days) || days < 1) {
    return { state: nextState, startDate, finishDate };
  }
  try {
    return {
      state: nextState,
      startDate,
      finishDate: endDateFromWorkingDays(startDate, days),
    };
  } catch {
    return { state: nextState, startDate, finishDate };
  }
}

export function endDateValidationError(startDate: string | null, finishDate: string | null): string | null {
  if (!startDate || !finishDate) return null;
  if (finishDate < startDate) return "End date cannot be before the start date.";
  try {
    phaseWorkingDays(startDate, finishDate);
    return null;
  } catch {
    return "Enter a valid date.";
  }
}

export function durationValidationError(
  text: string,
  lastEdited: PhaseDurationDriver,
  startDate: string | null,
): string | null {
  if (text === "") return null;
  if (!/^\d+$/.test(text)) return "Enter a whole number using digits 0–9 only.";
  const days = Number(text);
  if (days === 0 && lastEdited === "endDate") return null;
  if (!Number.isSafeInteger(days) || days < 1) return "Enter at least 1 working day.";
  if (!startDate) return "Set a start date first so the end date can be calculated.";
  try {
    endDateFromWorkingDays(startDate, days);
    return null;
  } catch {
    return "That duration pushes the end date past 9999-12-31. Enter fewer days.";
  }
}
