import { describe, expect, it } from "vitest";
import { calculateVersionedModel } from "./registry";
import { compareStoredCalculation, type StoredCalculation } from "./recalculation-parity";

function fixture() {
  const result = calculateVersionedModel("direct_hours", "260722-v2", { directEffortHours: "1.5", commercialMode: "EFFORT_DRIVEN", sourceKind: "DIRECT", sourceFormula: null });
  const stored: StoredCalculation = { inputsJson: result.inputs, expectedEffortHours: result.expectedEffortHours!, contingencyHours: result.contingencyHours,
    commercialBufferHours: result.commercialBufferHours!, quotedEffortHours: result.quotedEffortHours!, components: structuredClone(result.components),
    calculationTraceJson: result.trace, warningsJson: result.warnings, overrideSummary: result.overrideSummary };
  return { stored, result };
}
describe("exact calculation parity comparison", () => {
  it("does not normalize numeric text or report hour values", () => {
    const { stored, result } = fixture(); stored.expectedEffortHours = "1.5";
    const diff = compareStoredCalculation(stored, result);
    expect(diff).toEqual([{ path: "expected_effort_hours", stored: "differs", recalculated: "differs" }]);
    expect(JSON.stringify(diff)).not.toMatch(/1\.5/);
  });
  it("compares component sets independent of row order, including every field", () => {
    const { stored, result } = fixture(); stored.components.reverse();
    expect(compareStoredCalculation(stored, result)).toEqual([]);
    stored.components[0]!.label = "PRIVATE TEXT"; stored.components[0]!.hours = "1.0000001";
    const diff = compareStoredCalculation(stored, result);
    expect(diff.map(d => d.path)).toEqual(["estimate_components[direct_hours/commercial_buffer].label", "estimate_components[direct_hours/commercial_buffer].hours"]);
    expect(JSON.stringify(diff)).not.toContain("PRIVATE TEXT");
    stored.components.pop();
    expect(compareStoredCalculation(stored, result).map(d => d.path)).toContain("estimate_components.keys");
  });
  it("names each differing component field by its redacted path", () => {
    const { stored, result } = fixture();
    stored.components[0] = {
      ...stored.components[0]!,
      label: "PRIVATE LABEL",
      metricCategory: "CONTINGENCY",
      sourceKind: "MANUAL_OVERRIDE",
      isOverridden: true,
      overrideReason: "PRIVATE REASON",
      traceJson: { text: "PRIVATE TRACE" },
      sortOrder: 99,
    };
    const prefix = "estimate_components[direct_hours/direct_effort]";
    expect(compareStoredCalculation(stored, result)).toEqual([
      "label", "metric_category", "source_kind", "is_overridden", "override_reason", "trace_json", "sort_order",
    ].map(field => ({ path: `${prefix}.${field}`, stored: "differs", recalculated: "differs" })));
  });
  it("compares JSON deeply, ignores object key order and redacts text and arbitrary keys", () => {
    const { stored, result } = fixture();
    stored.inputsJson = Object.fromEntries(Object.entries(result.inputs).reverse());
    expect(compareStoredCalculation(stored, result)).toEqual([]);
    stored.inputsJson = { ...stored.inputsJson, "PRIVATE KEY": "PRIVATE INPUT" };
    stored.calculationTraceJson = { secret: "PRIVATE TRACE" }; stored.warningsJson = [{ message: "PRIVATE WARNING" }]; stored.overrideSummary = "PRIVATE REASON";
    const diff = compareStoredCalculation(stored, result);
    expect(diff.map(d => d.path)).toEqual(["inputs_json", "calculation_trace_json", "warnings_json", "override_summary"]);
    expect(JSON.stringify(diff)).not.toContain("PRIVATE");
  });
  it("names differing contingency, buffer and quoted totals by their column paths", () => {
    const { stored, result } = fixture();
    stored.contingencyHours = "7.000000";
    stored.commercialBufferHours = "8.000000";
    stored.quotedEffortHours = "9.000000";
    expect(compareStoredCalculation(stored, result)).toEqual([
      "contingency_hours", "commercial_buffer_hours", "quoted_effort_hours",
    ].map(path => ({ path, stored: "differs", recalculated: "differs" })));
  });
});
