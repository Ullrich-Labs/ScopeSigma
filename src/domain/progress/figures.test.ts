import { describe, expect, it } from "vitest";
import type { ProgressInput, ProgressInputCurrentWorkPackage, ProgressInputHistory, ProgressInputPhase, ProgressScopeRow } from "@/contracts/progress";
import { progressStatusDate } from "./calendar";
import { effectiveCompletion, progressFigures } from "./figures";
import { decimal } from "@/domain/decimal";
import { remainingEffortHours } from "@/domain/billing-packages";

function current(scopeItemId: string, values: Partial<ProgressInputCurrentWorkPackage> = {}): ProgressInputCurrentWorkPackage {
  return { scopeItemId, code: null, title: scopeItemId, lifecycleState: "ACTIVE", actualEffortHours: null,
    completionPercent: null, stateAtBaseline: "ABSENT", ...values };
}
function history(scopeItemId: string, values: Partial<ProgressInputHistory> = {}): ProgressInputHistory {
  return { scopeItemId, actualHistory: [], completionHistory: [], ...values };
}
function dated(phaseId: string, startDate: string | null, finishDate: string | null, sortOrder = 0): ProgressInputPhase {
  return { phaseId, name: phaseId, code: null, sortOrder, startDate, finishDate };
}
const summary = (row: ProgressScopeRow) => [row.scopeItemId, row.level, row.parentId, row.hasChildren, row.plannedHours, row.spentHours, row.completedHours];

describe("progress status date (ADR-115 decision 2)", () => {
  it("is the Friday of the previous ISO week (Monday to Sunday)", () => {
    expect(progressStatusDate("2026-12-07")).toBe("2026-12-04"); // Monday
    expect(progressStatusDate("2026-12-08")).toBe("2026-12-04"); // Tuesday
    expect(progressStatusDate("2026-12-11")).toBe("2026-12-04"); // Friday
    expect(progressStatusDate("2026-12-13")).toBe("2026-12-04"); // Sunday
    expect(progressStatusDate("2026-12-14")).toBe("2026-12-11"); // next Monday
    expect(progressStatusDate("2027-01-01")).toBe("2026-12-25"); // across a year
    expect(progressStatusDate("2028-03-01")).toBe("2028-02-25"); // leap year
  });
});

describe("forecast at finish (D-222 / ADR-118 decision 8)", () => {
  it("uses the effective completion of ADR-117, so the billing view's rule and the forecast agree", () => {
    for (const [planned, spent, entered] of [["100", "40", null], ["100", "130", null], ["100", null, null], ["0", "5", null], ["50", "45", "25"], ["80", "10", "0"]] as const) {
      const completion = effectiveCompletion(entered, spent, decimal(planned)).percent;
      const viaCompletion = decimal(planned).times(decimal("100").minus(completion ?? "0")).div(100);
      expect(viaCompletion.toFixed(), `${planned}/${spent}/${entered}`)
        .toBe(remainingEffortHours({ plannedHours: planned, spentHours: spent, completionPercent: entered }).toFixed());
    }
    // Exact even where spent ÷ planned does not terminate: 3 h planned, 1 h spent leaves exactly 2 h, so 1 + 2 = 3.
    const forecast = progressFigures({ today: "2026-12-08", phases: [], planned: [], histories: [],
      current: [current("a", { actualEffortHours: "1", currentExpectedEffortHours: "3" })] }).totals;
    expect(forecast.forecastAtFinishHours).toBe("3");
  });

  it("counts hours spent and remaining effort over the same current work packages, also those outside the baseline (fix round 0, item 1)", () => {
    const base = { today: "2026-12-08", phases: [dated("design", "2026-11-30", "2026-12-09")], histories: [],
      planned: [{ scopeItemId: "a", expectedEffortHours: "100", allocations: [{ phaseId: "design", hours: "100" }] }] };
    const before = progressFigures({ ...base, current: [
      current("a", { actualEffortHours: "40", currentExpectedEffortHours: "100", stateAtBaseline: "WORK_PACKAGE" }),
      current("cr", { currentExpectedEffortHours: "50" }),
    ] }).totals;
    // Booking 30 h on the change request added after the baseline leaves the forecast where it was: 30 spent + 20 left.
    const after = progressFigures({ ...base, current: [
      current("a", { actualEffortHours: "40", currentExpectedEffortHours: "100", stateAtBaseline: "WORK_PACKAGE" }),
      current("cr", { actualEffortHours: "30", currentExpectedEffortHours: "50" }),
    ] }).totals;
    expect([before.forecastAtFinishHours, after.forecastAtFinishHours]).toEqual(["150", "150"]);
    expect(progressFigures({ ...base, planned: [], current: [current("cr", { actualEffortHours: "30", currentExpectedEffortHours: "50" })] })
      .totals.forecastAtFinishHours).toBe("50");
    // The tile keeps counting baseline work only; "vs. plan" compares with the baseline plan.
    expect([after.spentHours, after.forecastOverPlanHours]).toEqual(["40", "50"]);
  });

  it("is hours spent plus the remaining effort of current active work packages, by the contract filter", () => {
    const input: ProgressInput = {
      today: "2026-12-08",
      phases: [dated("design", "2026-11-30", "2026-12-09")],
      planned: [
        { scopeItemId: "a", expectedEffortHours: "100", allocations: [{ phaseId: "design", hours: "100" }] },
        { scopeItemId: "b", expectedEffortHours: "50", allocations: [{ phaseId: "design", hours: "50" }] },
      ],
      current: [
        // Remaining = current planned − spent: 120 − 40 = 80.
        current("a", { actualEffortHours: "40", currentExpectedEffortHours: "120", contractType: "EFFORT_BASED" }),
        // A hand-entered completion drives it: 50 × (1 − 0.25) = 37.5.
        current("b", { actualEffortHours: "45", completionPercent: "25", currentExpectedEffortHours: "50", contractType: "FIXED_PRICE" }),
        // Added after the baseline: no hours spent on the tile, but its remaining effort counts (never below 0 here: 8).
        current("c", { currentExpectedEffortHours: "8", contractType: "EFFORT_BASED" }),
        // Retired work has no remaining effort.
        current("d", { lifecycleState: "RETIRED", currentExpectedEffortHours: "30", contractType: "EFFORT_BASED" }),
      ],
      histories: [],
    };
    const all = progressFigures(input).totals;
    expect(all.spentHours).toBe("85");
    expect([all.forecastAtFinishHours, all.forecastOverPlanHours]).toEqual(["210.5", "60.5"]);
    const effort = progressFigures({ ...input, contractType: "EFFORT_BASED" }).totals;
    expect([effort.spentHours, effort.forecastAtFinishHours]).toEqual(["40", "128"]);
  });
});

