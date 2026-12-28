import { describe, expect, it } from "vitest";
import type { EditingEstimateValues, EditingPhaseValues, EditingScopeValues } from "@/contracts/editing";
import { changedFields, hasChanges } from "./api";
import { assignmentPercentage, assignmentPercentageError, assignmentUnits, estimateDraft, isDecimalInputKey, normalizeDecimalInput, phaseDraft, numericSizeError, savedOverrideHours, scopeDraft } from "./decimal-drafts";
import { resourceAssignmentInputSchema } from "@/application/resource-assignment-schema";
import { reapplyEstimateProposal } from "./estimate-reapply";

const estimate: EditingEstimateValues = { modelVersionId: "model", lookupSetVersionIds: [], inputsJson: {
  directEffortHours: "40.000000", commercialBufferRate: "0.100000", sizeOrDirectHours: "4800.000000",
  novelty: "0.500000", integration: "2.000000", safety: "0.000000", reusePercent: "20.000000", overheadHours: "1.250000",
  documentationHours: "52.800000", officeTestingHours: "0.000001", machineTestingHours: "9007199254740993.123456",
  riskLikelihood: null, riskImpact: "", sourceFormula: "40.000000", selectedEffortOverride: { hours: "52.800000", reason: "Approved", sourceFormula: "52.800000" },
}, allocations: [{ allocationTargetKey: "EXPECTED_TOTAL", phaseId: "phase", phaseRevisionId: "phase-r1", hours: "40.000000", sortOrder: 0 }] };

