import { describe, expect, it } from "vitest";
import type { BillingPackageEntry } from "@/domain/billing-packages";
import { decimal } from "@/domain/decimal";
import type { WeeklyHoursInput, WeeklyHoursItemInput, WeeklyHoursRevisionInput } from "@/contracts/weekly-hours";
import { remainingEffortRows, timeSheetRows } from "./customer-workbook";
import {
  coveredWeekProblem, importWeekChoices, isoWeek, lastWeekStart, weeklyHours, weeklyHoursCsv, weeklyHoursLedger, weeklyHoursText,
} from "./weekly-hours";

// 2026-12-08 is the Tuesday of ISO week 50; last week is W49 (Monday 2026-11-30).
const TODAY = "2026-12-08";
const W46 = "2026-11-09", W47 = "2026-11-16", W48 = "2026-11-23", W49 = "2026-11-30";

const item = (id: string, overrides: Partial<WeeklyHoursItemInput> = {}): WeeklyHoursItemInput => ({
  scopeItemId: id, parentId: null, sortOrder: 0, code: id, title: `Item ${id}`, departmentName: "Software", contractType: "EFFORT_BASED", ...overrides,
});
const rev = (scopeItemId: string, projectSequence: number, actualEffortHours: string | null): WeeklyHoursRevisionInput =>
  ({ scopeItemId, projectSequence, actualEffortHours });

function input(overrides: Partial<WeeklyHoursInput> = {}): WeeklyHoursInput {
  return { snapshots: [], revisions: [], items: [], today: TODAY, settingEnabled: true, level: 2, ...overrides };
}

describe("ISO weeks", () => {
  it("labels weeks by their Thursday's year", () => {
    expect(isoWeek(W49)).toEqual({ weekStart: W49, isoLabel: "2026-W49", label: "W49" });
    expect(isoWeek("2027-01-01").isoLabel).toBe("2026-W53");
    expect(isoWeek("2025-12-29").isoLabel).toBe("2026-W01");
    expect(isoWeek("2026-12-03").weekStart).toBe(W49);
  });

  it("last week is the ISO week before the one containing today", () => {
    expect(lastWeekStart(TODAY)).toBe(W49);
    expect(lastWeekStart("2026-12-07")).toBe(W49);
    expect(lastWeekStart("2026-12-06")).toBe(W48);
  });
});

describe("the week an import covers", () => {
  it("is not later than last week", () => {
    expect(coveredWeekProblem({ weekStart: W49, latestImportedWeek: W48, today: TODAY })).toBeNull();
    expect(coveredWeekProblem({ weekStart: "2026-12-07", latestImportedWeek: W48, today: TODAY })).toMatch(/has not ended/);
  });

  it("is not earlier than the latest imported week; the same week replaces it", () => {
    expect(coveredWeekProblem({ weekStart: W48, latestImportedWeek: W48, today: TODAY })).toBeNull();
    expect(coveredWeekProblem({ weekStart: W47, latestImportedWeek: W48, today: TODAY })).toMatch(/earlier than the latest imported week/);
  });

  it("must be a Monday", () => {
    expect(coveredWeekProblem({ weekStart: "2026-12-01", latestImportedWeek: null, today: TODAY })).toMatch(/Monday/);
  });

  it("offers the allowed weeks newest first, last week as the default", () => {
    expect(importWeekChoices({ latestImportedWeek: W47, today: TODAY }).map(week => week.label)).toEqual(["W49", "W48", "W47"]);
    expect(importWeekChoices({ latestImportedWeek: null, today: TODAY })).toHaveLength(8);
    expect(importWeekChoices({ latestImportedWeek: null, today: TODAY })[0]!.weekStart).toBe(W49);
  });
});