describe("progress figures", () => {
  it("judges Behind, planned by and the timeline at the end of the status date, counting only started work as missing", () => {
    const result = progressFigures({
      today: "2026-12-08",
      phases: [dated("design", "2026-11-30", "2026-12-09"), dated("build", "2026-12-07", "2026-12-16", 1), dated("check", null, null, 2)],
      planned: [
        { scopeItemId: "a", expectedEffortHours: "20", allocations: [{ phaseId: "design", hours: "10" }, { phaseId: "build", hours: "10" }] },
        { scopeItemId: "b", expectedEffortHours: "10", allocations: [{ phaseId: "design", hours: "10" }] },
        { scopeItemId: "c", expectedEffortHours: "10", allocations: [{ phaseId: "build", hours: "10" }] },
        { scopeItemId: "d", expectedEffortHours: "5", allocations: [{ phaseId: "check", hours: "5" }] },
      ],
      current: [
        current("a", { actualEffortHours: "12", completionPercent: "40" }), current("b"), current("c"),
        current("d", { actualEffortHours: "5", completionPercent: "100" }),
      ],
      histories: [],
    });

    expect(result).toMatchObject({ today: "2026-12-08", statusDate: "2026-12-04", contractType: null, nothingRecorded: false });
    expect(result.phases).toMatchObject([
      { phaseId: "design", plannedHours: "20", spentHours: "6", completedHours: "4", completePercent: "20", elapsedPercent: "50",
        status: "BEHIND", overHours: "2", spentNotRecorded: 1, completionNotRecorded: 1, spentRecorded: 1, completionRecorded: 1 },
      // Starts after the status date, but work was recorded: started early, so On track (Fable fix 1). Its blank
      // package is not missing yet.
      { phaseId: "build", plannedHours: "20", spentHours: "6", completedHours: "4", elapsedPercent: "0",
        status: "ON_TRACK", spentNotRecorded: 0, completionNotRecorded: 0 },
      { phaseId: "check", scheduled: false, elapsedPercent: null, status: "NOT_SCHEDULED", completePercent: "100" },
    ]);
    expect(result.totals).toMatchObject({
      plannedHours: "45", spentHours: "17", completedHours: "13",
      plannedByStatusDateHours: "10", scheduledCompletedHours: "8", behindPlan: true, overForCompletedHours: "4",
      elapsedDays: 5, totalDays: 17, plannedStart: "2026-11-30", plannedFinish: "2026-12-16",
      spentNotRecorded: 1, completionNotRecorded: 1, spentRecorded: 2, completionRecorded: 2,
      plannedWorkPackageCount: 4, recordableWorkPackageCount: 4,
    });
    expect(result.totals.plannedByStatusDatePercent!.slice(0, 7)).toBe("22.2222");
    expect(result.totals.elapsedPercent!.slice(0, 7)).toBe("29.4117");
    // No current estimates in this input: remaining effort is 0, so the forecast is the hours spent (D-222).
    expect(result.totals.forecastAtFinishHours).toBe(result.totals.spentHours);
  });

  it("reads No completion yet for started work without hours or completion, with no over mark until work is completed", () => {
    const result = progressFigures({
      today: "2026-12-08", phases: [dated("design", "2026-11-30", "2026-12-09")], histories: [],
      planned: [{ scopeItemId: "a", expectedEffortHours: "10", allocations: [{ phaseId: "design", hours: "10" }] }],
      current: [current("a", { actualEffortHours: "0" })],
    });
    expect(result.phases).toMatchObject([{ status: "NO_COMPLETION", overHours: null, completionNotRecorded: 1, spentNotRecorded: 0 }]);
    expect(result.totals).toMatchObject({ overForCompletedHours: null, completionRecorded: 0, spentRecorded: 1 });
    // Hours spent give a calculated completion (D-221 / ADR-117): no longer missing, and judged.
    const calculated = progressFigures({
      today: "2026-12-08", phases: [dated("design", "2026-11-30", "2026-12-09")], histories: [],
      planned: [{ scopeItemId: "a", expectedEffortHours: "10", allocations: [{ phaseId: "design", hours: "10" }] }],
      current: [current("a", { actualEffortHours: "4" })],
    });
    expect(calculated.phases).toMatchObject([{ status: "BEHIND", completePercent: "40", overHours: null, completionNotRecorded: 0, completionCalculated: 1 }]);
  });

  it("builds level 1–3 rows within each phase that add up to their parent and the phase; deeper items roll up", () => {
    const baselineItems = [
      { scopeItemId: "deep", parentId: "section", sortOrder: 0, title: "Deep package", code: "1.2.1.1" },
      { scopeItemId: "section", parentId: "area", sortOrder: 0, title: "Section", code: "1.2.1" },
      { scopeItemId: "area", parentId: "root", sortOrder: 2, title: "Area", code: "1.2" },
      { scopeItemId: "short", parentId: "root", sortOrder: 1, title: "Shallow package", code: "1.1" },
      { scopeItemId: "root", parentId: null, sortOrder: 0, title: "Root", code: "1" },
      { scopeItemId: "solo", parentId: null, sortOrder: 1, title: "Top-level package", code: "2" },
      { scopeItemId: "unplanned", parentId: "section", sortOrder: 1, title: "Unplanned package", code: null },
    ];
    const result = progressFigures({
      today: "2026-01-12", baselineItems, histories: [],
      phases: [dated("build", "2026-01-01", "2026-01-10"), dated("test", null, null, 1)],
      planned: [
        { scopeItemId: "deep", expectedEffortHours: "40", allocations: [{ phaseId: "build", hours: "10" }, { phaseId: "test", hours: "30" }] },
        { scopeItemId: "short", expectedEffortHours: "4", allocations: [{ phaseId: "build", hours: "4" }] },
        { scopeItemId: "solo", expectedEffortHours: "6", allocations: [{ phaseId: "test", hours: "6" }] },
        { scopeItemId: "unplanned", expectedEffortHours: null, allocations: [] },
      ],
      current: [
        current("deep", { title: "Renamed after baseline", actualEffortHours: "30", completionPercent: "50" }),
        current("short", { actualEffortHours: "4", completionPercent: "100" }),
        current("solo"), current("unplanned", { actualEffortHours: "99" }),
      ],
    });

    const [build, test] = result.phases;
    expect(build!.rows.map(summary)).toEqual([
      ["root", 1, null, true, "14", "11.5", "9"],
      ["short", 2, "root", false, "4", "4", "4"],
      ["area", 2, "root", true, "10", "7.5", "5"],
      ["section", 3, "area", false, "10", "7.5", "5"],
    ]);
    expect(build!.rows[3]).toMatchObject({ title: "Section", code: "1.2.1", completePercent: "50", status: "NOT_JUDGED" });
    expect(build!.rows[1]).toMatchObject({ title: "Shallow package", status: "FINISHED" });
    expect(build).toMatchObject({ plannedHours: "14", spentHours: "11.5", completedHours: "9" });
    expect(test!.rows.map(summary)).toEqual([
      ["root", 1, null, true, "30", "22.5", "15"],
      ["area", 2, "root", true, "30", "22.5", "15"],
      ["section", 3, "area", false, "30", "22.5", "15"],
      ["solo", 1, null, false, "6", "0", "0"],
    ]);
    expect(test!.rows.every(row => row.status === "NOT_SCHEDULED")).toBe(true);
    expect(result.withoutPlanned).toMatchObject([{ scopeItemId: "unplanned", actualHours: "99", reason: "NO_ESTIMATE_IN_BASELINE" }]);
  });

  it("rolls a deeply nested package into its level 1–3 ancestors without recursion", () => {
    const depth = 16_000;
    const baselineItems = Array.from({ length: depth }, (_, index) => ({
      scopeItemId: String(index), parentId: index === 0 ? null : String(index - 1),
      sortOrder: 0, title: `Scope item ${index}`, code: null,
    }));
    const scopeItemId = String(depth - 1);
    const result = progressFigures({
      today: "2026-01-01", baselineItems, histories: [],
      phases: [dated("design", null, null)],
      planned: [{ scopeItemId, expectedEffortHours: "10", allocations: [{ phaseId: "design", hours: "10" }] }],
      current: [current(scopeItemId, { actualEffortHours: "4", completionPercent: "30" })],
    });
    expect(result.phases[0]!.rows.map(summary)).toEqual([
      ["0", 1, null, true, "10", "4", "3"], ["1", 2, "0", true, "10", "4", "3"], ["2", 3, "1", false, "10", "4", "3"],
    ]);
  });

  it("filters totals, rows and lines by contract type, keeping the counts and the unplanned list whole", () => {
    const input: ProgressInput = {
      today: "2026-02-04",
      baselineItems: ["time", "fixed", "unset", "group"].map((scopeItemId, sortOrder) => ({ scopeItemId, parentId: null, sortOrder, title: scopeItemId, code: null })),
      phases: [dated("build", "2026-01-26", "2026-02-04")],
      planned: [
        ...["time", "fixed", "unset"].map(scopeItemId => ({ scopeItemId, expectedEffortHours: "10", allocations: [{ phaseId: "build", hours: "10" }] })),
        { scopeItemId: "group", contractType: "EFFORT_BASED" as const, expectedEffortHours: "10", allocations: [{ phaseId: "build", hours: "10" }] },
      ],
      current: [
        current("time", { contractType: "EFFORT_BASED", actualEffortHours: "8", completionPercent: "50" }),
        current("fixed", { contractType: "FIXED_PRICE", actualEffortHours: "7", completionPercent: "100" }),
        current("unset"), current("late", { contractType: "FIXED_PRICE", actualEffortHours: "3" }),
      ],
      histories: [history("time", { actualHistory: [{ date: "2026-01-28", value: "8" }] }), history("fixed", { actualHistory: [{ date: "2026-01-29", value: "7" }] })],
    };
    const all = progressFigures(input);
    expect(all.contractCounts).toEqual({ EFFORT_BASED: 2, FIXED_PRICE: 1, NOT_SET: 1 });
    expect(all.totals).toMatchObject({ plannedHours: "40", spentHours: "15" });

    const effort = progressFigures({ ...input, contractType: "EFFORT_BASED" });
    expect(effort).toMatchObject({ contractType: "EFFORT_BASED", contractCounts: all.contractCounts });
    expect(effort.totals).toMatchObject({ plannedHours: "20", spentHours: "8", completedHours: "5", plannedWorkPackageCount: 2, recordableWorkPackageCount: 1 });
    expect(effort.phases[0]!.rows.map(row => row.scopeItemId)).toEqual(["time", "group"]);
    expect(effort.series.spent).toEqual([{ date: "2026-01-28", hours: "8" }, { date: "2026-02-04", hours: "8" }]);
    expect(effort.withoutPlanned).toEqual(all.withoutPlanned);

    const unset = progressFigures({ ...input, contractType: "NOT_SET" });
    expect(unset.totals).toMatchObject({ plannedHours: "10", spentHours: "0", completionNotRecorded: 1 });
    expect(unset.phases[0]).toMatchObject({ status: "NO_COMPLETION" });
    // Nothing recorded is a page-wide fact, whatever the filter.
    expect(unset.nothingRecorded).toBe(false);
  });

  it("counts every baseline work package by contract type, also those without planned hours (#1022 review)", () => {
    const input: ProgressInput = {
      today: "2026-02-04", phases: [dated("build", "2026-01-26", "2026-02-04")], histories: [],
      planned: [
        { scopeItemId: "fixed", expectedEffortHours: "10", allocations: [{ phaseId: "build", hours: "10" }] },
        { scopeItemId: "blank", expectedEffortHours: null, allocations: [] },
        { scopeItemId: "zero", expectedEffortHours: "0", allocations: [{ phaseId: "build", hours: "0" }] },
      ],
      current: [current("fixed", { contractType: "FIXED_PRICE" }), current("blank", { actualEffortHours: "2" }), current("zero", { contractType: "EFFORT_BASED" })],
    };
    const all = progressFigures(input);
    expect(all.contractCounts).toEqual({ EFFORT_BASED: 1, FIXED_PRICE: 1, NOT_SET: 1 });
    const unset = progressFigures({ ...input, contractType: "NOT_SET" });
    expect(unset.totals).toMatchObject({ plannedHours: "0", completePercent: null, plannedWorkPackageCount: 0 });
    expect(unset.withoutPlanned.map(item => item.scopeItemId)).toEqual(["blank", "zero"]);
  });

  it("splits a retired package across three phases and uses the baseline dates", () => {
    const result = progressFigures({
      today: "2026-01-05",
      phases: [dated("a", "2026-01-01", "2026-01-04"), dated("b", "2026-01-03", "2026-01-06", 1), dated("c", "2026-01-07", null, 2)],
      planned: [
        { scopeItemId: "one", expectedEffortHours: "120", allocations: [
          { phaseId: "a", hours: "10" }, { phaseId: "a", hours: "20" },
          { phaseId: "b", hours: "60" }, { phaseId: "c", hours: "30" },
        ] },
        { scopeItemId: "two", expectedEffortHours: "30", allocations: [
          { phaseId: "a", hours: "30" }, { phaseId: "b", hours: "0" },
        ] },
      ],
      current: [
        current("one", { lifecycleState: "RETIRED", actualEffortHours: "75", completionPercent: "50" }),
        current("two", { actualEffortHours: "0" }),
      ],
      histories: [
        history("one", {
          actualHistory: [{ date: "2026-01-02", value: "30" }, { date: "2026-01-04", value: "75" }],
          completionHistory: [{ date: "2026-01-02", value: "25" }, { date: "2026-01-04", value: "50" }],
        }),
        history("two", { actualHistory: [{ date: "2026-01-03", value: "0" }] }),
      ],
    });

    expect(result.statusDate).toBe("2026-01-02");
    expect(result.phases).toMatchObject([
      { scheduled: true, plannedHours: "60", spentHours: "18.75", completedHours: "15", completePercent: "25",
        elapsedPercent: "50", overHours: "3.75", status: "BEHIND", spentNotRecorded: 0, completionNotRecorded: 1 },
      { plannedHours: "60", spentHours: "37.5", completedHours: "30", completePercent: "50",
        elapsedPercent: "0", overHours: "7.5", status: "ON_TRACK", spentNotRecorded: 0, completionNotRecorded: 0 },
      { plannedHours: "30", spentHours: "18.75", completedHours: "15", completePercent: "50",
        scheduled: false, elapsedPercent: null, status: "NOT_SCHEDULED" },
    ]);
    expect(result.totals).toMatchObject({
      plannedHours: "150", spentHours: "75", completedHours: "60", completePercent: "40",
      plannedByStatusDateHours: "30", plannedByStatusDatePercent: "20", scheduledCompletedHours: "45", behindPlan: false,
      overForCompletedHours: "15", elapsedDays: 2, totalDays: 6, elapsedPercent: expect.stringMatching(/^33\.3333/),
      plannedStart: "2026-01-01", plannedFinish: "2026-01-06",
      // Retired work has no remaining effort: the forecast is the hours spent (D-222).
      forecastAtFinishHours: "75", forecastOverPlanHours: "-75", forecastOverPlanPercent: "-50",
      spentNotRecorded: 0, completionNotRecorded: 1, plannedWorkPackageCount: 2,
    });
    expect(result.withoutPlanned).toEqual([]);
    expect(result.series).toEqual({
      planned: [
        { date: "2026-01-01", hours: "0" }, { date: "2026-01-03", hours: "30" },
        { date: "2026-01-05", hours: "90" }, { date: "2026-01-07", hours: "120" },
      ],
      spent: [{ date: "2026-01-02", hours: "22.5" }, { date: "2026-01-04", hours: "56.25" }, { date: "2026-01-05", hours: "56.25" }],
      completed: [{ date: "2026-01-02", hours: "22.5" }, { date: "2026-01-04", hours: "45" }, { date: "2026-01-05", hours: "45" }],
    });
  });

  it("keeps zero hour figures and identifies each reason for missing planned hours", () => {
    const result = progressFigures({
      today: "2026-02-04",
      phases: [dated("a", "2026-02-04", "2026-02-04")],
      planned: [
        { scopeItemId: "estimate", expectedEffortHours: null, allocations: [] },
        { scopeItemId: "shares", expectedEffortHours: "10", allocations: [] },
        { scopeItemId: "zero", expectedEffortHours: "0", allocations: [{ phaseId: "a", hours: "0" }] },
      ],
      current: ["added", "estimate", "shares", "zero"].map(id => current(id, { actualEffortHours: "10" })),
      histories: [],
    });
    expect(result.phases).toMatchObject([{ plannedHours: "0", spentHours: "0", completedHours: "0",
      completePercent: null, elapsedPercent: "0", status: "NO_PLANNED_HOURS", rows: [] }]);
    expect(result.totals).toMatchObject({ plannedHours: "0", spentHours: "0", completedHours: "0", completePercent: null,
      plannedByStatusDateHours: "0", plannedByStatusDatePercent: null, elapsedPercent: "0", forecastAtFinishHours: "40", plannedWorkPackageCount: 0 });
    // Forecast at finish counts the 4 × 10 h spent on current work outside the baseline (D-222 fix round 0, item 1).
    // Baseline members count by contract even without planned hours; "added" is not a baseline member.
    expect(result.contractCounts).toEqual({ EFFORT_BASED: 0, FIXED_PRICE: 0, NOT_SET: 3 });
    expect(result.nothingRecorded).toBe(false);
    expect(result.withoutPlanned).toMatchObject([
      { scopeItemId: "added", reason: "ADDED_AFTER_BASELINE", actualHours: "10" },
      { scopeItemId: "estimate", reason: "NO_ESTIMATE_IN_BASELINE", actualHours: "10" },
      { scopeItemId: "shares", reason: "NO_PHASE_SHARES_IN_BASELINE", actualHours: "10" },
      { scopeItemId: "zero", reason: "NO_PHASE_SHARES_IN_BASELINE", actualHours: "10" },
    ]);
  });

  const phase = dated("a", "2028-02-28", "2028-03-01");
  const planned = [{ scopeItemId: "one", expectedEffortHours: "90", allocations: [{ phaseId: "a", hours: "90" }] }];
  const timeline: ProgressInput = { today: "2028-03-01", phases: [phase], planned, current: [current("one")], histories: [
    history("one", { actualHistory: [{ date: "2028-02-28", value: "5" }, { date: "2028-03-01", value: null }],
      completionHistory: [{ date: "2028-03-02", value: "100" }] }),
  ] };

  it("counts cleared entries as missing once the phase has started, ends lines at today, and ignores future entries", () => {
    const early = progressFigures(timeline);
    // Status date 2028-02-25 lies before the phase: nothing should have started yet.
    expect(early.totals).toMatchObject({ plannedByStatusDateHours: "0", elapsedDays: 0, totalDays: 3,
      spentNotRecorded: 0, completionNotRecorded: 0, forecastAtFinishHours: "0" });
    expect(early.series.spent).toEqual([{ date: "2028-02-28", hours: "5" }, { date: "2028-03-01", hours: "0" }]);
    // Calculated from the hours spent at each date (ADR-117 decision 2); the future entered completion is ignored.
    expect(early.series.completed).toEqual([{ date: "2028-02-28", hours: "5" }, { date: "2028-03-01", hours: "0" }]);
    expect(early.nothingRecorded).toBe(true);

    const later = progressFigures({ ...timeline, today: "2028-03-06" });
    expect(later.totals).toMatchObject({ plannedByStatusDateHours: "90", elapsedDays: 3, spentNotRecorded: 1, completionNotRecorded: 1 });
    expect(later.phases).toMatchObject([{ status: "NO_COMPLETION", spentNotRecorded: 1, completionNotRecorded: 1 }]);
  });

  it("calls work Not started only before its phase starts and while nothing is spent or completed (Fable fix 1)", () => {
    const future = { ...timeline, today: "2028-02-27" };
    const status = (values: Partial<ProgressInputCurrentWorkPackage>) => progressFigures({ ...future, current: [current("one", values)] }).phases[0];
    expect(status({})).toMatchObject({ status: "NOT_STARTED", elapsedPercent: "0" });
    expect(status({ actualEffortHours: "0", completionPercent: "0" })).toMatchObject({ status: "NOT_STARTED" });
    // Started early: hours give a calculated completion and any completion reads On track (elapsed is 0).
    expect(status({ actualEffortHours: "25" })).toMatchObject({ status: "ON_TRACK", completionCalculated: 1 });
    expect(status({ actualEffortHours: "25", completionPercent: "0" })).toMatchObject({ status: "ON_TRACK" });
    expect(status({ completionPercent: "9" })).toMatchObject({ status: "ON_TRACK" });
    expect(status({ completionPercent: "100" })).toMatchObject({ status: "FINISHED" });
  });

  it("calls a row or the project Behind only when the whole percentages as shown differ (Fable decision 1)", () => {
    // Status date 2026-12-04: five of the phase's ten days have elapsed, so 50 % is planned.
    const at = (completionPercent: string) => progressFigures({
      today: "2026-12-08", phases: [dated("design", "2026-11-30", "2026-12-09")], histories: [],
      planned: [{ scopeItemId: "a", expectedEffortHours: "10", allocations: [{ phaseId: "design", hours: "10" }] }],
      current: [current("a", { actualEffortHours: "1", completionPercent })],
    });
    expect(at("49.5").phases[0]).toMatchObject({ elapsedPercent: "50", completePercent: "49.5", status: "ON_TRACK" });
    expect(at("49.5").totals).toMatchObject({ plannedByStatusDatePercent: "50", scheduledPlannedByPercent: "50", scheduledCompletePercent: "49.5", behindPlan: false });
    expect(at("49.49").phases[0]).toMatchObject({ status: "BEHIND" });
    expect(at("49.49").totals).toMatchObject({ behindPlan: true });
  });

  it("keeps undated phases in totals and leaves planned by and the timeline empty without a scheduled phase", () => {
    const result = progressFigures({ ...timeline, phases: [{ ...phase, startDate: null }], current: [
      current("one", { actualEffortHours: "110", completionPercent: "100" }),
    ] });
    expect(result.totals).toMatchObject({ plannedHours: "90", spentHours: "110", completedHours: "90",
      plannedByStatusDateHours: null, plannedByStatusDatePercent: null, elapsedPercent: null, elapsedDays: null,
      behindPlan: false, forecastAtFinishHours: "110" });
    expect(result.phases).toMatchObject([{ elapsedPercent: null, status: "NOT_SCHEDULED" }]);
    expect(result.series.planned).toEqual([]);
  });

  it("compares scheduled completed hours with planned by the status date: undated work never offsets late dated work", () => {
    const result = progressFigures({
      today: "2026-03-10",
      phases: [dated("dated", "2026-03-01", "2026-03-05"), dated("undated", null, null, 1)],
      planned: [
        { scopeItemId: "late", expectedEffortHours: "10", allocations: [{ phaseId: "dated", hours: "10" }] },
        { scopeItemId: "done", expectedEffortHours: "10", allocations: [{ phaseId: "undated", hours: "10" }] },
      ],
      current: [current("late", { completionPercent: "0" }), current("done", { completionPercent: "100" })],
      histories: [],
    });
    // The headline stays project-wide; the dated figures are shares of the dated planned hours (all due here).
    expect(result.totals).toMatchObject({ completedHours: "10", completePercent: "50", plannedByStatusDateHours: "10", plannedByStatusDatePercent: "50",
      scheduledCompletedHours: "0", scheduledCompletePercent: "0", scheduledPlannedByPercent: "100", undatedPlannedHours: "10", behindPlan: true,
      spentNotRecorded: 1, completionNotRecorded: 0 });
  });

  it("never lets undated hours dilute Behind: dated work is judged on its own planned hours (#1022 review)", () => {
    // Astra's example: 1 dated hour fully due and 0 % done, 999 undated hours. On all planned hours both shares round to 0 %.
    const result = progressFigures({
      today: "2026-03-10", histories: [],
      phases: [dated("dated", "2026-03-01", "2026-03-05"), dated("undated", null, null, 1)],
      planned: [
        { scopeItemId: "late", expectedEffortHours: "1", allocations: [{ phaseId: "dated", hours: "1" }] },
        { scopeItemId: "later", expectedEffortHours: "999", allocations: [{ phaseId: "undated", hours: "999" }] },
      ],
      current: [current("late", { completionPercent: "0" }), current("later", { completionPercent: "0" })],
    });
    expect(result.totals).toMatchObject({ completePercent: "0", plannedByStatusDatePercent: "0.1",
      scheduledCompletePercent: "0", scheduledPlannedByPercent: "100", behindPlan: true });
  });

  it("keeps the history of a baseline package that is no longer a current work package (#791 review)", () => {
    const result = progressFigures({ ...timeline, today: "2028-03-06", current: [], histories: [
      history("one", { actualHistory: [{ date: "2028-02-28", value: "9" }, { date: "2028-03-01", value: null }] }),
    ] });
    expect(result.totals).toMatchObject({ spentNotRecorded: 0, completionNotRecorded: 0, plannedWorkPackageCount: 1, recordableWorkPackageCount: 0 });
    expect(result.phases).toMatchObject([{ spentNotRecorded: 0, completionNotRecorded: 0 }]);
    expect(result.series.spent).toEqual([{ date: "2028-02-28", hours: "9" }, { date: "2028-03-01", hours: "0" }, { date: "2028-03-06", hours: "0" }]);
  });

  it("names why packages were outside the baseline and omits earlier retirements with no recorded values", () => {
    const retired = (id: string, recorded: Partial<ProgressInputCurrentWorkPackage> = {}) =>
      current(id, { stateAtBaseline: "RETIRED", lifecycleState: "RETIRED", ...recorded });
    const result = progressFigures({ ...timeline, current: [current("one"),
      current("added", { lifecycleState: "RETIRED" }), current("group", { stateAtBaseline: "GROUP" }),
      retired("empty"), retired("actual", { actualEffortHours: "0" }), retired("completion", { completionPercent: "0" }),
    ] });
    expect(result.withoutPlanned.map(item => [item.scopeItemId, item.reason])).toEqual([
      ["added", "ADDED_AFTER_BASELINE"], ["group", "GROUP_IN_BASELINE"],
      ["actual", "RETIRED_BEFORE_BASELINE"], ["completion", "RETIRED_BEFORE_BASELINE"],
    ]);
    // A recorded zero on a listed package counts as recorded.
    expect(result.nothingRecorded).toBe(false);
  });

  it("keeps the end boundary of a phase finishing on 9999-12-31 a sortable date in range (#791 review)", () => {
    const result = progressFigures({ ...timeline, today: "9999-12-15",
      phases: [{ ...phase, startDate: "9999-12-01", finishDate: "9999-12-31" }], current: [current("one")], histories: [] });
    expect(result.series.planned).toEqual([{ date: "9999-12-01", hours: "0" }, { date: "9999-12-31", hours: "90" }]);
    expect(result.statusDate).toBe(progressStatusDate("9999-12-15"));
    expect(result.totals).toMatchObject({ plannedStart: "9999-12-01", plannedFinish: "9999-12-31", totalDays: 31 });
    const early = progressFigures({ ...timeline, today: "0050-03-02",
      phases: [{ ...phase, startDate: "0050-03-01", finishDate: "0050-03-02" }], current: [current("one")], histories: [] });
    expect(early.series.planned).toEqual([{ date: "0050-03-01", hours: "0" }, { date: "0050-03-03", hours: "90" }]);
  });

  it("keeps one planned value per date when a phase starts and finishes on 9999-12-31 (#791 review)", () => {
    const result = progressFigures({ ...timeline, today: "9999-12-31", phases: [
      { ...phase, startDate: "9999-12-01", finishDate: "9999-12-30" },
      { ...phase, phaseId: "last", startDate: "9999-12-31", finishDate: "9999-12-31" },
    ], planned: [{ scopeItemId: "one", expectedEffortHours: "100", allocations: [{ phaseId: "a", hours: "90" }, { phaseId: "last", hours: "10" }] }],
    current: [current("one")], histories: [] });
    expect(result.series.planned).toEqual([{ date: "9999-12-01", hours: "0" }, { date: "9999-12-31", hours: "100" }]);
  });

  it("keeps an exactly on-budget project free of tiny overruns from repeating phase splits (#791 review)", () => {
    const three = [0, 1, 2].map(index => ({ ...phase, phaseId: `p${index}`, name: `P${index}` }));
    const result = progressFigures({ ...timeline, phases: three, histories: [],
      planned: [
        { scopeItemId: "split", expectedEffortHours: "6", allocations: [{ phaseId: "p0", hours: "1" }, { phaseId: "p1", hours: "4" }, { phaseId: "p2", hours: "1" }] },
        { scopeItemId: "small", expectedEffortHours: "2", allocations: [{ phaseId: "p0", hours: "2" }] },
      ],
      current: [
        current("split", { actualEffortHours: "4", completionPercent: "50", currentExpectedEffortHours: "6" }),
        current("small", { actualEffortHours: "0", completionPercent: "50", currentExpectedEffortHours: "2" }),
      ],
    });
    expect(result.totals).toMatchObject({ plannedHours: "8", spentHours: "4", completedHours: "4",
      overForCompletedHours: null, forecastAtFinishHours: "8", forecastOverPlanHours: "0", forecastOverPlanPercent: "0" });
  });
});

