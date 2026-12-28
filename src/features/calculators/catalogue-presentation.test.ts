import pertSchema from "@/domain/calculators/versions/261124-v1/published-input-schemas.json" with { type: "json" };
import { describe, expect, it } from "vitest";
import { componentManifestRows, decimalPatternText, inputLabel, plainValue, roundingRows, schemaInputRows, storedDefinitionHint } from "./catalogue-presentation";
import schemas from "@/domain/calculators/versions/260722-v2/published-input-schemas.json";

describe("stored calculator input presentation", () => {
  it("maps primitive types, required flags and bounds without changing stored values", () => {
    const rows = schemaInputRows({ type: "object", required: ["title", "count"], properties: {
      title: { type: "string", minLength: 1, maxLength: 30 }, count: { type: "integer", minimum: 0, maximum: 100 },
      rate: { type: "number", minimum: 0 }, approved: { type: "boolean" }, upper: { type: "number", maximum: 10 },
      exclusive: { type: "number", exclusiveMinimum: 0, exclusiveMaximum: 1 },
    } });
    expect(rows.map(row => row.type)).toEqual(["Text", "Whole number", "Number", "Yes/no", "Number", "Number"]);
    expect(rows.map(row => row.required)).toEqual([true, true, false, false, false, false]);
    expect(rows.map(row => row.allowed)).toEqual(["Minimum length: 1 · Maximum length: 30", "0 to 100", "≥ 0", "—", "≤ 10", "> 0 · < 1"]);
  });
  it("uses plain labels and choice values for the exact built-in publication schemas", () => {
    const rows = schemaInputRows(schemas.legacy_psp, "legacy_psp");
    expect(rows.find(row => row.key === "reusePercent")?.label).toBe("Reuse · %");
    expect(rows.find(row => row.key === "commercialMode")).toMatchObject({ type: "Choice", required: true, allowed: "Likely effort · no buffer, PERT effort + buffer" });
    expect(rows.find(row => row.key === "riskImpact")).toMatchObject({ type: "Decimal number", required: false });
    expect(rows.find(row => row.key === "riskImpact")?.allowed).toContain("up to 12 digits before and 6 after the decimal point");
    expect(rows.find(row => row.key === "riskImpact")?.allowed).not.toContain("Pattern:");
    expect(rows.find(row => row.key === "riskImpact")?.allowed).toContain("May be empty");
    expect(inputLabel("unrecognisedKey")).toBe("unrecognisedKey");
    expect(inputLabel("constructor")).toBe("constructor");
    const direct = schemaInputRows(schemas.direct_hours, "direct_hours");
    expect(direct.find(row => row.key === "sourceKind")).toMatchObject({ label: "Source kind", type: "Choice", allowed: "Entered hours, Source formula" });
    expect(direct.every(row => !/[A-Z_]{3}/.test(row.label))).toBe(true);
  });
  it("explains the stored decimal patterns and keeps any other pattern verbatim", () => {
    expect(decimalPatternText("^\\d{1,12}(?:\\.\\d{1,6})?$")).toEqual({ text: "≥ 0, up to 12 digits before and 6 after the decimal point", allowsEmpty: false });
    expect(decimalPatternText("^(?:\\d{1,12}(?:\\.\\d{1,6})?)?$")?.allowsEmpty).toBe(true);
    expect(decimalPatternText("^(?:\\d{1,12}(?:\\.\\d{1,6})?$")).toBeNull();
    expect(decimalPatternText("^-?\\d+$")).toBeNull();
    const direct = schemaInputRows(schemas.direct_hours, "direct_hours");
    expect(direct.find(row => row.key === "directEffortHours")).toMatchObject({ type: "Decimal number", allowed: "≥ 0, up to 12 digits before and 6 after the decimal point" });
  });
  it("shows the maintained PERT line range and confidence choices", () => {
    const rows = schemaInputRows(pertSchema, "pert");
    expect(rows).toEqual([
      { key: "confidenceLevel", label: "Confidence level", type: "Choice", required: false, allowed: "P50, P80, P90" },
      { key: "lines", label: "Estimate lines", type: "List", required: true, allowed: "1 to 20 entries" },
    ]);
  });
  it("retains pattern and format text, including nullable fields", () => {
    expect(schemaInputRows({ properties: { date: { type: "string", pattern: "^x$", format: "date" } } })[0]?.allowed).toBe("Pattern: ^x$ · Format: date");
  });
  it.each([null, false, [], { type: "array", properties: {} }, { oneOf: [] }])("falls back safely for unsupported root schema %j", schema => {
    expect(schemaInputRows(schema)[0]).toMatchObject({ label: storedDefinitionHint, type: storedDefinitionHint, allowed: storedDefinitionHint });
  });
  it.each([true, null, { type: "array" }, { $ref: "#/x" }, { type: "string", allOf: [] }, { anyOf: [{ type: "number" }, { type: "string" }] }])("does not guess an unsupported property %j", field => {
    expect(schemaInputRows({ properties: { custom: field } })[0]).toMatchObject({ label: "custom", type: storedDefinitionHint, allowed: storedDefinitionHint });
  });
  it("keeps unknown manifests readable and does not invent component rules", () => {
    expect(componentManifestRows(null)).toEqual({ components: [], allocationTargets: [], complete: false });
    expect(componentManifestRows({ components: [false, { key: "a", label: "A", metricCategory: "EXPECTED" }], allocationTargets: [] })).toEqual({
      components: [{ key: "a", label: "A", metricCategory: "EXPECTED" }], allocationTargets: [], complete: false,
    });
    expect(roundingRows(null)).toEqual([{ label: storedDefinitionHint, value: null }]);
  });
  it("presents empty objects honestly and rounds no stored number", () => {
    expect(schemaInputRows({ type: "object", properties: {} })).toEqual([]);
    expect(roundingRows({ arithmetic: "DECIMAL_EXACT", storage: { scale: 6, mode: "HALF_UP" }, future: ["raw"] })).toEqual([
      { label: "Arithmetic", value: "DECIMAL_EXACT" }, { label: "Storage · Decimal places", value: 6 }, { label: "Storage · Mode", value: "HALF_UP" }, { label: "Future", value: ["raw"] },
    ]);
    expect(plainValue("COMMERCIAL_BUFFER")).toBe("Commercial buffer");
    expect(plainValue("0.123456")).toBe("0.123456");
    expect(plainValue("UNRECOGNISED")).toBe("UNRECOGNISED");
    expect(plainValue("constructor")).toBe("constructor");
  });
});
