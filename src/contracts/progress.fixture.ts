import type { ProgressEffortFigures, ProgressPhaseFigures, ProgressResponse, ProgressScopeRow } from "./progress";

/**
 * Typed route responses for building and testing the Progress tab (#792, redesigned by #1020). Synthetic, invented
 * numbers; the figures are internally consistent for today 2026-11-29 (status date 2026-11-20) so layouts and texts can
 * be checked, but they are not the output of `progressFigures`.
 */
const project = { id: "0193a8a0-0000-7000-8000-00000000a001", code: "DEMO-PROGRESS", name: "Synthetic progress demo" };
const baselines = [
  { id: "0193a8a0-0000-7000-8000-00000000b002", name: "Re-baseline after design", versionLabel: "v2", snapshotSequence: 48, createdAt: "2026-10-16T08:30:00.000Z" },
  { id: "0193a8a0-0000-7000-8000-00000000b001", name: "Contract baseline", versionLabel: "v1", snapshotSequence: 21, createdAt: "2026-08-28T14:05:00.000Z" },
];

function effort(plannedHours: string, spentHours: string, completedHours: string, completePercent: string | null,
  missing: { spent?: number; completion?: number; spentRecorded?: number; completionRecorded?: number; completionCalculated?: number } = {}): ProgressEffortFigures {
  return { plannedHours, spentHours, completedHours, completePercent,
    spentNotRecorded: missing.spent ?? 0, completionNotRecorded: missing.completion ?? 0,
    spentRecorded: missing.spentRecorded ?? 1, completionRecorded: missing.completionRecorded ?? 1, completionCalculated: missing.completionCalculated ?? 0 };
}

function row(scopeItemId: string, code: string, title: string, level: 1 | 2 | 3, parentId: string | null, hasChildren: boolean,
  figures: ProgressEffortFigures, status: ProgressScopeRow["status"], overHours: string | null = null): ProgressScopeRow {
  return { scopeItemId, code, title, level, parentId, hasChildren, ...figures, status, overHours };
}

const id = (suffix: string) => `0193a8a0-0000-7000-8000-0000000${suffix}`;

/** Build and software: a level 1 group with level 2 and level 3 rows that add up to the phase. */
const buildRows: ProgressScopeRow[] = [
  row(id("e0001"), "1", "Machine", 1, null, true, effort("780", "470", "351", "45", { spent: 1, completion: 2, spentRecorded: 5, completionRecorded: 4, completionCalculated: 1 }), "BEHIND", "119"),
  row(id("e0002"), "1.1", "Mechanical", 2, id("e0001"), true, effort("420", "300", "231", "55", { completion: 1, spentRecorded: 3, completionRecorded: 2 }), "NOT_JUDGED", "69"),
  row(id("e0003"), "1.1.1", "Frames and housings", 3, id("e0002"), false, effort("260", "200", "156", "60", { spentRecorded: 2, completionRecorded: 2 }), "NOT_JUDGED", "44"),
  row(id("e0004"), "1.1.2", "Conveyors", 3, id("e0002"), false, effort("160", "100", "75", "46.875", { completion: 1, spentRecorded: 1, completionRecorded: 0 }), "NO_COMPLETION"),
  row(id("e0005"), "1.2", "Software", 2, id("e0001"), true, effort("360", "170", "120", "33.333333333333333333", { spent: 1, completion: 1, spentRecorded: 2, completionRecorded: 2, completionCalculated: 1 }), "NOT_JUDGED", "50"),
  row(id("e0006"), "1.2.1", "Control software", 3, id("e0005"), false, effort("360", "170", "120", "33.333333333333333333", { spent: 1, completion: 1, spentRecorded: 2, completionRecorded: 2, completionCalculated: 1 }), "NOT_JUDGED", "50"),
];

const phases: ProgressPhaseFigures[] = [
  { phaseId: id("0c001"), name: "Design", code: "P1", sortOrder: 0, startDate: "2026-09-01", finishDate: "2026-10-15", scheduled: true,
    ...effort("320", "348", "320", "100", { spentRecorded: 4, completionRecorded: 4 }), elapsedPercent: "100", overHours: "28", status: "FINISHED",
    rows: [row(id("e0001"), "1", "Machine", 1, null, false, effort("320", "348", "320", "100", { spentRecorded: 4, completionRecorded: 4 }), "FINISHED", "28")] },
  { phaseId: id("0c002"), name: "Build and software", code: "P2", sortOrder: 1, startDate: "2026-10-16", finishDate: "2027-01-15", scheduled: true,
    ...effort("780", "470", "351", "45", { spent: 1, completion: 2, spentRecorded: 5, completionRecorded: 4, completionCalculated: 1 }), elapsedPercent: "38.461538461538461538",
    overHours: "119", status: "ON_TRACK", rows: buildRows },
  { phaseId: id("0c003"), name: "Verification", code: "P3", sortOrder: 2, startDate: "2027-01-16", finishDate: "2027-02-05", scheduled: true,
    ...effort("300", "0", "0", "0", { spentRecorded: 0, completionRecorded: 0 }), elapsedPercent: "0", overHours: null, status: "NOT_STARTED", rows: [] },
  { phaseId: id("0c004"), name: "Commissioning", code: "P4", sortOrder: 3, startDate: null, finishDate: null, scheduled: false,
    ...effort("152", "0", "0", "0", { spentRecorded: 0, completionRecorded: 0 }), elapsedPercent: null, overHours: null, status: "NOT_SCHEDULED", rows: [] },
  { phaseId: id("0c005"), name: "Warranty support", code: "P5", sortOrder: 4, startDate: "2027-02-08", finishDate: "2027-03-31", scheduled: true,
    ...effort("0", "0", "0", null, { spentRecorded: 0, completionRecorded: 0 }), elapsedPercent: "0", overHours: null, status: "NO_PLANNED_HOURS", rows: [] },
];

