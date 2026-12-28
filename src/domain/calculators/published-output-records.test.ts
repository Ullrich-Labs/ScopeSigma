import { describe, expect, it } from "vitest";

import type { CalculatorResult } from "./types";
import { calculateVersionedModel, managedLookups, managedModels } from "./registry";

// Invariant 15/16: a published calculator version stores its complete record (inputs, components with
// labels, source kinds and traces, totals, warnings and trace) and must replay it exactly. Hours below
// were checked by hand against the legacy formula; the records pin the stored shape of both versions.
const versions = ["260722-v1", "260722-v2"] as const;
type Version = (typeof versions)[number];

const parameters = { noveltyMultiplier: "0.3", integrationMultiplier: "0.2", safetyMultiplier: "0.2", optimisticBase: "0.8", pessimisticBase: "1.2", uncertaintyGain: "1", riskBiasGain: "1" };
const lookupVersions = ["base-hours/260722-v1", "planning-hours/260722-v1"];

/** [key, label, category, hours, sourceKind, isOverridden, overrideReason, traceJson, sortOrder] */
const rows = (result: CalculatorResult) => result.components.map(c => [c.componentKey, c.label, c.metricCategory, c.hours, c.sourceKind, c.isOverridden, c.overrideReason, c.traceJson, c.sortOrder]);
const legacyRows = (hours: string[], rounding: Record<string, unknown> | null, resolution = "LOOKUP") => [
  ["legacy_psp/base_hours", "Base hours", "EXPECTED", hours[0], "CALCULATED", false, null, { resolution }, 0],
  ["legacy_psp/novelty_adjustment", "Novelty adjustment", "EXPECTED", hours[1], "CALCULATED", false, null, null, 1],
  ["legacy_psp/integration_adjustment", "Integration adjustment", "EXPECTED", hours[2], "CALCULATED", false, null, null, 2],
  ["legacy_psp/safety_adjustment", "Safety adjustment", "EXPECTED", hours[3], "CALCULATED", false, null, null, 3],
  ["legacy_psp/reuse_adjustment", "Reuse adjustment", "EXPECTED", hours[4], "CALCULATED", false, null, null, 4],
  ["legacy_psp/planning_hours", "Planning hours", "EXPECTED", hours[5], "CALCULATED", false, null, null, 5],
  ["legacy_psp/overhead_hours", "Overhead hours", "EXPECTED", hours[6], "CALCULATED", false, null, null, 6],
  ["legacy_psp/documentation_hours", "Documentation hours", "EXPECTED", hours[7], "CALCULATED", false, null, null, 7],
  ["legacy_psp/office_testing_hours", "Office testing hours", "EXPECTED", hours[8], "CALCULATED", false, null, null, 8],
  ["legacy_psp/machine_testing_hours", "Machine testing hours", "EXPECTED", hours[9], "CALCULATED", false, null, null, 9],
  ["legacy_psp/likely_rounding_adjustment", "Likely rounding adjustment", "EXPECTED", hours[10], "CALCULATED", false, null, rounding, 10],
];
const residual = (raw: string, stored: string) => ({ businessRule: "EXCEL_ROUNDUP_0", rawBusinessAdjustmentHours: raw, storedBusinessAdjustmentHours: stored, serializationResidualHours: "0.000000", classification: "ROUNDING_ADJUSTMENT" });
const legacyTrace = (version: Version, values: Record<string, unknown>, rounding: Record<string, unknown>) => ({
  modelVersion: `legacy_psp/${version}`, lookupVersions, parameters, ...values, arithmetic: "DECIMAL_EXACT", rounding: "EXCEL_ROUNDUP_0",
  ...(version === "260722-v2" ? { storageRounding: { scale: 6, mode: "HALF_UP", componentResidual: rounding } } : {}),
});
const zeros = ["novelty", "integration", "safety", "reusePercent", "overheadHours", "documentationHours", "officeTestingHours", "machineTestingHours"];