describe("saved decimal editor drafts", () => {
  it.each([["52.800000", "52.8"], ["0.000000", "0"],
    ["9007199254740993.123456", "9007199254740993.123456"], ["", ""], ["1,2", "1,2"], ["1e3", "1e3"]])("normalizes %s without float conversion", (value, expected) => {
    expect(normalizeDecimalInput(value!)).toBe(expected);
  });
  it("normalizes both calculator families, overrides and allocations without changing saved inputs or provenance", () => {
    const saved = structuredClone(estimate), draft = estimateDraft(estimate);
    expect(draft.inputsJson).toMatchObject({ directEffortHours: "40", commercialBufferRate: "0.1", sizeOrDirectHours: "4800", novelty: "0.5", integration: "2", safety: "0", reusePercent: "20",
      overheadHours: "1.25", documentationHours: "52.8", officeTestingHours: "0.000001", machineTestingHours: "9007199254740993.123456", riskLikelihood: null, riskImpact: "", sourceFormula: "40.000000",
      selectedEffortOverride: { hours: "52.8", reason: "Approved", sourceFormula: "52.800000" } });
    expect(draft.allocations[0]!.hours).toBe("40");
    expect(estimate).toEqual(saved);
    expect(hasChanges(estimateDraft(estimate), draft)).toBe(false);
    draft.inputsJson.directEffortHours = "48";
    expect(changedFields(estimateDraft(estimate), draft)).toEqual({ inputsJson: draft.inputsJson });
    expect(draft.allocations[0]!.hours).toBe("40");
  });
  it("reapplies only intentional input changes against normalized saved values", () => {
    const original = estimateDraft(estimate), proposed = structuredClone(original), current = structuredClone(estimate);
    proposed.inputsJson.directEffortHours = "48"; current.inputsJson.commercialBufferRate = "0.200000";
    const reapplied = reapplyEstimateProposal(original, proposed, estimateDraft(current));
    expect(reapplied.inputsJson).toMatchObject({ directEffortHours: "48", commercialBufferRate: "0.2" });
  });
  it("preserves both PERT drafts when two editors change different lines", () => {
    const lines = [
      { label: "Wiring", optimisticHours: "8", mostLikelyHours: "10", pessimisticHours: "18" },
      { label: "Testing", optimisticHours: "3", mostLikelyHours: "6", pessimisticHours: "9" },
    ];
    const original = { ...estimate, modelVersionId: "pert", inputsJson: { lines, confidenceLevel: "P80" } };
    const alice = structuredClone(original);
    const bob = structuredClone(original);
    alice.inputsJson.lines[0]!.mostLikelyHours = "11";
    bob.inputsJson.lines[1]!.pessimisticHours = "12.000000";
    const drafts = structuredClone([original, alice, bob]);
    expect(() => reapplyEstimateProposal(original, alice, bob)).toThrow("Both you and someone else edited the PERT lines.");
    expect([original, alice, bob]).toEqual(drafts);

    const confidenceOnly = { ...original, inputsJson: { lines, confidenceLevel: "P90" } };
    expect(reapplyEstimateProposal(original, confidenceOnly, bob).inputsJson).toEqual({
      lines: bob.inputsJson.lines, confidenceLevel: "P90",
    });
    const sameEdit = structuredClone(bob);
    sameEdit.inputsJson.lines[1]!.pessimisticHours = "12";
    expect(reapplyEstimateProposal(original, sameEdit, bob).inputsJson).toEqual(sameEdit.inputsJson);
  });

  describe("reapplying a calculator change", () => {
    const original: EditingEstimateValues = {
      ...estimate, modelVersionId: "pert",
      inputsJson: { lines: [{ label: "Wiring", optimisticHours: "8", mostLikelyHours: "10", pessimisticHours: "18" }] },
    };
    const proposed: EditingEstimateValues = {
      ...original, modelVersionId: "direct", lookupSetVersionIds: ["direct-lookup"], inputsJson: { directEffortHours: "12" },
    };
    const savedInputsChanged: EditingEstimateValues = {
      ...original, inputsJson: { lines: [{ label: "Wiring", optimisticHours: "8", mostLikelyHours: "11", pessimisticHours: "18" }] },
    };
    const savedCalculatorChanged: EditingEstimateValues = {
      ...proposed, inputsJson: { directEffortHours: "20" },
    };

    it.each([
      ["inputs", savedInputsChanged],
      ["calculator", savedCalculatorChanged],
    ])("keeps the draft and asks the editor to reload when saved %s changed", (_, current) => {
      const drafts = structuredClone([original, proposed, current]);
      expect(() => reapplyEstimateProposal(original, proposed, current)).toThrow(
        "Your draft is still here: copy your changes, click Reload current",
      );
      expect([original, proposed, current]).toEqual(drafts);
    });

    it("reapplies the full replacement when saved calculation inputs and calculator are unchanged", () => {
      const current = { ...original, inputsJson: { lines: [{ mostLikelyHours: "10", label: "Wiring", pessimisticHours: "18", optimisticHours: "8" }] } };
      expect(reapplyEstimateProposal(original, proposed, current)).toEqual(proposed);
    });

    it("requires an explicit calculator choice after a saved calculator change", () => {
      expect(() => reapplyEstimateProposal(original, savedInputsChanged, proposed)).toThrow("Someone changed this estimate's calculator while you were editing.");
    });
  });

  it("keeps phase drafts clean and preserves unknown durations", () => {
    const saved = { workingDurationMinutes: "4800.000000", name: "Implementation" } as EditingPhaseValues;
    expect(phaseDraft(saved).workingDurationMinutes).toBe("4800");
    expect(hasChanges(phaseDraft(saved), phaseDraft(saved))).toBe(false);
    expect(phaseDraft({ ...saved, workingDurationMinutes: null }).workingDurationMinutes).toBeNull();
    expect(saved.workingDurationMinutes).toBe("4800.000000");
  });
  it("displays independent assignment percentages exactly, including values above 100%", () => {
    expect(assignmentPercentage("0.200000")).toBe("20");
    expect(assignmentPercentage("2.000000")).toBe("200");
    expect(assignmentPercentage("0.123456")).toBe("12.3456");
    expect(assignmentUnits("12.3456")).toBe("0.123456");
    expect(assignmentPercentage("")).toBe("");
    expect(assignmentUnits("")).toBe("");
  });

  it.each(["0.01", "33.33", "100", "200", "9999999.99"])("accepts %s percent and produces server-compatible FTE precision", percentage => {
    expect(assignmentPercentageError(percentage)).toBeNull();
    expect(resourceAssignmentInputSchema.shape.assignmentUnits.safeParse(assignmentUnits(percentage)).success).toBe(true);
    expect(assignmentPercentage(assignmentUnits(percentage))).toBe(percentage);
  });

  it.each(["33.333", "33.330", "0", "", "1e2", "20%", "1,2", "-1", "10000000"])("rejects %s in percentage terms", percentage => {
    expect(assignmentPercentageError(percentage)).toContain("a percentage above 0, with up to 2 decimal places");
  });

  it("keeps invalid decimal text and gives percentage guidance if server validation is reached", () => {
    expect(assignmentUnits("1e2")).toBe("1e2");
    expect(assignmentUnits("bad")).toBe("bad");
    const result = resourceAssignmentInputSchema.shape.assignmentUnits.safeParse("0.33333");
    expect(result).toMatchObject({
      success: false,
      error: { issues: { 0: { message: expect.stringContaining("percentage with at most 2 decimal places") } } },
    });
  });
});

 describe("two-decimal entry with exact saved exceptions", () => {
  it.each(["0", "12.5", "12.50", "M", ""])("accepts %s", value => expect(numericSizeError(value, undefined)).toBeNull());
  it.each(["1.234", " 40.12", "40.12 ", "1e2", "-1", ".2", "1,2", "1."])("rejects %s", value => expect(numericSizeError(value, undefined)).not.toBeNull());
  it("preserves saved precision without authorizing different high precision", () => {
    expect(numericSizeError("1.2345", "1.234500")).toBeNull();
    expect(numericSizeError("1.2346", "1.234500")).not.toBeNull();
    expect(savedOverrideHours({ selectedEffortOverride: { hours: "0.000001" } })).toBe("0.000001");
  });
});