describe("automatic completion and verdict rows (D-221 / ADR-117, #1041)", () => {
  const phase = dated("build", "2026-11-30", "2026-12-18");
  const run = (currentRows: ProgressInputCurrentWorkPackage[], extra: Partial<ProgressInput> = {}) => progressFigures({
    today: "2026-12-08", phases: [phase], histories: [],
    baselineItems: [
      { scopeItemId: "root", parentId: null, sortOrder: 0, code: "1", title: "Root" },
      { scopeItemId: "area", parentId: "root", sortOrder: 0, code: "1.1", title: "Area" },
      { scopeItemId: "a", parentId: "area", sortOrder: 0, code: "1.1.1", title: "A" },
      { scopeItemId: "b", parentId: "area", sortOrder: 1, code: "1.1.2", title: "B" },
      { scopeItemId: "c", parentId: "area", sortOrder: 2, code: "1.1.3", title: "C" },
    ],
    planned: ["a", "b", "c"].map(scopeItemId => ({ scopeItemId, expectedEffortHours: "20", allocations: [{ phaseId: "build", hours: "20" }] })),
    current: currentRows, ...extra,
  });

  it("calculates completion from hours spent ÷ planned hours, capped at 100 %; an entered completion wins; neither reads No completion yet", () => {
    const result = run([
      current("a", { actualEffortHours: "5" }),
      current("b", { actualEffortHours: "30" }),
      current("c", { actualEffortHours: "10", completionPercent: "10" }),
    ]);
    const rows = Object.fromEntries(result.phases[0]!.rows.map(row => [row.scopeItemId, row]));
    expect(rows.a).toMatchObject({ completedHours: "5", completePercent: "25", completionRecorded: 1, completionCalculated: 1, completionNotRecorded: 0 });
    expect(rows.b).toMatchObject({ completedHours: "20", completePercent: "100", status: "FINISHED", completionCalculated: 1 });
    expect(rows.c).toMatchObject({ completedHours: "2", completePercent: "10", completionCalculated: 0, completionRecorded: 1 });
    expect(result.totals).toMatchObject({ completedHours: "27", completionRecorded: 3, completionCalculated: 2, completionNotRecorded: 0 });

    const blank = run([current("a"), current("b", { actualEffortHours: "0" }), current("c")]);
    expect(blank.phases[0]).toMatchObject({ completedHours: "0", status: "NO_COMPLETION", completionRecorded: 0, completionCalculated: 0, completionNotRecorded: 3 });
  });

  it("keeps calculated completed hours exactly equal to hours spent for an on-budget package (fix round 0, item 3)", () => {
    const result = progressFigures({
      today: "2026-12-08", phases: [phase], histories: [],
      planned: [{ scopeItemId: "a", expectedEffortHours: "30", allocations: [{ phaseId: "build", hours: "30" }] }],
      // D-222: the forecast is hours spent + remaining effort of the current estimate (4 + 26).
      current: [current("a", { actualEffortHours: "4", currentExpectedEffortHours: "30" })],
    });
    expect(result.totals.completedHours).toBe(result.totals.spentHours);
    expect(result.phases[0]!.completedHours).toBe(result.phases[0]!.spentHours);
    expect(result.totals.overForCompletedHours).toBeNull();
    expect(result.phases[0]!.overHours).toBeNull();
    expect(result.totals.forecastAtFinishHours).toBe("30");
    expect(result.totals.forecastOverPlanHours).toBe("0");
  });

  it("rows add up to their parent and the phase with calculated completion", () => {
    const result = run([current("a", { actualEffortHours: "5" }), current("b", { actualEffortHours: "8" }), current("c", { completionPercent: "50" })]);
    const [phaseFigures] = result.phases;
    const leaves = phaseFigures!.rows.filter(row => row.level === 3);
    const sum = leaves.reduce((total, row) => total + Number(row.completedHours), 0);
    expect(sum).toBe(23);
    expect(phaseFigures!.rows.find(row => row.level === 2)!.completedHours).toBe("23");
    expect(phaseFigures!.completedHours).toBe("23");
    expect(result.totals.completedHours).toBe("23");
  });

  it("shows Behind and On track only on phase and level 1 rows; deeper rows keep facts but no verdict", () => {
    const result = run([current("a", { actualEffortHours: "1" }), current("b", { actualEffortHours: "20" }), current("c")],
      { phases: [dated("build", "2026-11-20", "2026-12-10")] });
    const [phaseFigures] = result.phases;
    const byId = Object.fromEntries(phaseFigures!.rows.map(row => [row.scopeItemId, row.status]));
    expect(phaseFigures!.status).toBe("BEHIND");
    expect(byId).toEqual({ root: "BEHIND", area: "NOT_JUDGED", a: "NOT_JUDGED", b: "FINISHED", c: "NO_COMPLETION" });
  });

  it("draws the Completed trend from entered completion or else calculated from the hours spent at each date", () => {
    const result = run([current("a", { actualEffortHours: "10", completionPercent: "80" })], {
      planned: [{ scopeItemId: "a", expectedEffortHours: "20", allocations: [{ phaseId: "build", hours: "20" }] }],
      histories: [history("a", {
        actualHistory: [{ date: "2026-12-01", value: "4" }, { date: "2026-12-03", value: "30" }, { date: "2026-12-04", value: "10" }],
        completionHistory: [{ date: "2026-12-05", value: "80" }],
      })],
    });
    expect(result.series.completed).toEqual([
      { date: "2026-12-01", hours: "4" }, { date: "2026-12-03", hours: "20" }, { date: "2026-12-04", hours: "10" },
      { date: "2026-12-05", hours: "16" }, { date: "2026-12-08", hours: "16" },
    ]);
  });
});