describe.each(versions)("published legacy_psp/%s stored record", version => {
  const v2 = version === "260722-v2";

  it("stores the fixed golden row with whitespace-tolerant inputs", () => {
    const input = { workPackageType: " Programming logic (per module/sequence) ", sizeOrDirectHours: " s ", novelty: "0", integration: "0", safety: "0", reusePercent: "40",
      overheadHours: "0", documentationHours: " 1 ", officeTestingHours: "2", machineTestingHours: "1", riskLikelihood: " 1 ", riskImpact: "2", commercialMode: "FIXED", commercialBufferRate: "0.2" };
    const r = calculateVersionedModel("legacy_psp", version, input);
    const rounding = residual("0.8", "0.800000");
    expect(r).toEqual({
      calculatorFamily: "legacy_psp", calculatorVersion: version, lookupVersions,
      inputs: { workPackageType: v2 ? "Programming logic (per module/sequence)" : input.workPackageType, sizeOrDirectHours: v2 ? "s" : " s ",
        novelty: "0.000000", integration: "0.000000", safety: "0.000000", reusePercent: "40.000000", overheadHours: "0.000000", documentationHours: "1.000000",
        officeTestingHours: "2.000000", machineTestingHours: "1.000000", riskLikelihood: "1.000000", riskImpact: "2.000000", commercialMode: "FIXED", commercialBufferRate: "0.200000",
        ...(v2 ? { selectedEffortOverride: null } : {}) },
      expectedEffortHours: "15.000000", contingencyHours: "0.000000", commercialBufferHours: "3.000000", quotedEffortHours: "18.000000",
      components: expect.any(Array),
      trace: legacyTrace(version, { baseResolution: "LOOKUP", baseHours: "12.000000", planningHours: "2.000000", adjustedBaseBeforeReuse: "12.000000",
        likelyRawHours: "13.200000", likelyEffortHours: "14.000000", uncertainty: "0.080000", riskBias: "0.400000", optimisticHours: "12.000000",
        likelyHours: "14.000000", pessimisticHours: "18.000000", pertExpectedHours: "15.000000", relativeRisk: "0.285714", selectedBy: "PERT" }, rounding),
      warnings: [], overrideSummary: null,
    });
    expect(rows(r)).toEqual([
      ...legacyRows(["12.000000", "0.000000", "0.000000", "0.000000", "-4.800000", "2.000000", "0.000000", "1.000000", "2.000000", "1.000000", "0.800000"], v2 ? rounding : null),
      ["legacy_psp/selected_effort_adjustment", "Selected effort adjustment", "EXPECTED", "1.000000", "CALCULATED", false, null, null, 11],
      ["legacy_psp/commercial_buffer", "Commercial buffer", "COMMERCIAL_BUFFER", "3.000000", "CALCULATED", false, null, null, 12],
    ]);
  });

  it("stores an approved effort override with impact-only risk", () => {
    const r = calculateVersionedModel("legacy_psp", version, { workPackageType: "Robot task", sizeOrDirectHours: "M", novelty: "1", integration: "0.5", safety: "1",
      overheadHours: "0.5", riskLikelihood: null, riskImpact: "5", commercialMode: "EFFORT_DRIVEN", commercialBufferRate: "0.5",
      selectedEffortOverride: { hours: "30", reason: "Reviewed", sourceFormula: "=B2" } });
    const rounding = residual("0.9", "0.900000");
    expect(r).toMatchObject({ expectedEffortHours: "30.000000", commercialBufferHours: "0.000000", quotedEffortHours: "30.000000", warnings: [], overrideSummary: "Reviewed",
      inputs: { commercialBufferRate: null, riskLikelihood: null, riskImpact: "5.000000", selectedEffortOverride: { hours: v2 ? "30.000000" : "30", reason: "Reviewed", sourceFormula: "=B2" } } });
    expect(r.trace).toEqual(legacyTrace(version, { baseResolution: "LOOKUP", baseHours: "16.000000", planningHours: "4.000000", adjustedBaseBeforeReuse: "25.600000",
      likelyRawHours: "30.100000", likelyEffortHours: "31.000000", uncertainty: "0.000000", riskBias: "1.000000", optimisticHours: "25.000000", likelyHours: "31.000000",
      pessimisticHours: "38.000000", pertExpectedHours: "32.000000", relativeRisk: "0.225806", selectedBy: "MANUAL_OVERRIDE" }, rounding));
    expect(rows(r)).toEqual([
      ...legacyRows(["16.000000", "4.800000", "1.600000", "3.200000", "0.000000", "4.000000", "0.500000", "0.000000", "0.000000", "0.000000", "0.900000"], v2 ? rounding : null),
      ["legacy_psp/selected_effort_adjustment", "Selected effort adjustment", "EXPECTED", "-1.000000", "MANUAL_OVERRIDE", true, "Reviewed", { sourceFormula: "=B2" }, 11],
      ["legacy_psp/commercial_buffer", "Commercial buffer", "COMMERCIAL_BUFFER", "0.000000", "CALCULATED", false, null, null, 12],
    ]);
  });

  it("returns blank selected effort with a warning for a fixed zero-effort row", () => {
    const r = calculateVersionedModel("legacy_psp", version, { workPackageType: "Structure", sizeOrDirectHours: "", riskLikelihood: "  ", commercialMode: "FIXED", commercialBufferRate: "0.1" });
    expect(r).toMatchObject({ expectedEffortHours: null, commercialBufferHours: null, quotedEffortHours: null, overrideSummary: null,
      inputs: { riskLikelihood: null, commercialBufferRate: "0.100000", ...Object.fromEntries(zeros.map(name => [name, "0.000000"])) },
      warnings: [{ code: "FIXED_ZERO_LIKELY_RETURNS_BLANK", message: "Excel returns blank PERT and selected effort for a fixed zero-effort row." }] });
    expect(r.trace).toMatchObject({ baseResolution: "LOOKUP", likelyEffortHours: "0.000000", optimisticHours: null, likelyHours: null, pessimisticHours: null,
      pertExpectedHours: null, relativeRisk: "0.000000", selectedBy: "PERT" });
    expect(r.components.map(c => c.componentKey)).not.toContain("legacy_psp/selected_effort_adjustment");
    expect(r.components.map(c => c.componentKey)).not.toContain("legacy_psp/commercial_buffer");
  });

  it("records a numeric size as a direct base and still requires a known type", () => {
    const r = calculateVersionedModel("legacy_psp", version, { workPackageType: "Robot task", sizeOrDirectHours: " 16.5 ", commercialMode: "EFFORT_DRIVEN" });
    expect(r.trace).toMatchObject({ baseResolution: "DIRECT_NUMBER", baseHours: "16.500000", planningHours: "0.000000", selectedBy: "LIKELY" });
    expect(r.components[0]!.traceJson).toEqual({ resolution: "DIRECT_NUMBER" });
    expect(r.inputs.sizeOrDirectHours).toBe(v2 ? "16.500000" : " 16.5 ");
    expect(() => calculateVersionedModel("legacy_psp", version, { workPackageType: "Unknown type", sizeOrDirectHours: "3", commercialMode: "EFFORT_DRIVEN" }))
      .toThrow(expect.objectContaining({ code: "UNKNOWN_WORK_PACKAGE_TYPE", details: { workPackageType: "Unknown type" } }));
  });

  it("records a blank type and a blank size of a known type distinctly", () => {
    expect(calculateVersionedModel("legacy_psp", version, { workPackageType: "", sizeOrDirectHours: "M", commercialMode: "EFFORT_DRIVEN" }).trace)
      .toMatchObject({ baseResolution: "BLANK_TYPE", baseHours: "0.000000", planningHours: "4.000000" });
    expect(calculateVersionedModel("legacy_psp", version, { workPackageType: "Robot task", sizeOrDirectHours: "", commercialMode: "EFFORT_DRIVEN" }).trace)
      .toMatchObject({ baseResolution: "LOOKUP", baseHours: "0.000000", planningHours: "0.000000" });
    expect(() => calculateVersionedModel("legacy_psp", version, { workPackageType: "Robot task", sizeOrDirectHours: "Q", commercialMode: "EFFORT_DRIVEN" }))
      .toThrow(expect.objectContaining({ code: "UNKNOWN_SIZE", message: "Unknown legacy work-package size.", details: { sizeOrDirectHours: "Q" } }));
  });

  it("reports the maximum with an out-of-range reuse percentage", () => {
    expect(() => calculateVersionedModel("legacy_psp", version, { workPackageType: "Robot task", sizeOrDirectHours: "M", reusePercent: "101", commercialMode: "EFFORT_DRIVEN" }))
      .toThrow(expect.objectContaining({ code: "DECIMAL_OUT_OF_RANGE", message: "reusePercent exceeds its maximum.", details: { field: "reusePercent", value: "101", maximum: "100" } }));
  });

  it("requires a buffer rate in fixed mode with a stable message", () => {
    expect(() => calculateVersionedModel("legacy_psp", version, { workPackageType: "Robot task", sizeOrDirectHours: "M", commercialMode: "FIXED" }))
      .toThrow(expect.objectContaining({ code: "MISSING_COMMERCIAL_BUFFER", message: "Fixed commercial mode requires a buffer rate." }));
  });
});