describe("weekly hours ledger", () => {
  // A: 10 h typed by hand, imported W47 at 12, W48 at 20, then typed 22, imported W49 at 21 (correction is per week).
  const revisions = [rev("A", 2, "10"), rev("A", 3, "12"), rev("A", 5, "20"), rev("A", 6, "22"), rev("A", 7, "21"),
    rev("B", 4, null), rev("B", 5, "5.5"), rev("B", 7, "3")];
  const snapshots = [{ weekStart: W47, projectSequence: 3 }, { weekStart: W48, projectSequence: 5 }, { weekStart: W49, projectSequence: 7 }];

  it("takes the first import as the opening balance and differences afterwards", () => {
    const ledger = weeklyHoursLedger({ snapshots, revisions });
    expect(ledger.weeks.map(week => [week.weekStart, week.opening])).toEqual([[W47, true], [W48, false], [W49, false]]);
    expect(Object.fromEntries([...ledger.hours.get("A")!].map(([week, hours]) => [week, hours.toFixed()])))
      .toEqual({ [W47]: "12", [W48]: "8", [W49]: "1" });
    expect(Object.fromEntries([...ledger.hours.get("B")!].map(([week, hours]) => [week, hours.toFixed()])))
      .toEqual({ [W47]: "0", [W48]: "5.5", [W49]: "-2.5" });
  });

  it("opening balance plus every week equals the recorded total at the latest import", () => {
    const ledger = weeklyHoursLedger({ snapshots, revisions });
    for (const [id, total] of [["A", "21"], ["B", "3"]] as const) {
      const sum = [...ledger.hours.get(id)!.values()].reduce((acc, hours) => acc.plus(hours), decimal("0"));
      expect(sum.toFixed()).toBe(total);
    }
  });

  it("counts hand-typed hours between imports in the next imported week and reports hours since the latest import", () => {
    const ledger = weeklyHoursLedger({ snapshots: snapshots.slice(0, 2), revisions });
    expect(ledger.hours.get("A")!.get(W48)!.toFixed()).toBe("8");
    expect(ledger.sinceLatestImport.get("A")!.toFixed()).toBe("1");
    expect(ledger.sinceLatestImport.get("B")!.toFixed()).toBe("-2.5");
  });

  it("lets a re-import of the same week replace the first; the latest counts", () => {
    const ledger = weeklyHoursLedger({ snapshots: [...snapshots.slice(0, 2), { weekStart: W48, projectSequence: 6 }], revisions });
    expect(ledger.weeks.map(week => week.weekStart)).toEqual([W47, W48]);
    expect(ledger.hours.get("A")!.get(W48)!.toFixed()).toBe("10");
  });

  it("has no weeks without imports", () => {
    const ledger = weeklyHoursLedger({ snapshots: [], revisions });
    expect(ledger.weeks).toEqual([]);
    expect(ledger.sinceLatestImport.get("A")!.toFixed()).toBe("21");
  });
});

