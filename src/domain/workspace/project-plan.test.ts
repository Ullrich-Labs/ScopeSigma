import { describe, expect, it } from "vitest";
import type { PlanPhase } from "@/contracts/project-plan";
import { dayOf } from "@/domain/progress/calendar";
import { buildProjectPlan } from "./project-plan";
import { spacedTimelineLabels, timelineTicks, type TimelineResolution } from "./timeline-axis";

function phase(id: string, patch: Partial<PlanPhase> = {}): PlanPhase {
  return { id, revisionId: `${id}-r1`, revisionNumber: 1, parentPhaseId: null, code: null, name: id, sortOrder: 0,
    startDate: "2026-10-01", finishDate: "2026-10-07", workingDurationMinutes: null, calendarName: null, ...patch };
}
const today = "2026-10-02";

describe("recorded project phase plan", () => {
  it("orders parents before children, then siblings by order, name, and stable id", () => {
    const phases = [phase("child", { parentPhaseId: "parent", sortOrder: -1 }), phase("b", { name: "Same", sortOrder: 1 }),
      phase("parent", { name: "A parent" }), phase("a", { name: "Same", sortOrder: 1 }),
      phase("first", { name: "A", sortOrder: 1 }), phase("grandchild", { parentPhaseId: "child" })];
    const original = structuredClone(phases);
    const plan = buildProjectPlan(phases, today);
    expect(plan.rows.map(row => [row.phase.id, row.depth, row.isParent])).toEqual([
      ["parent", 0, true], ["child", 1, true], ["grandchild", 2, false], ["first", 0, false], ["a", 0, false], ["b", 0, false],
    ]);
    expect(phases).toEqual(original);
  });

  it("names each missing date and never infers dates from duration or children", () => {
    const plan = buildProjectPlan([phase("parent", { startDate: null, finishDate: null, workingDurationMinutes: "4800" }),
      phase("child", { parentPhaseId: "parent" }), phase("no-start", { startDate: null, finishDate: "2027-01-01" }),
      phase("no-finish", { startDate: "2025-01-01", finishDate: null })], today);
    const row = (id: string) => plan.rows.find(value => value.phase.id === id)!;
    expect(row("parent")).toMatchObject({ missing: ["start date", "end date"], calendarDays: null, bar: null });
    expect(row("no-start").missing).toEqual(["start date"]);
    expect(row("no-finish").missing).toEqual(["end date"]);
    expect(plan).toMatchObject({ scheduledCount: 1, startDate: "2026-10-01", finishDate: "2026-10-07", calendarDays: 7 });
  });

  it("uses inclusive single-day bars and pads Monday through Sunday", () => {
    const plan = buildProjectPlan([phase("one", { startDate: "2026-10-04", finishDate: "2026-10-04" })], "2026-10-04");
    expect(plan.calendarDays).toBe(1);
    expect(plan.range).toEqual({ startDay: dayOf("2026-09-28"), endDay: dayOf("2026-10-05") });
    expect(plan.ticks.map(tick => tick.label)).toEqual(["2026-KW40"]);
    expect(plan.rows[0]).toMatchObject({ calendarDays: 1, bar: { offset: 6 / 7, width: 1 / 7 } });
    expect(plan.todayPosition).toBe(6 / 7);
  });

  it("keeps overlapping phases and parent dates as independently recorded", () => {
    const plan = buildProjectPlan([phase("parent", { startDate: "2026-09-30", finishDate: "2026-10-02" }),
      phase("child", { parentPhaseId: "parent", startDate: "2026-10-01", finishDate: "2026-10-10" }),
      phase("overlap", { startDate: "2026-10-05", finishDate: "2026-10-06" })], today);
    expect(plan).toMatchObject({ startDate: "2026-09-30", finishDate: "2026-10-10", calendarDays: 11, scheduledCount: 3 });
    expect(plan.ticks.map(tick => tick.label)).toEqual(["2026-KW40", "2026-KW41"]);
    expect(plan.rows.find(row => row.phase.id === "parent")).toMatchObject({ calendarDays: 3, bar: { offset: 2 / 14, width: 3 / 14 } });
    expect(plan.rows.find(row => row.phase.id === "child")).toMatchObject({ calendarDays: 10, bar: { offset: 3 / 14, width: 10 / 14 } });
  });

  it("has no range, dates, length, or today marker for an empty project", () => {
    expect(buildProjectPlan([], today)).toEqual({ rows: [], scheduledCount: 0, startDate: null, finishDate: null, calendarDays: null, range: null, resolution: "weeks", ticks: [], todayPosition: null, todayEdge: null, todayOffset: null });
  });

  it("keeps unscheduled phases without inventing a timeline", () => {
    const plan = buildProjectPlan([phase("unknown", { startDate: null, finishDate: null })], today);
    expect(plan.rows).toHaveLength(1);
    expect(plan).toMatchObject({ scheduledCount: 0, calendarDays: null, range: null, resolution: "weeks", ticks: [], todayPosition: null });
  });

  it("treats orphan and cyclic parent references as top level without looping", () => {
    const plan = buildProjectPlan([phase("a", { parentPhaseId: "b" }), phase("b", { parentPhaseId: "a" }),
      phase("self", { parentPhaseId: "self" }), phase("orphan", { parentPhaseId: "missing" }),
      phase("child", { parentPhaseId: "a" })], today);
    expect(plan.rows.map(row => [row.phase.id, row.depth])).toEqual([["a", 0], ["child", 1], ["b", 0], ["orphan", 0], ["self", 0]]);
  });

  it("positions today within the padded range, including boundary days", () => {
    const phases = [phase("phase")];
    expect(buildProjectPlan(phases, "2026-09-28").todayPosition).toBe(0);
    expect(buildProjectPlan(phases, "2026-10-11").todayPosition).toBe(13 / 14);
    expect(buildProjectPlan(phases, "2026-09-27").todayPosition).toBeNull();
    expect(buildProjectPlan(phases, "2026-10-12").todayPosition).toBeNull();
  });

  it("pins today to the nearer edge outside the shown weeks and counts days to the start or since the finish (#767)", () => {
    const phases = [phase("phase")]; // 2026-10-01 to 2026-10-07, shown 2026-09-28 to 2026-10-11
    expect(buildProjectPlan(phases, "2026-09-27")).toMatchObject({ todayPosition: null, todayEdge: "start", todayOffset: { relation: "starts-in", days: 4 } });
    expect(buildProjectPlan(phases, "2026-10-12")).toMatchObject({ todayPosition: null, todayEdge: "end", todayOffset: { relation: "finished-ago", days: 5 } });
    expect(buildProjectPlan(phases, "2027-10-07")).toMatchObject({ todayEdge: "end", todayOffset: { relation: "finished-ago", days: 365 } });
    // Inside the padded weeks the marker sits on the timeline, yet the plan has not started or has finished.
    expect(buildProjectPlan(phases, "2026-09-29")).toMatchObject({ todayEdge: null, todayOffset: { relation: "starts-in", days: 2 } });
    expect(buildProjectPlan(phases, "2026-10-09")).toMatchObject({ todayEdge: null, todayOffset: { relation: "finished-ago", days: 2 } });
    expect(buildProjectPlan(phases, "2026-10-01")).toMatchObject({ todayEdge: null, todayOffset: null });
    expect(buildProjectPlan(phases, "2026-10-07")).toMatchObject({ todayEdge: null, todayOffset: null });
  });

  it("uses a single day scale for the bars and Today at every resolution", () => {
    const phases = [phase("phase", { startDate: "2024-12-30", finishDate: "2027-06-03" }),
      phase("one-day", { startDate: "2026-01-01", finishDate: "2026-01-01" })];
    expect(buildProjectPlan(phases, today).resolution).toBe("months");
    for (const resolution of ["weeks", "months", "quarters", "years"] as const) {
      const plan = buildProjectPlan(phases, "2026-01-01", resolution);
      const oneDay = plan.rows.find(row => row.phase.id === "one-day")!;
      expect(plan.resolution).toBe(resolution);
      expect(oneDay.bar?.offset).toBe(plan.todayPosition);
      expect(oneDay.bar?.width).toBe(1 / (plan.range!.endDay - plan.range!.startDay));
      expect(buildProjectPlan(phases, "2028-01-01", resolution).todayEdge).toBe("end");
    }
  });

  it("uses UTC calendar days across daylight-saving changes and leap days", () => {
    expect(buildProjectPlan([phase("dst", { startDate: "2026-10-24", finishDate: "2026-10-26" })], today).calendarDays).toBe(3);
    expect(buildProjectPlan([phase("leap", { startDate: "2028-02-28", finishDate: "2028-03-01" })], today).calendarDays).toBe(3);
  });
});