describe("published legacy_psp/260722-v1 field validation evidence", () => {
  const base = { workPackageType: "Robot task", sizeOrDirectHours: "M", commercialMode: "FIXED", commercialBufferRate: "0.1" };
  it("treats a whitespace-only optional input as zero", () => {
    expect(calculateVersionedModel("legacy_psp", "260722-v1", { ...base, novelty: "   " }).inputs.novelty).toBe("0.000000");
  });
  it.each(["novelty", "integration", "safety", "reusePercent", "overheadHours", "documentationHours", "officeTestingHours", "machineTestingHours", "riskLikelihood", "riskImpact", "commercialBufferRate"])(
    "names %s in its invalid-decimal error", field => {
      expect(() => calculateVersionedModel("legacy_psp", "260722-v1", { ...base, [field]: "x" }))
        .toThrow(expect.objectContaining({ code: "INVALID_DECIMAL", message: `${field} must be a non-negative decimal.`, details: { field, value: "x" } }));
    });
  it("names the override hours and requires an override reason", () => {
    expect(() => calculateVersionedModel("legacy_psp", "260722-v1", { ...base, selectedEffortOverride: { hours: "x", reason: "R", sourceFormula: null } }))
      .toThrow(expect.objectContaining({ code: "INVALID_DECIMAL", details: { field: "selectedEffortOverride.hours", value: "x" } }));
    expect(() => calculateVersionedModel("legacy_psp", "260722-v1", { ...base, selectedEffortOverride: { hours: "1", reason: " ", sourceFormula: null } }))
      .toThrow(expect.objectContaining({ code: "MISSING_OVERRIDE_REASON", message: "An effort override requires a reason." }));
  });
});

