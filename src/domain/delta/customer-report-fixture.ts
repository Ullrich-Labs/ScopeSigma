import { item, snapshot, estimate } from "./comparison-fixtures";
import { compareBaselines } from "./compare-baselines";

/** Ledger fixture shares the canonical comparison tests' snapshot and estimate builders. */
export function customerReportFixture() {
  const id = "019a0000-0000-7000-8000-000000000001";
  const groups = [item("root", null, undefined, { code: null, title: "Project branch" }), item("old", "root", undefined, { code: null, title: "Old place" }), item("new", "root", undefined, { code: null, title: "New place", sortOrder: 1 })];
  const tag = { id: "tag", category: "CUSTOMER_REQUIREMENT", name: "Safety" };
  const machine = (valueId: string, label: string) => ({ id: "dim", key: "machine", name: "Machine", valueId, valueKey: valueId, label });
  const a = snapshot("A", [...groups, item(id, "old", "10", { title: "Old title", code: null, discipline: "Automation", tags: [tag] })]);
  const b = snapshot("B", [...groups, item(id, "new", "13", { title: "New title", code: null, discipline: "Software", tags: [tag], dimensions: [machine("one", "Robot"), machine("two", "Press")], estimate: estimate(id, "13", { revisionId: "estimate-new" }) })]);
  a.baseline.createdAt = "2026-10-01T12:00:00.000Z";
  b.baseline.createdAt = "2026-10-02T12:00:00.000Z";
  const context = { changeSetId: "019a0000-0000-7000-8000-000000000002", code: null, reasonCode: "NEW_CUSTOMER_REQUIREMENT", internalReason: "Private negotiating position", customerExplanation: null, sourceType: "INTERNAL_TECHNICAL", sourceReference: "SECRET_SOURCE", sequence: 3, scopeItemId: id, phaseId: null };
  b.changes = [context, { ...context, changeSetId: "group-reason", code: "Group note", scopeItemId: "root", customerExplanation: "Agreed scope", sequence: 4 }, { ...context, changeSetId: "phase-reason", scopeItemId: null, phaseId: "phase", sequence: 5 }];
  return { a, b, comparison: compareBaselines(a, b) };
}
