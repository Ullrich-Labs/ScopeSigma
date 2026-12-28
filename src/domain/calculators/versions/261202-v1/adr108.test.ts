import { describe, expect, it } from "vitest";
import { z } from "zod";
import { compareStoredCalculation } from "../../recalculation-parity";
import { calculateVersionedModel, isMaintained, managedModels } from "../../registry";
import { CalculatorInputError } from "../../types";
import { adminDurationInputsSchema, ADMIN_DURATION_VERSION, calculateAdminDuration } from "./admin-duration";
import { calculateService, SERVICE_VERSION, serviceInputsSchema } from "./service";

function replays(family: "service" | "admin_duration", result: ReturnType<typeof calculateVersionedModel>) {
  if (result.expectedEffortHours === null || result.commercialBufferHours === null || result.quotedEffortHours === null) throw new Error("incomplete result");
  const stored = {
    inputsJson: result.inputs, calculationTraceJson: result.trace, warningsJson: result.warnings, overrideSummary: result.overrideSummary,
    components: result.components, expectedEffortHours: result.expectedEffortHours, contingencyHours: result.contingencyHours,
    commercialBufferHours: result.commercialBufferHours, quotedEffortHours: result.quotedEffortHours,
  };
  return compareStoredCalculation(stored, calculateVersionedModel(family, managedModels[family].version, stored.inputsJson));
}

const service = (baseHours: string, complexity: string, experienced: boolean, fteCount: string, machineTimeNeeded: boolean, rate: string | null) =>
  ({ baseHours, complexity, experienced, fteCount, machineTimeNeeded, commercialMode: rate === null ? "EFFORT_DRIVEN" : "FIXED", commercialBufferRate: rate });

