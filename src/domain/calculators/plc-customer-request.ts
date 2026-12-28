import { configuredEngine, defaultConfiguredInputs, type ConfiguredDefinition } from "./configured-definition";

const components = [
  ["plc_sequence", "PLC sequence", "changed sequence", "8"], ["alarms", "Alarms", "alarm", "1"],
  ["parameters", "Parameters", "machine parameter", "1"], ["opc_ua", "OPC UA", "changed interface item", "2"],
  ["hmi", "HMI", "changed HMI view", "4"], ["offline_regression", "Offline/regression testing (both choices)", "test package covering both choices", "8"],
  ["commissioning", "Commissioning", "commissioning session", "4"],
] as const;
export const plcCustomerRequest: ConfiguredDefinition = {
  engine: configuredEngine, name: "PLC customer feature request", description: "Provisional best-estimate reference hours, without historical data or benchmark claims. Hardcoded choice becomes HMI-selectable; extra collision checks, alarm, machine parameter, OPC UA and HMI changes. Test both choices. No safety assessment.",
  contingencyDefault: "10",
  components: components.map(([key, label, unit, referenceHours]) => ({ key, label, unit, referenceHours, quantity: { min: "0", max: "100", default: "1", integer: true }, defaultEnabled: true })),
  factors: [{ key: "complexity", label: "Implementation complexity", componentKeys: ["plc_sequence", "opc_ua", "hmi"], defaultOption: "standard",
    options: [{ key: "standard", label: "Standard", multiplier: "1" }, { key: "extended", label: "Extended", multiplier: "1.25" }] },
  { key: "commissioning_conditions", label: "Commissioning conditions", componentKeys: ["commissioning"], defaultOption: "normal",
    options: [{ key: "normal", label: "Normal", multiplier: "1" }, { key: "restricted", label: "Restricted", multiplier: "1.5" }] }], examples: [],
};
const standard = defaultConfiguredInputs(plcCustomerRequest);
plcCustomerRequest.examples = [
  { name: "Standard request", inputs: standard, expected: { components: Object.fromEntries(components.map(([key,,,hours]) => [key, hours])), expectedEffortHours: "28", contingencyHours: "2.8" } },
  { name: "Extended request, restricted commissioning", inputs: { ...structuredClone(standard), factors: { complexity: "extended", commissioning_conditions: "restricted" }, contingencyPercent: "20" },
    expected: { components: { plc_sequence: "10", alarms: "1", parameters: "1", opc_ua: "2.5", hmi: "5", offline_regression: "8", commissioning: "6" }, expectedEffortHours: "33.5", contingencyHours: "6.7" } },
  { name: "No commissioning", inputs: { ...structuredClone(standard), components: { ...standard.components, commissioning: { enabled: false, quantity: "1" } } },
    expected: { components: { plc_sequence: "8", alarms: "1", parameters: "1", opc_ua: "2", hmi: "4", offline_regression: "8", commissioning: "0" }, expectedEffortHours: "24", contingencyHours: "2.4" } },
];
