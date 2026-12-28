import { describe, expect, it } from "vitest";

import { decimal, fixedDecimal } from "@/domain/decimal";
import {
  summarizeAllocations, validateEstimateValues, type EstimateTotals, type PhaseAllocationValue,
} from "@/domain/estimation/validate-estimate";
import { aggregateFteDemand, type FteAssignmentValue } from "@/domain/resources/aggregate-fte";
import { calculateVersionedModel, managedModels } from "./registry";
import type { CalculatorResult } from "./types";

// Synthetic help examples, independent of the accepted workbook golden fixtures.
// IDs and literal expected values correspond to docs/help/CALCULATOR_AND_ALLOCATION_HELP.md.
const versions = ["260722-v1", "260722-v2"] as const;
const legacyDefaults = {
  workPackageType: "Programming logic (per module/sequence)", sizeOrDirectHours: "10", commercialMode: "EFFORT_DRIVEN",
};
const directDefaults = { sourceKind: "DIRECT", sourceFormula: null };
const six = (value: string) => fixedDecimal(decimal(value), 6);
type Totals = readonly [string | null, string, string | null, string | null];

function assertTotals(result: CalculatorResult, totals: Totals) {
  expect([result.expectedEffortHours, result.contingencyHours, result.commercialBufferHours, result.quotedEffortHours])
    .toEqual(totals.map(value => value === null ? null : six(value)));
}

interface HelpCase {
  id: string;
  family: "legacy_psp" | "direct_hours";
  inputs: Record<string, unknown>;
  totals: Totals;
  trace?: Record<string, unknown>;
  normalized?: Record<string, unknown>;
  components?: Record<string, string>;
}

