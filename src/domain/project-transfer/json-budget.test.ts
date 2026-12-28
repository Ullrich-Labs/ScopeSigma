import { describe, expect, it, vi } from "vitest";
import * as contracts from "@/contracts/project-transfer";
import { projectTransferExportWarnings } from "@/application/project-transfer-limits";
import { analyzeProjectTransfer } from "./analyze";
import { maximumTransferDocument, measureTransferDocument, transferFixture } from "./fixtures";
import { transferJsonBudgetExceeded } from "./json-budget";

describe("transfer JSON admission budget", () => {
  it.each(["create", "refresh"] as const)("rejects the million-null probe before Zod for %s in under 0.5s", projectIdentity => {
    const content = JSON.stringify({ format: "scopesigma.project-transfer", formatVersion: "1.1", project: { code: "PROBE", name: "Probe" }, tags: Array(1_000_000).fill(null) });
    const parse = vi.spyOn(contracts, "parseProjectTransferDocument"), start = performance.now();
    try {
      const result = analyzeProjectTransfer(content, "sha", { projectIdentity });
      expect(result.errors).toEqual([expect.objectContaining({ id: "E13:/budget" })]);
      expect(result.plan).toBeNull(); expect(parse).not.toHaveBeenCalled(); expect(performance.now() - start).toBeLessThan(500);
    } finally { parse.mockRestore(); }
  });
  it("measures and accepts a populated document at both existing hierarchy/count maxima", () => {
    const d = maximumTransferDocument(), measurement = measureTransferDocument(d);
    console.info("N2 maximum transfer measurement", JSON.stringify(measurement));
    expect(measurement.nodes * 2).toBeLessThan(contracts.PROJECT_TRANSFER_LIMITS.maxValueNodes);
    expect(transferJsonBudgetExceeded(d)).toBe(false);
    for (const projectIdentity of ["create", "refresh"] as const) {
      const result = analyzeProjectTransfer(JSON.stringify(d), "sha", { projectIdentity });
      expect(result.errors).toEqual([]); expect(result.counts.scopeItems).toBe(5000); expect(result.counts.phases).toBe(1000); expect(result.plan).not.toBeNull();
    }
    expect(projectTransferExportWarnings(d, { ...contracts.PROJECT_TRANSFER_LIMITS, maxBytes: 1024 ** 3 })).toEqual([]);
  }, 15_000);
  it("bounds general depth, array lengths and total nodes independently and warns on export", () => {
    const d = transferFixture();
    expect(transferJsonBudgetExceeded(d, { ...contracts.PROJECT_TRANSFER_LIMITS, maxValueNodes: 10 })).toBe(true);
    expect(transferJsonBudgetExceeded(d, { ...contracts.PROJECT_TRANSFER_LIMITS, maxArrayLength: 0 })).toBe(true);
    let nested: unknown = "a"; for (let i = 0; i < 200; i++) nested = { value: nested };
    const content = JSON.stringify({ ...d, padding: nested });
    expect(analyzeProjectTransfer(content, "sha").errors[0]!.id).toBe("E13:/budget");
    expect(projectTransferExportWarnings(d, { ...contracts.PROJECT_TRANSFER_LIMITS, maxValueNodes: 10 })).toEqual(["SIZE_LIMIT_EXCEEDED"]);
  });
  it("bounds Zod error accumulation below the budget and marks truncation", () => {
    const d = { ...transferFixture(), tags: Array(49_999).fill(null) };
    const parse = contracts.parseProjectTransferDocument(d);
    expect(parse.success).toBe(false);
    if (!parse.success) { expect(parse.issues).toHaveLength(500); expect(parse.truncated).toBe(true); }
    const result = analyzeProjectTransfer(JSON.stringify(d), "sha");
    expect(result.errors.length).toBeLessThanOrEqual(500);
    expect(result.errors.map(i => i.id)).toContain("E13:/issues"); expect(result.plan).toBeNull();
  });
});

it.each(["create", "refresh"] as const)("accepts scalar notes at the new array boundary and refuses one over for %s", projectIdentity => {
  const d = transferFixture(); d.reviewNotes = { assumptions: Array(50_000).fill("a") };
  const result = analyzeProjectTransfer(JSON.stringify(d), "sha", { projectIdentity });
  expect(result.errors).toEqual([]); expect(result.plan).not.toBeNull();
  d.reviewNotes.assumptions!.push("a");
  expect(analyzeProjectTransfer(JSON.stringify(d), "sha", { projectIdentity }).errors[0]!.id).toBe("E13:/budget");
  expect(projectTransferExportWarnings(d)).toEqual(["SIZE_LIMIT_EXCEEDED"]);
});

it.each(["dimensions", "resourceTypes", "tags"])("refuses 2.9 million cheap %s values before validation", key => {
  const content = JSON.stringify({ ...transferFixture(), [key]: Array(2_900_000).fill(0) });
  const parse = vi.spyOn(contracts, "parseProjectTransferDocument"), start = performance.now();
  try {
    expect(analyzeProjectTransfer(content, "sha").errors[0]!.id).toBe("E13:/budget");
    expect(parse).not.toHaveBeenCalled(); expect(performance.now() - start).toBeLessThan(500);
  } finally { parse.mockRestore(); }
});

it.each(["phases", "scope"] as const)("refuses extremely wide %s without expanding pending records or running Zod", kind => {
  const d = transferFixture();
  const invalid = Array(2_000_000).fill(null);
  const raw = kind === "phases" ? { ...d, phases: invalid } : { ...d, scope: { ...d.scope, children: invalid } };
  const parse = vi.spyOn(contracts, "parseProjectTransferDocument"), content = JSON.stringify(raw), start = performance.now();
  try {
    expect(analyzeProjectTransfer(content, "sha").errors[0]!.rule).toBe("E13");
    expect(parse).not.toHaveBeenCalled(); expect(performance.now() - start).toBeLessThan(1000);
  } finally { parse.mockRestore(); }
});

it("caps Unicode diagnostics before unvalidated refresh collection lengths can raise the allowance", () => {
  const d = transferFixture();
  d.resourceTypes = Array.from({ length: 20_000 }, (_, i) => ({ key: `r-${i}`, name: "\u0000" }));
  const result = analyzeProjectTransfer(JSON.stringify(d), "sha", { projectIdentity: "refresh", maxIssues: 50_000 });
  expect(result.errors).toHaveLength(500); expect(result.errors.map(e => e.id)).toContain("E13:/issues"); expect(result.plan).toBeNull();
});
