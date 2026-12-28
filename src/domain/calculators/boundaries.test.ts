import { describe, expect, it } from "vitest";
import { decimal } from "@/domain/decimal";
import { calculateVersionedModel } from "./registry";

const direct = { directEffortHours: "0.000001", commercialMode: "FIXED", commercialBufferRate: "0.5", sourceFormula: null, sourceKind: "DIRECT" };
const legacy = { workPackageType: "Robot task", sizeOrDirectHours: "2.5", commercialMode: "EFFORT_DRIVEN" };

describe.each(["260722-v1", "260722-v2"])("published calculator boundaries %s", version => {
  it.each([
    ["0.499999", "0.000000", "0.000001"],
    ["0.5", "0.000001", "0.000002"],
    ["0.500001", "0.000001", "0.000002"],
  ])("rounds a microhour buffer at rate %s and reconciles quoted effort", (rate, buffer, quoted) => {
    const r = calculateVersionedModel("direct_hours", version, { ...direct, commercialBufferRate: rate });
    expect([r.expectedEffortHours, r.contingencyHours, r.commercialBufferHours, r.quotedEffortHours]).toEqual(["0.000001", "0.000000", buffer, quoted]);
    expect(decimal(r.expectedEffortHours!).plus(r.contingencyHours).plus(r.commercialBufferHours!).toFixed(6)).toBe(quoted);
    if (version === "260722-v2") expect(r.trace).toMatchObject({ rounding: "STORAGE_HALF_UP_6", storageRounding: { scale: 6, mode: "HALF_UP" } });
    expect(r.components.map(c => c.hours)).toEqual(["0.000001", buffer]);
  });

  it.each([
    ["2.499999", "3.000000", "0.500001"],
    ["2.999999", "3.000000", "0.000001"],
    ["3.000000", "3.000000", "0.000000"],
    ["3.000001", "4.000000", "0.999999"],
  ])("records ROUNDUP and its named adjustment: %s -> %s", (hours, likely, adjustmentHours) => {
    const r = calculateVersionedModel("legacy_psp", version, { ...legacy, sizeOrDirectHours: hours });
    expect(r.expectedEffortHours).toBe(likely);
    expect(r.trace).toMatchObject({ likelyRawHours: hours, likelyEffortHours: likely, rounding: "EXCEL_ROUNDUP_0" });
    const adjustment = r.components.find(c => c.componentKey === "legacy_psp/likely_rounding_adjustment");
    expect(adjustment?.hours ?? "0.000000").toBe(adjustmentHours);
    if (version === "260722-v2" && adjustmentHours !== "0.000000") {
      expect(adjustment?.traceJson).toMatchObject({ businessRule: "EXCEL_ROUNDUP_0", serializationResidualHours: "0.000000", classification: "ROUNDING_ADJUSTMENT" });
    }
  });

  // Characterisation goldens recorded from e4aa90e's current output, not new
  // independent workbook evidence. The synthetic regression matrix pins both published versions.
  it("preserves signed scenario rounding under large accepted risk inputs", () => {
    const r = calculateVersionedModel("legacy_psp", version, { ...legacy, riskLikelihood: "1000", riskImpact: "1" });
    expect(r.trace).toMatchObject({ likelyRawHours: "2.500000", likelyEffortHours: "3.000000", optimisticHours: "-17.000000", pessimisticHours: "33.000000", pertExpectedHours: "5.000000", rounding: "EXCEL_ROUNDUP_0" });
    expect(r.expectedEffortHours).toBe("3.000000");
    expect(r.quotedEffortHours).toBe("3.000000");
  });

  it("rejects a whitespace-only fixed buffer for both calculator families", () => {
    for (const [family, input] of [["direct_hours", direct], ["legacy_psp", legacy]] as const) {
      expect(() => calculateVersionedModel(family, version, { ...input, commercialMode: "FIXED", commercialBufferRate: "   " })).toThrow(expect.objectContaining({ code: "MISSING_COMMERCIAL_BUFFER" }));
    }
  });

  it("rejects negative direct effort, localized sizes and reuse just above 100%", () => {
    expect(() => calculateVersionedModel("direct_hours", version, { ...direct, directEffortHours: "-0.1" })).toThrow(expect.objectContaining({ code: version === "260722-v1" ? "INVALID_DECIMAL" : "INVALID_INPUT" }));
    expect(() => calculateVersionedModel("legacy_psp", version, { ...legacy, sizeOrDirectHours: "1,5" })).toThrow(expect.objectContaining({ code: "UNKNOWN_SIZE" }));
    expect(() => calculateVersionedModel("legacy_psp", version, { ...legacy, reusePercent: "100.000001" })).toThrow(expect.objectContaining({ code: "DECIMAL_OUT_OF_RANGE" }));
  });
});

describe("historical validation versus maintained schema", () => {
  it.each(["-1", "1e3", "1,5", ".5"])("v1 rejects malformed decimal %s with field evidence", value => {
    expect(() => calculateVersionedModel("direct_hours", "260722-v1", { ...direct, commercialBufferRate: value })).toThrow(expect.objectContaining({ code: "INVALID_DECIMAL", details: { field: "commercialBufferRate", value } }));
    expect(() => calculateVersionedModel("legacy_psp", "260722-v1", { ...legacy, overheadHours: value })).toThrow(expect.objectContaining({ code: "INVALID_DECIMAL", details: { field: "overheadHours", value } }));
  });
  it.each(["direct_hours", "legacy_psp"])("v2 rejects undeclared inputs for %s", family => {
    expect(() => calculateVersionedModel(family, "260722-v2", { ...(family === "direct_hours" ? direct : legacy), surprise: "1" })).toThrow(expect.objectContaining({ code: "INVALID_INPUT" }));
  });
  it("accepts the largest stored direct effort and refuses overflow after commercial arithmetic", () => {
    const r = calculateVersionedModel("direct_hours", "260722-v2", { ...direct, directEffortHours: "999999999999.999999", commercialBufferRate: "0" });
    expect(r.quotedEffortHours).toBe("999999999999.999999");
    expect(() => calculateVersionedModel("direct_hours", "260722-v2", { ...direct, directEffortHours: "999999999999.999999", commercialBufferRate: "0.000001" })).toThrow(expect.objectContaining({ code: "STORAGE_RANGE_EXCEEDED" }));
  });
  it.each([["unknown", "260722-v2"], ["direct_hours", "260722-v3"], ["legacy_psp", "260722-v3"]])("refuses unsupported registry dispatch %s/%s", (family, version) => {
    expect(() => calculateVersionedModel(family, version, {})).toThrow(expect.objectContaining({ code: "UNSUPPORTED_MODEL", details: { family, version } }));
  });
});