const range = (from: string, to: string) => ({ startDay: dayOf(from), endDay: dayOf(to) });

describe("timeline axis", () => {
  const cases = [
    { resolution: "weeks", from: "2020-12-30", boundary: "2021-01-04", to: "2021-01-06", labels: ["2020-KW53", "2021-KW01"] },
    { resolution: "months", from: "2026-12-18", boundary: "2027-01-01", to: "2027-01-06", labels: ["Dec 2026", "Jan 2027"] },
    { resolution: "quarters", from: "2026-11-18", boundary: "2027-01-01", to: "2027-02-11", labels: ["Q4 2026", "Q1 2027"] },
    { resolution: "years", from: "2026-04-22", boundary: "2027-01-01", to: "2027-07-11", labels: ["2026", "2027"] },
  ] satisfies { resolution: TimelineResolution; from: string; boundary: string; to: string; labels: string[] }[];

  it.each(cases)("clips the first and last $resolution at a year boundary", ({ resolution, from, boundary, to, labels }) => {
    const span = range(from, to);
    const nextDay = dayOf(boundary);
    expect(timelineTicks(span, resolution)).toEqual([
      { startDay: span.startDay, endDay: nextDay, at: 0, label: labels[0] },
      { startDay: nextDay, endDay: span.endDay, at: (nextDay - span.startDay) / (span.endDay - span.startDay), label: labels[1] },
    ]);
    expect(timelineTicks(range(from, boundary), resolution)).toHaveLength(1);
  });

  it.each([["2026-12-31", "2026-KW53"], ["2027-01-01", "2026-KW53"], ["2024-12-30", "2025-KW01"],
    ["2027-01-04", "2027-KW01"], ["2026-11-02", "2026-KW45"], ["2021-01-03", "2020-KW53"]])("labels ISO week for %s as %s", (date, expected) => {
    const startDay = dayOf(date);
    expect(timelineTicks({ startDay, endDay: startDay + 1 }, "weeks")[0]?.label).toBe(expected);
  });

  it.each([
    ["2026-01-01", "2026-06-30", "weeks"],
    ["2026-01-01", "2026-07-01", "months"],
    ["2024-08-31", "2025-02-27", "weeks"],
    ["2024-08-31", "2025-02-28", "months"],
  ])("defaults a Plan from %s through %s to %s", (startDate, finishDate, resolution) => {
    const phases = [phase("span", { startDate, finishDate })];
    expect(buildProjectPlan(phases, today).resolution).toBe(resolution);
  });

  it("spaces labels after a short first period and handles the ends of the supported calendar", () => {
    const ticks = timelineTicks(range("0050-01-31", "0050-03-31"), "months");
    expect(ticks.map(tick => tick.label)).toEqual(["Jan 0050", "Feb 0050", "Mar 0050"]);
    expect(spacedTimelineLabels(ticks, 410).map(tick => tick.label)).toEqual(["Jan 0050", "Mar 0050"]);
    const endDay = dayOf("9999-12-31") + 1;
    expect(timelineTicks({ startDay: endDay - 1, endDay }, "months")).toEqual([
      { startDay: endDay - 1, endDay, at: 0, label: "Dec 9999" },
    ]);
  });

  it("keeps the endpoint label if it is too close to the previous label", () => {
    const ticks = timelineTicks(range("2026-10-01", "2027-01-02"), "months");
    ticks[3] = { ...ticks[3]!, at: 1 };
    expect(spacedTimelineLabels(ticks, 160).map(tick => tick.label)).toEqual(["Oct 2026", "Jan 2027"]);
  });

  it("bounds the number of ticks for huge imports and still covers the whole span", () => {
    const span = range("0000-01-01", "9999-12-31");
    const ticks = timelineTicks(span, "weeks");
    expect(ticks.length).toBeLessThanOrEqual(120);
    expect(ticks[0]).toMatchObject({ startDay: span.startDay, label: "-0001-KW52" });
    expect(ticks.at(-1)?.endDay).toBe(span.endDay);
  });
});
