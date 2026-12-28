import { describe, expect, it } from "vitest";
import type { ScopeWorkspace, WorkspaceItem } from "@/contracts/scope-workspace";
import { deriveWorkspace, emptyFilters, indexWorkspace } from "./project-view";
import { displayReviewValue, reviewColumns, reviewCsv, reviewProfiles, reviewValue } from "./calculation-review";

function fixture(): ScopeWorkspace {
  const root: WorkspaceItem = { id: "root", revisionId: "r1", revisionNumber: 1, projectSequence: 2, nodeType: "GROUP", parentId: null,
    sortOrder: 0, code: "1", title: "Example", description: null, actualEffortHours: null, completionPercent: null, contractType: null, departmentId: null, discipline: null, status: null, tags: [], dimensions: [], resources: [], estimate: null,
    lastChange: { sequence: 2, changeSetId: "cs", code: null, reason: "OTHER", explanation: "Synthetic", sourceType: "SYSTEM", sourceReference: null, actorName: "Test", at: "2026-10-01" } };
  const leaf: WorkspaceItem = { ...root, id: "direct", parentId: "root", nodeType: "WORK_PACKAGE", code: "1.1", title: '=HYPERLINK("bad")', estimate: {
    id: "e1", revisionId: "er1", revisionNumber: 1, projectSequence: 2, modelFamilyKey: "direct_hours", modelName: "Direct Hours", modelVersion: "v1",
    expectedEffortHours: "0.123456", contingencyHours: "0.000000", commercialBufferHours: "0.000000", quotedEffortHours: "0.123456", warnings: [], overrideSummary: null, allocations: [],
    review: { inputs: { directEffortHours: "0.123456", commercialMode: "EFFORT_DRIVEN", commercialBufferRate: null },
      components: [{ key: "direct_hours/direct_effort", label: "Direct", hours: "0.123456" }], lookups: [], trace: {} },
  } };
  const legacy: WorkspaceItem = { ...leaf, id: "legacy", title: "Other profile", estimate: { ...leaf.estimate!, id: "e2", modelFamilyKey: "legacy_psp", modelName: "Legacy PSP", expectedEffortHours: "9.000000",
    review: { inputs: { reusePercent: "50.000000" }, components: [{ key: "legacy_psp/reuse_adjustment", label: "Reuse", hours: "-2.123456" }], lookups: [{ id: "lookup", name: "Base hours", version: "v1" }], trace: { likelyHours: "8.000000", pertExpectedHours: null } } } };
  return { project: { id: "p", code: "DEMO", name: "Synthetic", status: "ACTIVE", hidden: false, changeSequence: 2 }, sequence: 2, items: [root, leaf, legacy] };
}
describe("Estimates tab evidence", () => {
  it("orders distinct profiles by name and ignores items without estimates", () => {
    const workspace = fixture();
    expect(reviewProfiles([])).toEqual([]);
    expect(reviewProfiles([...workspace.items, workspace.items[1]!])).toEqual([{ key: "direct_hours", name: "Direct Hours" }, { key: "legacy_psp", name: "Legacy PSP" }]);
  });
  it("serializes object evidence, preserves literal text and distinguishes zero from unset", () => {
    expect(reviewValue({ hours: "0", reason: "Synthetic" })).toBe('{"hours":"0","reason":"Synthetic"}');
    expect(reviewValue(false)).toBe("false");
    expect(reviewValue(0)).toBe("0");
    expect(reviewValue(undefined)).toBe("Not set");
    expect(displayReviewValue("EFFORT_DRIVEN")).toBe("EFFORT_DRIVEN");
  });
  it("orders unknown inputs after known fields and keeps absent component and group evidence explicit", () => {
    const workspace = fixture(), direct = workspace.items[1]!, legacy = workspace.items[2]!;
    direct.estimate!.review.inputs = { zeta: "Z", sourceFormula: "1+1", alpha: "A", directEffortHours: "0.123456" };
    const index = indexWorkspace(workspace.items);
    const rows = deriveWorkspace(workspace, index, emptyFilters, index.groups).rows;
    const columns = reviewColumns(workspace.items, "direct_hours", "All");
    expect(columns.filter(c => c.kind === "input").map(c => c.key)).toEqual(["input:directEffortHours", "input:sourceFormula", "input:alpha", "input:zeta"]);
    expect(columns.find(c => c.key.startsWith("component:"))!.value(rows.find(r => r.item.id === legacy.id)!)).toBe("Not present");
    for (const c of columns.filter(c => c.kind === "input" || c.kind === "component")) expect(c.value(rows[0]!)).toBe("—");
    expect(columns.find(c => c.key === "review:status")!.value(rows[0]!)).toBe("Profile rollup");
    expect(columns.find(c => c.key === "review:lookups")!.value(rows[1]!)).toBe("No lookups");
  });
  it("renders legacy trace nulls, lookup versions, overrides and every warning", () => {
    const workspace = fixture(), legacy = workspace.items[2]!;
    legacy.estimate!.overrideSummary = "Approved replacement";
    legacy.estimate!.warnings = [{ code: "NOTICE", message: "Read this" }];
    const index = indexWorkspace(workspace.items), rows = deriveWorkspace(workspace, index, emptyFilters, index.groups).rows;
    const row = rows.find(r => r.item.id === legacy.id)!, columns = reviewColumns(workspace.items, "legacy_psp", "Results");
    expect(columns.find(c => c.key === "trace:likelyHours")!.value(row)).toBe("8.000000");
    expect(columns.find(c => c.key === "trace:pertExpectedHours")!.value(row)).toBe("Not set");
    expect(columns.find(c => c.key === "trace:likelyHours")!.value(rows[0]!)).toBe("—");
    expect(columns.find(c => c.key === "review:lookups")!.value(row)).toBe("Base hours / v1");
    expect(columns.find(c => c.key === "review:status")!.value(row)).toBe("Override: Approved replacement; NOTICE: Read this");
  });
  it("filters by stable profile key, keeps ancestors, and rolls up matching leaves once", () => {
    const workspace = fixture(); const index = indexWorkspace(workspace.items);
    const result = deriveWorkspace(workspace, index, emptyFilters, index.groups, "direct_hours");
    expect(result.rows.map(row => row.item.id)).toEqual(["root", "direct"]);
    expect(result.totals.expectedEffortHours).toBe("0.123456");
    expect(deriveWorkspace(workspace, index, emptyFilters, [], "direct_hours").rows.map(row => row.item.id)).toEqual(["root"]);
  });
  it("isolates profile inputs and preserves null, zero, signed components and all six decimals", () => {
    const workspace = fixture(); const index = indexWorkspace(workspace.items);
    const direct = deriveWorkspace(workspace, index, emptyFilters, index.groups, "direct_hours").rows[1]!;
    const inputs = reviewColumns(workspace.items, "direct_hours", "Inputs");
    expect(inputs.some(column => column.key.includes("reusePercent"))).toBe(false);
    expect(inputs.find(column => column.key === "input:commercialBufferRate")!.value(direct)).toBe("Not set");
    const result = reviewColumns(workspace.items, "direct_hours", "Results");
    expect(result.find(column => column.key === "result:expectedEffortHours")!.value(direct)).toBe("0.123456");
    expect(result.find(column => column.key === "result:contingencyHours")!.value(direct)).toBe("0.000000");
    const legacy = deriveWorkspace(workspace, index, emptyFilters, index.groups, "legacy_psp").rows[1]!;
    expect(reviewColumns(workspace.items, "legacy_psp", "Components")[0]!.value(legacy)).toBe("-2.123456");
    expect(displayReviewValue("-2.123456")).toBe("-2.123456");
    expect(displayReviewValue("0.000000")).toBe("0");
    expect(displayReviewValue("-0.000000")).toBe("0");
    expect(displayReviewValue("1234.500000")).toBe("1234.5");
    expect(displayReviewValue("0.123450")).toBe("0.12345");
    expect(result.some(column => column.key.startsWith("trace:"))).toBe(false);
  });
  it("exports the visible rows and columns with exact values, snapshot provenance, and safe CSV text", () => {
    const workspace = fixture(); const index = indexWorkspace(workspace.items);
    const rows = deriveWorkspace(workspace, index, emptyFilters, index.groups, "direct_hours").rows;
    const csv = reviewCsv(workspace, rows, reviewColumns(workspace.items, "direct_hours", "Inputs"), "direct_hours", "Inputs");
    expect(csv).toContain('"DEMO","2","direct_hours","Inputs"');
    expect(csv).toContain('"0.123456"');
    expect(csv).toContain('"\'=HYPERLINK(""bad"")"');
    expect(csv).not.toContain("Other profile");
    expect(csv.split("\r\n")).toHaveLength(4);
    workspace.items[1]!.estimate!.review.inputs.commercialBufferRate = "0.123456";
    const percentageCsv = reviewCsv(workspace, rows, reviewColumns(workspace.items, "direct_hours", "Inputs"), "direct_hours", "Inputs");
    expect(percentageCsv).toContain('"input: Commercial buffer · %"');
    expect(percentageCsv).toContain('"12.3456 %"');
    expect(workspace.items[1]!.estimate!.review.inputs.commercialBufferRate).toBe("0.123456");
  });
});

