import { describe, expect, it } from "vitest";
import type { ScopeWorkspace, WorkspaceItem } from "@/contracts/scope-workspace";
import { checklistSelection, deriveWorkspace, emptyFilters, filterOptions, formatExactHours, formatHalfHours, hasColumnFilters, hasNonPhaseFilters, isFiltered, phaseFilterSummary, staleTokens, type WorkspaceFilters, formatHoursDisplay, formatHours, formatPercent, formatUnits, indexWorkspace } from "./project-view";

function item(id: string, parentId: string | null, hours: string | null, patch: Partial<WorkspaceItem> = {}): WorkspaceItem {
  return { id, revisionId: `${id}-r1`, revisionNumber: 1, projectSequence: 2, parentId, sortOrder: 0, nodeType: id === "root" || id === "group" ? "GROUP" : "WORK_PACKAGE",
    code: id, title: id, description: null, actualEffortHours: null, completionPercent: null, contractType: null, departmentId: null, discipline: null, status: null, tags: [], dimensions: [], resources: [],
    estimate: hours === null ? null : { id: `e-${id}`, revisionId: `er-${id}`, revisionNumber: 1, projectSequence: 2,
      expectedEffortHours: hours, contingencyHours: "0", commercialBufferHours: "0", quotedEffortHours: hours,
      modelName: "Direct", modelVersion: "test", modelFamilyKey: "direct_hours", review: { inputs: {}, components: [], lookups: [], trace: {} }, warnings: [], overrideSummary: null, allocations: [] },
    lastChange: { sequence: 2, changeSetId: "cs", code: null, reason: "OTHER", explanation: "fixture", sourceType: "SYSTEM", sourceReference: null, actorName: "test", at: "2026-09-30T00:00:00.000Z" }, ...patch };
}
function fixture(): ScopeWorkspace {
  return { project: { id: "project", code: "test", name: "test", status: "ACTIVE", hidden: false, changeSequence: 2 }, sequence: 2,
    items: [item("root", null, null), item("group", "root", null, { title: "Robotic cell" }),
      item("a", "group", "0.1", { title: "PLC interface", tags: [{ id: "mvp", name: "1", category: "legacy_mvp" }, { id: "option", name: "Option", category: "FEATURE" }] }),
      item("b", "group", "0.2", { discipline: "PLC" }), item("missing", "root", null)] };
}
describe("Daily workspace hierarchy, filters, and exact totals", () => {
  it("filters both a selected contract type and older work packages without one", () => {
    const workspace = fixture();
    workspace.items[2]!.contractType = "FIXED_PRICE";
    const index = indexWorkspace(workspace.items);
    const matching = (token: string) => deriveWorkspace(workspace, index, { ...emptyFilters, contractType: [token] }, index.groups).matching.map(row => row.id);
    expect(matching("value:FIXED_PRICE")).toEqual(["a"]);
    expect(matching("unassigned")).toEqual(["b", "missing"]);
  });

  it("keeps an empty project and empty group explicit without inventing missing work packages", () => {
    const workspace = fixture(); workspace.items = [];
    expect(deriveWorkspace(workspace, indexWorkspace([]), emptyFilters, [])).toMatchObject({ rows: [], matching: [], missing: 0, workPackageCount: 0, fteBuckets: [], totals: { expectedEffortHours: "0.000000", quotedEffortHours: "0.000000" } });
    workspace.items = [item("root", null, null)];
    expect(deriveWorkspace(workspace, indexWorkspace(workspace.items), emptyFilters, [])).toMatchObject({ rows: [{ missing: 0, workPackages: 0 }], missing: 0 });
  });

  it("normalizes Unicode search and returns zero matching totals when all leaves are excluded", () => {
    const workspace = fixture(), index = indexWorkspace(workspace.items);
    expect(deriveWorkspace(workspace, index, { ...emptyFilters, search: "  ＰＬＣ ＩＮＴＥＲＦＡＣＥ  " }, index.groups).matching.map(i => i.id)).toEqual(["a"]);
    expect(deriveWorkspace(workspace, index, { ...emptyFilters, search: "absent" }, index.groups)).toMatchObject({ rows: [], matching: [], missing: 0, totals: { expectedEffortHours: "0.000000" } });
  });

  it.each(["warnings", "ready"])("selects %s estimates and rolls warning counts up once per owner", validation => {
    const workspace = fixture();
    workspace.items[2]!.estimate!.warnings = [{ code: "ONE", message: "One" }, { code: "TWO", message: "Two" }];
    const index = indexWorkspace(workspace.items), view = deriveWorkspace(workspace, index, { ...emptyFilters, validation: [validation] }, index.groups);
    expect(view.matching.map(i => i.id)).toEqual(validation === "warnings" ? ["a"] : ["b"]);
    expect(view.rows[0]?.warnings).toBe(validation === "warnings" ? 1 : 0);
  });

  it("applies machine, resource, phase and status filters together using stable values", () => {
    const workspace = fixture();
    const phase = { id: "phase", revisionId: "phase-r1", revisionNumber: 1, name: "Design", code: null, startDate: null, finishDate: null, calendarName: null, workingDurationMinutes: "60" };
    const a = workspace.items[2]!;
    a.dimensions = [{ id: "d", key: "MACHINE", name: "Machine", valueId: "machine-a", valueKey: "a", label: "A" }];
    a.resources = [{ resourceTypeId: "plc", name: "PLC", assignmentUnits: "1.5", phase, resourceDemandHours: "1.5" }];
    a.estimate!.allocations = [{ target: "effort", hours: "0.1", phase }];
    a.status = "READY";
    const index = indexWorkspace(workspace.items);
    const view = deriveWorkspace(workspace, index, { ...emptyFilters, machine: ["value:machine-a"], resource: ["value:plc"], phase: ["value:phase"], status: ["value:READY"] }, index.groups);
    expect(view.matching.map(i => i.id)).toEqual(["a"]);
    expect(view.fteBuckets[0]).toMatchObject({ assignmentUnits: "1.5000", resourceDemandHours: "1.500000" });
  });
  it("sums each leaf once and marks missing estimates in every affected ancestor", () => {
    const workspace = fixture(); const index = indexWorkspace(workspace.items);
    const view = deriveWorkspace(workspace, index, emptyFilters, index.groups);
    expect(view.totals.expectedEffortHours).toBe("0.300000");
    expect(view.rows[0]).toMatchObject({ missing: 1, workPackages: 3 });
    expect(view.rows.find(row => row.item.id === "group")?.missing).toBe(0);
    expect(view.missing).toBe(1);
  });
  it("preserves ancestor context and uses matching leaves for filtered rollups", () => {
    const workspace = fixture(); const index = indexWorkspace(workspace.items);
    const view = deriveWorkspace(workspace, index, { ...emptyFilters, search: "PLC interface" }, index.groups);
    expect(view.rows.map(row => row.item.id)).toEqual(["root", "group", "a"]);
    expect(view.totals.expectedEffortHours).toBe("0.100000");
    expect(deriveWorkspace(workspace, index, { ...emptyFilters, search: "robotic cell" }, index.groups).matching).toHaveLength(2);
  });
  it("honors literal imported feature markers and explicit unassigned values", () => {
    const workspace = fixture(); const index = indexWorkspace(workspace.items);
    expect(deriveWorkspace(workspace, index, { ...emptyFilters, feature: ["value:mvp"] }, index.groups).matching.map(item => item.id)).toEqual(["a"]);
    expect(deriveWorkspace(workspace, index, { ...emptyFilters, feature: ["unassigned"] }, index.groups).matching.map(item => item.id)).toEqual(["b", "missing"]);
    expect(deriveWorkspace(workspace, index, { ...emptyFilters, discipline: ["unassigned"], validation: ["missing"] }, index.groups).matching.map(item => item.id)).toEqual(["missing"]);
  });
  it("counts empty arrays as unfiltered everywhere (ADR-075 §6)", () => {
    const workspace = fixture(), index = indexWorkspace(workspace.items);
    const empty: WorkspaceFilters = { search: "", machine: [], feature: [], discipline: [], contractType: [], resource: [], phase: [], status: [], validation: [], estimate: [] };
    expect(isFiltered(empty)).toBe(false); expect(hasColumnFilters(empty)).toBe(false);
    expect(isFiltered({ ...empty, search: "   " })).toBe(false);
    expect(isFiltered({ ...empty, search: "plc" })).toBe(true); expect(hasColumnFilters({ ...empty, search: "plc" })).toBe(false);
    expect(isFiltered({ ...empty, estimate: ["none"] })).toBe(true);
    const view = deriveWorkspace(workspace, index, empty, index.groups);
    expect(view.filtered).toBe(false);
    expect(view.matching.map(i => i.id)).toEqual(["a", "b", "missing"]);
    expect(view.rows.map(row => row.item.id)).toEqual(["root", "group", "a", "b", "missing"]);
  });
  it("ORs tokens within a filter and ANDs filters with each other and with search", () => {
    const workspace = fixture();
    workspace.items[3]!.status = "Planned"; workspace.items[4]!.discipline = "Mechanical"; workspace.items[4]!.status = "Done";
    const index = indexWorkspace(workspace.items), ids = (filters: Partial<WorkspaceFilters>) => deriveWorkspace(workspace, index, { ...emptyFilters, ...filters }, index.groups).matching.map(i => i.id);
    expect(ids({ discipline: ["value:PLC"] })).toEqual(["b"]);
    expect(ids({ discipline: ["value:PLC", "value:Mechanical"] })).toEqual(["b", "missing"]);
    expect(ids({ discipline: ["value:PLC", "unassigned"] })).toEqual(["a", "b"]);
    expect(ids({ discipline: ["value:PLC", "value:Mechanical"], status: ["value:Done"] })).toEqual(["missing"]);
    expect(ids({ discipline: ["value:PLC", "value:Mechanical"], validation: ["ready", "warnings"] })).toEqual(["b"]);
    expect(ids({ discipline: ["value:PLC", "value:Mechanical"], search: "missing" })).toEqual(["missing"]);
    expect(ids({ status: ["unassigned"] })).toEqual(["a"]);
  });
  it("keeps single-value behaviour as the one-token case", () => {
    const workspace = fixture(), index = indexWorkspace(workspace.items);
    for (const [key, token, expected] of [["feature", "value:option", ["a"]], ["feature", "unassigned", ["b", "missing"]], ["validation", "missing", ["missing"]], ["validation", "ready", ["a", "b"]]] as const)
      expect(deriveWorkspace(workspace, index, { ...emptyFilters, [key]: [token] }, index.groups).matching.map(i => i.id), `${key}=${token}`).toEqual(expected);
  });
  it("offers and matches Unassigned for the six assignment and classification filters only", () => {
    const workspace = fixture(), index = indexWorkspace(workspace.items), options = filterOptions(workspace.items);
    for (const key of ["machine", "feature", "discipline", "resource", "phase", "status"] as const) {
      expect(options[key][0], key).toEqual({ token: "unassigned", label: "Unassigned" });
      expect(deriveWorkspace(workspace, index, { ...emptyFilters, [key]: ["unassigned"] }, index.groups).matching.length, key).toBeGreaterThan(0);
    }
    expect(options.validation.map(choice => choice.token)).toEqual(["ready", "missing", "warnings"]);
    expect(options.estimate.map(choice => choice.token)).toEqual(["none", "direct"]);
    for (const key of ["validation", "estimate"] as const) expect(deriveWorkspace(workspace, index, { ...emptyFilters, [key]: ["unassigned"] }, index.groups).matching, key).toEqual([]);
  });
  it("filters Estimate None and Direct on leaves; Direct covers any stored estimate including Legacy PSP", () => {
    const workspace = fixture();
    workspace.items[3]!.estimate!.modelFamilyKey = "legacy_psp"; workspace.items[3]!.estimate!.modelName = "Legacy PSP";
    const index = indexWorkspace(workspace.items), ids = (estimate: string[]) => deriveWorkspace(workspace, index, { ...emptyFilters, estimate }, index.groups).matching.map(i => i.id);
    expect(ids(["none"])).toEqual(["missing"]);
    expect(ids(["direct"])).toEqual(["a", "b"]);
    expect(ids(["none", "direct"])).toEqual(["a", "b", "missing"]);
    // Groups are never matched on their own values: they only appear as ancestors of matches.
    const view = deriveWorkspace(workspace, index, { ...emptyFilters, estimate: ["none"] }, index.groups);
    expect(view.rows.map(row => row.item.id)).toEqual(["root", "missing"]);
  });
  it("derives checklist values from all leaves without cascading from other filters", () => {
    const workspace = fixture();
    workspace.items[1]!.discipline = "Group-only"; workspace.items[4]!.discipline = "Mechanical";
    workspace.items[2]!.tags.push({ id: "old", name: "Old", category: "FEATURE", lifecycleState: "RETIRED" });
    const options = filterOptions(workspace.items);
    expect(options.discipline).toEqual([{ token: "unassigned", label: "Unassigned" }, { token: "value:Mechanical", label: "Mechanical" }, { token: "value:PLC", label: "PLC" }]);
    expect(options.feature.map(choice => choice.label)).toEqual(["Unassigned", "1", "Old · Retired", "Option"]);
    // A filtered view (one discipline) still offers every discipline.
    const index = indexWorkspace(workspace.items);
    const filtered = deriveWorkspace(workspace, index, { ...emptyFilters, discipline: ["value:PLC"] }, index.groups);
    expect(filterOptions(workspace.items)).toEqual(options);
    expect(filtered.matching.map(i => i.id)).toEqual(["b"]);
  });
  it("stores every offered value checked as unfiltered, rejects an empty checklist and keeps stale tokens otherwise", () => {
    const offered = [{ token: "unassigned", label: "Unassigned" }, { token: "value:A", label: "A" }, { token: "value:B", label: "B" }];
    expect(checklistSelection(["value:B", "unassigned", "value:A"], offered)).toEqual([]);
    expect(checklistSelection([], offered)).toBeNull();
    expect(checklistSelection(["value:B", "unassigned"], offered)).toEqual(["unassigned", "value:B"]);
    // Every offered value checked is unfiltered even when a stale token is checked too (Select all after a refresh).
    expect(checklistSelection(["value:gone", "value:A", "value:B", "unassigned"], offered)).toEqual([]);
    // Otherwise a stale token is kept until the user removes it.
    expect(checklistSelection(["value:gone", "value:A"], offered)).toEqual(["value:A", "value:gone"]);
    expect(checklistSelection(["value:gone"], offered)).toEqual(["value:gone"]);
    expect(staleTokens(["value:gone", "value:A"], offered)).toEqual(["value:gone"]);
    expect(staleTokens([], offered)).toEqual([]);
  });
  it("keeps collapsed branches out of the DOM without changing matching totals", () => {
    const workspace = fixture(); const index = indexWorkspace(workspace.items);
    const view = deriveWorkspace(workspace, index, emptyFilters, ["root"]);
    expect(view.rows.map(row => row.item.id)).toEqual(["root", "group", "missing"]);
    expect(view.totals.expectedEffortHours).toBe("0.300000");
  });
  it("groups resolved FTE by stable phase and excludes qualitative requirements from demand", () => {
    const workspace = fixture(); const phase = { id: "phase", revisionId: "phase-r1", revisionNumber: 1, name: "Implementation", code: null, startDate: null, finishDate: null, calendarName: null, workingDurationMinutes: "600" };
    workspace.items[2]!.resources = [{ resourceTypeId: "plc", name: "PLC", assignmentUnits: "2", phase, resourceDemandHours: "20" }, { resourceTypeId: "sw", name: "SW", assignmentUnits: null, phase: null, resourceDemandHours: null }];
    workspace.items[3]!.resources = [{ resourceTypeId: "plc", name: "PLC", assignmentUnits: "0.2", phase, resourceDemandHours: "2" }];
    const index = indexWorkspace(workspace.items); const view = deriveWorkspace(workspace, index, emptyFilters, index.groups);
    expect(view.fteBuckets).toHaveLength(1);
    expect(view.fteBuckets[0]).toMatchObject({ assignmentUnits: "2.2000", resourceDemandHours: "22.000000" });
  });
});

