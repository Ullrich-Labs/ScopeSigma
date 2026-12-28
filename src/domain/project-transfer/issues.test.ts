import { analyzeProjectTransfer } from "./analyze";
import { transferFixture } from "./fixtures";
import { expect, it } from "vitest";
import { omittedTransferIssuesMessage, transferIssueCollector, type TransferIssue } from "./issues";
it("deduplicates exact messages without swallowing substrings and retains all paths", () => {
  const result = { errors: [] as TransferIssue[], warnings: [] as TransferIssue[], truncatedIssueCount: 0 };
  const issue = transferIssueCollector(result);
  issue("E4", "/a", "long message", "scope:x"); issue("E4", "/b", "message", "scope:x"); issue("E4", "/c", "message", "scope:x");
  expect(result.errors).toHaveLength(1); expect(result.errors[0]).toMatchObject({ path: "/a", paths: ["/a", "/b", "/c"], messages: ["long message", "message"] });
});

it("caps stored paths and messages even for repeated errors on one subject", () => {
  const result = { errors: [] as TransferIssue[], warnings: [] as TransferIssue[], truncatedIssueCount: 0 };
  const issue = transferIssueCollector(result);
  for (let i = 0; i < 100_000; i++) issue("E4", `/rows/${i}`, `missing ${i}`, "scope:one");
  expect(result.errors[0]!.paths).toHaveLength(20); expect(result.errors[0]!.messages).toHaveLength(20);
  expect(result.errors[0]!.truncatedMessageCount).toBe(99_980);
});

it("counts distinct omitted subjects exactly while the bounded ID set has room", () => {
  const result = { errors: [] as TransferIssue[], warnings: [] as TransferIssue[], truncatedIssueCount: 0 };
  const issue = transferIssueCollector(result, 3);
  issue("W1", "/a", "warning"); issue("W1", "/b", "warning");
  for (let i = 0; i < 50_000; i++) issue("E4", `/rows/${i}`, `missing ${i}`, "scope:omitted");
  expect(result.truncatedIssueCount).toBe(1);
  expect(result.errors.length + result.warnings.length).toBe(3);
  expect(omittedTransferIssuesMessage(result)).toBe("1 additional issue omitted.");
});
it("labels unknown totals without a false number when omitted ID tracking stops", () => {
  const result = { errors: [] as TransferIssue[], warnings: [] as TransferIssue[], truncatedIssueCount: 0 };
  const issue = transferIssueCollector(result, 3);
  for (let i = 0; i < 5000; i++) issue("E4", `/rows/${i}`, "missing");
  expect(result.errors).toHaveLength(3);
  expect(omittedTransferIssuesMessage(result)).toBe("More issues were omitted.");
});
it("a collector seeded from existing issues never appends a 501st diagnostic", () => {
  const result = { errors: [] as TransferIssue[], warnings: [] as TransferIssue[], truncatedIssueCount: 0 };
  const issue = transferIssueCollector(result);
  for (let i = 0; i < 600; i++) issue("W2", `/rows/${i}`, "warning");
  transferIssueCollector(result)("E2", "/project/code", "Project code already exists.");
  expect(result.errors.length + result.warnings.length).toBe(500);
});
it("early-stopped validation uses generic omission wording, including when raw issues collapse to one subject", () => {
  const d = transferFixture();
  d.scope!.children = [{ ref: "w", type: "WORK_PACKAGE", title: "W", tags: Array(4999).fill(null) } as never];
  for (const projectIdentity of ["create", "refresh"] as const) {
    const result = analyzeProjectTransfer(JSON.stringify(d), "sha", { projectIdentity });
    expect(result.errors.length + result.warnings.length).toBeLessThanOrEqual(500);
    expect(omittedTransferIssuesMessage(result)).toBe("More issues were omitted.");
    expect(result.errors.some(e => e.id === "E13:/issues")).toBe(true);
  }
});
