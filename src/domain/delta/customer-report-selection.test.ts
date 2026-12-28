import { describe, expect, it } from "vitest";

import { comparisonMetrics } from "@/contracts/baseline-delta";
import { buildCustomerReport, customerReportTables } from "./customer-report";
import { classifications, customerLabel, customerMetrics, drivers, estimateWords } from "@/shared/plain-language";
import { compareBaselines } from "./compare-baselines";
import { customerReportFixture } from "./customer-report-fixture";
import { estimate, item, snapshot } from "./comparison-fixtures";
import { formatExactHours } from "@/domain/workspace/project-view";

// Selection rules of the customer report found untested by mutation testing (task 5).
const options = { includeInternalReasons: false, branchLevels: "all" as const, generatedAt: "2026-10-31T12:00:00.000Z" };
const machine = (valueId: string, key = "Machine") => ({ id: `dim-${key}`, key, name: key, valueId, valueKey: valueId, label: valueId });
const sameInputs = (id: string, hours: string, patch: Parameters<typeof item>[3] = {}) => item(id, "g", hours, { estimate: estimate(id, hours, { inputs: {} }), ...patch });

describe("customer report selection", () => {
  it("keeps a Change Set with both scope and phase contexts from being phase-only", () => {
    const { a, b } = customerReportFixture();
    b.changes.push({ ...b.changes[0]!, scopeItemId: null, phaseId: "phase" });
    const report = buildCustomerReport(compareBaselines(a, b), options);
    expect(report.reasons[0]!.phaseOnly).toBe(false);
    expect(report.reasons[0]!.workPackageCount).toBe(1);
    expect(report.reasons[2]!.phaseOnly).toBe(true);
    const reasons = customerReportTables(report).find(table => table.title === "Recorded reasons")!;
    expect(reasons.rows[0]![1]).not.toContain("No effect on work-package hours");
  });

  it("renders a renamed tag with both baseline labels", () => {
    const tag = { id: "t", category: "CUSTOMER_REQUIREMENT", name: "Old" };
    const a = snapshot("A", [item("w", null, "3", { tags: [tag] })]);
    const b = snapshot("B", [item("w", null, "3", { tags: [{ ...tag, name: "New" }] })]);
    const report = buildCustomerReport(compareBaselines(a, b), options);
    const label = 'Customer requirement: New (called "Customer requirement: Old" in A)';
    expect(report.tags[0]!.label).toBe(label);
    expect(customerReportTables(report).find(table => table.title === "Tags")!.rows[0]![0]).toBe(label);
  });

  it("adds no notes, drivers, direction note or work packages for an unchanged comparison", () => {
    const items = [item("root", null), item("g", "root"), sameInputs("w", "1", { dimensions: [machine("m1"), machine("x", "Shift")] }), item("v", "g", "2", { code: "V" })];
    const r = buildCustomerReport(compareBaselines(snapshot("A", items), snapshot("B", items)), options);
    expect(r).toMatchObject({ notes: [], drivers: [], workPackages: [], structure: [], reasons: [], directionNote: null, headline: "Expected effort: no change, from 3 h to 3 h." });
    expect(r.branches).toEqual([{ label: "g g", depth: 0, before: "3.000000", after: "3.000000", delta: "0.000000", workPackageCount: 2 }]);
  });

  it("does not call equal snapshot sequences reversed and reports a decrease", () => {
    const a = snapshot("A", [item("root", null), item("g", "root"), sameInputs("w", "1500")]);
    const b = snapshot("B", [item("root", null), item("g", "root"), sameInputs("w", "250.5")]);
    b.baseline.snapshotSequence = a.baseline.snapshotSequence;
    const r = buildCustomerReport(compareBaselines(a, b), options);
    expect(r.directionNote).toBeNull();
    expect(r.headline).toBe("Expected effort decreased by 1 250 h, from 1 500 h to 251 h.");
    expect(formatExactHours("1249.5")).toMatch(/^1\s249\.5$/u);
    expect(r.workPackages).toEqual([{ code: "w", title: "w", branch: "g g", changes: "Estimate breakdown changed", before: "1500.000000", after: "250.500000", delta: "-1249.500000", reasons: "No recorded reason" }]);
  });

  it("orders changed work packages by absolute change, then title, and lists only changed drivers", () => {
    const a = snapshot("A", [item("root", null), item("g", "root"), sameInputs("w", "1", { title: "Zulu" }), sameInputs("v", "5", { title: "Alpha" }), sameInputs("u", "1", { title: "Mike" }), sameInputs("t", "1")]);
    const b = snapshot("B", [item("root", null), item("g", "root"), sameInputs("w", "3", { title: "Zulu" }), sameInputs("v", "3", { title: "Alpha" }), sameInputs("u", "1", { title: "Mike" }), sameInputs("t", "1")]);
    const r = buildCustomerReport(compareBaselines(a, b), options);
    expect(r.workPackages.map(row => [row.title, row.delta])).toEqual([["Alpha", "-2.000000"], ["Zulu", "2.000000"]]);
    expect(r.drivers.map(row => [row.label, row.delta, row.workPackageCount])).toEqual([["Unexplained stored change", "0.000000", 2]]);
  });

  it("orders added and removed work packages with equal change by title", () => {
    // Review fix (task 5): the title tie-break must read the side that exists.
    const base = [item("root", null), item("g", "root")];
    const added = buildCustomerReport(compareBaselines(snapshot("A", base), snapshot("B", [...base, sameInputs("w", "2", { title: "Zulu" }), sameInputs("v", "2", { title: "Alpha" })])), options);
    expect(added.workPackages.map(row => [row.title, row.delta])).toEqual([["Alpha", "2.000000"], ["Zulu", "2.000000"]]);
    const removed = buildCustomerReport(compareBaselines(snapshot("A", [...base, sameInputs("w", "2", { title: "Zulu" }), sameInputs("v", "2", { title: "Alpha" }), sameInputs("u", "2", { title: "Mike" })]), snapshot("B", base)), options);
    expect(removed.workPackages.map(row => row.title)).toEqual(["Alpha", "Mike", "Zulu"]);
  });

  it("notes several Machine values only for a work package with more than one Machine value", () => {
    const build = (dimensions: ReturnType<typeof machine>[]) => {
      const items = [item("root", null), item("g", "root"), sameInputs("w", "1", { dimensions })];
      return buildCustomerReport(compareBaselines(snapshot("A", items), snapshot("B", items)), options).notes;
    };
    expect(build([machine("m1"), machine("m2", "machine")])).toEqual(["Work packages with more than one Machine value are counted once in a combined row. Their hours are not split between machines."]);
    expect(build([machine("m1"), machine("m1")])).toEqual([]);
    expect(build([machine("m1"), machine("s1", "Shift")])).toEqual([]);
  });

  it("notes a root-direct change only for a changed work package under the project root", () => {
    const notes = (parent: string) => buildCustomerReport(compareBaselines(snapshot("A", [item("root", null), item("g", "root"), sameInputs("w", "1", { parentId: parent })]),
      snapshot("B", [item("root", null), item("g", "root"), sameInputs("w", "2", { parentId: parent })])), options).notes;
    expect(notes("root")).toContain("Changed work packages directly under the project root are not part of any branch.");
    expect(notes("g")).not.toContain("Changed work packages directly under the project root are not part of any branch.");
  });

  it("notes a code only when it is reused, regardless of member order", () => {
    const coded = (id: string, code: string) => sameInputs(id, "1", { code });
    const notes = (a: ReturnType<typeof coded>[], b: ReturnType<typeof coded>[]) =>
      buildCustomerReport(compareBaselines(snapshot("A", [item("root", null), item("g", "root"), ...a]), snapshot("B", [item("root", null), item("g", "root"), ...b])), options).notes;
    expect(notes([coded("w", "1"), coded("v", "2")], [coded("v", "2"), coded("w", "1")])).toEqual([]);
    expect(notes([coded("w", "1")], [coded("w", "1"), coded("v", "2")])).toEqual([]);
  });

  it("orders sibling branches by sort order, then title", () => {
    const groups = [item("root", null), item("b", "root", undefined, { title: "Beta", sortOrder: 1 }), item("a", "root", undefined, { title: "Alpha", sortOrder: 1 }), item("z", "root", undefined, { title: "Zero", sortOrder: 0 }), item("c", "z", undefined, { title: "Child", code: null })];
    const r = buildCustomerReport(compareBaselines(snapshot("A", groups), snapshot("B", groups)), options);
    expect(r.branches.map(row => [row.label, row.depth])).toEqual([["z Zero", 0], ["Child", 1], ["a Alpha", 0], ["b Beta", 0]]);
  });

  it("marks a reason phase-only only when no context names a work package", () => {
    const a = snapshot("A", [item("root", null), item("g", "root"), sameInputs("w", "1")]);
    const b = snapshot("B", [item("root", null), item("g", "root"), sameInputs("w", "2")]);
    const context = { changeSetId: "cs", code: null, reasonCode: "SCOPE_CHANGE", internalReason: "internal", customerExplanation: null, sourceType: "MANUAL", sourceReference: null, sequence: 5 };
    b.changes = [{ ...context, scopeItemId: "w", phaseId: "p" }];
    expect(buildCustomerReport(compareBaselines(a, b), options).reasons).toEqual([{ before: "1.000000", after: "2.000000", delta: "1.000000", reference: "No reference",
      reason: "Scope change", explanation: "No customer explanation recorded", workPackageCount: 1, phaseOnly: false }]);
    b.changes = [{ ...context, scopeItemId: null, phaseId: "p" }];
    expect(buildCustomerReport(compareBaselines(a, b), options).reasons[0]).toMatchObject({ phaseOnly: true, workPackageCount: 0 });
  });

  it("turns only multi-part code-style labels into words", () => {
    expect([customerLabel("legacy_mvp"), customerLabel("Release_2026_q1"), customerLabel("x legacy_mvp"), customerLabel("legacy_mvp x"), customerLabel("legacy_"), customerLabel("legacy")])
      .toEqual(["Legacy mvp", "Release 2026 q1", "x legacy_mvp", "legacy_mvp x", "legacy_", "legacy"]);
  });
});

