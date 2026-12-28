import { describe, expect, it } from "vitest";
import {
  billingPackageFigures, effectiveBillingPackages, remainingEffortHours,
  type BillingFigureInput, type BillingItem, type BillingPackageEntry,
} from "./billing-packages";

const item = (id: string, parentId: string | null, billingPackageId: string | null = null): BillingItem => ({ id, parentId, billingPackageId });

describe("the effective billing package (nearest assignment wins)", () => {
  it("inherits from the nearest assigned ancestor, a nearer assignment overrides and unassigned stays null", () => {
    const resolved = effectiveBillingPackages([
      item("root", null, "AP1"),
      item("group", "root"),
      item("cr", "group", "CR8"),
      item("wpInCr", "cr"),
      item("wpDirect", "group", "AP2"),
      item("wpInherits", "group"),
      item("other", null),
      item("wpUnassigned", "other"),
    ]);
    expect(resolved.get("root")).toEqual({ billingPackageId: "AP1", inherited: false });
    expect(resolved.get("wpInherits")).toEqual({ billingPackageId: "AP1", inherited: true });
    expect(resolved.get("wpInCr")).toEqual({ billingPackageId: "CR8", inherited: true });
    expect(resolved.get("wpDirect")).toEqual({ billingPackageId: "AP2", inherited: false });
    expect(resolved.get("wpUnassigned")).toEqual({ billingPackageId: null, inherited: false });
  });

  it("follows the tree as it is, so moving an item changes what it inherits", () => {
    const before = effectiveBillingPackages([item("a", null, "AP1"), item("b", null, "AP2"), item("wp", "a")]);
    const after = effectiveBillingPackages([item("a", null, "AP1"), item("b", null, "AP2"), item("wp", "b")]);
    expect(before.get("wp")?.billingPackageId).toBe("AP1");
    expect(after.get("wp")?.billingPackageId).toBe("AP2");
  });

  it("treats a missing parent as the top of the tree", () => {
    expect(effectiveBillingPackages([item("wp", "gone")]).get("wp")).toEqual({ billingPackageId: null, inherited: false });
  });
});

describe("remaining effort", () => {
  it.each([
    ["planned minus spent", { plannedHours: "100", spentHours: "40", completionPercent: null }, "60"],
    ["never below 0 when spent exceeds planned", { plannedHours: "10", spentHours: "12.5", completionPercent: null }, "0"],
    ["blank spent counts as 0", { plannedHours: "8.25", spentHours: null, completionPercent: null }, "8.25"],
    ["a hand-entered completion drives it", { plannedHours: "100", spentHours: "90", completionPercent: "25" }, "75"],
    ["exact decimals with a completion", { plannedHours: "0.3", spentHours: null, completionPercent: "33.33" }, "0.20001"],
  ])("%s", (_name, input, expected) => {
    expect(remainingEffortHours(input).toFixed()).toBe(expected);
  });
});

describe("billing package figures", () => {
  const packages: BillingPackageEntry[] = [
    { id: "AP1", code: "AP-001", name: "Mechanics", modul: "CDR2", lifecycleState: "ACTIVE" },
    { id: "AP2", code: "AP-002", name: "Software", modul: null, lifecycleState: "ACTIVE" },
    { id: "OLD", code: "CR01", name: "Old change", modul: null, lifecycleState: "RETIRED" },
  ];
  const input = (overrides: Partial<BillingFigureInput> = {}): BillingFigureInput => ({
    packages,
    items: [item("g1", null, "AP1"), item("wp1", "g1"), item("wp2", "g1", "AP2"), item("g2", null), item("wp3", "g2")],
    workPackages: [
      { id: "wp1", code: "1.1", title: "Frame", plannedHours: "100", spentHours: "40", completionPercent: null, contractType: "EFFORT_BASED" },
      { id: "wp2", code: "1.2", title: "Firmware", plannedHours: "50", spentHours: "10", completionPercent: "50", contractType: "FIXED_PRICE" },
      { id: "wp3", code: "2.1", title: "Loose", plannedHours: "20", spentHours: "25", completionPercent: null, contractType: null },
    ],
    ...overrides,
  });

  it("sums planned, spent and remaining per package, lists unassigned work and adds up to the total", () => {
    const figures = billingPackageFigures(input());
    expect(figures.rows.map(row => [row.code, row.plannedHours, row.spentHours, row.remainingHours, row.workPackageCount])).toEqual([
      ["AP-001", "100", "40", "60", 1],
      ["AP-002", "50", "10", "25", 1],
    ]);
    expect(figures.unassigned).toMatchObject({ plannedHours: "20", spentHours: "25", remainingHours: "0", workPackageCount: 1 });
    expect(figures.unassignedWorkPackages).toEqual([{ id: "wp3", code: "2.1", title: "Loose", plannedHours: "20", spentHours: "25", remainingHours: "0" }]);
    expect(figures.total).toEqual({ plannedHours: "170", spentHours: "75", remainingHours: "85", workPackageCount: 3 });
  });

  it("keeps a retired package with work and hides one without", () => {
    const withRetired = billingPackageFigures(input({ items: [item("g1", null, "OLD"), item("wp1", "g1"), item("wp2", null, "AP2"), item("wp3", null)] }));
    expect(withRetired.rows.map(row => [row.code, row.lifecycleState])).toEqual([["AP-001", "ACTIVE"], ["AP-002", "ACTIVE"], ["CR01", "RETIRED"]]);
    expect(billingPackageFigures(input()).rows.some(row => row.code === "CR01")).toBe(false);
  });

  it("keeps the planned and spent hours of retired work but gives it no remaining effort", () => {
    const base = input();
    const figures = billingPackageFigures({ ...base, workPackages: base.workPackages.map(row =>
      row.id === "wp1" ? { ...row, lifecycleState: "RETIRED" as const } : row) });
    expect(figures.rows[0]).toMatchObject({ code: "AP-001", plannedHours: "100", spentHours: "40", remainingHours: "0", workPackageCount: 1 });
    expect(figures.total.remainingHours).toBe("25");
  });

  it("leaves out retired work without hours spent, also when deciding whether a retired package keeps its row (fix round 0, item 3)", () => {
    const retired = (id: string, spentHours: string | null) =>
      ({ id, code: null, title: id, plannedHours: "10", spentHours, completionPercent: null, contractType: null, lifecycleState: "RETIRED" as const });
    const figures = billingPackageFigures({ packages,
      items: [item("old", null, "OLD"), item("gone", "old"), item("empty", null), item("zero", null), item("spent", null)],
      workPackages: [retired("gone", null), retired("empty", null), retired("zero", "0"), retired("spent", "5")] });
    expect(figures.unassignedWorkPackages.map(row => row.id)).toEqual(["spent"]);
    expect(figures.unassigned).toMatchObject({ plannedHours: "10", spentHours: "5", remainingHours: "0", workPackageCount: 1 });
    expect(figures.total.workPackageCount).toBe(1);
    // The retired package OLD holds only retired work without hours: it drops out.
    expect(figures.rows.map(row => row.code)).toEqual(["AP-001", "AP-002"]);
  });

  it("applies the contract filter by each work package's contract type", () => {
    const figures = billingPackageFigures(input({ contractType: "NOT_SET" }));
    expect(figures.total).toEqual({ plannedHours: "20", spentHours: "25", remainingHours: "0", workPackageCount: 1 });
    expect(figures.rows.map(row => [row.code, row.workPackageCount])).toEqual([["AP-001", 0], ["AP-002", 0]]);
  });
});
