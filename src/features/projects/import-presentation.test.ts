import { describe, expect, it } from "vitest";
import type { TransferIssue, TransferPreview } from "@/domain/project-transfer/analyze";
import { importErrorLabel, importWarningLabel, recalculationLabels } from "./import-presentation";

const refs = ["01a1946e-2a40-7345-8b27-2c254dec71a8", "scope-b", "scope-c"];
const warning = (ref: string): TransferIssue => ({ id: `W3:scope:${ref}`, rule: "W3", path: "/scope", paths: ["/scope"], message: "Accept recalculation with the current calculator.", messages: [], truncatedMessageCount: 0 });
describe("recalculated estimate acknowledgement names", () => {
  it("shares numbered labels between headings and warnings without exposing references", () => {
    const differences = refs.map(ref => ({ ref })) as TransferPreview["calculationDifferences"];
    const labels = recalculationLabels({ calculationDifferences: differences });
    const warnings = refs.map(warning);
    const names = warnings.map(row => importWarningLabel(row, warnings, labels));
    expect(new Set(names).size).toBe(3);
    for (const [index, ref] of refs.entries()) {
      const label = `Recalculated estimate ${index + 1} of 3`;
      expect(labels.get(ref)).toBe(label);
      expect(names[index]).toBe(`${label}: Accept recalculation with the current calculator.`);
      expect(names[index]).not.toContain(ref);
    }
  });
  it("numbers warnings whose differences are unavailable and leaves other warning sentences exact", () => {
    const warnings = refs.map(warning);
    expect(importWarningLabel(warnings[1]!, warnings, new Map())).toContain("Recalculated estimate 2 of 3:");
    expect(importWarningLabel({ ...warnings[0]!, rule: "W4", message: "Duplicate code WORK_PACKAGE." }, warnings, new Map())).toBe("Duplicate code WORK_PACKAGE.");
  });
  it("numbers repeated per-item warnings so each acknowledgement has a distinct name", () => {
    const repeated = ["a", "b", "c"].map(id => ({ ...warning(id), id: `W1:${id}`, rule: "W1", message: "Work package has no estimate." }));
    const single = { ...warning("d"), id: "W5:d", rule: "W5", message: "Phase dates are missing." };
    const all = [...repeated, single];
    expect(repeated.map(row => importWarningLabel(row, all, new Map()))).toEqual([
      "Work package has no estimate. (1 of 3)", "Work package has no estimate. (2 of 3)", "Work package has no estimate. (3 of 3)",
    ]);
    expect(importWarningLabel(single, all, new Map())).toBe("Phase dates are missing.");
  });
});

describe("import error labels", () => {
  const issue = (rule: string, message: string): TransferIssue => ({ id: `${rule}:x`, rule, path: "/estimates/0", paths: ["/estimates/0"], message, messages: [], truncatedMessageCount: 0 });
  it("translates only the leading calculator field name of E10 diagnostics", () => {
    expect(importErrorLabel(issue("E10", "commercialBufferRate must be a non-negative decimal."))).toBe("Commercial buffer rate must be a non-negative decimal.");
    expect(importErrorLabel(issue("E10", "overheadHours exceeds its maximum."))).toBe("Overhead · h exceeds its maximum.");
    expect(importErrorLabel(issue("E10", "unknownField must be a non-negative decimal."))).toBe("unknownField must be a non-negative decimal.");
    expect(importErrorLabel(issue("E8", "commercialBufferRate must be a non-negative decimal."))).toBe("commercialBufferRate must be a non-negative decimal.");
  });
});
