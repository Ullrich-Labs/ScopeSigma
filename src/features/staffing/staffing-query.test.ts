import { describe, expect, it } from "vitest";
import { displayFte, displayHours, isZeroHours, NO_DEPARTMENT_KEY, rowKey } from "./staffing-query";

describe("staffing display helpers", () => {
  it("distinguishes a small allocation from zero when displaying whole hours", () => {
    expect(displayHours("0.000")).toBe("0");
    expect(displayHours("0.000001")).toBe("<1");
    expect(displayHours("0.499999")).toBe("<1");
    expect(displayHours("0.5")).toBe("1");
    expect(displayHours("24.5")).toBe("25");
  });

  it("recognizes zero hours in different decimal representations", () => {
    expect(isZeroHours("0.000000")).toBe(true);
    expect(isZeroHours("-0")).toBe(true);
    expect(isZeroHours("0.000001")).toBe(false);
  });

  it("rounds FTE half up to two places without trailing zeros", () => {
    expect(displayFte("1.5")).toBe("1.5");
    expect(displayFte("0.125")).toBe("0.13");
    expect(displayFte("0.3333333333333333333333")).toBe("0.33");
    expect(displayFte("2")).toBe("2");
    expect(displayFte("0")).toBe("0");
  });
  it("keys the No Department/Expertise row separately from real departments", () => {
    expect(rowKey({ departmentId: null })).toBe(NO_DEPARTMENT_KEY);
    expect(rowKey({ departmentId: "0190f3c4-0000-7000-8000-000000000001" })).toBe("0190f3c4-0000-7000-8000-000000000001");
  });
});
