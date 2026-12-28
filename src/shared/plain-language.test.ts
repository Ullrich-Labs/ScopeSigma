import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { calculateLegacyPsp } from "@/domain/calculators/versions/260722-v2/legacy-psp";
import { allocationLabel, allocationTargetName, classifications, codeWords, commercialModeLabel, customerLabel, customerMetrics, drivers, fieldLabel, humaniseCustomerCode, hasTechnicalValue, metricTotalLabel, ownLabel, plainError, plainFieldValue, plainLabel, plainMessage, reasonLabel } from "./plain-language";

describe("known enum positions and verbatim user text", () => {
  it("uses the customer report vocabulary for every metric, driver and classification", () => {
    for (const [code, words] of Object.entries({ ...customerMetrics, ...drivers, ...classifications })) expect(plainLabel(code)).toBe(words);
    expect(reasonLabel("NEW_CUSTOMER_REQUIREMENT")).toBe("New customer requirement");
    expect(reasonLabel("LEGACY_IMPORT")).toBe("Legacy import");
    expect(allocationLabel("legacy_psp/selected_expected_effort")).toBe("Selected expected effort");
    expect(metricTotalLabel("expectedEffortHours")).toBe("Expected effort · h");
  });
  it.each(["FIXED", "TRUE", "ABC_DEF", "__proto__", "constructor", "toString"])("preserves free text %s and rejects inherited dictionary entries", value => {
    for (const field of ["statusCode", "title", "category", "description", "outlineCode", "inputsJson.selectedEffortOverride.reason"]) expect(plainFieldValue(field, value)).toBe(value);
    expect(typeof plainLabel(value)).toBe("string");
    expect(ownLabel({}, value)).toBeUndefined();
  });
  it("does not invent words for unknown enum codes or uppercase vocabulary", () => {
    for (const value of ["WIP", "TBD", "PLC", "UNKNOWN_FUTURE_ENUM", "__proto__", "constructor", "toString"]) expect(plainLabel(value)).toBe(value);
    expect(plainFieldValue("nodeType", "GROUP")).toBe("Group");
    expect(plainFieldValue("sourceType", "LEGACY_IMPORT")).toBe("Spreadsheet import");
    expect(plainFieldValue("nodeType", "FIXED")).toBe("FIXED");
    expect(plainLabel("LOCAL_UNVERIFIED")).toBe("");
    expect(fieldLabel("resourceAssignments")).toBe("Resource Assignments");
  });
  it("discloses only ID fields and structured objects, not UUID-bearing free text", () => {
    const id = "01a1946e-2a40-7345-8b27-2c254dec71a8";
    for (const field of ["title", "description", "explanation", "code"]) expect(hasTechnicalValue(`Reference ${id}`, field)).toBe(false);
    expect(hasTechnicalValue(id, "phaseRevisionId")).toBe(true);
    expect(hasTechnicalValue(id)).toBe(false);
    expect(hasTechnicalValue({ phaseId: id }, "inputs")).toBe(true);
  });
});

describe("commercial mode describes the selected model, including zero buffer rate", () => {
  it.each([
    ["legacy_psp", "EFFORT_DRIVEN", "Likely effort · no buffer"], ["legacy_psp", "FIXED", "PERT effort + buffer"],
    ["direct_hours", "EFFORT_DRIVEN", "Entered effort · no buffer"], ["direct_hours", "FIXED", "Entered effort + buffer"],
    [undefined, "EFFORT_DRIVEN", "No-buffer mode"], [undefined, "FIXED", "Buffer mode (rate may be 0)"],
  ])("formats %s / %s", (family, mode, expected) => {
    expect(commercialModeLabel(mode, family)).toBe(expected);
    expect(plainFieldValue("inputsJson.commercialMode", mode, family)).toBe(expected);
  });
  it("does not equate zero-rate FIXED with the likely-effort selection", () => {
    const input = { workPackageType: "Programming logic (per module/sequence)", sizeOrDirectHours: "S", commercialBufferRate: "0", novelty: "1", integration: "2", safety: "1", riskLikelihood: "3", riskImpact: "2" };
    const likely = calculateLegacyPsp({ ...input, commercialMode: "EFFORT_DRIVEN" });
    const pert = calculateLegacyPsp({ ...input, commercialMode: "FIXED" });
    expect(likely.expectedEffortHours).not.toBe(pert.expectedEffortHours);
    expect(pert.commercialBufferHours).toBe("0.000000");
    expect(plainLabel("FIXED")).toBe("FIXED");
    expect(plainLabel("EFFORT_DRIVEN")).toBe("EFFORT_DRIVEN");
  });
});