describe("Hours by week view", () => {
  const items = [
    item("1", { code: "1", title: "Machine" }),
    item("1.1", { parentId: "1", code: "1.1", title: "Controls" }),
    item("1.1.1", { parentId: "1.1", code: "1.1.1", title: "PLC" }),
    item("1.1.1.1", { parentId: "1.1.1", code: "1.1.1.1", title: "PLC code", departmentName: "Software" }),
    item("1.1.2", { parentId: "1.1", code: "1.1.2", title: "HMI", departmentName: "Software", contractType: "FIXED_PRICE" }),
    item("1.2", { parentId: "1", code: "1.2", title: "Wiring", departmentName: null, contractType: "NOT_SET" }),
    item("2", { code: "2", title: "Project management", departmentName: "Project Management" }),
  ];
  const revisions = [rev("1.1.1.1", 2, "4"), rev("1.1.2", 2, "2"), rev("1.2", 2, "1"), rev("2", 2, "3"),
    rev("1.1.1.1", 4, "10"), rev("1.1.2", 4, "1.5"), rev("2", 4, "5")];
  const snapshots = [{ weekStart: W46, projectSequence: 2 }, { weekStart: W48, projectSequence: 4 }];

  it("groups by Department/Expertise, then the scope item at level 2, with a total row", () => {
    const view = weeklyHours(input({ snapshots, revisions, items, settingEnabled: false, fromWeek: W46, toWeek: W49 }));
    expect(view.columns.map(column => [column.label, column.status])).toEqual([["W46", "OPENING"], ["W47", "NO_IMPORT"], ["W48", "IMPORTED"], ["W49", "NO_IMPORT"]]);
    expect(view.rows.map(row => [row.kind, row.label, row.periodHours])).toEqual([
      ["TOTAL", "Total, all work", "17.5"],
      ["DEPARTMENT", "Project Management", "5"],
      ["ITEM", "Project management", "5"],
      ["DEPARTMENT", "Software", "11.5"],
      ["ITEM", "Controls", "11.5"],
      ["DEPARTMENT", "No Department/Expertise", "1"],
      ["ITEM", "Wiring", "1"],
    ]);
    const total = view.rows[0]!;
    expect(total.cells).toEqual([{ hours: "10", correction: false }, null, { hours: "7.5", correction: true }, null]);
    expect(view.blocked).toBe(false);
    expect(view.missingLastWeek).toBe(false);
  });

  it("shows level 3 items and never goes deeper", () => {
    const view = weeklyHours(input({ snapshots, revisions, items, settingEnabled: false, fromWeek: W48, toWeek: W48, level: 3 }));
    expect(view.rows.filter(row => row.kind === "ITEM").map(row => [row.code, row.periodHours])).toEqual([
      ["2", "2"], ["1.1.1", "6"], ["1.1.2", "-0.5"],
    ]);
  });

  it("marks a lowered total as a correction and totals by contract type", () => {
    const view = weeklyHours(input({ snapshots, revisions, items, settingEnabled: false, fromWeek: W48, toWeek: W48 }));
    expect(view.contractTotals).toEqual({ EFFORT_BASED: "8", FIXED_PRICE: "-0.5", NOT_SET: "0" });
    expect(view.rows.find(row => row.label === "Controls")!.correction).toBe(true);
    expect(view.rows.find(row => row.label === "Project management")!.correction).toBe(false);
  });

  it("filters the grid by contract type but keeps all contract totals", () => {
    const view = weeklyHours(input({ snapshots, revisions, items, settingEnabled: false, fromWeek: W46, toWeek: W48, contractType: "FIXED_PRICE" }));
    expect(view.rows.map(row => row.label)).toEqual(["Total, fixed price", "Software", "Controls"]);
    expect(view.contractTotals.EFFORT_BASED).toBe("15");
    expect(view.notSetCount).toBe(1);
  });

  it("blocks a range that includes last week while the setting is on and last week is not imported", () => {
    const view = weeklyHours(input({ snapshots, revisions, items }));
    expect(view.missingLastWeek).toBe(true);
    expect(view.blocked).toBe(true);
    expect(view.toWeek).toBe(W49);
    expect(view.rows).toEqual([]);
    expect(view.exportRows).toEqual([]);
    expect(view.lastWeek).toEqual({ weekStart: W49, isoLabel: "2026-W49", label: "W49", dueDate: "2026-12-08" });
    const earlier = weeklyHours(input({ snapshots, revisions, items, toWeek: W48 }));
    expect(earlier.blocked).toBe(false);
    expect(earlier.missingLastWeek).toBe(true);
    expect(earlier.rows.length).toBeGreaterThan(0);
  });

  it("does not block when last week is imported", () => {
    const view = weeklyHours(input({ snapshots: [...snapshots, { weekStart: W49, projectSequence: 4 }], revisions, items }));
    expect(view.missingLastWeek).toBe(false);
    expect(view.blocked).toBe(false);
  });

  it("defaults to the last four weeks, offers weeks from the first import, and clamps the range", () => {
    const view = weeklyHours(input({ snapshots, revisions, items, settingEnabled: false }));
    expect([view.fromWeek, view.toWeek]).toEqual([W46, W49]);
    expect(view.weekChoices.map(week => week.label)).toEqual(["W46", "W47", "W48", "W49"]);
    const clamped = weeklyHours(input({ snapshots, revisions, items, settingEnabled: false, fromWeek: "2026-01-05", toWeek: "2027-01-04" }));
    expect([clamped.fromWeek, clamped.toWeek]).toEqual([W46, W49]);
  });

  it("without any import offers only last week and has no rows", () => {
    const view = weeklyHours(input({ revisions, items }));
    expect(view.hasImports).toBe(false);
    expect(view.weekChoices.map(week => week.weekStart)).toEqual([W49]);
    expect(view.sinceLatestImport).toBe("17.5");
  });

  it("exports one row per department, scope item and contract type that adds up to the screen", () => {
    const withMixed = [...items, item("1.1.3", { parentId: "1.1", code: "1.1.3", title: "Safety", contractType: "FIXED_PRICE" })];
    const view = weeklyHours(input({ snapshots, revisions: [...revisions, rev("1.1.3", 4, "2")],
      items: withMixed, settingEnabled: false, fromWeek: W46, toWeek: W48 }));
    expect(view.exportRows.map(row => [row.department, row.code, row.contractType, row.periodHours])).toEqual([
      ["Project Management", "2", "EFFORT_BASED", "5"],
      ["Software", "1.1", "EFFORT_BASED", "10"],
      ["Software", "1.1", "FIXED_PRICE", "3.5"],
      ["No Department/Expertise", "1.2", "NOT_SET", "1"],
    ]);
    const csv = weeklyHoursCsv(view);
    expect(csv.startsWith("﻿")).toBe(true);
    const lines = csv.slice(1).trimEnd().split("\r\n");
    expect(lines[0]).toBe('"Department/Expertise","Scope item code","Scope item","Contract type","2026-W46 (opening balance)","2026-W47","2026-W48","Total hours"');
    expect(lines[3]).toBe('"Software","1.1","Controls","Fixed price","2.00","","1.50","3.50"');
    expect(lines).toHaveLength(5);
  });

  it("writes week and total cells as plain numbers so spreadsheets can add them (Fable H1)", () => {
    // W46 opens at 4, W47 has no import, W48 drops to 3.5 (a negative week) while the other package rises (a correction).
    const view = weeklyHours(input({ settingEnabled: false, fromWeek: W46, toWeek: W48,
      items: [item("1", { code: "1", title: "Lower" }), item("2", { code: "2", title: "Higher" })],
      snapshots: [{ weekStart: W46, projectSequence: 2 }, { weekStart: W48, projectSequence: 4 }],
      revisions: [rev("1", 2, "4"), rev("2", 2, "1"), rev("1", 4, "3.5"), rev("2", 4, "3")] }));
    const records = weeklyHoursCsv(view).slice(1).trimEnd().split("\r\n").slice(1);
    expect(view.rows[0]!.cells[2]).toEqual({ hours: "1.5", correction: true });
    expect(records).toEqual([
      '"Software","1","Lower","Effort based","4.00","","-0.50","3.50"',
      '"Software","2","Higher","Effort based","1.00","","2.00","3.00"',
    ]);
  });

  it("protects text cells against spreadsheet formulas", () => {
    const view = weeklyHours(input({ snapshots, revisions, items: items.map(row => row.scopeItemId === "2" ? { ...row, title: "=HYPERLINK()" } : row),
      settingEnabled: false, fromWeek: W46, toWeek: W48 }));
    expect(weeklyHoursCsv(view)).toContain(`"'=HYPERLINK()"`);
  });
});