describe("Service v1", () => {
  // Worked examples are UNIMA PSP IS-Service rows (sheet row, workbook P, R and machine time).
  const examples = [
    { row: 7, input: service("80", "MEDIUM", true, "1", false, "0.1"), factor: "1", expected: "80.000000", buffer: "8.000000", quoted: "88.000000", machine: "0.000000" },
    { row: 10, input: service("24", "MEDIUM", true, "2", true, "0.1"), factor: "1", expected: "48.000000", buffer: "4.800000", quoted: "52.800000", machine: "26.400000" },
    { row: 13, input: service("12.5", "LOW", true, "2", true, "0.2"), factor: "0.8", expected: "20.000000", buffer: "4.000000", quoted: "24.000000", machine: "12.000000" },
    { row: 57, input: service("16", "HIGH", false, "2", true, "0.3"), factor: "1.4", expected: "44.800000", buffer: "13.440000", quoted: "58.240000", machine: "29.120000" },
    { row: 65, input: service("12.8", "HIGH", false, "2", true, null), factor: "1.4", expected: "35.840000", buffer: "0.000000", quoted: "35.840000", machine: "17.920000" },
    { row: 69, input: service("2", "LOW", false, "2", true, "0.2"), factor: "1.1", expected: "4.400000", buffer: "0.880000", quoted: "5.280000", machine: "2.640000" },
    { row: 8, input: service("30", "MEDIUM", false, "2", true, null), factor: "1.2", expected: "72.000000", buffer: "0.000000", quoted: "72.000000", machine: "36.000000" },
    { row: 58, input: service("6.4", "HIGH", true, "2", true, "0.2"), factor: "1.2", expected: "15.360000", buffer: "3.072000", quoted: "18.432000", machine: "9.216000" },
  ];
  it.each(examples)("IS-Service row $row matches the workbook and replays", ({ input, factor, expected, buffer, quoted, machine }) => {
    const result = calculateVersionedModel("service", SERVICE_VERSION, input);
    expect(result).toMatchObject({
      calculatorFamily: "service", calculatorVersion: SERVICE_VERSION, lookupVersions: [], warnings: [],
      expectedEffortHours: expected, contingencyHours: "0.000000", commercialBufferHours: buffer, quotedEffortHours: quoted,
      components: [
        { componentKey: "service/expected", metricCategory: "EXPECTED", hours: expected },
        { componentKey: "service/commercial_buffer", metricCategory: "COMMERCIAL_BUFFER", hours: buffer },
      ],
      trace: { factor, machineTimeHours: machine },
    });
    expect(replays("service", result)).toEqual([]);
  });

  it("normalizes decimals, drops the rate when effort driven and rounds half up at six places", () => {
    const result = calculateService({ ...service(" 0010.5 ", "LOW", false, "0.333333", false, null), commercialBufferRate: "0.2" });
    expect(result.inputs).toEqual({ baseHours: "10.500000", complexity: "LOW", experienced: false, fteCount: "0.333333",
      machineTimeNeeded: false, commercialMode: "EFFORT_DRIVEN", commercialBufferRate: null });
    // 10.5 × 1.1 × 0.333333 = 3.84999615
    expect(result).toMatchObject({ expectedEffortHours: "3.849996", quotedEffortHours: "3.849996", trace: { expectedRaw: "3.84999615" } });
    expect(calculateService(service("0.000001", "LOW", true, "0.5", false, null)).expectedEffortHours).toBe("0.000000");
    expect(calculateService(service("0.000005", "MEDIUM", true, "0.3", false, null)).expectedEffortHours).toBe("0.000002");
  });

  it.each([
    ["missing complexity", { ...service("1", "HIGH", true, "1", false, null), complexity: undefined }, "Choose High, Medium or Low complexity"],
    ["unknown complexity", service("1", "VERY_HIGH", true, "1", false, null), "Choose High, Medium or Low complexity"],
    ["missing experience", { ...service("1", "HIGH", true, "1", false, null), experienced: undefined }, "Choose whether the team is experienced"],
    ["text experience", { ...service("1", "HIGH", true, "1", false, null), experienced: "Y" }, "Choose whether the team is experienced"],
    ["zero FTE", service("1", "HIGH", true, "0", false, null), "Enter an FTE count above 0 and at most 100"],
    ["FTE over cap", service("1", "HIGH", true, "100.000001", false, null), "Enter an FTE count above 0 and at most 100"],
    ["negative hours", service("-1", "HIGH", true, "1", false, null), "Use a non-negative decimal"],
    ["hours over cap", service("100000.000001", "HIGH", true, "1", false, null), "Enter base hours from 0 to 100,000"],
    ["excess precision", service("1.0000001", "HIGH", true, "1", false, null), "Use a non-negative decimal"],
    ["fixed without rate", { ...service("1", "HIGH", true, "1", false, "0"), commercialBufferRate: null }, "Fixed commercial mode requires a buffer rate"],
    ["rate over cap", service("1", "HIGH", true, "1", false, "10.5"), "Use a commercial buffer rate from 0 to 10"],
    ["unknown field", { ...service("1", "HIGH", true, "1", false, null), knowledgeTransfer: true }, "Unrecognized key"],
  ] as const)("rejects %s", (_name, input, message) => {
    expect(() => calculateService(input as Record<string, unknown>)).toThrow(CalculatorInputError);
    expect(() => calculateService(input as Record<string, unknown>)).toThrow(message);
  });

  it("admits the inclusive bounds", () => {
    expect(calculateService(service("100000", "HIGH", false, "100", true, "10"))).toMatchObject({
      expectedEffortHours: "14000000.000000", commercialBufferHours: "140000000.000000", quotedEffortHours: "154000000.000000",
      trace: { machineTimeHours: "1540000.000000" },
    });
    expect(calculateService(service("0", "LOW", true, "0.000001", false, "0")).quotedEffortHours).toBe("0.000000");
  });
});

const admin = (hoursPerWeek: string, durationWorkingDays: string, fteCount: string, shareRatio: string, rate: string | null = null) =>
  ({ hoursPerWeek, durationWorkingDays, fteCount, shareRatio, commercialMode: rate === null ? "EFFORT_DRIVEN" : "FIXED", commercialBufferRate: rate });