describe("exact and rounded workspace display", () => {
  it("groups large signed values and preserves all significant digits in exact display", () => {
    expect(formatHours("-12345.55")).toBe("-12 345.6");
    expect(formatHours("12345", 0)).toBe("12 345");
    expect(formatExactHours("-12345.123456")).toBe("-12 345.123456");
    expect(formatExactHours("12345.120000", false)).toBe("12345.12");
    expect(formatExactHours("-0.000000")).toBe("0");
  });
  it("rounds staffing totals up to the next half hour with one decimal (#988)", () => {
    expect(formatHalfHours("41588.176668")).toBe("41 588.5");
    expect(formatHalfHours("0.2499")).toBe("0.5");
    expect(formatHalfHours("12.5")).toBe("12.5");
    expect(formatHalfHours("12.74")).toBe("13.0");
    expect(formatHalfHours("0")).toBe("0.0");
  });
  it("formats independent units above 100% and rounds HALF_UP without binary arithmetic", () => {
    expect(formatUnits("1.23445")).toBe("1.2345");
    expect(formatPercent("1.25005")).toBe("125.01%");
    expect(formatPercent("0")).toBe("0%");
  });
});

describe("Scope tab quoted effort", () => {
  it("sums quoted leaf results exactly with the same coverage and filter context as expected", () => {
    const workspace = fixture();
    workspace.items.find(item => item.id === "a")!.estimate!.quotedEffortHours = "0.110001";
    workspace.items.find(item => item.id === "b")!.estimate!.quotedEffortHours = "0.220002";
    const index = indexWorkspace(workspace.items), view = deriveWorkspace(workspace, index, emptyFilters, index.groups);
    expect(view.totals).toMatchObject({ expectedEffortHours: "0.300000", quotedEffortHours: "0.330003" });
    expect(view.rows[0]).toMatchObject({ missing: 1, totals: { quotedEffortHours: "0.330003" } });
    expect(view.rows.find(row => row.item.id === "group")).toMatchObject({ missing: 0, totals: { quotedEffortHours: "0.330003" } });
    expect(view.rows.find(row => row.item.id === "missing")).toMatchObject({ missing: 1 });
    const filtered = deriveWorkspace(workspace, index, { ...emptyFilters, search: "PLC interface" }, index.groups);
    expect(filtered.totals.quotedEffortHours).toBe("0.110001"); expect(filtered.missing).toBe(0);
  });
});

