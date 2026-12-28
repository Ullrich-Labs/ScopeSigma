import { ExactDecimal, fixedDecimal } from "../decimal";
// Two six-place quantities and four six-place multipliers can exceed 40 significant
// digits. This engine's bounded product stays exact at 80 without changing legacy arithmetic.
const BuildUpDecimal = ExactDecimal.clone({ precision: 80 });
const decimal = (value: string) => new BuildUpDecimal(value);
import { configuredEngine, configuredInputsSchema, defaultConfiguredInputs, parseConfiguredDefinition } from "./configured-definition";
import type { AnyCalculatorResult as CalculatorResult } from "./types";
import { CalculatorInputError } from "./types";

export function calculateConfigured(definitionInput: unknown, input: unknown, identity: { familyKey: string; version: string }): CalculatorResult {
  const definition = parseConfiguredDefinition(definitionInput), values = configuredInputsSchema.parse(input);
  const componentKeys = definition.components.map(c => c.key), factorKeys = definition.factors.map(f => f.key);
  if (Object.keys(values.components).length !== componentKeys.length || Object.keys(values.components).some(key => !componentKeys.includes(key))
    || Object.keys(values.factors).length !== factorKeys.length || Object.keys(values.factors).some(key => !factorKeys.includes(key))
    || !Object.values(values.components).some(c => c.enabled)) throw new CalculatorInputError("INVALID_INPUT", "Provide exactly the declared components and factors and enable at least one component.");
  for (const component of definition.components) {
    const value = values.components[component.key];
    if (!value || decimal(value.quantity).lt(component.quantity.min) || decimal(value.quantity).gt(component.quantity.max)
      || (component.quantity.integer && !decimal(value.quantity).isInteger())) throw new CalculatorInputError("INVALID_INPUT", `${component.label}: quantity must respect its bounds and unit.`);
  }
  for (const factor of definition.factors) if (!factor.options.some(o => o.key === values.factors[factor.key])) throw new CalculatorInputError("INVALID_INPUT", `Choose a valid ${factor.label} option.`);
  const components: CalculatorResult["components"] = definition.components.map((component, index) => {
    const submitted = values.components[component.key];
    if (!submitted) throw new CalculatorInputError("INVALID_INPUT", `Provide ${component.label} quantity and enabled state.`);
    const factors = definition.factors.filter(f => f.componentKeys.includes(component.key)).map(f => {
      const option = f.options.find(o => o.key === values.factors[f.key]);
      if (!option) throw new CalculatorInputError("INVALID_INPUT", `Choose a valid ${f.label} option.`);
      return { key: f.key, option: option.key, multiplier: option.multiplier };
    });
    const raw = submitted.enabled ? factors.reduce((hours, f) => hours.mul(f.multiplier), decimal(component.referenceHours).mul(submitted.quantity)) : decimal("0");
    const hours = fixedDecimal(raw, 6);
    return { componentKey: `${identity.familyKey}/${component.key}`, label: component.label, metricCategory: "EXPECTED", hours, sourceKind: "CALCULATED", isOverridden: false, overrideReason: null,
      traceJson: { referenceHours: component.referenceHours, unit: component.unit, quantity: submitted.quantity, enabled: submitted.enabled, factors, rawHours: raw.toFixed(), roundingResidual: decimal(hours).minus(raw).toFixed() }, sortOrder: index };
  });
  const expected = components.reduce((sum, c) => sum.plus(c.hours), decimal("0"));
  const rawContingency = expected.mul(values.contingencyPercent).div(100), contingency = fixedDecimal(rawContingency, 6);
  components.push({ componentKey: `${identity.familyKey}/contingency`, label: "Contingency", metricCategory: "CONTINGENCY", hours: contingency, sourceKind: "CALCULATED", isOverridden: false, overrideReason: null,
    traceJson: { percent: values.contingencyPercent, expectedHours: expected.toFixed(), rawHours: rawContingency.toFixed(), roundingResidual: decimal(contingency).minus(rawContingency).toFixed() }, sortOrder: components.length });
  const result: CalculatorResult = { calculatorFamily: identity.familyKey, calculatorVersion: identity.version, lookupVersions: [], inputs: values,
    expectedEffortHours: fixedDecimal(expected, 6), contingencyHours: contingency, commercialBufferHours: "0.000000", quotedEffortHours: fixedDecimal(expected.plus(contingency), 6), components,
    trace: { engine: configuredEngine, modelVersion: `${identity.familyKey}/${identity.version}`, arithmetic: "DECIMAL_EXACT", storageRounding: { scale: 6, mode: "HALF_UP" }, expected: "SUM_STORED_COMPONENTS", contingencyPercent: values.contingencyPercent },
    warnings: [], overrideSummary: null };
  for (const hours of [result.expectedEffortHours, result.contingencyHours, result.quotedEffortHours, ...components.map(c => c.hours)]) {
    if (!hours || !/^\d{1,12}\.\d{6}$/.test(hours)) throw new CalculatorInputError("STORAGE_RANGE_EXCEEDED", "Calculation exceeds the supported person-hours storage range.");
  }
  return result;
}

export interface ConfiguredValidation { valid: boolean; issues: string[]; examplesChecked: number }
export function validateConfiguredPublication(input: unknown): ConfiguredValidation {
  const issues: string[] = [];
  let examplesChecked = 0;
  try {
    const definition = parseConfiguredDefinition(input);
    try { calculateConfigured(definition, defaultConfiguredInputs(definition), { familyKey: "configured_validation", version: "validation" }); }
    catch { issues.push("Default inputs must enable at least one component and satisfy the definition and storage range."); }
    if (definition.examples.length < 2) issues.push("Provide at least two independently expected worked examples before publication.");
    for (const example of definition.examples) {
      examplesChecked++;
      try {
        const result = calculateConfigured(definition, example.inputs, { familyKey: "configured_validation", version: "validation" });
        if (Object.keys(example.expected.components).length !== definition.components.length
          || definition.components.some(c => !Object.hasOwn(example.expected.components, c.key)
            || !decimal(example.expected.components[c.key]!).equals(result.components.find(row => row.componentKey === `configured_validation/${c.key}`)!.hours))
          || !decimal(example.expected.expectedEffortHours).equals(result.expectedEffortHours!)
          || !decimal(example.expected.contingencyHours).equals(result.contingencyHours)) issues.push(`${example.name}: expected components, expected total or contingency do not match.`);
      } catch { issues.push(`${example.name}: inputs violate the definition or supported output range.`); }
    }
  } catch { issues.push("Definition has invalid bounds, units, keys, defaults, factors or values."); }
  return { valid: issues.length === 0, issues, examplesChecked };
}