describe("prefilled inputs without trailing zeros (#925)", () => {
  const scope: EditingScopeValues = { nodeType: "WORK_PACKAGE", parentScopeItemId: null, sortOrder: 0, outlineCode: "1.10", title: "Line",
    description: null, actualEffortHours: "12.5", completionPercent: null, contractType: null, departmentId: null, statusCode: null, tagIds: [], dimensionValueIds: [],
    resourceAssignments: [{ resourceTypeId: "r", phaseId: "p", phaseRevisionId: "p1", assignmentUnits: "0.2000", sortOrder: 0 },
      { resourceTypeId: "q", phaseId: null, phaseRevisionId: null, assignmentUnits: null, sortOrder: 1 }] };
  it("an unchanged resource percentage typed again leaves the scope form clean", () => {
    const base = scopeDraft(scope);
    expect(base.resourceAssignments.map(row => row.assignmentUnits)).toEqual(["0.2", null]);
    expect(base.outlineCode).toBe("1.10");
    expect(scope.resourceAssignments[0]!.assignmentUnits).toBe("0.2000");
    const retyped = { ...base, resourceAssignments: base.resourceAssignments.map((row, index) => index ? row : { ...row, assignmentUnits: assignmentUnits(assignmentPercentage(row.assignmentUnits!)) }) };
    expect(assignmentPercentage(base.resourceAssignments[0]!.assignmentUnits!)).toBe("20");
    expect(hasChanges(base, retyped)).toBe(false);
  });
  it("PERT line hours and configured quantities are prefilled with their significant digits", () => {
    const pert = estimateDraft({ modelVersionId: "m", lookupSetVersionIds: [], allocations: [], inputsJson: {
      confidenceLevel: "P80", lines: [{ label: "A", optimisticHours: "1.500000", mostLikelyHours: "2.000000", pessimisticHours: "x" }],
      components: { pump: { enabled: true, quantity: "3.000000" } }, contingencyPercent: "10.000000" } });
    expect(pert.inputsJson.lines).toEqual([{ label: "A", optimisticHours: "1.5", mostLikelyHours: "2", pessimisticHours: "x" }]);
    expect(pert.inputsJson.components).toEqual({ pump: { enabled: true, quantity: "3" } });
    expect(pert.inputsJson.contingencyPercent).toBe("10");
    expect(isDecimalInputKey("novelty")).toBe(true);
    expect(isDecimalInputKey("label")).toBe(false);
  });
});
