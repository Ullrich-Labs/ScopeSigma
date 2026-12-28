import { describe, expect, it } from "vitest";
import type { TransferIssue, TransferPreview } from "@/domain/project-transfer/analyze";
import { carryImportAcknowledgements } from "./import-acknowledgements";

const warning: TransferIssue = { id: "W1:work", rule: "W1", path: "/scope/work", paths: ["/scope/work"], message: "No estimate.", messages: ["No estimate."], truncatedMessageCount: 0 };
const previous = { sha256: "same-file", warnings: [warning], calculationDifferences: [], hoursPerPhase: [] };

describe("import acknowledgement carry-over", () => {
  it("keeps only acknowledged warnings still present with exactly the same content", () => {
    const unreviewed = { ...warning, id: "W1:other" };
    const next = { ...previous, warnings: [unreviewed, structuredClone(warning)] };
    expect(carryImportAcknowledgements(previous, next, [warning.id, "removed-id"])).toEqual([warning.id]);
    expect(carryImportAcknowledgements(previous, { ...next, warnings: [] }, [warning.id])).toEqual([]);
  });

  it("clears acknowledgements for first previews and different file content", () => {
    expect(carryImportAcknowledgements(null, previous, [warning.id])).toEqual([]);
    expect(carryImportAcknowledgements(previous, { ...previous, sha256: "changed-file" }, [warning.id])).toEqual([]);
  });

  it.each([
    { id: "W1:changed" }, { message: "Changed warning." }, { paths: ["/scope/other"] },
    { paths: ["/scope/work", "/scope/other"] }, { messages: ["Changed detail."] }, { truncatedMessageCount: 1 },
  ])("drops an acknowledgement when warning content changes: %j", change => {
    const next = { ...previous, warnings: [{ ...warning, ...change }] };
    expect(carryImportAcknowledgements(previous, next, [warning.id])).toEqual([]);
  });

  const w3 = { ...warning, id: "W3:scope:work", rule: "W3", message: "Accept recalculation." };
  const totals = { expectedEffortHours: "10", contingencyHours: "0", commercialBufferHours: "0", quotedEffortHours: "10" };
  const calculated: Pick<TransferPreview, "sha256" | "warnings" | "calculationDifferences" | "hoursPerPhase"> = {
    ...previous, warnings: [warning, w3],
    calculationDifferences: [{ ref: "work", oldVersion: "old", newVersion: "current", before: null, after: totals,
      allocations: [{ phase: "design", beforeHours: "5", afterHours: "10" }] }],
    hoursPerPhase: [{ ref: "design", name: "Design", beforeHours: "5", afterHours: "10" }],
  };

  it("keeps W3 when calculation details are deep-equal, independent of object property order", () => {
    const next = structuredClone(calculated);
    next.calculationDifferences[0]!.after = { quotedEffortHours: "10", commercialBufferHours: "0", contingencyHours: "0", expectedEffortHours: "10" };
    expect(carryImportAcknowledgements(calculated, next, [warning.id, w3.id])).toEqual([warning.id, w3.id]);
  });

  it.each(["total", "phase hours", "new difference", "removed difference"])("drops every W3 acknowledgement when %s changes, preserving unrelated warnings", change => {
    const next = structuredClone(calculated);
    if (change === "total") next.calculationDifferences[0]!.after.expectedEffortHours = "20";
    if (change === "phase hours") next.hoursPerPhase[0]!.afterHours = "20";
    if (change === "new difference") next.calculationDifferences.push({ ...next.calculationDifferences[0]!, ref: "other" });
    if (change === "removed difference") next.calculationDifferences = [];
    expect(carryImportAcknowledgements(calculated, next, [warning.id, w3.id])).toEqual([warning.id]);
  });
});
