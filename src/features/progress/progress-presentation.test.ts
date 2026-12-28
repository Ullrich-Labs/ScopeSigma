import { createElement, type ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { progressFigures } from "@/domain/progress/figures";
import { weeklyHours } from "@/domain/progress/weekly-hours";
import { WeeklyHoursView } from "./progress-weekly-hours";
import { progressReadyFixture } from "@/contracts/progress.fixture";
import type { WeeklyHoursInput } from "@/contracts/weekly-hours";
import type { ProgressInput, ProgressResponse, ProgressTotals } from "@/contracts/progress";
import {
  baselineLabel, chartScale, completeTile, dateOf, dayNumber, exactPercentText, expandedToLevel, forecastTile, ganttRows, hoursText,
  calculatedTitle, linePoints, localDate, missingNotice, partialTitle, percentText, seriesValueAt, shortDate, spentTile, statusMarker, tickText, timelineRange,
  timelineTile,
} from "./progress-presentation";

type Ready = Extract<ProgressResponse, { status: "READY" }>;
const ready = progressReadyFixture as Ready;
const totals = ready.figures.totals;
const complete: ProgressTotals = { ...totals, spentNotRecorded: 0, completionNotRecorded: 0 };

describe("progress display helpers (#792, #1020)", () => {
  it("rounds percentages for display only, half up", () => {
    expect(percentText("43.234536082474226804")).toBe("43%");
    expect(percentText("44.5")).toBe("45%");
    expect(percentText("0")).toBe("0%");
    // Short dates never wrap inside the date (non-breaking space).
    expect(shortDate("2026-11-20")).toBe("20\u00a0Nov");
    expect(exactPercentText("43.234536082474226804")).toBe("43.234536%");
  });

  it("spans scheduled phases only and keeps the status date visible, pinned with its date outside the range", () => {
    const range = timelineRange(ready.figures.phases)!;
    expect(range).toEqual({ startDay: dayNumber("2026-09-01"), endDay: dayNumber("2027-03-31") + 1 });
    // The line sits at the end of the status date.
    expect(statusMarker(range, "2026-11-27")).toMatchObject({ pinned: null, label: "Status 27\u00a0Nov", at: (dayNumber("2026-11-28") - range.startDay) / (range.endDay - range.startDay) });
    expect(statusMarker(range, "2026-08-28")).toEqual({ at: 0, pinned: "before", label: "← Status 28 Aug 2026" });
    expect(statusMarker(range, "2027-04-02")).toEqual({ at: 1, pinned: "after", label: "Status 2 Apr 2027 →" });
    expect(timelineRange(ready.figures.phases.filter(phase => !phase.scheduled))).toBeNull();
  });

  it("words the Complete tile against the plan at the status date", () => {
    const allDated = { ...totals, undatedPlannedHours: "0", completionCalculated: 0 };
    expect(completeTile(allDated, "2026-11-27")).toEqual({ value: "43%", detail: "planned by 27\u00a0Nov: 45%", flag: { tone: "warning", text: "Behind plan" } });
    expect(completeTile({ ...allDated, behindPlan: false }, "2026-11-27").flag).toEqual({ tone: "success", text: "On plan" });
    // The fixture's Commissioning has 152 h and no dates: the tile states the dated basis as shares of dated planned hours.
    expect(completeTile(totals, "2026-11-27")).toEqual({ value: "43%", detail: "dated work: 48% done, 50% planned by 27\u00a0Nov · partly calc. from hours spent",
      detailTitle: "Calculated from hours spent ÷ planned hours for 1 work package; entered for 7",
      flag: { tone: "warning", text: "Behind plan in dated work" } });
    expect(completeTile({ ...totals, behindPlan: false }, "2026-11-27").flag).toEqual({ tone: "success", text: "On plan in dated work" });
    // Undated work counts in Complete but not in the comparison: the tile names the dated basis (#1022 review).
    const mixed = progressFigures({
      today: "2026-03-10", histories: [],
      phases: [{ phaseId: "dated", name: "Dated", code: null, sortOrder: 0, startDate: "2026-03-01", finishDate: "2026-03-05" },
        { phaseId: "undated", name: "Undated", code: null, sortOrder: 1, startDate: null, finishDate: null }],
      planned: [{ scopeItemId: "late", expectedEffortHours: "10", allocations: [{ phaseId: "dated", hours: "10" }] },
        { scopeItemId: "done", expectedEffortHours: "10", allocations: [{ phaseId: "undated", hours: "10" }] }],
      current: [["late", "0"], ["done", "100"]].map(([scopeItemId, completionPercent]) => ({ scopeItemId: scopeItemId!, code: null, title: scopeItemId!,
        lifecycleState: "ACTIVE" as const, stateAtBaseline: "WORK_PACKAGE" as const, actualEffortHours: null, completionPercent: completionPercent! })),
    });
    expect(completeTile(mixed.totals, mixed.statusDate)).toEqual({ value: "50%", detail: "dated work: 0% done, 100% planned by 6\u00a0Mar",
      flag: { tone: "warning", text: "Behind plan in dated work" } });
    expect(completeTile({ ...totals, completionRecorded: 0 }, "2026-11-27").flag).toEqual({ tone: "neutral", text: "No completion recorded yet" });
    expect(completeTile({ ...totals, completionCalculated: 0, plannedByStatusDatePercent: null, plannedByStatusDateHours: null, behindPlan: false }, "2026-11-27"))
      .toEqual({ value: "43%", detail: null, flag: { tone: "neutral", text: "No scheduled phases" } });
    expect(completeTile({ ...totals, completePercent: null, plannedHours: "0" }, "2026-11-27"))
      .toEqual({ value: null, detail: null, flag: { tone: "neutral", text: "No planned hours for this selection" } });
  });

  it("shows a neutral No dated planned hours when the selection has no hours in dated phases (#1022 review)", () => {
    // Astra's reproduction: the dated phase holds only Effort based hours; Fixed price has one completed package, undated.
    const input: ProgressInput = {
      today: "2026-03-10", histories: [],
      phases: [{ phaseId: "dated", name: "Dated", code: null, sortOrder: 0, startDate: "2026-03-01", finishDate: "2026-03-05" },
        { phaseId: "undated", name: "Undated", code: null, sortOrder: 1, startDate: null, finishDate: null }],
      planned: [{ scopeItemId: "time", expectedEffortHours: "10", allocations: [{ phaseId: "dated", hours: "10" }] },
        { scopeItemId: "fixed", expectedEffortHours: "5", allocations: [{ phaseId: "undated", hours: "5" }] }],
      current: [["time", "EFFORT_BASED", "0"], ["fixed", "FIXED_PRICE", "100"]].map(([scopeItemId, contractType, completionPercent]) => ({
        scopeItemId: scopeItemId!, code: null, title: scopeItemId!, lifecycleState: "ACTIVE" as const, stateAtBaseline: "WORK_PACKAGE" as const,
        contractType: contractType as "EFFORT_BASED" | "FIXED_PRICE", actualEffortHours: null, completionPercent: completionPercent! })),
      contractType: "FIXED_PRICE",
    };
    const figures = progressFigures(input);
    expect(figures.totals).toMatchObject({ completePercent: "100", scheduledCompletePercent: null, scheduledPlannedByPercent: null, behindPlan: false });
    expect(completeTile(figures.totals, figures.statusDate)).toEqual({ value: "100%", detail: null, flag: { tone: "neutral", text: "No dated planned hours", icon: "minus" } });
    // The empty dated phase itself reads No planned hours, never a judged status.
    expect(figures.phases.map(phase => phase.status)).toEqual(["NO_PLANNED_HOURS", "NOT_SCHEDULED"]);
  });

  it("words Hours spent against the completed work and stays neutral while entries are missing", () => {
    expect(spentTile(totals)).toEqual({ value: "818 h", detail: `of ${hoursText("1552")} h planned`, flag: { tone: "warning", text: "147 h over for the completed work" } });
    expect(spentTile({ ...complete, overForCompletedHours: null }).flag).toEqual({ tone: "success", text: "Within plan for the completed work" });
    expect(spentTile({ ...totals, overForCompletedHours: "0.01" }).flag).toEqual({ tone: "neutral", text: "Within plan for the completed work" });
    expect(spentTile({ ...totals, spentRecorded: 0 }).flag).toEqual({ tone: "neutral", text: "No hours recorded yet" });
  });

  it("never shows a green forecast while entries are missing", () => {
    expect(forecastTile(totals)).toEqual({ value: `${hoursText("1892")} h`, detail: null, flag: { tone: "warning", text: "+340 h vs. plan (+22%)" } });
    const under = { ...complete, forecastAtFinishHours: "8", forecastOverPlanHours: "-2", forecastOverPlanPercent: "-20" };
    expect(forecastTile(under).flag).toEqual({ tone: "success", text: "-2 h vs. plan (-20%)" });
    expect(forecastTile({ ...under, completionNotRecorded: 1 }).flag.tone).toBe("neutral");
    expect(forecastTile({ ...totals, forecastAtFinishHours: null, forecastOverPlanHours: null }))
      .toEqual({ value: null, detail: null, flag: { tone: "neutral", text: "Appears once work is completed" } });
  });

  it("words the Timeline tile as days elapsed of the scheduled span", () => {
    expect(timelineTile(totals)).toEqual({ value: "56%", detail: "elapsed", flag: { tone: "neutral", text: "Day 89 of 158 · finish 5 Feb 2027" } });
    expect(timelineTile({ ...totals, elapsedPercent: null, elapsedDays: null, totalDays: null, plannedFinish: null }))
      .toEqual({ value: null, detail: null, flag: { tone: "neutral", text: "No scheduled phases" } });
  });

  it("marks calculated completion in words (D-221 / ADR-117 decision 4)", () => {
    expect(calculatedTitle({ completionRecorded: 3, completionCalculated: 0 })).toBeNull();
    expect(calculatedTitle({ completionRecorded: 3, completionCalculated: 1 })).toBe("Calculated from hours spent ÷ planned hours for 1 work package; entered for 2");
    expect(calculatedTitle({ completionRecorded: 2, completionCalculated: 2 })).toBe("Calculated from hours spent ÷ planned hours for 2 work packages");
    const calculated = { ...totals, undatedPlannedHours: "0", completionRecorded: 4, completionCalculated: 4 };
    expect(completeTile(calculated, "2026-11-27").detail).toBe("planned by 27\u00a0Nov: 45% · calc. from hours spent");
    expect(completeTile({ ...calculated, plannedByStatusDatePercent: null, plannedByStatusDateHours: null }, "2026-11-27").detail).toBe("calc. from hours spent");
    // Fix round 0, item 4: the tile's calc. words carry the counts (tooltip and screen-reader text), as rows do.
    const mixed = completeTile({ ...totals, undatedPlannedHours: "0", completionRecorded: 3, completionCalculated: 2 }, "2026-11-27");
    expect(mixed).toMatchObject({ detail: "planned by 27\u00a0Nov: 45% · partly calc. from hours spent",
      detailTitle: "Calculated from hours spent ÷ planned hours for 2 work packages; entered for 1" });
    expect(completeTile({ ...totals, completionCalculated: 0 }, "2026-11-27").detailTitle).toBeUndefined();
  });

  it("states missing entries once and explains partial rows", () => {
    expect(missingNotice(totals)).toBe("Figures are incomplete: completion missing for 2 work packages, hours missing for 3. Only work that should have started is counted. Rows with a gap say “partial”.");
    expect(missingNotice({ ...totals, completionNotRecorded: 0, spentNotRecorded: 1 })).toBe("Figures are incomplete: hours missing for 1 work package. Only work that should have started is counted. Rows with a gap say “partial”.");
    expect(missingNotice(complete)).toBeNull();
    expect(partialTitle({ spentNotRecorded: 1, completionNotRecorded: 2, completionRecorded: 1 })).toBe("Incomplete: completion missing for 2, hours missing for 1 work package(s)");
    expect(partialTitle({ spentNotRecorded: 1, completionNotRecorded: 0, completionRecorded: 0 })).toBeNull();
    expect(partialTitle({ spentNotRecorded: 0, completionNotRecorded: 0, completionRecorded: 3 })).toBeNull();
  });

  it("shows Gantt rows below open rows only and expands to a level", () => {
    const input: ProgressInput = {
      today: "2026-01-12", histories: [],
      phases: [{ phaseId: "build", name: "Build", code: "P1", sortOrder: 0, startDate: "2026-01-01", finishDate: "2026-01-10" }],
      baselineItems: [
        { scopeItemId: "root", parentId: null, sortOrder: 0, title: "Root", code: "1" },
        { scopeItemId: "area", parentId: "root", sortOrder: 0, title: "Area", code: "1.1" },
        { scopeItemId: "wp", parentId: "area", sortOrder: 0, title: "Package", code: "1.1.1" },
      ],
      planned: [{ scopeItemId: "wp", expectedEffortHours: "8", allocations: [{ phaseId: "build", hours: "8" }] }],
      current: [],
    };
    const { phases } = progressFigures(input);
    const keys = (open: Set<string>) => ganttRows(phases, open).map(row => `${row.depth}:${row.key}`);
    expect(keys(new Set())).toEqual(["0:build"]);
    expect(keys(expandedToLevel(phases, 1))).toEqual(["0:build", "1:build/root"]);
    expect(keys(expandedToLevel(phases, 3))).toEqual(["0:build", "1:build/root", "2:build/area", "3:build/wp"]);
    // A closed parent hides its descendants even when they are open.
    const open = expandedToLevel(phases, 3);
    open.delete("build/root");
    expect(keys(open)).toEqual(["0:build", "1:build/root"]);
    expect(ganttRows(phases, new Set())[0]).toMatchObject({ name: "Build", code: null, hasChildren: true });
  });

  it("shows Gantt hours that add up to their parent as displayed (#1022 review)", () => {
    const input: ProgressInput = {
      today: "2026-01-12", histories: [],
      phases: [{ phaseId: "build", name: "Build", code: null, sortOrder: 0, startDate: "2026-01-01", finishDate: "2026-01-10" }],
      baselineItems: [
        { scopeItemId: "root", parentId: null, sortOrder: 0, title: "Root", code: "1" },
        ...["a", "b", "c"].map((scopeItemId, sortOrder) => ({ scopeItemId, parentId: "root", sortOrder, title: scopeItemId, code: null })),
        { scopeItemId: "solo", parentId: null, sortOrder: 1, title: "Solo", code: "2" },
      ],
      planned: [
        ...["a", "b"].map(scopeItemId => ({ scopeItemId, expectedEffortHours: "1.25", allocations: [{ phaseId: "build", hours: "1.25" }] })),
        { scopeItemId: "c", expectedEffortHours: "3", allocations: [{ phaseId: "build", hours: "3" }] },
        { scopeItemId: "solo", expectedEffortHours: "0.04", allocations: [{ phaseId: "build", hours: "0.04" }] },
      ],
      current: ["a", "b", "c", "solo"].map(scopeItemId => ({ scopeItemId, code: null, title: scopeItemId, lifecycleState: "ACTIVE" as const,
        stateAtBaseline: "WORK_PACKAGE" as const, actualEffortHours: "1", completionPercent: null })),
    };
    // Spent 1 h on each package splits as 1 h per package: Root 3 h, Solo 1 h.
    const rows = ganttRows(progressFigures(input).phases, expandedToLevel(progressFigures(input).phases, 3));
    const shown = Object.fromEntries(rows.map(row => [row.name, [row.display.plannedHours, row.display.spentHours]]));
    // Exact: Build 5.54, Root 5.5 (a 1.25, b 1.25, c 3), Solo 0.04. Rounded alone a and b would read 1.3 + 1.3 under 2.5.
    expect(shown).toEqual({ Build: ["5.5", "4"], Root: ["5.5", "3"], a: ["1.3", "1"], b: ["1.2", "1"], c: ["3", "1"], Solo: ["0", "1"] });
    // A finished row's completed hours never exceed its shown planned hours (#1022 review).
    const finished = ganttRows(progressFigures({ ...input, current: input.current.map(item => ({ ...item, completionPercent: "100" })) }).phases,
      expandedToLevel(progressFigures(input).phases, 3));
    expect(Object.fromEntries(finished.map(row => [row.name, [row.display.completedHours, row.display.plannedHours]])))
      .toMatchObject({ a: ["1.3", "1.3"], b: ["1.2", "1.2"], c: ["3", "3"] });
    for (const [parent, children] of [["Build", ["Root", "Solo"]], ["Root", ["a", "b", "c"]]] as const) {
      const sum = children.reduce((total, name) => total + Number(shown[name]![0]), 0);
      expect(sum.toFixed(1)).toBe(Number(shown[parent]![0]).toFixed(1));
    }
  });

  it("scales the trend from zero to a rounded top and steps the recorded lines", () => {
    const scale = chartScale(ready.figures.series, ready.figures.today, ready.figures.statusDate)!;
    expect(scale.ticks).toEqual([0, 500, 1000, 1500, 2000]);
    expect(scale.startDay).toBe(dayNumber("2026-09-01"));
    const size = { left: 0, width: 100, top: 0, height: 100 };
    const points = [{ date: "2026-09-01", hours: "0" }, { date: "2026-09-02", hours: "1000" }];
    const unit = { startDay: dayNumber("2026-09-01"), endDay: dayNumber("2026-09-03"), maxHours: 2000, ticks: [] };
    expect(linePoints(points, unit, size, false)).toBe("0.0,100.0 50.0,50.0");
    expect(linePoints(points, unit, size, true)).toBe("0.0,100.0 50.0,100.0 50.0,50.0");
    expect(chartScale({ planned: [], spent: [], completed: [] }, "2026-11-29", "2026-11-20")).toBeNull();
  });

  it("keeps the status date inside the trend when it lies before the first point (#1022 review)", () => {
    // Today Monday 7 Dec, the plan starts that day; the status date is Friday 4 Dec, its line at the start of 5 Dec.
    const series = { planned: [{ date: "2026-12-07", hours: "0" }, { date: "2026-12-17", hours: "100" }], spent: [], completed: [] };
    const scale = chartScale(series, "2026-12-07", "2026-12-04")!;
    expect(scale.startDay).toBe(dayNumber("2026-12-05"));
    expect(scale.lastDay).toBe(dayNumber("2026-12-17"));
  });

  it("labels a baseline with its name, version and date", () => {
    expect(baselineLabel(ready.baselines[0]!)).toBe("Re-baseline after design (v2) · 2026-10-16");
    // The creation day is the viewer's calendar day, as on the Baselines tab: 01:30 in Berlin is still 28 August in UTC.
    const offer = { name: "Offer", versionLabel: null, createdAt: "2026-08-28T23:30:00.000Z" };
    expect(baselineLabel(offer, "Europe/Berlin")).toBe("Offer · 2026-08-29");
    expect(baselineLabel(offer, "UTC")).toBe("Offer · 2026-08-28");
    expect(localDate("2026-12-31T23:30:00.000Z", "Asia/Tokyo")).toBe("2027-01-01");
  });

  it("reads the table from the lines as drawn: planned interpolated exactly, recorded lines carried forward", () => {
    const planned = [{ date: "2026-03-01", hours: "0" }, { date: "2026-03-11", hours: "100" }];
    const spent = [{ date: "2026-03-06", hours: "40" }, { date: "2026-03-09", hours: "55" }, { date: "2026-03-10", hours: "55" }];
    expect(seriesValueAt(planned, "2026-03-06", false)).toBe("50");
    expect(seriesValueAt(planned, "2026-02-28", false)).toBeNull();
    expect(seriesValueAt(spent, "2026-03-08", true)).toBe("40");
    expect(seriesValueAt(spent, "2026-03-05", true)).toBeNull();
    const exact = [{ date: "2026-03-01", hours: "0" }, { date: "2026-03-04", hours: "3.15" }];
    expect(hoursText(seriesValueAt(exact, "2026-03-02", false)!)).toBe("1.1");
    expect(tickText(1000)).toBe(hoursText("1000"));
    expect(tickText(2.5)).toBe("2.5");
  });

  it("handles the full four-digit date range on the trend (#792 review)", () => {
    expect(dateOf(dayNumber("0050-03-01"))).toBe("0050-03-01");
    expect(dateOf(dayNumber("9999-12-31") + 1)).toBe("9999-12-31");
    const extreme = { planned: [{ date: "9999-12-01", hours: "0" }, { date: "9999-12-31", hours: "90" }], spent: [], completed: [] };
    const scale = chartScale(extreme, "9999-12-15", "9999-12-10")!;
    const xs = linePoints(extreme.planned, scale, { left: 0, width: 100, top: 0, height: 100 }, false).split(" ").map(point => Number(point.split(",")[0]));
    expect(xs).toEqual([0, 100]);
  });
});

describe("Hours by week close-again action (#1052)", () => {
  const input: WeeklyHoursInput = {
    today: "2026-12-08", level: 2, settingEnabled: true, fromWeek: "2026-11-30", toWeek: "2026-11-30",
    snapshots: [{ weekStart: "2026-11-23", projectSequence: 1 }, { weekStart: "2026-11-30", projectSequence: 2 }],
    items: [], revisions: [],
  };
  const recorded = weeklyHours(input);
  const closeAgainLabel = "Close week 49 again with the hours entered by hand";
  const closeWeek = () => {};

  type WeekActions = Pick<ComponentProps<typeof WeeklyHoursView>, "onCloseWeek" | "onCloseWeekAgain">;
  function renderHours(data = recorded, actions: WeekActions = { onCloseWeek: closeWeek, onCloseWeekAgain: closeWeek }) {
    return renderToStaticMarkup(createElement(WeeklyHoursView, {
      data: { ...data, workbookPackages: [] }, ...actions, billingLoading: false, selectionKey: "", canEdit: true, onOpenItem: () => {}, loading: false, viewSwitch: null, contract: "ALL",
      onRange: () => {}, level: 2, onLevel: () => {}, projectCode: "TEST",
    }));
  }

  it("shows the action in the footer even when the selection has no rows or other footnotes", () => {
    const html = renderHours();
    expect(html).toContain("No hours imported for this selection");
    expect(html).toMatch(/<ul class="progress-hours__foot"><li>Week 49 is recorded\. Hours entered after it was recorded count in the next recorded week unless you close week 49 again\./);
    expect(html).toContain(`class="tool-button">${closeAgainLabel}</button>`);
  });

  it.each([
    ["weekly hours are off", { settingEnabled: false }],
    ["there are no imports", { snapshots: [] }],
    ["the most recent import is older than last week", { toWeek: "2026-11-23", fromWeek: "2026-11-23", snapshots: input.snapshots.slice(0, 1) }],
  ])("omits the action when %s", (_reason, overrides) => {
    expect(renderHours(weeklyHours({ ...input, ...overrides }))).not.toContain(closeAgainLabel);
  });

  it.each([
    ["View mode", { onCloseWeek: closeWeek }],
    ["Viewer access", {}],
  ])("omits the action with %s", (_mode, actions) => {
    expect(renderHours(recorded, actions)).not.toContain(closeAgainLabel);
  });

  it("keeps the existing close action while last week is missing and blocked", () => {
    const html = renderHours(weeklyHours({ ...input, snapshots: input.snapshots.slice(0, 1) }));
    expect(html).toContain("Close week 49 with the hours entered by hand");
    expect(html).not.toContain(closeAgainLabel);
  });

  it("asks read-only viewers to contact an editor when no week has been recorded (#1065)", () => {
    const html = renderHours(weeklyHours({ ...input, snapshots: [] }), {});
    expect(html).toContain("No week recorded yet. Ask someone who can edit this project to import last week’s Jira file.");
    expect(html).not.toContain("Close week 49 with the hours entered by hand");
  });

  it("offers last week even when the range ends earlier", () => {
    expect(renderHours(weeklyHours({ ...input, fromWeek: "2026-11-23", toWeek: "2026-11-23" }))).toContain(closeAgainLabel);
  });
});