it("appends exact leaf actual effort to CSV while leaving group totals blank", () => {
  const workspace = fixture(); workspace.items[1]!.actualEffortHours = "12.500001";
  const index = indexWorkspace(workspace.items), rows = deriveWorkspace(workspace, index, emptyFilters, index.groups).rows;
  const csv = reviewCsv(workspace, rows, [], "direct_hours", "All").split("\r\n");
  expect(csv[0]).toContain('"Actual effort (work packages only) · h"');
  expect(csv[1]).toMatch(/,""$/); expect(csv[2]).toMatch(/,"12.500001"$/); expect(csv[3]).toMatch(/,""$/);
});

it("keeps completion out of the Visible rows CSV (ADR-104 decision 2)", () => {
  const workspace = fixture();
  const index = indexWorkspace(workspace.items), rows = deriveWorkspace(workspace, index, emptyFilters, index.groups).rows;
  const before = reviewCsv(workspace, rows, [], "direct_hours", "All");
  workspace.items[1]!.completionPercent = "40";
  const after = reviewCsv(workspace, deriveWorkspace(workspace, indexWorkspace(workspace.items), emptyFilters, index.groups).rows, [], "direct_hours", "All");
  expect(after).toBe(before);
  expect(after).not.toMatch(/Completion/);
});

