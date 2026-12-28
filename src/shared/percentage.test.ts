import { describe, expect, it } from "vitest";
import { bufferPercentageLabel, percentageFromRate, rateFromPercentage } from "./percentage";
import { plainFieldValue } from "./plain-language";

describe("percentage presentation", () => {
  it.each([["0.000001", "0.0001"], ["9.999999", "999.9999"], ["10", "1000"], ["999999999999.999999", "99999999999999.9999"]])("preserves exact rate %s as %s percent without rounding", (rate, percentage) => {
    expect(percentageFromRate(rate)).toBe(percentage);
    expect(rateFromPercentage(percentage)).toBe(rate);
    expect(plainFieldValue("inputsJson.commercialBufferRate", rate)).toBe(`${percentage} %`);
  });
  it.each(["", "12.", "1,5", "1e2", " 20", "20%"])("does not coerce incomplete or invalid draft %s", value => {
    expect(rateFromPercentage(value)).toBe(value);
  });
  it("distinguishes missing and zero", () => {
    expect(bufferPercentageLabel(null)).toBe("Not set");
    expect(bufferPercentageLabel("0.000000")).toBe("0 %");
  });
});
