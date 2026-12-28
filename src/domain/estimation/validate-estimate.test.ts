import { allocationBalance, allocationHoursFromRate, allocationRate, splitAllocationEvenly } from "./allocation-draft";
import { describe, expect, it } from "vitest";
import { summarizeAllocations, validateEstimateValues } from "./validate-estimate";

function proposal(): Parameters<typeof validateEstimateValues>[0] {
  return {
    totals: { expectedEffortHours: "0.3", contingencyHours: "0.2", commercialBufferHours: "0.1", quotedEffortHours: "0.6" },
    components: [
      { componentKey: "test/one", metricCategory: "EXPECTED", hours: "0.1" },
      { componentKey: "test/two", metricCategory: "EXPECTED", hours: "0.2" },
      { componentKey: "test/risk", metricCategory: "CONTINGENCY", hours: "0.2" },
      { componentKey: "test/buffer", metricCategory: "COMMERCIAL_BUFFER", hours: "0.1" },
    ],
    allocationTargets: [{ key: "effort", metricCategory: "EXPECTED", policy: "REQUIRED" }],
    allocations: [{ allocationTargetKey: "effort", phaseId: "p", basisType: "HOURS", basisValue: "0.3", resolvedHours: "0.3" }],
  };
}
type Proposal = ReturnType<typeof proposal>;

describe("estimate value validation", () => {
  it("identifies the category and exact discrepancy when contingency components fail to reconcile", () => {
    const p = proposal(); p.components[2]!.hours = "0.200001";
    expect(() => validateEstimateValues(p)).toThrow(expect.objectContaining({
      code: "COMPONENT_TOTAL_MISMATCH", details: { category: "CONTINGENCY", componentHours: "0.200001", totalHours: "0.200000" },
    }));
  });

  it.each(["OPTIONAL", "REQUIRED"] as const)("reports a residual for incomplete %s proposals, and enforces policy on validation", policy => {
    const p = proposal(); p.allocationTargets[0]!.policy = policy;
    p.allocations[0]!.basisValue = p.allocations[0]!.resolvedHours = "0.1";
    expect(summarizeAllocations(p.totals, p.allocationTargets, p.allocations)).toEqual([
      { target: "effort", totalHours: "0.3", allocatedHours: "0.100000", unallocatedHours: "0.200000" },
    ]);
    if (policy === "OPTIONAL") expect(() => validateEstimateValues(p)).not.toThrow();
    else expect(() => validateEstimateValues(p)).toThrow(expect.objectContaining({ code: "REQUIRED_ALLOCATION_INCOMPLETE" }));
  });

  it("summarizes all allowed categories and an over-allocation without hiding the negative residual", () => {
    const p = proposal();
    p.allocationTargets = [
      { key: "risk", metricCategory: "CONTINGENCY", policy: "OPTIONAL" },
      { key: "buffer", metricCategory: "COMMERCIAL_BUFFER", policy: "NONE" },
    ];
    p.allocations[0]!.allocationTargetKey = "risk";
    expect(summarizeAllocations(p.totals, p.allocationTargets, p.allocations)).toEqual([
      { target: "risk", totalHours: "0.2", allocatedHours: "0.300000", unallocatedHours: "-0.100000" },
    ]);
    p.allocations = [];
    expect(summarizeAllocations(p.totals, p.allocationTargets, [])).toEqual([
      { target: "risk", totalHours: "0.2", allocatedHours: "0.000000", unallocatedHours: "0.200000" },
    ]);
    expect(() => validateEstimateValues(p)).not.toThrow();
  });

  it("reconciles fractional quoted effort and 300 milli-hour allocations exactly", () => {
    const p = proposal();
    p.totals.contingencyHours = p.components[2]!.hours = "0.1";
    p.totals.commercialBufferHours = p.components[3]!.hours = "0.2";
    p.allocations = Array.from({ length: 300 }, (_, i) => ({ allocationTargetKey: "effort", phaseId: `p-${i}`, basisType: "HOURS", basisValue: "0.001", resolvedHours: "0.001" }));
    expect(() => validateEstimateValues(p)).not.toThrow();
    expect(summarizeAllocations(p.totals, p.allocationTargets, p.allocations)[0]).toMatchObject({ allocatedHours: "0.300000", unallocatedHours: "0.000000" });
  });
});