describe("customer workbook copy", () => {
  const packageEntry = (code: string, modul = "M1"): BillingPackageEntry =>
    ({ id: code, code, name: code, modul, lifecycleState: "ACTIVE" });
  const packages = [packageEntry("AP-002"), packageEntry("AP-001", "\t=M\n1")];

  const input: WeeklyHoursInput = {
    today: "2026-12-07", settingEnabled: true, level: 2, contractType: "FIXED_PRICE",
    fromWeek: "2026-11-09", toWeek: "2026-11-30",
    items: [
      item("1", { title: "Group", billingPackageId: "AP-002", contractType: "FIXED_PRICE" }),
      item("1.1", { title: "+Item\tone", parentId: "1", contractType: "FIXED_PRICE" }),
      item("1.1.1", { title: "Item leaf", parentId: "1.1", contractType: "FIXED_PRICE" }),
      item("1.2", { title: "Item two", parentId: "1", contractType: "FIXED_PRICE" }),
      item("2", { title: "Item three", departmentName: "Mechanical", billingPackageId: "AP-002", contractType: "FIXED_PRICE" }),
      item("3", { title: "Item four" }),
    ],
    snapshots: [
      { weekStart: "2026-11-09", projectSequence: 1 },
      { weekStart: "2026-11-23", projectSequence: 2 },
      { weekStart: "2026-11-30", projectSequence: 3 },
    ],
    revisions: [
      { scopeItemId: "1.1.1", projectSequence: 1, actualEffortHours: "10" },
      { scopeItemId: "1.1.1", projectSequence: 2, actualEffortHours: "16.5" },
      { scopeItemId: "1.2", projectSequence: 2, actualEffortHours: "2.35" },
      { scopeItemId: "2", projectSequence: 2, actualEffortHours: "34" },
      { scopeItemId: "1.1.1", projectSequence: 3, actualEffortHours: "13" },
      { scopeItemId: "3", projectSequence: 3, actualEffortHours: "90" },
    ],
  };

  it("writes only A–L, in week, package and department order, using Monday and the selected scope level", () => {
    const view = weeklyHours(input);
    const copy = timeSheetRows(view, packages);
    expect(copy).toMatchObject({ rowCount: 5, openingExcluded: true, unassigned: [] });
    const cells = copy.text.split("\r\n").map(row => row.split("\t"));
    expect(cells).toEqual([
      ["Nov-26", "", "", "23.11.2026", "M1", "AP-002", "", "Mechanical", "Item three", "", "", "34"],
      ["Nov-26", "", "", "23.11.2026", "M1", "AP-002", "", "Software", "'+Item one, Item two", "", "", "8.85"],
      ["Nov-26", "", "", "23.11.2026", "' =M 1", "AP-001", "", "n/a", "n/a", "", "", "0"],
      ["Nov-26", "", "", "30.11.2026", "M1", "AP-002", "", "Software", "'+Item one", "", "", "-3.5"],
      ["Nov-26", "", "", "30.11.2026", "' =M 1", "AP-001", "", "n/a", "n/a", "", "", "0"],
    ]);
    expect(cells.map(row => row.length)).toEqual([12, 12, 12, 12, 12]);
    const total = view.rows.find(row => row.kind === "TOTAL")!;
    for (const [index, column] of view.columns.entries()) {
      if (column.status !== "IMPORTED") continue;
      const date = column.weekStart === "2026-11-23" ? "23.11.2026" : "30.11.2026";
      const copied = cells.filter(row => row[3] === date).reduce((sum, row) => sum.plus(row[11]!), decimal("0"));
      expect(copied.toFixed(2)).toBe(weeklyHoursText(total.cells[index]!.hours));
    }
    expect(timeSheetRows(weeklyHours({ ...input, level: 3 }), packages).text).toContain("Item leaf, Item two");
  });

  it.each([
    ["2025-12-29", "Dec-25", "29.12.2025"], // Monday of ISO week 1 of 2026.
    ["2026-11-02", "Nov-26", "02.11.2026"],
    ["2027-01-04", "Jan-27", "04.01.2027"],
  ])("writes the service month and zero-padded Monday for %s", (weekStart, period, date) => {
    const view = weeklyHours({
      ...input,
      today: "2027-01-11",
      fromWeek: weekStart,
      toWeek: weekStart,
      snapshots: [{ weekStart: "2025-12-22", projectSequence: 1 }, { weekStart, projectSequence: 2 }],
      revisions: [],
    });
    const [firstRow] = timeSheetRows(view, packages).text.split("\r\n");
    expect(firstRow?.split("\t").slice(0, 4)).toEqual([period, "", "", date]);
  });

  it("copies current remaining effort in list order with plain numbers and protected IDs", () => {
    expect(remainingEffortRows([
      { code: "AP-002", remainingHours: "1234.567" },
      { code: "@AP-001\n", remainingHours: "0.00" },
      { code: "-001", remainingHours: "6.5" },
      { code: '"AP-003', remainingHours: "1" },
    ])).toEqual({ rowCount: 4, text: "AP-002\t1234.57\r\n'@AP-001 \t0\r\n'-001\t6.5\r\n'\"AP-003\t1" });
  });
  it("keeps whole cent rows exact when fractional rows round to the weekly total", () => {
    const view = weeklyHours({ ...input, revisions: [
      rev("2", 1, "1"), rev("2", 2, "0.995"), rev("1.2", 2, "0.02"),
    ] });
    const copied = timeSheetRows(view, packages).text.split("\r\n").map(row => row.split("\t"));
    expect(copied.slice(0, 2).map(row => [row[7], row[11]])).toEqual([["Mechanical", "0"], ["Software", "0.02"]]);
  });
});