describe("customer report tables", () => {
  it("lays out every table with its headings and cells", () => {
    const tag = { id: "t", category: "release_train", name: "MVP" };
    const context = { changeSetId: "cs", code: "CR-1", reasonCode: "SCOPE_CHANGE", internalReason: "internal", customerExplanation: "Customer asked", sourceType: "MANUAL", sourceReference: null, sequence: 5, scopeItemId: "w", phaseId: null };
    const a = snapshot("A", [item("root", null), item("g", "root"), sameInputs("w", "1", { tags: [tag] })]);
    const b = snapshot("B", [item("root", null), item("g", "root"), sameInputs("w", "2", { tags: [tag], title: "Renamed" })]);
    b.changes = [context];
    const tables = customerReportTables(buildCustomerReport(compareBaselines(a, b), { ...options, includeInternalReasons: true }));
    expect(tables.map(table => [table.title, table.headings])).toEqual([
      ["Change by type", ["Change", "Change h", "Work packages"]],
      ["Moved, renamed and renumbered items", ["Before", "After", "What changed"]],
      ["Recorded reasons", ["Reference / reason", "Explanation", "Work packages", "Net change h"]],
      ["Branches", ["Branches", "Level", "A h", "B h", "Change h", "Work packages (A or B)"]],
      ["Departments/Expertise", ["Departments/Expertise", "A h", "B h", "Change h", "Work packages (A or B)"]],
      ["Machines", ["Machines", "A h", "B h", "Change h", "Work packages (A or B)"]],
      ["Tags", ["Tags", "A h", "B h", "Change h", "Work packages (A or B)"]],
      ["Changed work packages", ["Code / title", "Branch", "What changed / recorded reasons", "A h", "B h", "Change h"]],
    ]);
    const hours = (value: string, signed = false) => ({ hours: value, signed });
    expect(tables.map(table => table.rows)).toEqual([
      [["Unexplained stored change", hours("1.000000", true), 1]],
      [["root root / g g / w w", "root root / g g / w Renamed", "Renamed"]],
      [["CR-1 · Scope change", "Customer asked\nInternal reason: internal", 1, hours("1.000000", true)]],
      [["g g", 1, hours("1.000000"), hours("2.000000"), hours("1.000000", true), 1]],
      [["Unassigned department", hours("1.000000"), hours("2.000000"), hours("1.000000", true), 1]],
      [["Unassigned machine", hours("1.000000"), hours("2.000000"), hours("1.000000", true), 1]],
      [["Release train: MVP", hours("1.000000"), hours("2.000000"), hours("1.000000", true), 1]],
      [["w · Renamed", "g g", "Renamed; Estimate breakdown changed\nReason: CR-1 · Scope change", hours("1.000000"), hours("2.000000"), hours("1.000000", true)]],
    ]);
  });
});