describe("human server messages are evidence, not token streams", () => {
  const id = "01a1946e-2a40-7345-8b27-2c254dec71a8";
  it.each([
    "WP_01: EXPORT interface has no estimate.",
    `Purge outcome is unknown. Check purge ID ${id} before retrying.`,
    "A baseline already exists for the current project sequence", "Code WORK_PACKAGE labels different scope in A and B.",
  ])("keeps %s verbatim", message => {
    expect(plainMessage(message)).toBe(message);
    expect(plainError({ code: "STALE_REVISION", message }, 409)).toBe(message);
  });
  it("maps only missing or whole-code messages and never reads prototype values", () => {
    expect(plainError({ code: "VALIDATION_FAILED" }, 422)).toBe("Check the values you entered and try again.");
    expect(plainError({ message: "SIZE_LIMIT_EXCEEDED" }, 413)).toBe("The file is too large.");
    expect(plainMessage("VALIDATION_FAILED")).toBe("Check the values you entered and try again.");
    expect(plainMessage("INVALID_INPUT")).toBe("Check the values you entered and try again.");
    expect(plainError({ code: "STALE_REVISION" }, 409)).toContain("Someone else changed this item");
    expect(plainError({ code: "STALE_REVISION", message: "STALE_REVISION" }, 409)).toContain("Someone else changed this item");
    for (const code of ["__proto__", "constructor", "toString"]) expect(plainError({ code })).toBe("The request could not be completed. Try again.");
    expect(plainError({ code: "PROJECT_LOCK_TIMEOUT", message: "Retry the mutation." }, 503)).toBe("The project is busy. Try again in a moment.");
    expect(plainError({ code: "PROJECT_LOCK_TIMEOUT" }, 503)).toBe("The project is busy. Try again in a moment.");
  });
  it("shows the purge storage-full outcome in the admin dialog for human or code-only errors", () => {
    const code = "PURGE_BACKUP_STORAGE_FULL";
    const expected = "Not enough free disk space to create the safety backup first. Nothing was deleted. Free up backup space and try again.";
    for (const message of [undefined, code, expected]) expect(plainError({ code, message }, 507)).toBe(expected);
  });
});

it.each(["LOCK_TIMEOUT", "PROJECT_LOCK_TIMEOUT", "PROJECT_BUSY"])("always replaces internal busy instructions for %s", code => {
  for (const message of ["The project is busy. Retry the mutation.", "Retry the mutation.", code, undefined]) expect(plainError({ code, message }, 503)).toBe("The project is busy. Try again in a moment.");
});

it("translates only a leading known calculator input field in a recognized diagnostic", () => {
  const message = "commercialBufferRate must be a non-negative decimal.";
  expect(plainError({ code: "VALIDATION_FAILED", message, details: { calculationCode: "INVALID_DECIMAL" } }, 422)).toBe("Commercial buffer rate must be a non-negative decimal.");
  expect(plainError({ code: "DECIMAL_OUT_OF_RANGE", message: "reusePercent exceeds its maximum." }, 422)).toBe("Reuse · % exceeds its maximum.");
  expect(plainError({ code: "INVALID_DECIMAL", message: "selectedEffortOverride.hours must be a non-negative decimal." })).toBe("Override effort · h must be a non-negative decimal.");
  for (const original of ["Title commercialBufferRate must be a non-negative decimal.", "WP_01 must be a non-negative decimal.", "commercialBufferRate is the title of this item.", "constructor must be a non-negative decimal."]) expect(plainError({ code: "INVALID_DECIMAL", message: original })).toBe(original);
  expect(plainError({ code: "VALIDATION_FAILED", message })).toBe(message);
});

describe("display-language module (#729)", () => {
  it("owns the humanisers without importing from domain modules", () => {
    const source = readFileSync(join(import.meta.dirname, "plain-language.ts"), "utf8");
    expect([...source.matchAll(/from "([^"]+)"/g)].map(match => match[1]).filter(path => /domain\//.test(path!))).toEqual([]);
  });
  it("keeps each humaniser's existing output", () => {
    expect(codeWords("DIRECT_INPUT")).toBe("DIRECT INPUT");
    expect(humaniseCustomerCode("NEW_CUSTOMER_REQUIREMENT")).toBe("New customer requirement");
    expect([customerLabel("legacy_mvp"), customerLabel("Customer label")]).toEqual(["Legacy mvp", "Customer label"]);
    expect([fieldLabel("step2Name"), fieldLabel("step2Name", { breakAfterDigit: false })]).toEqual(["Step2 Name", "Step2Name"]);
    expect([allocationTargetName("EXPECTED_TOTAL"), allocationTargetName("pert/expected"), allocationTargetName("legacy_psp/selected_expected_effort")])
      .toEqual(["Expected effort total", "Expected", "Selected expected effort"]);
  });
});
