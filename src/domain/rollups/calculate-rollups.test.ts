import { describe, expect, it } from "vitest";
import { calculatePureGroupRollups, type RollupNode } from "./calculate-rollups";

const root: RollupNode = { id: "root", parentId: null, nodeType: "GROUP", lifecycleState: "ACTIVE" };
const zero = { expectedEffortHours: "0.000000", contingencyHours: "0.000000", commercialBufferHours: "0.000000", quotedEffortHours: "0.000000" };

describe("pure group rollups", () => {
  it("returns no totals for an empty or entirely retired project", () => {
    expect(calculatePureGroupRollups([], [])).toEqual([]);
    expect(calculatePureGroupRollups([{ ...root, lifecycleState: "RETIRED" }], [])).toEqual([]);
  });
  it("keeps empty groups and unestimated work packages at zero and ignores group-owned and unknown metrics", () => {
    const nodes: RollupNode[] = [root, { ...root, id: "empty", parentId: "root" }, { ...root, id: "w", parentId: "root", nodeType: "WORK_PACKAGE" }];
    const metric = { expectedEffortHours: "999", contingencyHours: "0", commercialBufferHours: "0", quotedEffortHours: "999" };
    expect(calculatePureGroupRollups(nodes, [{ scopeItemId: "root", ...metric }, { scopeItemId: "unknown", ...metric }])).toEqual(nodes.map(node => ({ scopeItemId: node.id, ...zero })));
  });
  it("sums each metric exactly through nested groups while excluding retired work packages", () => {
    const nodes: RollupNode[] = [root, { ...root, id: "group", parentId: "root" }, ...Array.from({ length: 300 }, (_, i) => ({ ...root, id: `w-${i}`, parentId: "group", nodeType: "WORK_PACKAGE" as const }))];
    const values = nodes.slice(2).map(node => ({ scopeItemId: node.id, expectedEffortHours: "0.001", contingencyHours: "0.002", commercialBufferHours: "0.003", quotedEffortHours: "0.006" }));
    const retired: RollupNode = { ...root, id: "retired", parentId: "group", nodeType: "WORK_PACKAGE", lifecycleState: "RETIRED" };
    const retiredValue = { ...zero, scopeItemId: retired.id, expectedEffortHours: "999", quotedEffortHours: "999" };
    const totals = calculatePureGroupRollups([...nodes, retired], [...values, retiredValue]);
    for (const id of ["root", "group"]) expect(totals.find(t => t.scopeItemId === id)).toEqual({ scopeItemId: id, expectedEffortHours: "0.300000", contingencyHours: "0.600000", commercialBufferHours: "0.900000", quotedEffortHours: "1.800000" });
    expect(totals.find(t => t.scopeItemId === "w-0")?.quotedEffortHours).toBe("0.006000");
    expect(totals.map(total => total.scopeItemId)).not.toContain(retired.id);
  });
});