describe("Admin duration v1", () => {
  // Worked examples are UNIMA PSP IS-Admin rows (sheet row and workbook P).
  const examples = [
    { row: 7, input: admin("33", "180", "1", "1"), expected: "1188.000000" },
    { row: 8, input: admin("33", "190", "1", "0.81"), expected: "1015.740000" },
    { row: 40, input: admin("2", "90", "1", "0.65"), expected: "23.400000" },
    { row: 60, input: admin("2", "200", "1", "0.4"), expected: "32.000000" },
    { row: 200, input: admin("0.2", "30", "1", "1"), expected: "1.200000" },
  ];
  it.each(examples)("IS-Admin row $row matches the workbook and replays", ({ input, expected }) => {
    const result = calculateVersionedModel("admin_duration", ADMIN_DURATION_VERSION, input);
    expect(result).toMatchObject({
      calculatorFamily: "admin_duration", calculatorVersion: ADMIN_DURATION_VERSION, lookupVersions: [], warnings: [],
      expectedEffortHours: expected, contingencyHours: "0.000000", commercialBufferHours: "0.000000", quotedEffortHours: expected,
      components: [
        { componentKey: "admin_duration/expected", metricCategory: "EXPECTED", hours: expected },
        { componentKey: "admin_duration/commercial_buffer", metricCategory: "COMMERCIAL_BUFFER", hours: "0.000000" },
      ],
    });
    expect(replays("admin_duration", result)).toEqual([]);
  });

  it("applies FTE count and a fixed buffer", () => {
    expect(calculateAdminDuration(admin("4", "25", "2.5", "0.5", "0.2"))).toMatchObject({
      inputs: { hoursPerWeek: "4.000000", durationWorkingDays: "25.000000", fteCount: "2.500000", shareRatio: "0.500000", commercialBufferRate: "0.200000" },
      expectedEffortHours: "25.000000", commercialBufferHours: "5.000000", quotedEffortHours: "30.000000",
      trace: { hoursPerDayRaw: "0.8" },
    });
  });

  it.each([
    ["hours per week over cap", admin("168.000001", "1", "1", "1"), "Enter hours per week from 0 to 168"],
    ["duration over cap", admin("1", "10000.5", "1", "1"), "Enter a duration from 0 to 10,000 working days"],
    ["zero FTE", admin("1", "1", "0", "1"), "Enter an FTE count above 0 and at most 100"],
    ["share above 100%", admin("1", "1", "1", "1.01"), "Enter a share from 0% to 100%"],
    ["missing field", { ...admin("1", "1", "1", "1"), shareRatio: undefined }, "expected string"],
    ["fixed without rate", { ...admin("1", "1", "1", "1", "0"), commercialBufferRate: undefined }, "Fixed commercial mode requires a buffer rate"],
  ] as const)("rejects %s", (_name, input, message) => {
    expect(() => calculateAdminDuration(input as Record<string, unknown>)).toThrow(CalculatorInputError);
    expect(() => calculateAdminDuration(input as Record<string, unknown>)).toThrow(message);
  });

  it("admits the inclusive bounds", () => {
    expect(calculateAdminDuration(admin("168", "10000", "100", "1")).expectedEffortHours).toBe("33600000.000000");
    expect(calculateAdminDuration(admin("0", "0", "0.000001", "0")).quotedEffortHours).toBe("0.000000");
  });
});

describe("ADR-108 publication artifacts", () => {
  it.each([
    ["service", serviceInputsSchema, SERVICE_VERSION],
    ["admin_duration", adminDurationInputsSchema, ADMIN_DURATION_VERSION],
  ] as const)("%s matches the frozen input artifact", (key, schema, version) => {
    const definition = managedModels[key];
    expect(definition.inputSchemaJson).toEqual(z.toJSONSchema(schema, { io: "input" }));
    expect(isMaintained(key, version)).toBe(true);
    expect(isMaintained(key, managedModels.pert.version)).toBe(false);
  });
});
