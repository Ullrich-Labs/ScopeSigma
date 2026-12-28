import { describe, expect, it } from "vitest";
import type { TransferWorkPackage } from "@/contracts/project-transfer";
import { F19_TRANSFER_ANALYSIS_BUDGET_MS, F19_TRANSFER_ANALYSIS_TIMEOUT_MS } from "../../../tests/f19-budgets";
import { analyzeProjectTransfer } from "./analyze";
import { transferFixture } from "./fixtures";

const wp = (doc: ReturnType<typeof transferFixture>) => doc.scope!.children![0] as TransferWorkPackage;

describe("project-transfer rules", () => {
  it("analyses 50,000 unknown allocation refs in under four seconds with capped messages", () => {
    const d = transferFixture(); wp(d).estimate!.phaseAllocation.rows = Array.from({ length: 50_000 }, (_, i) => ({ phase: `u-${i}`, value: "0" }));
    const content = JSON.stringify(d), start = performance.now(), result = analyzeProjectTransfer(content, "sha"), elapsed = performance.now() - start;
    console.info("Unknown allocation analysis ms", elapsed);
    const issue = result.errors.find(e => e.rule === "E4")!;
    expect(elapsed).toBeLessThan(F19_TRANSFER_ANALYSIS_BUDGET_MS); expect(issue.messages).toHaveLength(20); expect(issue.truncatedMessageCount).toBe(49980); expect(issue.message).toContain("and 49980 more"); expect(issue.paths).toHaveLength(20); expect(result.errors.length + result.warnings.length).toBeLessThanOrEqual(500); expect(result.plan).toBeNull();
  }, F19_TRANSFER_ANALYSIS_TIMEOUT_MS);
  it("analyses 49,999 distinct resolved tag refs in under four seconds", () => {
    const d = transferFixture(); d.tags = Array.from({ length: 49_999 }, (_, i) => ({ category: "F", name: `t${i}` })); wp(d).tags = [...d.tags, d.tags[49998]!];
    const content = JSON.stringify(d), start = performance.now(), result = analyzeProjectTransfer(content, "sha"), elapsed = performance.now() - start;
    console.info("Tag reference analysis ms", elapsed);
    expect(elapsed).toBeLessThan(F19_TRANSFER_ANALYSIS_BUDGET_MS); expect(result.errors.map(e => e.rule)).toContain("E6"); expect(result.errors.length + result.warnings.length).toBeLessThanOrEqual(500);
  }, F19_TRANSFER_ANALYSIS_TIMEOUT_MS);
  it("checks duplicate members near 10 MiB in under four seconds", () => {
    const prefix = '{"payload":[', suffix = 'null],"duplicate":0,"duplicate":1}', entry = JSON.stringify({ key: 'Escaped "quote", backslash \\, {}[]:' + "x".repeat(200), other: [0, true, null] }) + ',';
    const content = prefix + entry.repeat(Math.floor((10 * 1024 * 1024 - prefix.length - suffix.length) / entry.length)) + suffix;
    expect(content.length).toBeGreaterThan(10 * 1024 * 1024 - entry.length);
    const start = performance.now(), a = analyzeProjectTransfer(content, "sha"), elapsed = performance.now() - start;
    expect(elapsed).toBeLessThan(F19_TRANSFER_ANALYSIS_BUDGET_MS); expect(a.errors).toEqual([expect.objectContaining({ rule: "E1", message: 'Duplicate property "duplicate" in an object.' })]); expect(a.plan).toBeNull();
  }, F19_TRANSFER_ANALYSIS_TIMEOUT_MS);
});