it("labels phase-restricted expected hours and suppresses group sums for whole-WP result metrics in review columns and CSV (#1038)", () => {
  const workspace = fixture();
  const mrr = { id: "mrr", revisionId: "mrr-r1", revisionNumber: 1, name: "MRR", code: "MRR", startDate: null, finishDate: null, calendarName: null, workingDurationMinutes: "600" };
  const fat = { id: "fat", revisionId: "fat-r1", revisionNumber: 1, name: "FAT", code: "FAT", startDate: null, finishDate: null, calendarName: null, workingDurationMinutes: "600" };
  const direct = workspace.items[1]!;
  direct.estimate!.expectedEffortHours = "10.000000";
  direct.estimate!.commercialBufferHours = "2.000000";
  direct.estimate!.quotedEffortHours = "12.000000";
  direct.estimate!.allocations = [{ target: "direct_hours/direct_effort", hours: "6.000000", phase: mrr }, { target: "direct_hours/direct_effort", hours: "4.000000", phase: fat }];
  const index = indexWorkspace(workspace.items);
  const derived = deriveWorkspace(workspace, index, { ...emptyFilters, phase: ["value:mrr"] }, index.groups, "direct_hours");
  const columns = reviewColumns(workspace.items, "direct_hours", "Results", derived.phaseFilter);
  const expectedCol = columns.find(c => c.key === "result:expectedEffortHours")!;
  const quotedCol = columns.find(c => c.key === "result:quotedEffortHours")!;
  const bufferCol = columns.find(c => c.key === "result:commercialBufferHours")!;
  expect(expectedCol.label).toBe("Expected in MRR · h");
  expect(quotedCol.label).toBe("Quoted · whole WP · h");
  expect(bufferCol.label).toBe("Buffer · whole WP · h");
  // Group row sums expected phase share (6), but leaves whole-WP metrics un-summed ("—").
  expect(expectedCol.value(derived.rows[0]!)).toBe("6.000000");
  expect(quotedCol.value(derived.rows[0]!)).toBe("—");
  expect(bufferCol.value(derived.rows[0]!)).toBe("—");
  // Work-package row shows phase share for expected (6) and whole-WP values for quoted (12) and buffer (2).
  expect(expectedCol.value(derived.rows[1]!)).toBe("6.000000");
  expect(quotedCol.value(derived.rows[1]!)).toBe("12.000000");
  expect(bufferCol.value(derived.rows[1]!)).toBe("2.000000");
  const csv = reviewCsv(workspace, derived.rows, columns, "direct_hours", "Results");
  expect(csv).toContain('"result: Expected in MRR · h"');
  expect(csv).toContain('"result: Quoted · whole WP · h"');
  expect(csv).toContain('"6.000000"');
});

it("marks every input, component and trace column label as whole WP under a phase filter (#1038)", () => {
  const workspace = fixture();
  const mrr = { id: "mrr", revisionId: "mrr-r1", revisionNumber: 1, name: "MRR", code: "MRR", startDate: null, finishDate: null, calendarName: null, workingDurationMinutes: "600" };
  const legacy = workspace.items[2]!;
  legacy.estimate!.allocations = [{ target: "legacy_psp/selected_expected_effort", hours: "9.000000", phase: mrr }];
  const index = indexWorkspace(workspace.items);
  const { phaseFilter } = deriveWorkspace(workspace, index, { ...emptyFilters, phase: ["value:mrr"] }, index.groups, "legacy_psp");

  const components = reviewColumns(workspace.items, "legacy_psp", "Components", phaseFilter).filter(c => c.kind === "component");
  expect(components.length).toBeGreaterThan(0);
  for (const column of components) expect(column.label).toMatch(/ · whole WP · h$/);

  const all = reviewColumns(workspace.items, "legacy_psp", "All", phaseFilter);
  for (const column of all.filter(c => c.kind === "input" || c.key.startsWith("trace:"))) {
    expect(column.label).toContain("whole WP");
  }
});
