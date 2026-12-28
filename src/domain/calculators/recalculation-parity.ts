import { isDeepStrictEqual } from "node:util";
import type { CalculatorComponent, AnyCalculatorResult as CalculatorResult } from "./types";

export interface ParityDifference {
  path: string;
  stored: string;
  recalculated: string;
}

export interface StoredCalculation {
  inputsJson: Record<string, unknown>;
  expectedEffortHours: string;
  contingencyHours: string;
  commercialBufferHours: string;
  quotedEffortHours: string;
  calculationTraceJson: Record<string, unknown>;
  warningsJson: unknown[];
  overrideSummary: string | null;
  components: CalculatorComponent[];
}

// Never expose stored values: hours are project estimates, and text/JSON may hold
// project content. Field paths (JSON field roots) identify the differing evidence.
export function parityDifference(path: string): ParityDifference {
  return { path, stored: "differs", recalculated: "differs" };
}

export function compareStoredCalculation(stored: StoredCalculation, result: CalculatorResult): ParityDifference[] {
  const differences: ParityDifference[] = [];
  const compare = (path: string, actual: unknown, expected: unknown) => {
    if (!isDeepStrictEqual(actual, expected)) differences.push(parityDifference(path));
  };
  compare("expected_effort_hours", stored.expectedEffortHours, result.expectedEffortHours);
  compare("contingency_hours", stored.contingencyHours, result.contingencyHours);
  compare("commercial_buffer_hours", stored.commercialBufferHours, result.commercialBufferHours);
  compare("quoted_effort_hours", stored.quotedEffortHours, result.quotedEffortHours);
  compare("inputs_json", stored.inputsJson, result.inputs);
  compare("calculation_trace_json", stored.calculationTraceJson, result.trace);
  compare("warnings_json", stored.warningsJson, result.warnings);
  compare("override_summary", stored.overrideSummary, result.overrideSummary);
  compare("estimate_components.keys", stored.components.map(c => c.componentKey).sort(), result.components.map(c => c.componentKey).sort());
  for (const expected of result.components) {
    const actual = stored.components.find(c => c.componentKey === expected.componentKey);
    if (!actual) continue;
    for (const [field, path] of Object.entries({ label: "label", metricCategory: "metric_category", hours: "hours", sourceKind: "source_kind", isOverridden: "is_overridden", overrideReason: "override_reason", traceJson: "trace_json", sortOrder: "sort_order" }) as [keyof CalculatorComponent, string][]) {
      compare(`estimate_components[${expected.componentKey}].${path}`, actual[field], expected[field]);
    }
  }
  return differences;
}
