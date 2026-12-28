import { describe, expect, it } from "vitest";
import type { TransferEstimate } from "@/contracts/project-transfer";
import { allocationHours, canonical, equal, estimateEqual, estimateInputsEqual, flatten } from "./units";

function direct(): Extract<TransferEstimate, { model: "direct_hours" }> {
  return { model: "direct_hours", calculatorVersion: "260722-v2", inputs: { directEffortHours: "0.3", commercialMode: "EFFORT_DRIVEN", sourceKind: "DIRECT", sourceFormula: null },
    calculated: { expectedEffortHours: "0.3", contingencyHours: "0", commercialBufferHours: "0", quotedEffortHours: "0.3" },
    phaseAllocation: { mode: "HOURS", rows: [{ phase: "a", value: "0.1" }, { phase: "b", value: "0.2" }] } };
}

describe("refresh semantic equality", () => {
  it("canonicalizes object keys and absent fields but preserves meaningful array order", () => {
    expect(canonical({ b: undefined, z: [null, { b: 2, a: 1 }] })).toBe('{"z":[null,{"a":1,"b":2}]}');
    expect(equal({ b: 2, a: 1 }, { a: 1, b: 2 })).toBe(true);
    expect(equal([1, 2], [2, 1])).toBe(false);
  });
  it("does not compare an estimate with an absent side", () => {
    expect(estimateEqual(undefined, undefined)).toBe(true);
    expect(estimateEqual(direct(), undefined)).toBe(false);
    expect(estimateEqual(undefined, direct())).toBe(false);
    expect(estimateInputsEqual(direct(), undefined)).toBe(false);
  });
  it("compares normalized numeric values and default provenance without losing source formula text", () => {
    const a = direct(), b = direct();
    b.inputs.directEffortHours = "00.300000";
    delete b.inputs.sourceKind;
    b.phaseAllocation.rows.reverse();
    expect(estimateEqual(a, b)).toBe(true);
    a.inputs.sourceFormula = "01"; b.inputs.sourceFormula = "1";
    expect(estimateInputsEqual(a, b)).toBe(false);
  });
  it("compares percentage allocations against each side's own stored total", () => {
    const file = direct(), side = direct();
    file.phaseAllocation = { mode: "PERCENT", rows: [{ phase: "b", value: "66.666667" }, { phase: "a", value: "33.333333" }] };
    expect(allocationHours(file, side)).toEqual([{ phase: "a", value: "0.1" }, { phase: "b", value: "0.2" }]);
    expect(estimateEqual(file, side)).toBe(true);
    side.calculated!.expectedEffortHours = "0.6";
    expect(estimateEqual(file, side)).toBe(false);
  });
  it("fails equality safely when allocation weights cannot resolve", () => {
    const file = direct(); file.phaseAllocation = { mode: "PERCENT", rows: [{ phase: "a", value: "0" }] };
    expect(estimateEqual(file, direct())).toBe(false);
  });
  it("flattens a nested tree into stable parent and file-order metadata without duplicated subtrees", () => {
    type Node = { ref: string; children?: Node[] };
    const tree: Node[] = [{ ref: "root", children: [{ ref: "a" }, { ref: "b", children: [{ ref: "c" }] }] }];
    const before = structuredClone(tree), result = flatten(tree, "phase");
    expect([...result].map(([ref, row]) => [ref, row.parent, row.sortOrder, row.path])).toEqual([
      ["root", null, 0, "/phases/0"], ["a", "root", 0, "/phases/0/children/0"], ["b", "root", 1, "/phases/0/children/1"], ["c", "b", 0, "/phases/0/children/1/children/0"],
    ]);
    expect([...result.values()].every(row => !("children" in row.data))).toBe(true);
    expect(tree).toEqual(before);
  });
});