const cases: HelpCase[] = [
  { id: "H-01", family: "legacy_psp", inputs: { novelty: "0.5", integration: "2", safety: "1.25", reusePercent: "25",
    overheadHours: "0.25", documentationHours: "0.5", officeTestingHours: "0.25", machineTestingHours: "0.5" },
  totals: ["15", "0", "0", "15"], trace: { adjustedBaseBeforeReuse: six("18"), likelyRawHours: six("15") },
  components: { novelty_adjustment: "1.5", integration_adjustment: "4", safety_adjustment: "2.5", reuse_adjustment: "-4.5" } },
  { id: "H-02", family: "legacy_psp", inputs: { novelty: "1", integration: "1", safety: "1" },
    totals: ["17", "0", "0", "17"], components: { novelty_adjustment: "3", integration_adjustment: "2", safety_adjustment: "2", planning_hours: "0" } },
  { id: "H-03", family: "legacy_psp", inputs: { riskLikelihood: "2.5", riskImpact: "7.5", commercialMode: "FIXED", commercialBufferRate: "0.2" },
    totals: ["11", "0", "2.2", "13.2"], trace: { uncertainty: six("0.75"), riskBias: six("1.5"), optimisticHours: six("9"),
      likelyEffortHours: six("10"), pessimisticHours: six("16"), pertExpectedHours: six("11") }, components: { selected_effort_adjustment: "1" } },
  { id: "H-04", family: "legacy_psp", inputs: { riskLikelihood: "", riskImpact: "7.5", commercialMode: "FIXED", commercialBufferRate: "0" },
    totals: ["10", "0", "0", "10"], normalized: { riskLikelihood: null }, trace: { uncertainty: six("0"), riskBias: six("1.5"),
      optimisticHours: six("8"), pessimisticHours: six("12"), pertExpectedHours: six("10") } },
  { id: "H-05", family: "legacy_psp", inputs: { riskLikelihood: "0", riskImpact: "7.5", commercialMode: "FIXED", commercialBufferRate: "0" },
    totals: ["10", "0", "0", "10"], normalized: { riskLikelihood: six("0") }, trace: { uncertainty: six("0"), riskBias: six("1.5"),
      optimisticHours: six("8"), pessimisticHours: six("12"), pertExpectedHours: six("10") } },
  { id: "H-06", family: "legacy_psp", inputs: { riskLikelihood: "2.5", riskImpact: "", commercialMode: "FIXED", commercialBufferRate: "0" },
    totals: ["10", "0", "0", "10"], normalized: { riskImpact: null }, trace: { uncertainty: six("0"), riskBias: six("0"),
      optimisticHours: six("8"), pessimisticHours: six("12"), pertExpectedHours: six("10") } },
  { id: "H-07", family: "legacy_psp", inputs: { sizeOrDirectHours: "", novelty: "", integration: "", safety: "", reusePercent: "",
    overheadHours: "2.25", documentationHours: "0.5", officeTestingHours: "0.25", machineTestingHours: "0.5", riskLikelihood: "", riskImpact: "" },
    totals: ["4", "0", "0", "4"], trace: { baseHours: six("0"), planningHours: six("0"), likelyRawHours: six("3.5") },
    components: { likely_rounding_adjustment: "0.5" } },
  { id: "H-08", family: "legacy_psp", inputs: { sizeOrDirectHours: "", novelty: "", integration: "", safety: "", reusePercent: "",
    overheadHours: "", documentationHours: "", officeTestingHours: "", machineTestingHours: "" }, totals: ["0", "0", "0", "0"],
    normalized: { novelty: six("0"), integration: six("0"), safety: six("0"), reusePercent: six("0"), overheadHours: six("0"),
      documentationHours: six("0"), officeTestingHours: six("0"), machineTestingHours: six("0") },
    trace: { optimisticHours: null, likelyHours: null, pessimisticHours: null, pertExpectedHours: null } },
  { id: "H-09", family: "legacy_psp", inputs: { sizeOrDirectHours: "0", novelty: "0", integration: "0", safety: "0", reusePercent: "0",
    overheadHours: "0", documentationHours: "0", officeTestingHours: "0", machineTestingHours: "0" }, totals: ["0", "0", "0", "0"],
    trace: { baseResolution: "DIRECT_NUMBER", baseHours: six("0"), planningHours: six("0"), optimisticHours: null, pertExpectedHours: null } },
  { id: "H-10", family: "legacy_psp", inputs: { workPackageType: "", sizeOrDirectHours: "S" }, totals: ["2", "0", "0", "2"],
    trace: { baseResolution: "BLANK_TYPE", baseHours: six("0"), planningHours: six("2") } },
  { id: "H-11", family: "legacy_psp", inputs: { sizeOrDirectHours: "", commercialMode: "FIXED", commercialBufferRate: "0" },
    totals: [null, "0", null, null], trace: { pertExpectedHours: null } },
  { id: "H-12", family: "legacy_psp", inputs: { sizeOrDirectHours: "S" }, totals: ["14", "0", "0", "14"],
    trace: { baseHours: six("12"), planningHours: six("2"), likelyEffortHours: six("14"), optimisticHours: six("12"),
      pessimisticHours: six("17"), pertExpectedHours: six("15"), selectedBy: "LIKELY" } },
  { id: "H-13", family: "legacy_psp", inputs: { sizeOrDirectHours: "S", commercialMode: "FIXED", commercialBufferRate: "0" },
    totals: ["15", "0", "0", "15"], trace: { likelyEffortHours: six("14"), optimisticHours: six("12"), pessimisticHours: six("17"),
      pertExpectedHours: six("15"), selectedBy: "PERT" }, components: { selected_effort_adjustment: "1" } },
  { id: "H-14", family: "legacy_psp", inputs: { sizeOrDirectHours: "S", commercialMode: "FIXED", commercialBufferRate: "0.2" },
    totals: ["15", "0", "3", "18"], trace: { pertExpectedHours: six("15"), selectedBy: "PERT" }, components: { selected_effort_adjustment: "1" } },
  { id: "H-15", family: "legacy_psp", inputs: { sizeOrDirectHours: "S", commercialMode: "FIXED", commercialBufferRate: "0.2",
    selectedEffortOverride: { hours: "20", reason: "Approved synthetic example", sourceFormula: null } },
    totals: ["20", "0", "4", "24"], trace: { pertExpectedHours: six("15"), selectedBy: "MANUAL_OVERRIDE" }, components: { selected_effort_adjustment: "6" } },
  { id: "H-16", family: "direct_hours", inputs: { directEffortHours: "12.5", commercialMode: "EFFORT_DRIVEN" }, totals: ["12.5", "0", "0", "12.5"] },
  { id: "H-17", family: "direct_hours", inputs: { directEffortHours: "12.5", commercialMode: "FIXED", commercialBufferRate: "0" }, totals: ["12.5", "0", "0", "12.5"] },
  { id: "H-18", family: "direct_hours", inputs: { directEffortHours: "12.5", commercialMode: "FIXED", commercialBufferRate: "0.2" }, totals: ["12.5", "0", "2.5", "15"] },
  { id: "H-19", family: "direct_hours", inputs: { directEffortHours: "0", commercialMode: "EFFORT_DRIVEN" }, totals: ["0", "0", "0", "0"] },
  { id: "H-29", family: "legacy_psp", inputs: { workPackageType: "", sizeOrDirectHours: "Unknown size" },
    totals: ["0", "0", "0", "0"], trace: { baseResolution: "BLANK_TYPE", baseHours: six("0"), planningHours: six("0") } },
  { id: "H-30", family: "legacy_psp", inputs: { riskLikelihood: "5", riskImpact: "10", commercialMode: "FIXED", commercialBufferRate: "0" },
    totals: ["13", "0", "0", "13"], trace: { uncertainty: six("2"), riskBias: six("2"), optimisticHours: six("12"),
      likelyEffortHours: six("10"), pessimisticHours: six("24"), pertExpectedHours: six("13") } },
  { id: "H-31", family: "legacy_psp", inputs: { riskLikelihood: "200", riskImpact: "1", commercialMode: "FIXED", commercialBufferRate: "0" },
    totals: ["12", "0", "0", "12"], trace: { uncertainty: six("8"), riskBias: six("0.2"), optimisticHours: six("-5"),
      likelyEffortHours: six("10"), pessimisticHours: six("32"), pertExpectedHours: six("12") } },
  { id: "H-32", family: "legacy_psp", inputs: { riskLikelihood: "5", riskImpact: "5", commercialMode: "FIXED", commercialBufferRate: "0" },
    totals: ["11", "0", "0", "11"], trace: { uncertainty: six("1"), riskBias: six("1"), optimisticHours: six("8"),
      likelyEffortHours: six("10"), pessimisticHours: six("16"), pertExpectedHours: six("11") } },
];