describe("customer report wording and metadata", () => {
  it("publishes the customer wording for metrics, drivers, classifications and estimate changes", () => {
    expect(customerMetrics).toEqual({ EXPECTED_EFFORT: "Expected effort", CONTINGENCY: "Contingency", EXPECTED_PLUS_CONTINGENCY: "Expected effort plus contingency", COMMERCIAL_BUFFER: "Commercial buffer", QUOTED_EFFORT: "Quoted effort" });
    expect(drivers).toEqual({ ADDED_SCOPE: "New work packages", REMOVED_SCOPE: "Removed work packages", ESTIMATE_ADDED: "Estimates added", ESTIMATE_REMOVED: "Estimates removed",
      INPUT_CHANGE: "Changed estimate inputs", MODEL_CHANGE: "Updated calculation method", LOOKUP_CHANGE: "Updated reference values", OVERRIDE_CHANGE: "Changed manual adjustment",
      COMBINED_ESTIMATE_CHANGE: "Several estimate changes together", ROUNDING_ADJUSTMENT: "Rounding", STORED_VALUE_CHANGE: "Unexplained stored change",
      HISTORICAL_QUOTED_TOTAL: "Older quoted total compared as stored", UNCHANGED_VALUE: "Unchanged value" });
    expect(classifications).toEqual({ ADDED: "Added", REMOVED: "Removed", MOVED: "Moved", RENAMED: "Renamed", RENUMBERED: "Renumbered", MODIFIED: "Details changed", UNCHANGED: "Unchanged" });
    expect(estimateWords).toEqual({ ...drivers, ESTIMATE_REPLACED: "Estimate replaced", PHASE_ALLOCATION_CHANGED: "Phase allocation changed",
      COMPONENT_ADDED: "Estimate breakdown changed", COMPONENT_REMOVED: "Estimate breakdown changed", COMPONENT_VALUE_CHANGED: "Estimate breakdown changed" });
  });

  it.each(comparisonMetrics)("states project, baselines in UTC, the increase and the commercial flag for %s", metric => {
    const a = snapshot("A", [item("root", null), item("g", "root"), sameInputs("w", "1")]);
    const b = snapshot("B", [item("root", null), item("g", "root"), sameInputs("w", "2")]);
    b.baseline.createdAt = "2026-10-03T08:09:10.123Z"; b.baseline.versionLabel = "v2";
    const r = buildCustomerReport(compareBaselines(a, b, metric), options);
    expect(r).toMatchObject({ project: { code: "DEMO", name: "Synthetic domain test" }, metric: customerMetrics[metric], generatedAt: "2026-10-31T12:00:00.000Z",
      baselineA: { name: "A", versionLabel: "A", createdAt: "2026-10-02T12:00:00.000Z" }, baselineB: { name: "B", versionLabel: "v2", createdAt: "2026-10-03T08:09:10.123Z" },
      commercial: metric !== "EXPECTED_EFFORT" });
    expect(r.headline).toBe(metric === "COMMERCIAL_BUFFER" || metric === "CONTINGENCY" ? `${customerMetrics[metric]}: no change, from 0 h to 0 h.` : `${customerMetrics[metric]} increased by 1 h, from 1 h to 2 h.`);
  });

  it("joins branch paths without empty codes and excludes changed groups from work packages", () => {
    const a = snapshot("A", [item("root", null), item("g", "root"), item("h", "g", undefined, { code: null, title: "Inner" }), sameInputs("w", "1", { parentId: "h" }), sameInputs("v", "1", { code: null })]);
    const b = snapshot("B", [item("root", null), item("g", "root", undefined, { title: "Renamed group" }), item("h", "g", undefined, { code: null, title: "Inner" }), sameInputs("w", "2", { parentId: "h" }), sameInputs("v", "3", { code: null })]);
    b.changes = [{ changeSetId: "c1", code: "CR-1", reasonCode: "SCOPE", internalReason: "i", customerExplanation: null, sourceType: "MANUAL", sourceReference: null, sequence: 5, scopeItemId: "w", phaseId: null },
      { changeSetId: "c2", code: "CR-2", reasonCode: "FIX", internalReason: "i", customerExplanation: null, sourceType: "MANUAL", sourceReference: null, sequence: 6, scopeItemId: "w", phaseId: null }];
    const r = buildCustomerReport(compareBaselines(a, b), options);
    expect(r.workPackages.map(row => [row.code, row.branch, row.reasons])).toEqual([["—", "g g → g Renamed group", "No recorded reason"], ["w", "g g / Inner → g Renamed group / Inner", "CR-1 · Scope; CR-2 · Fix"]]);
    expect(r.structure).toEqual([{ before: "root root / g g", after: "root root / g Renamed group", changes: "Renamed" }]);
    const tables = customerReportTables(r);
    expect(tables.find(table => table.title === "Recorded reasons")!.rows.map(row => row[1])).toEqual(["No customer explanation recorded", "No customer explanation recorded"]);
  });

  it("lists a renumbered item as a structure change", () => {
    const a = snapshot("A", [item("root", null), item("g", "root"), sameInputs("w", "1", { code: "1.1" })]);
    const b = snapshot("B", [item("root", null), item("g", "root"), sameInputs("w", "1", { code: "1.2" })]);
    expect(buildCustomerReport(compareBaselines(a, b), options).structure).toEqual([{ before: "root root / g g / 1.1 w", after: "root root / g g / 1.2 w", changes: "Renumbered" }]);
  });

  it("notes stored-total and unexplained limitations when only some components are affected", () => {
    const bad = sameInputs("w", "1", { estimate: estimate("w", "1", { inputs: {}, quotedEffortHours: "2" }) });
    const a = snapshot("A", [item("root", null), item("g", "root"), bad, sameInputs("v", "1")]);
    const b = snapshot("B", [item("root", null), item("g", "root"), sameInputs("w", "1"), sameInputs("v", "2")]);
    a.baseline.totals.quotedEffortHours = "3.000000";
    const notes = buildCustomerReport(compareBaselines(a, b, "QUOTED_EFFORT"), options).notes;
    expect(notes).toContain("Older quoted totals are compared as saved. No breakdown of what caused those changes is available for those work packages.");
    const mixed = compareBaselines(snapshot("A", [item("root", null), item("g", "root"), sameInputs("w", "1"), sameInputs("v", "1")]),
      snapshot("B", [item("root", null), item("g", "root"), sameInputs("w", "1"), sameInputs("v", "2")]));
    expect(buildCustomerReport(mixed, options).notes).toEqual(["Some saved values changed without a recorded change to inputs, calculation method, reference values or manual adjustments, so the cause is unknown."]);
  });

  it("derives the reused-code note from any duplicated or moved code", () => {
    const coded = (id: string, code: string | null) => sameInputs(id, "1", { code });
    const notes = (a: ReturnType<typeof coded>[], b: ReturnType<typeof coded>[]) =>
      buildCustomerReport(compareBaselines(snapshot("A", [item("root", null), item("g", "root"), ...a]), snapshot("B", [item("root", null), item("g", "root"), ...b])), options).notes;
    const note = "An outline code is shared by more than one item, or points to different items in the two baselines. Names and locations are shown to tell them apart.";
    expect(notes([coded("w", null), coded("v", null)], [coded("w", null), coded("v", null)])).toEqual([]);
    expect(notes([coded("w", "1"), coded("v", "1"), coded("u", "2")], [coded("w", "3"), coded("v", "4"), coded("u", "2")])).toEqual([note]);
    expect(notes([coded("w", "1"), coded("u", "2")], [coded("v", "1"), coded("u", "2")])).toEqual([note]);
  });

  it("notes root-direct changes for added work packages and work packages without a root group", () => {
    const note = "Changed work packages directly under the project root are not part of any branch.";
    expect(buildCustomerReport(compareBaselines(snapshot("A", [item("root", null)]), snapshot("B", [item("root", null), item("w", "root", "1")])), options).notes).toContain(note);
    expect(buildCustomerReport(compareBaselines(snapshot("A", [sameInputs("w", "1", { parentId: null })]), snapshot("B", [sameInputs("w", "2", { parentId: null })])), options).notes).toContain(note);
  });

  it("omits the internal reason unless requested", () => {
    const a = snapshot("A", [item("root", null), item("g", "root"), sameInputs("w", "1")]);
    const b = snapshot("B", [item("root", null), item("g", "root"), sameInputs("w", "2")]);
    b.changes = [{ changeSetId: "c1", code: "CR-1", reasonCode: "SCOPE", internalReason: "secret", customerExplanation: "Asked", sourceType: "MANUAL", sourceReference: null, sequence: 5, scopeItemId: "w", phaseId: null }];
    const reasons = customerReportTables(buildCustomerReport(compareBaselines(a, b), options)).find(table => table.title === "Recorded reasons")!;
    expect(reasons.rows).toEqual([["CR-1 · Scope", "Asked", 1, { hours: "1.000000", signed: true }]]);
  });
});
