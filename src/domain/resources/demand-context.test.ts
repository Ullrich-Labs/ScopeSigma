import { expect, it } from "vitest";
import {
  PHASE_DEMAND_HOURS_PER_WORKING_DAY,
  phaseDemandHours,
  resolvePhaseDemandDuration,
  resourcePhaseAnnotation,
} from "./demand-context";

it("keeps the saved phase revision in baseline annotation evidence", () => {
  expect(resourcePhaseAnnotation({ id: "phase", revisionId: "revision", revisionNumber: 3, name: "Implementation",
    code: null, startDate: "2026-01-01", finishDate: null, workingDurationMinutes: "480", calendarName: null }))
    .toBe("Implementation · r3 · 480 working min · 2026-01-01 → Undated");
  expect(resourcePhaseAnnotation(null)).toBe("No phase · Qualitative");
});

it("marks unknown duration and undated phases explicitly", () => {
  expect(resourcePhaseAnnotation({ id: "phase", revisionId: "revision", revisionNumber: 1, name: "Design",
    code: null, startDate: null, finishDate: "2026-02-01", workingDurationMinutes: null, calendarName: null }))
    .toBe("Design · r1 · Unknown working min · Undated → 2026-02-01");
});

it("derives demand hours from phase dates at 7.1 h/working day and updates when dates change", () => {
  expect(PHASE_DEMAND_HOURS_PER_WORKING_DAY).toBe("7.1");
  // 2026-11-02..2026-11-13 = 10 working days; dates supersede legacy stored workingDurationMinutes.
  const tenDays = { startDate: "2026-11-02", finishDate: "2026-11-13", workingDurationMinutes: "4800" };
  expect(resolvePhaseDemandDuration(tenDays)).toEqual({ minutes: "4260", source: "dates", workingDays: 10 });
  expect(phaseDemandHours("0.2", tenDays)).toBe("14.200000");
  expect(phaseDemandHours("2", tenDays)).toBe("142.000000");

  // Date change updates demand hours: 2026-11-02..2026-12-02 = 23 working days.
  const twentyThreeDays = { ...tenDays, finishDate: "2026-12-02" };
  expect(resolvePhaseDemandDuration(twentyThreeDays)).toEqual({ minutes: "9798", source: "dates", workingDays: 23 });
  expect(phaseDemandHours("0.2", twentyThreeDays)).toBe("32.660000");
});

it("falls back to stored working duration for undated legacy phases and returns null when neither exists", () => {
  const legacyUndated = { startDate: null, finishDate: null, workingDurationMinutes: "4800" };
  expect(resolvePhaseDemandDuration(legacyUndated)).toEqual({ minutes: "4800", source: "legacy", workingDays: null });
  expect(phaseDemandHours("0.2", legacyUndated)).toBe("16.000000");

  const partialDateLegacy = { startDate: "2026-11-02", finishDate: null, workingDurationMinutes: "9600" };
  expect(phaseDemandHours("0.2", partialDateLegacy)).toBe("32.000000");

  const neither = { startDate: null, finishDate: null, workingDurationMinutes: null };
  expect(resolvePhaseDemandDuration(neither)).toEqual({ minutes: null, source: "none", workingDays: null });
  expect(phaseDemandHours("0.2", neither)).toBeNull();
  expect(phaseDemandHours(null, { startDate: "2026-11-02", finishDate: "2026-11-13", workingDurationMinutes: null })).toBeNull();
  expect(phaseDemandHours("0.2", null)).toBeNull();
});