describe("estimate validation evidence", () => {
  const error = (mutate: (p: Proposal) => void) => {
    const p = proposal(); mutate(p);
    try { validateEstimateValues(p); } catch (caught) { return caught; }
    throw new Error("expected a validation error");
  };

  it("rejects a quoted total that differs from the exact sum on either side", () => {
    for (const quotedEffortHours of ["0.599999", "0.600001", "0.6000001"]) {
      expect(error(p => { p.totals.quotedEffortHours = quotedEffortHours; })).toMatchObject({
        code: "QUOTED_TOTAL_MISMATCH",
        message: "Quoted effort must equal expected effort plus contingency plus commercial buffer exactly. Recalculate with the current calculation model, or use at most 6 decimal places in inputs.",
        details: { calculatedQuotedHours: "0.6", quotedEffortHours },
      });
    }
  });

  it.each([
    ["NEGATIVE_TOTAL", "contingencyHours cannot be negative.", { key: "contingencyHours", value: "-0.000001" },
      (p: Proposal) => { p.totals.contingencyHours = "-0.000001"; }],
    ["OVER_ALLOCATION", "Allocations for effort exceed the target value.", { targetHours: "0.300000", allocatedHours: "0.300001" },
      (p: Proposal) => { p.allocations[0]!.basisValue = p.allocations[0]!.resolvedHours = "0.300001"; }],
    ["REQUIRED_ALLOCATION_INCOMPLETE", "Allocations for effort must reconcile exactly.", { targetHours: "0.300000", allocatedHours: "0.299999" },
      (p: Proposal) => { p.allocations[0]!.basisValue = p.allocations[0]!.resolvedHours = "0.299999"; }],
  ] as const)("reports %s with its message and exact details", (code, message, details, mutate) => {
    expect(error(mutate)).toMatchObject({ name: "EstimateValidationError", code, message, details });
  });

  it.each([
    ["INVALID_COMPONENT_KEY", "Component key Unqualified must be fully qualified.", (p: Proposal) => { p.components[0]!.componentKey = "Unqualified"; }],
    ["DUPLICATE_COMPONENT_KEY", "Component key test/one occurs more than once.", (p: Proposal) => { p.components[1]!.componentKey = "test/one"; }],
    ["COMPONENT_TOTAL_MISMATCH", "EXPECTED components do not reconcile to the stored total.", (p: Proposal) => { p.components[0]!.hours = "0.100001"; }],
    ["DUPLICATE_ALLOCATION_TARGET", "Allocation target effort occurs more than once in the model manifest.", (p: Proposal) => { p.allocationTargets = [...p.allocationTargets, ...p.allocationTargets]; }],
    ["COMMERCIAL_BUFFER_ALLOCATION", "Commercial-buffer phase allocation is not supported in V0.", (p: Proposal) => { p.allocationTargets = [{ key: "buffer", metricCategory: "COMMERCIAL_BUFFER", policy: "OPTIONAL" }]; }],
    ["UNKNOWN_ALLOCATION_TARGET", "Allocation target unknown is not declared by the model.", (p: Proposal) => { p.allocations[0]!.allocationTargetKey = "unknown"; }],
    ["ALLOCATION_NOT_ALLOWED", "Allocation target effort does not allow phase allocation.", (p: Proposal) => { p.allocationTargets[0]!.policy = "NONE"; }],
    ["DUPLICATE_PHASE_ALLOCATION", "Target effort has more than one allocation for phase p.", (p: Proposal) => { p.allocations = [...p.allocations, ...p.allocations]; }],
    ["NEGATIVE_ALLOCATION", "Phase allocation values cannot be negative.", (p: Proposal) => { p.allocations[0]!.basisValue = "-0.1"; }],
    ["HOURS_BASIS_MISMATCH", "The accepted HOURS basis must resolve directly to the same number of hours.", (p: Proposal) => { p.allocations[0]!.basisValue = "0.300001"; }],
  ] as const)("explains %s", (code, message, mutate) => {
    expect(error(mutate)).toMatchObject({ name: "EstimateValidationError", code, message });
  });

  it("rejects a negative resolved allocation even with a positive basis", () => {
    expect(error(p => { p.allocations[0]!.resolvedHours = "-0.1"; })).toMatchObject({
      name: "EstimateValidationError", code: "NEGATIVE_ALLOCATION", message: "Phase allocation values cannot be negative.",
    });
  });

  it.each(["Test/one", "test/one/extra", "prefix test/one", "test/one ", "test/"])("requires a fully qualified lower-case component key, rejecting %j", key => {
    expect(error(p => { p.components[0]!.componentKey = key; })).toMatchObject({ code: "INVALID_COMPONENT_KEY" });
  });

  it("summarizes each allowed target from its own allocations only", () => {
    const p = proposal();
    p.allocationTargets = [{ key: "effort", metricCategory: "EXPECTED", policy: "REQUIRED" }, { key: "risk", metricCategory: "CONTINGENCY", policy: "OPTIONAL" }];
    p.allocations = [...p.allocations, { allocationTargetKey: "risk", phaseId: "p", basisType: "HOURS", basisValue: "0.05", resolvedHours: "0.05" }];
    expect(summarizeAllocations(p.totals, p.allocationTargets, p.allocations)).toEqual([
      { target: "effort", totalHours: "0.3", allocatedHours: "0.300000", unallocatedHours: "0.000000" },
      { target: "risk", totalHours: "0.2", allocatedHours: "0.050000", unallocatedHours: "0.150000" },
    ]);
    expect(() => validateEstimateValues(p)).not.toThrow();
  });
});

describe("phase allocation draft", () => {
  it("converts a percent to stored hours at six decimals", () => {
    expect(allocationHoursFromRate("0.333333", "40")).toBe("13.33332");
    expect(allocationHoursFromRate("0.333333", "1.000001")).toBe("0.333333");
    expect(allocationRate("10", "40")).toBe("0.25");
    expect(allocationRate("10", "0")).toBe("");
  });

  it("takes the exact remainder and retains an over-allocation", () => {
    const balance = allocationBalance(["13.333333", "13.333333", ""], "40");
    expect(balance).toEqual({ allocated: "26.666666", remaining: "13.333334" });
    expect(allocationBalance(["41.000001"], "40"))
      .toEqual({ allocated: "41.000001", remaining: "-1.000001" });
  });

  it("leaves the rounding remainder on the last phase without creating negative hours", () => {
    expect(splitAllocationEvenly("40", 3)).toEqual(["13.333333", "13.333333", "13.333334"]);
    expect(splitAllocationEvenly("0.000002", 4)).toEqual(["0", "0", "0", "0.000002"]);
    expect(splitAllocationEvenly("0", 2)).toEqual(["0", "0"]);
  });
});
