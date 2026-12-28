import { describe, expect, it } from "vitest";
import {
  buildStaffingMatrix, inclusiveWorkingDays, NOT_ALLOCATED_COLUMN_ID, NO_DEPARTMENT_LABEL, type StaffingMatrixInput,
} from "./staffing-matrix";

type WorkPackage = StaffingMatrixInput["workPackages"][number];
const wp = (id: string, departmentId: string | null, expected: string | null, allocations: Array<[string, string, ("EXPECTED" | "CONTINGENCY")?]>, extra: Partial<WorkPackage> = {}): WorkPackage => ({
  id, code: id.toUpperCase(), title: `Work ${id}`, departmentId, retired: false, expectedEffortHours: expected,
  allocations: allocations.map(([phaseId, hours, metric]) => ({ phaseId, hours, metric: metric ?? "EXPECTED" })), ...extra,
});

// 2026-01-05 is a Monday. Design: 10 working days; Build: 20 working days; Test: no dates.
const phases: StaffingMatrixInput["phases"] = [
  { id: "design", name: "Design", code: "P1", startDate: "2026-01-05", finishDate: "2026-01-16" },
  { id: "build", name: "Build", code: "P2", startDate: "2026-01-19", finishDate: "2026-02-13" },
  { id: "test", name: "Test", code: "P3", startDate: null, finishDate: null },
];
const departments: StaffingMatrixInput["departments"] = [
  { id: "eng", name: "Engineering", retired: false },
  { id: "sw", name: "Software", retired: false },
  { id: "pm", name: "Project Management", retired: false },
  { id: "old", name: "Retired dept", retired: true },
];

function build(workPackages: WorkPackage[], overrides: Partial<StaffingMatrixInput> = {}) {
  return buildStaffingMatrix({ productiveHoursPerDay: "7.1", departments, phases, workPackages, ...overrides });
}
const cell = (matrix: ReturnType<typeof build>, departmentId: string | null, columnId: string) =>
  matrix.rows.find(row => row.departmentId === departmentId)!.cells.find(entry => entry.columnId === columnId)!;

describe("inclusiveWorkingDays", () => {
  it("counts Monday to Friday with both ends included", () => {
    expect(inclusiveWorkingDays("2026-01-05", "2026-01-05")).toBe(1);
    expect(inclusiveWorkingDays("2026-01-05", "2026-01-09")).toBe(5);
    expect(inclusiveWorkingDays("2026-01-05", "2026-01-16")).toBe(10);
    expect(inclusiveWorkingDays("2026-01-09", "2026-01-12")).toBe(2); // Friday to Monday spans a weekend
    expect(inclusiveWorkingDays("2026-01-10", "2026-01-11")).toBe(0); // weekend only
    expect(inclusiveWorkingDays("2026-01-10", "2026-01-16")).toBe(5); // starts on a Saturday
    expect(inclusiveWorkingDays("2026-01-19", "2026-02-13")).toBe(20);
    expect(inclusiveWorkingDays("2026-12-28", "2027-01-08")).toBe(10); // across a year end
  });
  it("rejects an end before the start and invalid dates", () => {
    expect(inclusiveWorkingDays("2026-01-09", "2026-01-05")).toBeNull();
    expect(inclusiveWorkingDays("2026-02-30", "2026-03-02")).toBeNull();
  });
});

