import { describe, expect, it } from "vitest";
import Decimal from "decimal.js";
import { decimal, fixedDecimal } from "./decimal";

describe("exact decimal arithmetic and HALF_UP serialization", () => {
  it("returns Decimal values and sums tenths without float drift", () => {
    expect(Decimal.isDecimal(decimal("0.1"))).toBe(true);
    expect(decimal("0.1").plus("0.2").toFixed()).toBe("0.3");
    expect(fixedDecimal(decimal("999999999999.999999").minus("0.000001"), 6)).toBe("999999999999.999998");
  });
  it.each([
    ["1.2345645", "1.234565"], ["-1.2345645", "-1.234565"],
    ["0.00000049", "0.000000"], ["0.0000005", "0.000001"],
    ["-0.0000005", "-0.000001"],
  ])("serializes %s to %s", (value, expected) => {
    expect(fixedDecimal(value, 6)).toBe(expected);
  });
});

describe("exact decimal context", () => {
  it("keeps 40 significant digits and plain notation for storage-sized values", () => {
    expect(decimal("1").dividedBy(3).toString()).toBe(`0.${"3".repeat(40)}`);
    expect(decimal("1e25").toString()).toBe(`1${"0".repeat(25)}`);
    expect(decimal("1e-10").toString()).toBe("0.0000000001");
  });
});