function calculateExample(id: string, version: string) {
  const row = cases.find(row => row.id === id)!;
  return calculateVersionedModel(row.family, version, { ...(row.family === "legacy_psp" ? legacyDefaults : directDefaults), ...row.inputs });
}

function numericTotals(result: CalculatorResult): EstimateTotals {
  if (result.expectedEffortHours === null || result.commercialBufferHours === null || result.quotedEffortHours === null) {
    throw new Error("Allocation examples require numeric totals.");
  }
  return { expectedEffortHours: result.expectedEffortHours, contingencyHours: result.contingencyHours,
    commercialBufferHours: result.commercialBufferHours, quotedEffortHours: result.quotedEffortHours };
}

describe.each(versions)("ULL-29 help examples / %s", version => {
  it.each(cases)("$id $family numeric contract", row => {
    const result = calculateExample(row.id, version);
    assertTotals(result, row.totals);
    expect(result.calculatorVersion).toBe(version);
    expect(result.lookupVersions).toEqual(row.family === "legacy_psp" ? ["base-hours/260722-v1", "planning-hours/260722-v1"] : []);
    if (row.trace) expect(result.trace).toMatchObject(row.trace);
    if (row.normalized) expect(result.inputs).toMatchObject(row.normalized);
    for (const [key, hours] of Object.entries(row.components ?? {})) {
      expect(result.components.find(component => component.componentKey === `${row.family}/${key}`))
        .toMatchObject({ hours: six(hours), metricCategory: "EXPECTED" });
    }
    if (row.id === "H-11") expect(result.warnings.map(warning => warning.code)).toEqual(["FIXED_ZERO_LIKELY_RETURNS_BLANK"]);
    if (row.id === "H-15") expect(result.components.find(component => component.componentKey === "legacy_psp/selected_effort_adjustment"))
      .toMatchObject({ sourceKind: "MANUAL_OVERRIDE", isOverridden: true, overrideReason: "Approved synthetic example" });
    if (row.family === "direct_hours") {
      expect(result.trace).not.toHaveProperty("pertExpectedHours");
      expect(result.components.find(component => component.componentKey === "direct_hours/direct_effort")?.hours).toBe(result.expectedEffortHours);
    }
  });
});