it.each([["12.5", "12.5"], ["12.000000", "12"], ["41.666667", "41.666667"], ["-0.000001", "-0.000001"], ["1000.010000", "1000.01"]])("displays %s hours exactly without trailing zeros (#925)", (value, expected) => {
  expect(formatHoursDisplay(value!, false)).toBe(expected);
});

describe("recorded actual effort stays separate from estimate totals", () => {
  it("distinguishes none, partial, zero and fully recorded totals and respects filters", () => {
    const workspace = fixture(), index = indexWorkspace(workspace.items);
    const view = (search = "") => deriveWorkspace(workspace, index, { ...emptyFilters, search }, index.groups);
    const expected = view().totals;
    expect(view().rows[0]!.actual).toEqual({ hours: "0", recorded: 0, missing: 3 });
    workspace.items[2]!.actualEffortHours = "12.500001";
    expect(view().rows[0]!.actual).toEqual({ hours: "12.500001", recorded: 1, missing: 2 });
    expect(view("PLC interface").rows[0]!.actual).toEqual({ hours: "12.500001", recorded: 1, missing: 0 });
    workspace.items[3]!.actualEffortHours = "0"; workspace.items[4]!.actualEffortHours = "1.2";
    expect(view().rows[0]!.actual).toEqual({ hours: "13.700001", recorded: 3, missing: 0 });
    expect(view().totals).toEqual(expected);
  });
});

