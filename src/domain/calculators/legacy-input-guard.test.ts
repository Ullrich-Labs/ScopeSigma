import { describe, expect, it } from "vitest";
import { legacyInputGuard, legacyInputNotice } from "./legacy-input-guard";
import { calculateVersionedModel } from "./registry";

describe("D-119 new Legacy input guard", () => {
  it.each(["  ", " m ", " 001.250 ", "1234567890123", "0.1234567"])("allows a blank type with %j, leaving numeric precision to the calculator", size => {
    expect(legacyInputGuard({ workPackageType: " \t ", sizeOrDirectHours: size })).toBeNull();
  });
  it.each(["Q", " Q ", "-1", ".5", "1e2", "1,5", "5%"])("blocks blank type with unknown text %j", size => {
    expect(legacyInputGuard({ workPackageType: " \t", sizeOrDirectHours: size })).toMatchObject({
      code: "BLANK_TYPE_UNKNOWN_SIZE", path: ["inputsJson", "sizeOrDirectHours"], size: size.trim(),
      message: `“${size.trim()}” is not a size. Without a work package type it counts as 0 base and planning hours. Choose a type and a size (XS–XL or hours), or clear the size.`,
    });
  });
  it("leaves nonblank types to the published calculator", () => {
    expect(legacyInputGuard({ workPackageType: "unknown", sizeOrDirectHours: "Q" })).toBeNull();
  });
  it.each([null, {}])("ignores non-string values %j so INVALID_INPUT remains authoritative", value => {
    for (const inputs of [{ workPackageType: value, sizeOrDirectHours: "Q" }, { workPackageType: "", sizeOrDirectHours: value }]) {
      expect(legacyInputGuard(inputs)).toBeNull();
      expect(() => calculateVersionedModel("legacy_psp", "260722-v2", { ...inputs, commercialMode: "EFFORT_DRIVEN" })).toThrow(expect.objectContaining({ code: "INVALID_INPUT" }));
    }
  });
  it("derives the notice without changing replay output or stored warnings", () => {
    const inputs = { workPackageType: "", sizeOrDirectHours: "Q", commercialMode: "EFFORT_DRIVEN" };
    expect(legacyInputNotice("legacy_psp", inputs)).toBe("Size “Q” is not a size and has no effect because no work package type is set (0 base and planning hours). To save changes, choose a type and a size, or clear the size; clearing it keeps the totals the same.");
    expect(legacyInputNotice("direct_hours", inputs)).toBeNull();
    for (const version of ["260722-v1", "260722-v2"]) {
      const result = calculateVersionedModel("legacy_psp", version, inputs);
      expect(result.expectedEffortHours).toBe("0.000000"); expect(result.warnings).toEqual([]);
    }
  });
  it("quotes exactly 40 characters without an ellipsis and truncates longer text", () => {
    const forty = "Q".repeat(40);
    expect(legacyInputGuard({ workPackageType: "", sizeOrDirectHours: forty })?.size).toBe(forty);
    expect(legacyInputGuard({ workPackageType: "", sizeOrDirectHours: `${forty}R` })?.size).toBe(`${forty}…`);
    const long = legacyInputGuard({ workPackageType: "", sizeOrDirectHours: "Q".repeat(5000) });
    expect(long?.size).toBe(`${forty}…`);
    expect(long?.message.length).toBeLessThan(200);
  });
});
