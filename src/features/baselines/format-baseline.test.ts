import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
import { formatExactHours, formatHours } from "@/domain/workspace/project-view";
import { formatBaselineHours } from "./format-baseline";
import { DeltaNumber, signedAmount } from "./comparison-ledger";

describe("exact on-screen decimal hours", () => {
  it.each([
    ["48.000000", "48"], ["12.500000", "12.5"], ["-12.500000", "-12.5"],
    ["0.000000", "0"], ["-0.000000", "0"], ["-0", "0"],
    ["1234567.120000", "1 234 567.12"], ["-1234.000001", "-1 234.000001"],
    ["9007199254740993.1234567890123456789", "9 007 199 254 740 993.1234567890123456789"],
    ["0.000001", "0.000001"], ["1e-9", "0.000000001"],
  ])("preserves %s as %s", (stored, expected) => {
    expect(formatExactHours(stored)).toBe(expected);
    expect(formatBaselineHours(stored)).toBe(expected);
  });
  it("keeps Daily compact rounding without trailing zeros (#925)", () => {
    expect(formatExactHours("1234.500000", false)).toBe("1234.5");
    expect(formatHours("48.000000")).toBe("48");
    expect(formatHours("12.567891")).toBe("12.6");
    expect(formatHours("12.5", 6)).toBe("12.5");
    expect(formatHours("12.04")).toBe("12");
  });
  it("keeps delta signs, trims fractional zeros and normalizes negative zero", () => {
    expect(signedAmount("12.500000")).toBe("+12.5");
    expect(signedAmount("-12.500000")).toBe("-12.5");
    expect(signedAmount("-0.000000")).toBe("0");
    expect(renderToStaticMarkup(createElement(DeltaNumber, { value: "48.000000", units: " h" }))).toContain("+48 h");
    expect(renderToStaticMarkup(createElement(DeltaNumber, { value: null }))).toContain("Unknown");
  });
});
