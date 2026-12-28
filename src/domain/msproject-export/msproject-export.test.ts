import { describe, expect, it } from "vitest";
import { buildMsProjectExport, msProjectEstimateFor, msProjectGroupTree, type MsProjectPhase, type MsProjectScopeItem } from "./msproject-export";

const REMOVED = "Removed in Product";
const id = (n: number) => `00000000-0000-7000-8000-${String(n).padStart(12, "0")}`;

function item(n: number, parent: number | null, nodeType: "GROUP" | "WORK_PACKAGE", overrides: Partial<MsProjectScopeItem> = {}): MsProjectScopeItem {
  return {
    id: id(n), parentId: parent === null ? null : id(parent), sortOrder: n, nodeType, lifecycleState: "ACTIVE",
    title: `Item ${n}`, code: `C${n}`, department: nodeType === "WORK_PACKAGE" ? "Engineering" : null,
    contractType: nodeType === "WORK_PACKAGE" ? "FIXED_PRICE" : null,
    expectedEffortHours: nodeType === "WORK_PACKAGE" ? "10" : null, actualEffortHours: null, completionPercent: null,
    allocations: [], ...overrides,
  };
}

const phases: MsProjectPhase[] = [
  { id: "p-design", name: "Design", startDate: "2027-01-04", finishDate: "2027-02-26" },
  { id: "p-build", name: "Build", startDate: "2027-03-01", finishDate: "2027-06-30" },
  { id: "p-test", name: "Test", startDate: null, finishDate: null },
  { id: "p-half", name: "Half dated", startDate: "2026-12-01", finishDate: null },
];

// Root (1) > Group A (2) > [WP 3, Group B (4) > WP 5], Group C (6) > WP 7, ungrouped WP 8
const tree = () => [
  item(1, null, "GROUP", { title: "Project root" }),
  item(2, 1, "GROUP"), item(3, 2, "WORK_PACKAGE"), item(4, 2, "GROUP"), item(5, 4, "WORK_PACKAGE"),
  item(6, 1, "GROUP"), item(7, 6, "WORK_PACKAGE"), item(8, 1, "WORK_PACKAGE"),
];
const build = (items: MsProjectScopeItem[], selectedGroupIds: string[] = []) => buildMsProjectExport({ items, phases, selectedGroupIds, removedStatus: REMOVED });

