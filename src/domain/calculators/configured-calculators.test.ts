import { describe, expect, it } from "vitest";
import { configuredManifests, parseConfiguredDefinition } from "./configured-definition";
import { calculateConfigured, validateConfiguredPublication } from "./component-build-up-v1";
import { plcCustomerRequest } from "./plc-customer-request";

describe("configured component calculator", () => {
  it("reproduces the approved PLC standard case with separate contingency and quote", () => {
    const result = calculateConfigured(plcCustomerRequest, plcCustomerRequest.examples[0]!.inputs, { familyKey: "configured_plc", version: "1" });
    expect(result).toMatchObject({ expectedEffortHours: "28.000000", contingencyHours: "2.800000", commercialBufferHours: "0.000000", quotedEffortHours: "30.800000" });
    expect(result.components.filter(c => c.metricCategory === "EXPECTED").map(c => c.hours)).toEqual(["8.000000", "1.000000", "1.000000", "2.000000", "4.000000", "8.000000", "4.000000"]);
    expect(result.components[0]).toMatchObject({
      componentKey: "configured_plc/plc_sequence", sourceKind: "CALCULATED", isOverridden: false,
      traceJson: { quantity: "1", enabled: true, factors: [{ key: "complexity", option: "standard", multiplier: "1" }] },
    });
    expect(result.components.at(-1)).toEqual({
      componentKey: "configured_plc/contingency", label: "Contingency", metricCategory: "CONTINGENCY",
      hours: "2.800000", sourceKind: "CALCULATED", isOverridden: false, overrideReason: null, sortOrder: 7,
      traceJson: { percent: "10", expectedHours: "28", rawHours: "2.8", roundingResidual: "0" },
    });
    expect(result.trace).toEqual({
      engine: "component-build-up-v1", modelVersion: "configured_plc/1", arithmetic: "DECIMAL_EXACT",
      storageRounding: { scale: 6, mode: "HALF_UP" }, expected: "SUM_STORED_COMPONENTS", contingencyPercent: "10",
    });
    expect(result.lookupVersions).toEqual([]);
    expect(result.warnings).toEqual([]);
  });
  it("rejects out-of-bound, fractional count, unknown and disabled-only inputs without coercion", () => {
    const inputs = plcCustomerRequest.examples[0]!.inputs;
    const quantityError = "Alarms: quantity must respect its bounds and unit.";
    const keyError = "Provide exactly the declared components and factors and enable at least one component.";
    for (const [patch, message] of [
      [{ components: { ...inputs.components, alarms: { enabled: true, quantity: "101" } } }, quantityError],
      [{ components: { ...inputs.components, alarms: { enabled: true, quantity: "0.5" } } }, quantityError],
      [{ components: { ...inputs.components, injected: { enabled: true, quantity: "1" } } }, keyError],
      [{ factors: { ...inputs.factors, injected: "standard" } }, keyError],
      [{ components: Object.fromEntries(plcCustomerRequest.components.map(c => [c.key, { enabled: false, quantity: "0" }])) }, keyError],
    ] as const) {
      expect(() => calculateConfigured(plcCustomerRequest, { ...inputs, ...patch }, { familyKey: "configured_plc", version: "1" }))
        .toThrow(expect.objectContaining({ code: "INVALID_INPUT", message }));
    }
  });

  it("rejects a replacement factor key even when the submitted factor count matches", () => {
    const inputs = { ...plcCustomerRequest.examples[0]!.inputs, factors: { injected: "standard", commissioning_conditions: "normal" } };
    expect(() => calculateConfigured(plcCustomerRequest, inputs, { familyKey: "configured_plc", version: "1" }))
      .toThrow(expect.objectContaining({ code: "INVALID_INPUT", message: "Provide exactly the declared components and factors and enable at least one component." }));
  });

  it("publishes only coherent definitions with independently matching worked examples", () => {
    expect(validateConfiguredPublication({ ...plcCustomerRequest, examples: plcCustomerRequest.examples.slice(0, 2) }))
      .toEqual({ valid: true, issues: [], examplesChecked: 2 });
    const wrong = structuredClone(plcCustomerRequest); wrong.examples[0]!.expected.expectedEffortHours = "29";
    expect(validateConfiguredPublication(wrong)).toEqual({
      valid: false, examplesChecked: 3, issues: ["Standard request: expected components, expected total or contingency do not match."],
    });
    expect(validateConfiguredPublication({ ...plcCustomerRequest, examples: [] })).toEqual({
      valid: false, examplesChecked: 0, issues: ["Provide at least two independently expected worked examples before publication."],
    });
    const duplicate = structuredClone(plcCustomerRequest); duplicate.components.push(duplicate.components[0]!);
    expect(() => parseConfiguredDefinition(duplicate)).toThrow("Component keys must be unique and cannot be contingency or expected_total.");
    const invalid = structuredClone(plcCustomerRequest); invalid.factors[0]!.componentKeys.push("absent");
    expect(() => parseConfiguredDefinition(invalid)).toThrow("Implementation complexity: choose unique options, a declared default and valid component applicability.");
    const bounds = structuredClone(plcCustomerRequest); bounds.components[0]!.quantity.min = "2";
    expect(() => parseConfiguredDefinition(bounds)).toThrow("PLC sequence: use consistent bounds/default and whole counts for an integer unit.");
  });

  it("rejects a worked example with wrong component hours despite matching totals", () => {
    const definition = structuredClone(plcCustomerRequest);
    definition.examples[0]!.expected.components.alarms = "2";
    expect(validateConfiguredPublication(definition)).toEqual({
      valid: false, examplesChecked: 3, issues: ["Standard request: expected components, expected total or contingency do not match."],
    });
  });

  it("rejects a fractional default within the bounds of an integer quantity", () => {
    const definition = structuredClone(plcCustomerRequest);
    definition.components[0]!.quantity.default = "1.5";
    expect(() => parseConfiguredDefinition(definition)).toThrow("PLC sequence: use consistent bounds/default and whole counts for an integer unit.");
  });

  it("publishes component identities, allocation targets and rounding metadata in the manifests", () => {
    const definition = parseConfiguredDefinition(plcCustomerRequest);
    expect(configuredManifests(definition, "configured_plc")).toEqual({
      inputSchemaJson: {
        engine: "component-build-up-v1", components: definition.components, factors: definition.factors,
        contingencyPercent: { unit: "%", minimum: "0", maximum: "100" },
      },
      componentManifestJson: {
        components: [
          { key: "configured_plc/plc_sequence", label: "PLC sequence", metricCategory: "EXPECTED" },
          { key: "configured_plc/alarms", label: "Alarms", metricCategory: "EXPECTED" },
          { key: "configured_plc/parameters", label: "Parameters", metricCategory: "EXPECTED" },
          { key: "configured_plc/opc_ua", label: "OPC UA", metricCategory: "EXPECTED" },
          { key: "configured_plc/hmi", label: "HMI", metricCategory: "EXPECTED" },
          { key: "configured_plc/offline_regression", label: "Offline/regression testing (both choices)", metricCategory: "EXPECTED" },
          { key: "configured_plc/commissioning", label: "Commissioning", metricCategory: "EXPECTED" },
          { key: "configured_plc/contingency", label: "Contingency", metricCategory: "CONTINGENCY" },
        ],
        allocationTargets: [{ key: "configured_plc/expected_total", label: "Expected effort total", metricCategory: "EXPECTED", policy: "OPTIONAL" }],
      },
      roundingManifestJson: {
        arithmetic: "DECIMAL_EXACT", storage: { scale: 6, mode: "HALF_UP" },
        expected: "SUM_STORED_COMPONENTS", contingency: "ROUND_EXPECTED_TIMES_PERCENT_ONCE",
      },
      implementationReference: "configured/component-build-up-v1",
    });
  });
  it("reproduces factored and optional cases, exact zero, and six-place reconciliation", () => {
    expect(calculateConfigured(plcCustomerRequest, plcCustomerRequest.examples[1]!.inputs, { familyKey: "configured_plc", version: "1" })).toMatchObject({ expectedEffortHours: "33.500000", contingencyHours: "6.700000", quotedEffortHours: "40.200000" });
    expect(calculateConfigured(plcCustomerRequest, plcCustomerRequest.examples[2]!.inputs, { familyKey: "configured_plc", version: "1" })).toMatchObject({ expectedEffortHours: "24.000000", contingencyHours: "2.400000", quotedEffortHours: "26.400000" });
    const zero = structuredClone(plcCustomerRequest.examples[0]!.inputs); Object.values(zero.components).forEach(c => { c.quantity = "0"; });
    expect(calculateConfigured(plcCustomerRequest, zero, { familyKey: "configured_plc", version: "1" }).quotedEffortHours).toBe("0.000000");
    const fractional = structuredClone(plcCustomerRequest); fractional.components[0]!.referenceHours = "0.000001";
    const inputs = structuredClone(fractional.examples[1]!.inputs); inputs.contingencyPercent = "33.333333";
    const result = calculateConfigured(fractional, inputs, { familyKey: "configured_plc", version: "1" });
    expect(result.components[0]!.hours).toBe("0.000001");
    expect(result.components[0]!.traceJson?.roundingResidual).toBe("-0.00000025");
    expect(result).toMatchObject({ expectedEffortHours: "23.500001", contingencyHours: "7.833334", quotedEffortHours: "31.333335" });
  });

  it("retains exact raw arithmetic across the maximum four-factor decimal product", () => {
    const definition = structuredClone(plcCustomerRequest);
    definition.components = [{ ...definition.components[0]!, key: "work", referenceHours: "9999.999999", quantity: { min: "0", max: "10000", default: "1", integer: false } }];
    definition.factors = [1, 2, 3, 4].map(i => ({ key: `factor_${i}`, label: `Factor ${i}`, componentKeys: ["work"], defaultOption: "high", options: [{ key: "high", label: "High", multiplier: "2.999999" }] }));
    definition.examples = [];
    const result = calculateConfigured(definition, { components: { work: { enabled: true, quantity: "9999.999999" } }, factors: { factor_1: "high", factor_2: "high", factor_3: "high", factor_4: "high" }, contingencyPercent: "0" }, { familyKey: "configured_exact", version: "1" });
    // Independently evaluated finite decimal product, not recalculated by this assertion.
    expect(result.components[0]!.traceJson?.rawHours).toBe("8099989198.385402158879919992240053979988000001");
    expect(result.expectedEffortHours).toBe("8099989198.385402");
  });

});