describe("buildStaffingMatrix", () => {
  it("sums expected allocations per department and phase and derives FTE from working days", () => {
    const matrix = build([
      { ...wp("a", "eng", "100", [["design", "71"], ["build", "29"]]), contractType: "FIXED_PRICE" },
      wp("b", "eng", "42", [["design", "35.5"], ["build", "6.5"]]),
      wp("c", "sw", "284", [["build", "284"]]),
    ]);
    expect(matrix.columns.map(column => column.id)).toEqual(["design", "build", "test"]);
    expect(matrix.rows.map(row => row.name)).toEqual(["Engineering", "Software", "Project Management"]);
    const design = cell(matrix, "eng", "design");
    expect(design.hours).toBe("106.5");
    expect(design.fte).toBe("1.5"); // 106.5 / (10 × 7.1)
    expect(design.workPackages).toEqual([{ id: "a", code: "A", title: "Work a", hours: "71", contractType: "FIXED_PRICE" }, { id: "b", code: "B", title: "Work b", hours: "35.5", contractType: null }]);
    expect(cell(matrix, "sw", "build")).toMatchObject({ hours: "284", fte: "2" }); // 284 / (20 × 7.1)
    const eng = matrix.rows[0]!;
    expect(eng.totalHours).toBe("142");
    expect(eng.peakFte).toEqual({ fte: "1.5", phaseId: "design" });
    expect(matrix.rows[1]!.peakFte).toEqual({ fte: "2", phaseId: "build" });
    expect(matrix.columnTotals.find(total => total.columnId === "build")).toMatchObject({ hours: "319.5", fte: "2.25" });
    expect(matrix.grandTotalHours).toBe("426");
    expect(matrix.emptyReason).toBeNull();
  });

  it("keeps exact decimal precision and follows the productive-hours setting", () => {
    const matrix = build([wp("a", "eng", "10", [["design", "10"]])], { productiveHoursPerDay: "8" });
    expect(cell(matrix, "eng", "design").fte).toBe("0.125");
    const thirds = build([wp("a", "eng", "10", [["design", "10"]])], { productiveHoursPerDay: "3" });
    expect(thirds.rows[0]!.cells[0]!.fte).toMatch(/^0\.3333333333333333333/);
    expect(() => build([], { productiveHoursPerDay: "0" })).toThrow(RangeError);
  });

  it("shows no FTE with the reason for a phase without dates, and never peaks on it", () => {
    const matrix = build([wp("a", "pm", "50", [["test", "50"]])]);
    const test = cell(matrix, "pm", "test");
    expect(test).toMatchObject({ hours: "50", fte: null, fteUnavailableReason: "The phase has no start or end date." });
    expect(matrix.rows.find(row => row.departmentId === "pm")!.peakFte).toBeNull();
    expect(matrix.columnTotals.find(total => total.columnId === "test")!.fte).toBeNull();
  });

  it("explains other phase capacity gaps", () => {
    const matrix = build([], { phases: [
      { id: "s", name: "Start only", code: null, startDate: "2026-01-05", finishDate: null },
      { id: "r", name: "Reversed", code: null, startDate: "2026-01-09", finishDate: "2026-01-05" },
      { id: "w", name: "Weekend", code: null, startDate: "2026-01-10", finishDate: "2026-01-11" },
    ] });
    expect(matrix.columns.map(column => column.kind === "phase" ? column.fteUnavailableReason : null)).toEqual([
      "The phase has no end date.", "The phase ends before it starts.", "The phase has no working day (Monday to Friday).",
    ]);
  });

  it("handles zero hours as zero FTE, not as missing", () => {
    const matrix = build([wp("z", "eng", "0", [["design", "0"]])]);
    expect(cell(matrix, "eng", "design")).toMatchObject({ hours: "0", fte: "0", fteUnavailableReason: null });
    expect(cell(matrix, "eng", "design").workPackages).toHaveLength(1);
    expect(matrix.rows[0]!.peakFte).toBeNull();
    expect(matrix.columns.some(column => column.id === NOT_ALLOCATED_COLUMN_ID)).toBe(false);
  });

  it("lists work packages without phase allocations, and unallocated remainders, as Not allocated to a phase", () => {
    const matrix = build([
      wp("n", "eng", "30", []),
      wp("p", "eng", "40", [["design", "25"]]),
      wp("c", "sw", "10", [["design", "4", "CONTINGENCY"]]),
    ]);
    const column = matrix.columns.at(-1)!;
    expect(column).toEqual({ kind: "not-allocated", id: NOT_ALLOCATED_COLUMN_ID, name: "Not allocated to a phase" });
    const eng = cell(matrix, "eng", NOT_ALLOCATED_COLUMN_ID);
    expect(eng).toMatchObject({ hours: "45", fte: null });
    expect(eng.workPackages.map(entry => [entry.id, entry.hours])).toEqual([["n", "30"], ["p", "15"]]);
    // Contingency allocations are not expected effort: all 10 h stay unallocated and the phase gets nothing.
    expect(cell(matrix, "sw", NOT_ALLOCATED_COLUMN_ID).hours).toBe("10");
    expect(cell(matrix, "sw", "design").hours).toBe("0");
    expect(matrix.rows[0]!.totalHours).toBe("70");
    expect(matrix.grandTotalHours).toBe("80");
  });

  it("excludes retired work packages and those without an estimate", () => {
    const matrix = build([
      wp("live", "eng", "71", [["design", "71"]]),
      wp("gone", "eng", "500", [["design", "500"]], { retired: true }),
      wp("none", "eng", null, []),
    ]);
    expect(cell(matrix, "eng", "design").hours).toBe("71");
    expect(cell(matrix, "eng", "design").workPackages.map(entry => entry.id)).toEqual(["live"]);
    expect(matrix.grandTotalHours).toBe("71");
  });

  it("shows retired departments only while referenced and gathers missing departments in their own row", () => {
    const matrix = build([
      wp("r", "old", "10", [["design", "10"]]),
      wp("x", null, "5", [["build", "5"]]),
      wp("u", "unknown-id", "2", [["build", "2"]]),
    ]);
    expect(matrix.rows.map(row => [row.departmentId, row.name, row.retired])).toEqual([
      ["eng", "Engineering", false], ["sw", "Software", false], ["pm", "Project Management", false],
      ["old", "Retired dept", true], [null, NO_DEPARTMENT_LABEL, false],
    ]);
    expect(cell(matrix, null, "build").hours).toBe("7");
    expect(build([]).rows.some(row => row.departmentId === "old")).toBe(false);
  });

  it("reports why a project has nothing to show yet", () => {
    expect(build([], { phases: [] }).emptyReason).toBe("no-phases");
    expect(build([]).emptyReason).toBe("no-work-packages");
    expect(build([wp("a", null, "5", [["design", "5"]])]).emptyReason).toBe("no-departments");
    expect(build([wp("a", "eng", "5", [])]).emptyReason).toBe("no-allocations");
    expect(build([wp("a", "eng", "5", [["design", "5"]])]).emptyReason).toBeNull();
  });
});