describe("buildMsProjectExport (D-215 / ADR-113)", () => {
  it("exports the whole project in tree order with outline levels from the project root", () => {
    const { rows, totals } = build(tree());
    expect(rows.map(row => [row.name, row.outlineLevel, row.kind])).toEqual([
      ["Item 2", 1, "GROUP"], ["Item 3", 2, "WORK_PACKAGE"], ["Item 4", 2, "GROUP"], ["Item 5", 3, "WORK_PACKAGE"],
      ["Item 6", 1, "GROUP"], ["Item 7", 2, "WORK_PACKAGE"], ["Item 8", 1, "WORK_PACKAGE"],
    ]);
    expect(rows.every(row => row.id.startsWith("00000000-0000-7000"))).toBe(true);
    expect(totals).toEqual({ groups: 3, workPackages: 4, removed: 0, workHours: "40" });
  });

  it("orders siblings by sort order, then id, not by input order", () => {
    const items = tree().reverse();
    items.find(entry => entry.id === id(6))!.sortOrder = 0;
    expect(build(items).rows.map(row => row.name)).toEqual(["Item 6", "Item 7", "Item 2", "Item 3", "Item 4", "Item 5", "Item 8"]);
  });

  it("exports ticked groups with their ancestors as summary rows and keeps absolute outline levels", () => {
    const { rows } = build(tree(), [id(4)]);
    expect(rows.map(row => [row.name, row.outlineLevel])).toEqual([["Item 2", 1], ["Item 4", 2], ["Item 5", 3]]);
    // Work packages of an ancestor that is not ticked itself stay out (Item 3), as do ungrouped work packages (Item 8).
    expect(build(tree(), [id(2), id(6)]).rows.map(row => row.name)).toEqual(["Item 2", "Item 3", "Item 4", "Item 5", "Item 6", "Item 7"]);
  });

  it("keeps retired items with the removed status and their last values, never omitting them", () => {
    const items = [...tree(), item(9, 4, "WORK_PACKAGE", { lifecycleState: "RETIRED", title: "Dropped", expectedEffortHours: "7.25", actualEffortHours: "2" }),
      item(10, 2, "GROUP", { lifecycleState: "RETIRED" }), item(11, 10, "WORK_PACKAGE", { lifecycleState: "RETIRED" })];
    const { rows, totals } = build(items, [id(2)]);
    const dropped = rows.find(row => row.name === "Dropped")!;
    expect(dropped).toMatchObject({ status: REMOVED, workHours: "7.25", actualWorkHours: "2", outlineLevel: 3 });
    expect(rows.filter(row => row.status === REMOVED).map(row => row.name)).toEqual(["Dropped", "Item 10", "Item 11"]);
    expect(rows.filter(row => row.status === "Active")).toHaveLength(4);
    // Retired hours stay in their rows but not in the active total.
    expect(totals).toMatchObject({ removed: 3, workHours: "20" });
  });

  it("fills work-package facts and leaves groups to MS Project roll-up", () => {
    const items = tree().map(entry => entry.id === id(3) ? { ...entry, actualEffortHours: "4.5", completionPercent: "37.5", contractType: "EFFORT_BASED" as const } : entry);
    const [group, wp] = build(items).rows;
    expect(group).toMatchObject({ code: "C2", department: null, contractType: null, workHours: null, actualWorkHours: null, percentComplete: null, phase: null, start: null, finish: null, status: "Active" });
    expect(wp).toMatchObject({ code: "C3", department: "Engineering", contractType: "EFFORT_BASED", workHours: "10", actualWorkHours: "4.5", percentComplete: "37.5" });
  });

  it("derives phase text in plan order and dates only from fully dated phases of the expected effort", () => {
    const allocations = (...list: Array<[string, string, "EXPECTED" | "CONTINGENCY"]>) => list.map(([phaseId, hours, metric]) => ({ phaseId, hours, metric }));
    const rowFor = (alloc: MsProjectScopeItem["allocations"]) => build([item(1, null, "GROUP"), item(2, 1, "WORK_PACKAGE", { allocations: alloc })]).rows[0]!;
    expect(rowFor(allocations(["p-build", "6", "EXPECTED"], ["p-design", "4", "EXPECTED"]))).toMatchObject({ phase: "Design, Build", start: "2027-01-04", finish: "2027-06-30" });
    // Partial: only the dated phase defines the dates; undated and half-dated phases appear in the text only.
    expect(rowFor(allocations(["p-test", "5", "EXPECTED"], ["p-build", "5", "EXPECTED"], ["p-half", "1", "EXPECTED"]))).toMatchObject({ phase: "Build, Test, Half dated", start: "2027-03-01", finish: "2027-06-30" });
    // Empty: no dated phase, no dates.
    expect(rowFor(allocations(["p-test", "5", "EXPECTED"]))).toMatchObject({ phase: "Test", start: null, finish: null });
    // Contingency and zero-hour allocations never count; unknown phases are ignored.
    expect(rowFor(allocations(["p-design", "3", "CONTINGENCY"], ["p-build", "0", "EXPECTED"], ["gone", "2", "EXPECTED"]))).toMatchObject({ phase: null, start: null, finish: null });
  });

  it("keeps decimal hours exact and sums them without float drift", () => {
    const items = [item(1, null, "GROUP"), item(2, 1, "WORK_PACKAGE", { expectedEffortHours: "0.1" }), item(3, 1, "WORK_PACKAGE", { expectedEffortHours: "0.2" }),
      item(4, 1, "WORK_PACKAGE", { expectedEffortHours: "12.3456789012345678" }), item(5, 1, "WORK_PACKAGE", { expectedEffortHours: null }),
      item(6, 1, "WORK_PACKAGE", { expectedEffortHours: "0.000000", actualEffortHours: "3.500000", completionPercent: "40.00" })];
    const { rows, totals } = build(items);
    expect(rows.map(row => row.workHours)).toEqual(["0.1", "0.2", "12.3456789012345678", null, "0"]);
    // Column scale from the database is dropped, the value kept exact.
    expect(rows.at(-1)).toMatchObject({ actualWorkHours: "3.5", percentComplete: "40" });
    expect(totals.workHours).toBe("12.6456789012345678");
  });

  it("exports an empty project as no rows", () => {
    expect(build([item(1, null, "GROUP")])).toEqual({ rows: [], totals: { groups: 0, workPackages: 0, removed: 0, workHours: "0" } });
  });
});

describe("msProjectGroupTree", () => {
  it("lists active groups in tree order with active work package counts and counts ungrouped work packages", () => {
    const items = [...tree(), item(9, 4, "WORK_PACKAGE", { lifecycleState: "RETIRED" }), item(10, 1, "GROUP", { lifecycleState: "RETIRED" })];
    expect(msProjectGroupTree(items)).toEqual({
      groups: [
        { id: id(2), parentId: id(1), title: "Item 2", depth: 0, workPackages: 2 },
        { id: id(4), parentId: id(2), title: "Item 4", depth: 1, workPackages: 1 },
        { id: id(6), parentId: id(1), title: "Item 6", depth: 0, workPackages: 1 },
      ],
      ungroupedWorkPackages: 1,
    });
  });
});

describe("msProjectEstimateFor", () => {
  const estimate = (projectSequence: number, lifecycleState: "ACTIVE" | "RETIRED", name: string) => ({ projectSequence, lifecycleState, name });
  it("exports the active estimate of an active work package and never a retired one", () => {
    expect(msProjectEstimateFor({ lifecycleState: "ACTIVE", projectSequence: 9 }, [estimate(3, "RETIRED", "old"), estimate(5, "ACTIVE", "current")])?.name).toBe("current");
    expect(msProjectEstimateFor({ lifecycleState: "ACTIVE", projectSequence: 9 }, [estimate(3, "RETIRED", "old")])).toBeNull();
  });
  it("exports for a retired work package only the estimate retired with it", () => {
    expect(msProjectEstimateFor({ lifecycleState: "RETIRED", projectSequence: 7 }, [estimate(4, "RETIRED", "earlier"), estimate(7, "RETIRED", "with it")])?.name).toBe("with it");
    // Estimate retired earlier while the package was active: not resurrected.
    expect(msProjectEstimateFor({ lifecycleState: "RETIRED", projectSequence: 7 }, [estimate(4, "RETIRED", "earlier")])).toBeNull();
    expect(msProjectEstimateFor({ lifecycleState: "RETIRED", projectSequence: 7 }, [])).toBeNull();
  });
});
