import { describe, expect, it } from "vitest";
import { significantDecimal, significantDecimalValue } from "./decimal-text";

describe("significantDecimal (#925)", () => {
  it.each([
    ["355.500000", "355.5"],
    ["12.000000", "12"],
    ["0.000100", "0.0001"],
    ["0.250000", "0.25"],
    ["-4.250000", "-4.25"],
    ["-12.000000", "-12"],
    ["-0.000000", "0"],
    ["0.000000", "0"],
    ["0", "0"],
    ["007.50", "7.5"],
    ["1234567.000001", "1234567.000001"],
    ["99999999999999999999.100000", "99999999999999999999.1"],
  ])("%s → %s", (stored, shown) => expect(significantDecimal(stored)).toBe(shown));

  it.each(["", " 12.50", "12.50 ", "12.", ".5", "1e3", "M", "12,5", "+3.0", "--1"])("leaves non-plain text %j unchanged", text => {
    expect(significantDecimal(text)).toBe(text);
  });

  it("passes non-text values through", () => {
    expect(significantDecimalValue(null)).toBeNull();
    expect(significantDecimalValue(3)).toBe(3);
    expect(significantDecimalValue("2.500000")).toBe("2.5");
  });
});