describe("ULL-29 phase allocation help examples", () => {
  it.each([
    { id: "H-20", example: "H-14", splits: ["6", "9"], allocated: "15", unallocated: "0", error: null },
    { id: "H-20", example: "H-14", splits: ["6", "8"], allocated: "14", unallocated: "1", error: "REQUIRED_ALLOCATION_INCOMPLETE" },
    { id: "H-20", example: "H-14", splits: ["6", "10"], allocated: "16", unallocated: "-1", error: "OVER_ALLOCATION" },
    { id: "H-21", example: "H-18", splits: ["5", "7.5"], allocated: "12.5", unallocated: "0", error: null },
  ])("$id phase hours $splits", row => {
    const result = calculateExample(row.example, "260722-v2");
    const before = structuredClone(result);
    const totals = numericTotals(result);
    const targets = managedModels[result.calculatorFamily].componentManifestJson.allocationTargets;
    const allocations: PhaseAllocationValue[] = row.splits.map((hours, index) => ({ allocationTargetKey: targets[0].key,
      phaseId: `phase-${index}`, basisType: "HOURS", basisValue: hours, resolvedHours: hours }));
    expect(summarizeAllocations(totals, targets, allocations)).toEqual([{ target: targets[0].key,
      totalHours: totals.expectedEffortHours, allocatedHours: six(row.allocated), unallocatedHours: six(row.unallocated) }]);
    const validate = () => validateEstimateValues({ totals, components: result.components, allocationTargets: targets, allocations });
    if (row.error) expect(validate).toThrowError(expect.objectContaining({ code: row.error }));
    else expect(validate).not.toThrow();
    expect(result).toEqual(before);
    assertTotals(result, cases.find(example => example.id === row.example)!.totals);
  });
});

function demandAssignments(duration: string | null): FteAssignmentValue[] {
  return [
    // Canonical FTE fixtures; UI percentage conversion is cited in the help doc, not tested here.
    ...[["plc", "0.2"], ["admin", "0.1"], ["service", "2"]].map(([resourceTypeId, assignmentUnits]) => ({
      resourceTypeId: resourceTypeId!, phaseId: "phase-a", phaseRevisionId: "phase-a-r1", assignmentUnits: assignmentUnits!, workingDurationMinutes: duration,
    })),
    { resourceTypeId: "sw", phaseId: null, phaseRevisionId: null, assignmentUnits: null, workingDurationMinutes: null },
  ];
}

describe("ULL-29 FTE help examples", () => {
  it.each([
    { id: "H-22", duration: "4800", hours: ["8", "16", "160"] },
    { id: "H-23", duration: null, hours: [null, null, null] },
    { id: "H-23", duration: "0", hours: ["0", "0", "0"] },
  ])("$id phase duration $duration", row => {
    const effort = calculateExample("H-18", "260722-v2");
    const before = structuredClone(effort);
    const buckets = aggregateFteDemand(demandAssignments(row.duration));
    expect(buckets).toEqual(["admin", "plc", "service"].map((resourceTypeId, index) => ({ resourceTypeId,
      phaseId: "phase-a", phaseRevisionId: "phase-a-r1", assignmentUnits: ["0.1000", "0.2000", "2.0000"][index],
      resourceDemandHours: row.hours[index] === null ? null : six(row.hours[index]!) })));
    // Test-side sum of returned buckets; the aggregator exposes no overall total.
    expect(fixedDecimal(buckets.reduce((sum, bucket) => sum.add(bucket.assignmentUnits), decimal("0")), 4)).toBe("2.3000");
    if (row.id === "H-22") {
      expect(six(buckets.reduce((sum, bucket) => sum.add(bucket.resourceDemandHours!), decimal("0")).toFixed())).toBe("184.000000");
    }
    expect(effort).toEqual(before);
    assertTotals(effort, ["12.5", "0", "2.5", "15"]);
  });

  it("H-24 sums assignments only within the same resource and pinned phase revision", () => {
    const effort = calculateExample("H-18", "260722-v2");
    const assignment = demandAssignments("4800").find(row => row.resourceTypeId === "plc")!;
    expect(aggregateFteDemand([assignment, { ...assignment, assignmentUnits: "0.3" }]))
      .toEqual([{ resourceTypeId: "plc", phaseId: "phase-a", phaseRevisionId: "phase-a-r1", assignmentUnits: "0.5000", resourceDemandHours: "40.000000" }]);
    assertTotals(effort, ["12.5", "0", "2.5", "15"]);
  });
});