export const progressReadyFixture: ProgressResponse = {
  status: "READY", project, baselines, baseline: baselines[0]!,
  figures: {
    today: "2026-11-29",
    statusDate: "2026-11-20",
    contractType: null,
    contractCounts: { EFFORT_BASED: 5, FIXED_PRICE: 9, NOT_SET: 0 },
    nothingRecorded: false,
    totals: {
      ...effort("1552", "818", "671", "43.234536082474226804", { spent: 3, completion: 2, spentRecorded: 9, completionRecorded: 8, completionCalculated: 1 }),
      plannedByStatusDateHours: "693.04347826086956522", plannedByStatusDatePercent: "44.654863290004482295", scheduledCompletedHours: "671",
      scheduledCompletePercent: "47.928571428571428571", scheduledPlannedByPercent: "49.503105590062111801", undatedPlannedHours: "152", behindPlan: true,
      overForCompletedHours: "147",
      elapsedPercent: "56.329113924050632911", elapsedDays: 89, totalDays: 158, plannedStart: "2026-09-01", plannedFinish: "2027-02-05",
      forecastAtFinishHours: "1892.0059612518628912", forecastOverPlanHours: "340.0059612518628912", forecastOverPlanPercent: "21.907600596125186289",
      plannedWorkPackageCount: 14, recordableWorkPackageCount: 14,
    },
    phases,
    withoutPlanned: [
      { scopeItemId: id("0d001"), code: "2.7", title: "Safety PLC changes", lifecycleState: "ACTIVE", actualHours: "12", completionPercent: "20", reason: "ADDED_AFTER_BASELINE" },
      { scopeItemId: id("0d002"), code: "1.4", title: "Customer interface clarification", lifecycleState: "ACTIVE", actualHours: "3.5", completionPercent: null, reason: "NO_ESTIMATE_IN_BASELINE" },
      { scopeItemId: id("0d003"), code: "3.2", title: "Spare parts list", lifecycleState: "RETIRED", actualHours: null, completionPercent: null, reason: "NO_PHASE_SHARES_IN_BASELINE" },
    ],
    series: {
      planned: [
        { date: "2026-09-01", hours: "0" }, { date: "2026-10-16", hours: "320" },
        { date: "2027-01-16", hours: "1100" }, { date: "2027-02-06", hours: "1400" },
        { date: "2027-02-08", hours: "1400" }, { date: "2027-04-01", hours: "1400" },
      ],
      spent: [
        { date: "2026-09-20", hours: "120" }, { date: "2026-10-10", hours: "300" }, { date: "2026-10-30", hours: "520" },
        { date: "2026-11-20", hours: "818" }, { date: "2026-11-29", hours: "818" },
      ],
      completed: [
        { date: "2026-09-20", hours: "96" }, { date: "2026-10-15", hours: "320" }, { date: "2026-11-05", hours: "500" },
        { date: "2026-11-25", hours: "671" }, { date: "2026-11-29", hours: "671" },
      ],
    },
  },
};

const ready = progressReadyFixture as Extract<ProgressResponse, { status: "READY" }>;
const blank = (figures: ProgressEffortFigures) => ({ ...figures, spentHours: "0", completedHours: "0",
  completePercent: figures.completePercent === null ? null : "0", spentRecorded: 0, completionRecorded: 0, completionCalculated: 0, overHours: null });

/** Nothing recorded yet: the plan still shows; the tab hints where to enter hours spent and completion. */
export const progressNothingRecordedFixture: ProgressResponse = {
  ...ready,
  figures: {
    ...ready.figures,
    nothingRecorded: true,
    totals: { ...ready.figures.totals, ...blank(ready.figures.totals), spentNotRecorded: 9, completionNotRecorded: 9,
      scheduledCompletedHours: "0", scheduledCompletePercent: "0", scheduledPlannedByPercent: "49.503105590062111801", behindPlan: true, overForCompletedHours: null, forecastAtFinishHours: null, forecastOverPlanHours: null, forecastOverPlanPercent: null },
    phases: ready.figures.phases.map(phase => ({ ...phase, ...blank(phase),
      status: phase.status === "NO_PLANNED_HOURS" || phase.status === "NOT_SCHEDULED" || phase.status === "NOT_STARTED" ? phase.status : "NO_COMPLETION" as const,
      rows: phase.rows.map(item => ({ ...item, ...blank(item), status: "NO_COMPLETION" as const })) })),
    withoutPlanned: [],
    series: { ...ready.figures.series, spent: [], completed: [] },
  },
};

export const progressNoBaselineFixture: ProgressResponse = { status: "NO_BASELINE", project, baselines: [] };
