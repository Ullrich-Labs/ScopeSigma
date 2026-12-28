import { expect, it } from "vitest";
import type { DailyRow } from "@/domain/workspace/project-view";
import type { ReviewColumn } from "@/domain/workspace/calculation-review";
import { reviewCellText } from "./review-presentation";

it("formats commercial selections by model without translating user input text", () => {
  const column: ReviewColumn = { key: "input:commercialMode", label: "Commercial mode", kind: "input", width: 200, value: () => "FIXED" };
  for (const [modelFamilyKey, expected] of [["legacy_psp", "PERT effort + buffer"], ["direct_hours", "Entered effort + buffer"]]) {
    const row = { item: { estimate: { modelFamilyKey } } } as DailyRow;
    expect(reviewCellText(column, row)).toBe(expected);
    for (const value of ["FIXED", "WIP", "TBD", "__proto__", "constructor", "toString"]) expect(reviewCellText({ ...column, key: "input:sourceFormula", value: () => value }, row)).toBe(value);
  }
});

it("adds the derived bypass notice only to the screen status, preserving saved warnings", () => {
  const estimate = { modelFamilyKey: "legacy_psp", warnings: [], overrideSummary: null, review: { inputs: { workPackageType: "", sizeOrDirectHours: "Q" } } };
  const row = { item: { estimate } } as unknown as DailyRow;
  const column: ReviewColumn = { key: "review:status", label: "Overrides / warnings", kind: "provenance", width: 210, value: () => "No overrides or warnings" };
  expect(reviewCellText(column, row)).toContain("Size “Q” is not a size and has no effect");
  expect(estimate.warnings).toEqual([]); expect(column.value(row)).toBe("No overrides or warnings");
});