describe.each(versions)("published direct_hours/%s stored record", version => {
  const v2 = version === "260722-v2";
  it("stores a fixed direct-formula estimate", () => {
    expect(calculateVersionedModel("direct_hours", version, { directEffortHours: v2 ? " 2.5 " : " 2.5", commercialMode: "FIXED", commercialBufferRate: "0.1", sourceFormula: "=1+1.5", sourceKind: "DIRECT_FORMULA" })).toEqual({
      calculatorFamily: "direct_hours", calculatorVersion: version, lookupVersions: [],
      inputs: { directEffortHours: "2.500000", commercialMode: "FIXED", commercialBufferRate: "0.100000", sourceFormula: "=1+1.5", sourceKind: "DIRECT_FORMULA" },
      expectedEffortHours: "2.500000", contingencyHours: "0.000000", commercialBufferHours: "0.250000", quotedEffortHours: "2.750000",
      components: [
        { componentKey: "direct_hours/direct_effort", label: "Direct effort", metricCategory: "EXPECTED", hours: "2.500000", sourceKind: "DIRECT_INPUT", isOverridden: false, overrideReason: null, traceJson: { sourceFormula: "=1+1.5", sourceKind: "DIRECT_FORMULA" }, sortOrder: 0 },
        { componentKey: "direct_hours/commercial_buffer", label: "Commercial buffer", metricCategory: "COMMERCIAL_BUFFER", hours: "0.250000", sourceKind: "CALCULATED", isOverridden: false, overrideReason: null, traceJson: null, sortOrder: 1 },
      ],
      trace: { modelVersion: `direct_hours/${version}`, sourceFormula: "=1+1.5", sourceKind: "DIRECT_FORMULA", arithmetic: "DECIMAL_EXACT",
        ...(v2 ? { rounding: "STORAGE_HALF_UP_6", storageRounding: { scale: 6, mode: "HALF_UP" } } : { rounding: "NONE" }) },
      warnings: [], overrideSummary: null,
    });
  });
  it("ignores a buffer rate outside fixed mode", () => {
    const r = calculateVersionedModel("direct_hours", version, { directEffortHours: "2", commercialMode: "EFFORT_DRIVEN", commercialBufferRate: "0.5", sourceFormula: null, sourceKind: "DIRECT" });
    expect(r).toMatchObject({ commercialBufferHours: "0.000000", quotedEffortHours: "2.000000", inputs: { commercialBufferRate: null } });
  });
  it("names the field and message of missing and invalid inputs", () => {
    expect(() => calculateVersionedModel("direct_hours", version, { directEffortHours: "1", commercialMode: "FIXED", commercialBufferRate: null, sourceFormula: null, sourceKind: "DIRECT" }))
      .toThrow(expect.objectContaining({ code: "MISSING_COMMERCIAL_BUFFER", message: "Fixed commercial mode requires a buffer rate." }));
    if (!v2) {
      expect(() => calculateVersionedModel("direct_hours", version, { directEffortHours: "x", commercialMode: "EFFORT_DRIVEN", sourceFormula: null, sourceKind: "DIRECT" }))
        .toThrow(expect.objectContaining({ code: "INVALID_DECIMAL", message: "directEffortHours must be a non-negative decimal.", details: { field: "directEffortHours", value: "x" } }));
    }
  });
});

