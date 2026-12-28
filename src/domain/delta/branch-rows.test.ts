import { describe, expect, it } from "vitest";
import { comparisonMetrics, type BaselineComparison } from "@/contracts/baseline-delta";
import { decimal } from "@/domain/decimal";
import { isWorkPackage, workPackageAmounts } from "./branch-rows";
import { compareBaselines } from "./compare-baselines";
import { component, estimate, item, snapshot } from "./comparison-fixtures";

function reconciles(c: BaselineComparison) {
  const rows = c.items.filter(isWorkPackage).map(row => workPackageAmounts(row, c.legs));
  expect(rows.reduce((sum, row) => sum.plus(row.delta), decimal("0")).toFixed(6)).toBe(c.delta);
  // Every leg appears on exactly one work-package row, including unchanged contributions.
  expect(rows.flatMap(row => row.legIds).sort()).toEqual(c.legs.map(leg => leg.id).sort());
  for (const row of rows) {
    expect(c.legs.filter(leg => row.legIds.includes(leg.id)).reduce((sum, leg) => sum.plus(leg.signedAmount), decimal("0")).toFixed(6)).toBe(row.delta);
  }
  // Match the customer report's previous own-leg sums and six-place B-minus-A byte for byte.
  for (const item of c.items.filter(isWorkPackage)) {
    const byId = new Map(c.legs.map(leg => [leg.id, leg]));
    const own = item.legIds.map(id => byId.get(id)!).filter(leg => leg.scopeItemId === item.scopeItemId);
    const sum = (side: "A" | "B") => own.filter(leg => leg.side === side).reduce((n, leg) => n.plus(leg.amount), decimal("0")).toFixed(6);
    const before = sum("A"), after = sum("B");
    expect(workPackageAmounts(item, c.legs)).toMatchObject({ before, after, delta: decimal(after).minus(before).toFixed(6) });
  }
  for (const row of c.items.filter(row => isWorkPackage(row) && row.before?.nodeType !== "GROUP" && row.after?.nodeType !== "GROUP")) {
    expect(workPackageAmounts(row, c.legs)).toEqual({ before: row.beforeAmount, after: row.afterAmount, delta: row.delta, legIds: row.legIds });
  }
}

describe("work-package own ledger amounts", () => {
  it.each([false, true])("excludes the group rollup in either retype direction (reverse %s)", reverse => {
    const group = snapshot("A", [item("root", null), item("x", "root"), item("y", "x", "20.654321")]);
    const wp = snapshot("B", [item("root", null), item("x", "root", "10.123456")]);
    const c = reverse ? compareBaselines(wp, group) : compareBaselines(group, wp);
    const x = c.items.find(row => row.scopeItemId === "x")!;
    expect(c.items.filter(isWorkPackage).map(row => row.scopeItemId).sort()).toEqual(["x", "y"]);
    expect(workPackageAmounts(x, c.legs)).toEqual({ before: reverse ? "10.123456" : "0.000000",
      after: reverse ? "0.000000" : "10.123456", delta: reverse ? "-10.123456" : "10.123456",
      legIds: c.legs.filter(leg => leg.scopeItemId === "x").map(leg => leg.id) });
    expect(workPackageAmounts(x, c.legs).legIds).toHaveLength(1);
    expect(workPackageAmounts(x, c.legs).delta).not.toBe(x.delta);
    reconciles(c);
  });

  it.each([false, true])("partitions nested, moved and retired descendants under a moved retyped node (reverse %s)", reverse => {
    // g exists only on the group side below x; y is retired, z moves to q, x moves p -> q and becomes a WP.
    const a = snapshot("A", [item("root", null), item("p", "root"), item("q", "root"), item("x", "p"),
      item("g", "x"), item("y", "g", "5.000001"), item("z", "g", "7.000002"), item("v", "q", "3")]);
    const b = snapshot("B", [item("root", null), item("p", "root"), item("q", "root"), item("x", "q", "12"),
      item("z", "q", "7.000003"), item("v", "q", "4")]);
    const c = reverse ? compareBaselines(b, a) : compareBaselines(a, b);
    const x = c.items.find(row => row.scopeItemId === "x")!;
    expect(x.classifications).toContain("MOVED");
    expect(workPackageAmounts(x, c.legs)).toMatchObject({ before: reverse ? "12.000000" : "0.000000",
      after: reverse ? "0.000000" : "12.000000", delta: reverse ? "-12.000000" : "12.000000" });
    expect(c.items.filter(isWorkPackage).map(row => row.scopeItemId).sort()).toEqual(["v", "x", "y", "z"]);
    reconciles(c);
  });

  it.each(comparisonMetrics)("keeps ordinary WP totals and leg order exactly for %s, including multiple components", metric => {
    const makeEstimate = (hours: string) => estimate("w", hours, { contingencyHours: "0.200002", commercialBufferHours: "0.300003",
      quotedEffortHours: decimal(hours).plus("0.500005").toFixed(6), components: [component("first", "0.100001"),
        component("second", decimal(hours).minus("0.100001").toFixed(6)), component("contingency", "0.200002", "CONTINGENCY"),
        component("buffer", "0.300003", "COMMERCIAL_BUFFER")] });
    const a = snapshot("A", [item("root", null), item("w", "root", "0.300003", { estimate: makeEstimate("0.300003") }),
      item("removed", "root", "0.100001"), item("blank", "root", undefined, { nodeType: "WORK_PACKAGE" })]);
    const b = snapshot("B", [item("root", null), item("w", "root", "0.400004", { estimate: makeEstimate("0.400004") }),
      item("added", "root", "0.200002"), item("blank", "root", undefined, { nodeType: "WORK_PACKAGE" })]);
    reconciles(compareBaselines(a, b, metric));
    reconciles(compareBaselines(b, a, metric));
  });

  it.each([false, true])("keeps a retyped WP with no estimate as an empty own ledger (reverse %s)", reverse => {
    const a = snapshot("A", [item("x", null), item("y", "x", "5")]);
    const b = snapshot("B", [item("x", null, undefined, { nodeType: "WORK_PACKAGE" })]);
    const c = reverse ? compareBaselines(b, a) : compareBaselines(a, b);
    expect(workPackageAmounts(c.items.find(row => row.scopeItemId === "x")!, c.legs)).toEqual({ before: "0.000000", after: "0.000000", delta: "0.000000", legIds: [] });
    reconciles(c);
  });
});