describe("ULL-29 v2 rejection and historical differences", () => {
  it.each([
    { family: "direct_hours", inputs: { directEffortHours: "", commercialMode: "EFFORT_DRIVEN" }, code: "INVALID_INPUT" },
    { family: "legacy_psp", inputs: { novelty: "-1" }, code: "INVALID_INPUT" },
    { family: "legacy_psp", inputs: { riskLikelihood: "1,5" }, code: "INVALID_INPUT" },
    { family: "legacy_psp", inputs: { workPackageType: "Unknown type", sizeOrDirectHours: "M" }, code: "UNKNOWN_WORK_PACKAGE_TYPE", message: "Unknown legacy work-package type." },
    { family: "legacy_psp", inputs: { selectedEffortOverride: { hours: "1", reason: " ", sourceFormula: null } }, code: "INVALID_INPUT" },
  ])("H-25 rejects $family $inputs", row => {
    expect(() => calculateVersionedModel(row.family, "260722-v2", { ...(row.family === "legacy_psp" ? legacyDefaults : directDefaults), ...row.inputs }))
      .toThrowError(expect.objectContaining({ code: row.code, ...("message" in row ? { message: row.message } : {}) }));
  });

  it("H-26 v1 input rounding can prevent replay; v2 rejects excess precision", () => {
    const inputs = { ...directDefaults, directEffortHours: "1.0000004", commercialMode: "FIXED", commercialBufferRate: "1" };
    const historical = calculateVersionedModel("direct_hours", "260722-v1", inputs);
    assertTotals(historical, ["1", "0", "1", "2.000001"]);
    expect(historical.inputs.directEffortHours).toBe("1.000000");
    expect(historical.trace.rounding).toBe("NONE");
    assertTotals(calculateVersionedModel("direct_hours", "260722-v1", historical.inputs), ["1", "0", "1", "2"]);
    expect(() => calculateVersionedModel("direct_hours", "260722-v2", inputs)).toThrowError(expect.objectContaining({ code: "INVALID_INPUT" }));
    expect(calculateExample("H-18", "260722-v2").trace).toMatchObject({ rounding: "STORAGE_HALF_UP_6", storageRounding: { scale: 6, mode: "HALF_UP" } });
  });

  it("H-27 v2 reconciles stored fractional components without changing business ROUNDUP", () => {
    const inputs = { ...legacyDefaults, sizeOrDirectHours: "1", novelty: "0.000001", integration: "0.000001", safety: "0.000001" };
    const expectedRounding = expect.objectContaining({
      rawBusinessAdjustmentHours: "0.9999993", serializationResidualHours: "0.000001", classification: "ROUNDING_ADJUSTMENT",
    });
    for (const version of versions) {
      const result = calculateVersionedModel("legacy_psp", version, inputs);
      assertTotals(result, ["2", "0", "0", "2"]);
      expect(fixedDecimal(result.components.filter(row => row.metricCategory === "EXPECTED")
        .reduce((sum, row) => sum.add(row.hours), decimal("0")), 6)).toBe(version === "260722-v1" ? "1.999999" : "2.000000");
      if (version === "260722-v2") {
        const rounding = result.components.find(row => row.componentKey === "legacy_psp/likely_rounding_adjustment")?.traceJson;
        const replayed = calculateVersionedModel(result.calculatorFamily, result.calculatorVersion, result.inputs);
        expect({ rounding, replayed }).toEqual({ rounding: expectedRounding, replayed: result });
      }
    }
  });

  it("H-28 v1 blank override hours become zero; v2 requires explicit hours", () => {
    const inputs = { ...legacyDefaults, selectedEffortOverride: { hours: "", reason: "Approved synthetic example", sourceFormula: null } };
    const historical = calculateVersionedModel("legacy_psp", "260722-v1", inputs);
    assertTotals(historical, ["0", "0", "0", "0"]);
    expect(historical.components.find(row => row.componentKey === "legacy_psp/selected_effort_adjustment"))
      .toMatchObject({ hours: "-10.000000", metricCategory: "EXPECTED", sourceKind: "MANUAL_OVERRIDE" });
    expect(() => calculateVersionedModel("legacy_psp", "260722-v2", inputs)).toThrowError(expect.objectContaining({ code: "INVALID_INPUT" }));
  });
});