describe("v2 input schema and storage bounds", () => {
  it("checks the size length after trimming", () => {
    expect(() => calculateVersionedModel("legacy_psp", "260722-v2", { workPackageType: "Robot task", sizeOrDirectHours: ` ${"Q".repeat(100)} `, commercialMode: "EFFORT_DRIVEN" }))
      .toThrow(expect.objectContaining({ code: "UNKNOWN_SIZE" }));
  });
  const message = "Use a non-negative decimal with at most 12 integer digits and 6 decimal places.";
  const legacy = { workPackageType: "Robot task", sizeOrDirectHours: "M", commercialMode: "FIXED", commercialBufferRate: "0.1" };
  it("joins every schema issue message and keeps the issues as evidence", () => {
    let error: unknown;
    try { calculateVersionedModel("legacy_psp", "260722-v2", { ...legacy, novelty: "x", riskImpact: "y" }); } catch (caught) { error = caught; }
    expect(error).toMatchObject({ code: "INVALID_INPUT", message: `${message}; ${message}`, details: { issues: [expect.objectContaining({ path: ["novelty"] }), expect.objectContaining({ path: ["riskImpact"] })] } });
    expect(() => calculateVersionedModel("direct_hours", "260722-v2", { directEffortHours: "1.0000001", commercialMode: "EFFORT_DRIVEN", sourceFormula: null, sourceKind: "DIRECT" }))
      .toThrow(expect.objectContaining({ code: "INVALID_INPUT", message }));
  });
  it.each([
    ["expectedEffortHours", "legacy_psp", { workPackageType: "Robot task", sizeOrDirectHours: "999999999999", overheadHours: "999999999999", commercialMode: "EFFORT_DRIVEN" }, "1999999999998.000000"],
    ["commercialBufferHours", "direct_hours", { directEffortHours: "999999999999", commercialMode: "FIXED", commercialBufferRate: "2", sourceFormula: null, sourceKind: "DIRECT" }, "1999999999998.000000"],
    ["quotedEffortHours", "direct_hours", { directEffortHours: "999999999999", commercialMode: "FIXED", commercialBufferRate: "0.5", sourceFormula: null, sourceKind: "DIRECT" }, "1499999999998.500000"],
  ] as const)("names %s when a stored value exceeds NUMERIC(18,6)", (field, family, input, value) => {
    expect(() => calculateVersionedModel(family, "260722-v2", input)).toThrow(expect.objectContaining({ code: "STORAGE_RANGE_EXCEEDED",
      message: "Calculation exceeds the approved NUMERIC(18,6) storage range.", details: { field, value } }));
  });
});

