import { describe, expect, it } from "vitest";
import { completionFormatMessage, completionPercentSchema } from "./completion-percent";
import { createScopeItemSchema } from "@/application/project-command-schemas";

describe("completion percent contract (ADR-104 decision 2)", () => {
  it.each([null, "0", "0.5", "40", "99.99", "100", "100.0", "100.00", "07"])("accepts %s", value => expect(completionPercentSchema.safeParse(value).success).toBe(true));
  it.each(["", "-1", "+1", "100.01", "101", "1000", "1e2", " 1", "1 ", "1,5", "40.125", "40.", ".5", 40])("rejects %s without coercion", value => {
    expect(completionPercentSchema.safeParse(value).success).toBe(false);
  });
  it("gives a field message, and blank stays distinct from zero", () => {
    expect(completionPercentSchema.safeParse("150").error?.issues[0]?.message).toBe("Use a number from 0 to 100 with at most 2 decimal places.");
    expect(completionPercentSchema.parse(null)).toBeNull();
    expect(completionPercentSchema.parse("0")).toBe("0");
  });
  it("reports an out-of-range value on the completionPercent field of scope.create", () => {
    const issues = createScopeItemSchema.safeParse({ nodeType: "WORK_PACKAGE", parentScopeItemId: null, sortOrder: 0, title: "Leaf", completionPercent: "120" }).error?.issues ?? [];
    expect(issues.map(issue => issue.path.join("."))).toContain("completionPercent");
  });
  it("lets the editor refuse exactly what the server refuses, such as a pasted 050 (#790 review)", () => {
    for (const text of ["050", "007", "100.001"]) expect(completionFormatMessage(text)).toMatch(/without extra leading zeros/);
    for (const text of ["50", "07", "0", "100", "99.5"]) expect(completionFormatMessage(text)).toBeNull();
  });
});
