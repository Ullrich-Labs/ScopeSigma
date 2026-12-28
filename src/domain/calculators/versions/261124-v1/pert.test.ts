import { describe, expect, it } from "vitest";
import { z } from "zod";
import { managedModelArtifactDifferences } from "@/application/legacy-definitions";
import { compareStoredCalculation } from "../../recalculation-parity";
import { calculateVersionedModel, isMaintained, managedModels } from "../../registry";
import { CalculatorInputError } from "../../types";
import { calculatePert, PERT_VERSION, pertInputsSchema } from "./pert";

const line = (label: string, optimisticHours: string, mostLikelyHours: string, pessimisticHours: string) =>
  ({ label, optimisticHours, mostLikelyHours, pessimisticHours });

describe("PERT v1", () => {
  const examples = [
    { id: "E1", confidenceLevel: "P80", lines: [line("Wiring", "8", "10", "18")],
      weighted: "66", squared: "100", sqrt: "10", z: "0.8416", expected: "11.000000", contingency: "1.402667", quoted: "12.402667" },
    { id: "E2", confidenceLevel: "P90", lines: [line("Design", "4", "6", "10"), line("Build", "20", "24", "40"), line("Test", "2.5", "3", "6.25")],
      weighted: "214.75", squared: "450.0625", sqrt: "21.21467652357678537884221782029086843569", z: "1.2816", expected: "35.791667", contingency: "4.531455", quoted: "40.323122" },
    { id: "E3", confidenceLevel: "P50", lines: [line("Config", "3", "5", "9"), line("Docs", "1", "2", "3")],
      weighted: "44", squared: "40", sqrt: "6.324555320336758663997787088865437067439", z: "0", expected: "7.333333", contingency: "0.000000", quoted: "7.333333" },
    { id: "E4", confidenceLevel: "P90", lines: [line("Fixed", "5", "5", "5"), line("Fixed2", "2.5", "2.5", "2.5")],
      weighted: "45", squared: "0", sqrt: "0", z: "1.2816", expected: "7.500000", contingency: "0.000000", quoted: "7.500000" },
    { id: "E5", confidenceLevel: "P80", lines: [line("Tiny", "0", "0", "0.000003")],
      weighted: "0.000003", squared: "0.000000000009", sqrt: "0.000003", z: "0.8416", expected: "0.000001", contingency: "0.000000", quoted: "0.000001" },
  ];
  it.each(examples)("$id matches the approved example and replays from normalized inputs", example => {
    const { confidenceLevel, lines, weighted, squared, sqrt, z, expected, contingency, quoted } = example;
    const result = calculateVersionedModel("pert", PERT_VERSION, { confidenceLevel, lines });
    expect(result).toMatchObject({
      calculatorFamily: "pert", calculatorVersion: PERT_VERSION, lookupVersions: [], warnings: [],
      expectedEffortHours: expected, contingencyHours: contingency, commercialBufferHours: "0.000000", quotedEffortHours: quoted,
      components: [
        { componentKey: "pert/expected", metricCategory: "EXPECTED", hours: expected },
        { componentKey: "pert/contingency", metricCategory: "CONTINGENCY", hours: contingency },
      ],
      trace: { confidenceLevel, z, sumWeighted: weighted, sumSquaredRanges: squared, sqrtS: sqrt },
    });
    const stored = {
      inputsJson: result.inputs, calculationTraceJson: result.trace, warningsJson: result.warnings,
      overrideSummary: result.overrideSummary, components: result.components,
      expectedEffortHours: expected, contingencyHours: contingency, commercialBufferHours: "0.000000", quotedEffortHours: quoted,
    };
    expect(compareStoredCalculation(stored, calculateVersionedModel("pert", PERT_VERSION, stored.inputsJson))).toEqual([]);
  });

  it("defaults to P80 and normalizes trim and six-place hours", () => {
    const result = calculatePert({ lines: [line(" Wiring  ", " 08 ", "10", "18.00")] });
    expect(result.inputs).toEqual({ confidenceLevel: "P80", lines: [line("Wiring", "8.000000", "10.000000", "18.000000")] });
    expect(result.trace.lines).toEqual([{ index: "1", label: "Wiring", weighted: "66", range: "10" }]);
  });

  it.each([
    ["E6, wrong order", { lines: [line("Bad", "5", "4", "6")], confidenceLevel: "P80" }, "Line 1 “Bad”: Optimistic ≤ most likely ≤ pessimistic"],
    ["empty line list", { lines: [] }, "Add at least one line"],
    ["21 lines", { lines: Array.from({length: 21}, () => line("Valid", "0", "0", "0")) }, "Use at most 20 lines"],
    ["negative", { lines: [line("Negative", "-1", "0", "0")] }, "Line 1 “Negative”: Use a non-negative decimal"],
    ["excess precision", { lines: [line("Precise", "0", "0", "1.0000001")] }, "Line 1 “Precise”: Use a non-negative decimal"],
    ["over cap", { lines: [line("Large", "0", "0", "100000.000001")] }, "Line 1 “Large”: Enter at most 100,000 hours"],
    ["blank label", { lines: [line("  ", "0", "0", "0")] }, "Line 1: Enter a line label"],
    ["long label", { lines: [line("a".repeat(201), "0", "0", "0")] }, "Use at most 200 characters"],
    ["non-decimal", { lines: [line("Malformed", "no", "0", "0")] }, "Line 1 “Malformed”: Use a non-negative decimal"],
    ["unknown confidence", { lines: [line("Valid", "0", "0", "0")], confidenceLevel: "P95" }, "Choose P50, P80 or P90"],
  ] as const)("rejects %s", (_name, input, message) => {
    expect(() => calculatePert(input)).toThrow(CalculatorInputError);
    expect(() => calculatePert(input)).toThrow(message);
  });

  it("admits both inclusive bounds and 20 lines", () => {
    const lines = Array.from({ length: 20 }, () => line("Fixed", "100000", "100000", "100000"));
    expect(calculatePert({ lines })).toMatchObject({ expectedEffortHours: "2000000.000000", quotedEffortHours: "2000000.000000" });
    expect(calculatePert({ lines: [line("Zero", "0", "0", "0")] }).quotedEffortHours).toBe("0.000000");
  });

  it("matches the frozen input artifact and refuses tampered publication metadata", () => {
    const definition = managedModels.pert;
    expect(definition.inputSchemaJson).toEqual(z.toJSONSchema(pertInputsSchema, { io: "input" }));
    expect(managedModelArtifactDifferences("pert", definition)).toEqual([]);
    expect(managedModelArtifactDifferences("pert", { ...definition, inputSchemaJson: {} })).toEqual(["input_schema_json"]);
    expect(isMaintained("pert", PERT_VERSION)).toBe(true);
    expect(isMaintained("pert", managedModels.direct_hours.version)).toBe(false);
  });
});