describe("published registry metadata", () => {
  it("publishes exact rounding manifests and implementation references", () => {
    const storage = { scale: 6, mode: "HALF_UP", inputPrecision: "12 integer digits, 6 decimal places" };
    expect(managedModels.legacy_psp).toMatchObject({ name: "Legacy PSP", version: "260722-v2", implementationReference: "src/domain/calculators/versions/260722-v2/legacy-psp.ts",
      roundingManifestJson: { arithmetic: "DECIMAL_EXACT", rounding: "EXCEL_ROUNDUP_0", parameters,
        storage: { ...storage, reconciliation: "Named likely_rounding_adjustment with explicit serialization residual" } } });
    expect(managedModels.direct_hours).toMatchObject({ name: "Direct Hours", version: "260722-v2", implementationReference: "src/domain/calculators/versions/260722-v2/direct-hours.ts",
      roundingManifestJson: { arithmetic: "DECIMAL_EXACT", rounding: "STORAGE_HALF_UP_6", storage } });
  });
  it("publishes every lookup entry with a stable key and order", () => {
    const base = managedLookups["base-hours"];
    expect([base.name, base.version, base.entries.length]).toEqual(["Legacy base hours", "260722-v1", 50]);
    expect(base.entries[0]).toEqual({ key: "1:XS", inputJson: { workPackageType: "Programming logic (per module/sequence)", size: "XS" }, outputJson: { hours: "6" }, sortOrder: 0 });
    expect(base.entries[7]).toEqual({ key: "2:M", inputJson: { workPackageType: "Robot task", size: "M" }, outputJson: { hours: "16" }, sortOrder: 7 });
    expect(base.entries.map(entry => entry.sortOrder)).toEqual(Array.from({ length: 50 }, (_, index) => index));
    const planning = managedLookups["planning-hours"];
    expect([planning.name, planning.version]).toEqual(["Legacy planning hours", "260722-v1"]);
    expect(planning.entries).toEqual(["XS", "S", "M", "L", "XL"].map((size, index) => ({ key: size, inputJson: { size }, outputJson: { hours: ["1", "2", "4", "8", "12"][index] }, sortOrder: index })));
  });
  it("names unsupported model versions with a stable message", () => {
    expect(() => calculateVersionedModel("direct_hours", "0", {})).toThrow("No maintained calculator exists for this model version.");
  });
});