describe("phase filter restricts expected hours to selected phases (#1038)", () => {
  it("shows only the selected phase share for a 60%/40% split and full hours when both phases are selected", () => {
    const workspace = fixture();
    const mrr = { id: "mrr", revisionId: "mrr-r1", revisionNumber: 1, name: "MRR", code: "MRR", startDate: null, finishDate: null, calendarName: null, workingDurationMinutes: "600" };
    const fat = { id: "fat", revisionId: "fat-r1", revisionNumber: 1, name: "FAT", code: "FAT", startDate: null, finishDate: null, calendarName: null, workingDurationMinutes: "600" };
    const a = workspace.items.find(row => row.id === "a")!;
    a.estimate!.expectedEffortHours = "10.000000";
    a.estimate!.commercialBufferHours = "2.000000";
    a.estimate!.quotedEffortHours = "12.000000";
    a.estimate!.allocations = [{ target: "direct_hours/direct_effort", hours: "6.000000", phase: mrr }, { target: "direct_hours/direct_effort", hours: "4.000000", phase: fat }];
    const b = workspace.items.find(row => row.id === "b")!;
    b.estimate!.expectedEffortHours = "5.500000";
    b.estimate!.quotedEffortHours = "5.500000";
    b.estimate!.allocations = [{ target: "direct_hours/direct_effort", hours: "5.500000", phase: fat }];
    const index = indexWorkspace(workspace.items);

    const onlyMrr = deriveWorkspace(workspace, index, { ...emptyFilters, phase: ["value:mrr"] }, index.groups);
    expect(onlyMrr.rows.find(row => row.item.id === "a")?.totals.expectedEffortHours).toBe("6.000000");
    expect(onlyMrr.rows.find(row => row.item.id === "group")?.totals.expectedEffortHours).toBe("6.000000");
    expect(onlyMrr.totals.expectedEffortHours).toBe("6.000000");

    const onlyFat = deriveWorkspace(workspace, index, { ...emptyFilters, phase: ["value:fat"] }, index.groups);
    expect(onlyFat.rows.find(row => row.item.id === "a")?.totals.expectedEffortHours).toBe("4.000000");
    expect(onlyFat.rows.find(row => row.item.id === "b")?.totals.expectedEffortHours).toBe("5.500000");
    expect(onlyFat.rows.find(row => row.item.id === "group")?.totals.expectedEffortHours).toBe("9.500000");
    expect(onlyFat.totals.expectedEffortHours).toBe("9.500000");

    const both = deriveWorkspace(workspace, index, { ...emptyFilters, phase: ["value:mrr", "value:fat"] }, index.groups);
    expect(both.rows.find(row => row.item.id === "a")?.totals.expectedEffortHours).toBe("10.000000");
    expect(both.rows.find(row => row.item.id === "group")?.totals.expectedEffortHours).toBe("15.500000");
    expect(both.totals.expectedEffortHours).toBe("15.500000");
    expect(onlyMrr.phaseFilter?.label).toBe("in MRR");
    expect(both.phaseFilter?.label).toBe("in 2 phases");
  });

  it("keeps resource-only matches visible with 0 h, preserves exact decimals under combined filters, and filters FTE demand to selected phases", () => {
    const workspace = fixture();
    const mrr = { id: "mrr", revisionId: "mrr-r1", revisionNumber: 1, name: "MRR", code: "MRR", startDate: null, finishDate: null, calendarName: null, workingDurationMinutes: "600" };
    const fat = { id: "fat", revisionId: "fat-r1", revisionNumber: 1, name: "FAT", code: "FAT", startDate: null, finishDate: null, calendarName: null, workingDurationMinutes: "600" };
    const a = workspace.items.find(row => row.id === "a")!;
    a.discipline = "PLC";
    a.actualEffortHours = "4.5";
    a.estimate!.expectedEffortHours = "0.300000";
    a.estimate!.commercialBufferHours = "0.060000";
    a.estimate!.quotedEffortHours = "0.360000";
    a.estimate!.allocations = [{ target: "direct_hours/direct_effort", hours: "0.100001", phase: mrr }, { target: "direct_hours/direct_effort", hours: "0.199999", phase: fat }];
    a.resources = [
      { resourceTypeId: "plc", name: "PLC", assignmentUnits: "0.5", phase: mrr, resourceDemandHours: "5" },
      { resourceTypeId: "sw", name: "SW", assignmentUnits: "1.0", phase: fat, resourceDemandHours: "10" },
    ];
    const b = workspace.items.find(row => row.id === "b")!;
    b.actualEffortHours = "2.0";
    b.estimate!.expectedEffortHours = "8.000000";
    b.estimate!.quotedEffortHours = "9.600000";
    b.estimate!.allocations = [{ target: "direct_hours/direct_effort", hours: "8.000000", phase: fat }];
    b.resources = [{ resourceTypeId: "plc", name: "PLC", assignmentUnits: "0.25", phase: mrr, resourceDemandHours: "2.5" }];
    const missing = workspace.items.find(row => row.id === "missing")!;
    missing.discipline = "PLC";
    missing.resources = [{ resourceTypeId: "plc", name: "PLC", assignmentUnits: "0.25", phase: mrr, resourceDemandHours: "2.5" }];
    const index = indexWorkspace(workspace.items);

    const view = deriveWorkspace(workspace, index, { ...emptyFilters, phase: ["value:mrr"], discipline: ["value:PLC"] }, index.groups);
    expect(view.matching.map(row => row.id)).toEqual(["a", "b", "missing"]);
    expect(view.rows.find(row => row.item.id === "a")).toMatchObject({
      phaseMatch: "allocated",
      totals: { expectedEffortHours: "0.100001", commercialBufferHours: "0.060000", quotedEffortHours: "0.360000" },
      actual: { hours: "4.5", recorded: 1, missing: 0 },
    });
    expect(view.rows.find(row => row.item.id === "b")).toMatchObject({
      phaseMatch: "resource-only",
      totals: { expectedEffortHours: "0.000000", quotedEffortHours: "9.600000" },
      actual: { hours: "2", recorded: 1, missing: 0 },
    });
    expect(view.rows.find(row => row.item.id === "missing")).toMatchObject({ phaseMatch: "no-estimate", missing: 1 });
    // Group rows sum only phase-allocated expected effort; un-split quoted and actual are not summed into phase totals.
    expect(view.rows.find(row => row.item.id === "group")).toMatchObject({
      totals: { expectedEffortHours: "0.100001", commercialBufferHours: "0.000000", quotedEffortHours: "0.000000" },
      actual: { hours: "0", recorded: 0, missing: 0 },
    });
    expect(view.totals).toMatchObject({ expectedEffortHours: "0.100001", quotedEffortHours: "0.000000" });
    // FTE demand counts only the selected phase (MRR: 0.5 + 0.25 + 0.25 = 1.0), excluding FAT's 1.0 FTE.
    expect(view.fteBuckets).toHaveLength(1);
    expect(view.fteBuckets[0]).toMatchObject({ phaseId: "mrr", resourceTypeId: "plc", assignmentUnits: "1.0000", resourceDemandHours: "10.000000" });
    // Search narrows further and keeps group sum equal to the remaining matching row.
    const searched = deriveWorkspace(workspace, index, { ...emptyFilters, phase: ["value:mrr"], discipline: ["value:PLC"], search: "PLC interface" }, index.groups);
    expect(searched.matching.map(row => row.id)).toEqual(["a"]);
    expect(searched.rows.find(row => row.item.id === "group")?.totals.expectedEffortHours).toBe("0.100001");
    expect(searched.totals.expectedEffortHours).toBe("0.100001");
  });

  it("handles unassigned-only, mixed phase+unassigned, stale phase tokens, and non-phase filter detection", () => {
    const workspace = fixture();
    const mrr = { id: "mrr", revisionId: "mrr-r1", revisionNumber: 1, name: "MRR", code: "MRR", startDate: null, finishDate: null, calendarName: null, workingDurationMinutes: "600" };
    const fat = { id: "fat", revisionId: "fat-r1", revisionNumber: 1, name: "FAT", code: "FAT", startDate: null, finishDate: null, calendarName: null, workingDurationMinutes: "600" };
    const a = workspace.items.find(row => row.id === "a")!;
    a.estimate!.expectedEffortHours = "10.000000";
    a.estimate!.allocations = [{ target: "direct_hours/direct_effort", hours: "6.000000", phase: mrr }, { target: "direct_hours/direct_effort", hours: "4.000000", phase: fat }];
    // b has no allocations and no resources (unassigned).
    const b = workspace.items.find(row => row.id === "b")!;
    b.estimate!.expectedEffortHours = "3.250000";
    b.estimate!.quotedEffortHours = "3.250000";
    const index = indexWorkspace(workspace.items);

    // Unassigned-only does not activate phase-share restriction.
    const unassignedOnly = deriveWorkspace(workspace, index, { ...emptyFilters, phase: ["unassigned"] }, index.groups);
    expect(unassignedOnly.phaseFilter).toBeNull();
    expect(unassignedOnly.totals.expectedEffortHours).toBe("3.250000");
    expect(unassignedOnly.totals.quotedEffortHours).toBe("3.250000");

    // Mixed phase + unassigned sums MRR share of a (6) + full unallocated effort of b (3.25) = 9.25.
    const mixed = deriveWorkspace(workspace, index, { ...emptyFilters, phase: ["unassigned", "value:mrr"] }, index.groups);
    expect(mixed.phaseFilter?.label).toBe("in MRR + Unassigned");
    expect(mixed.rows.find(row => row.item.id === "a")?.phaseMatch).toBe("allocated");
    expect(mixed.rows.find(row => row.item.id === "b")?.phaseMatch).toBe("unassigned");
    expect(mixed.totals.expectedEffortHours).toBe("9.250000");

    // Stale phase token falls back cleanly without exposing a raw id.
    expect(phaseFilterSummary(workspace.items, ["value:deleted-uuid"])?.label).toBe("in 1 phase");
    expect(hasNonPhaseFilters({ ...emptyFilters, phase: ["value:mrr"] })).toBe(false);
    expect(hasNonPhaseFilters({ ...emptyFilters, phase: ["value:mrr"], search: "a" })).toBe(true);
    expect(hasNonPhaseFilters({ ...emptyFilters, phase: ["value:mrr"], discipline: ["value:PLC"] })).toBe(true);
  });
});
