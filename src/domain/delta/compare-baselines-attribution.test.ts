import { describe, expect, it } from "vitest";

import type { BaselineChangeContext, BaselineScopeItem } from "@/contracts/baseline-delta";
import type { WorkspaceResource } from "@/contracts/scope-workspace";
import { compareBaselines } from "./compare-baselines";
import { component, estimate, item, phase, snapshot } from "./comparison-fixtures";

// Exact attribution rules found untested by mutation testing (task 5). Every case uses
// stored values only; nothing is recalculated.
const change = (sequence: number, patch: Partial<BaselineChangeContext> = {}): BaselineChangeContext => ({
  changeSetId: `cs-${sequence}`, code: `CS-${sequence}`, reasonCode: "SCOPE", internalReason: `internal ${sequence}`,
  customerExplanation: null, sourceType: "MANUAL", sourceReference: null, sequence, scopeItemId: "w", phaseId: null, ...patch,
});
const machine = (valueId: string, label: string, key = "Machine") => ({ id: `dim-${key}`, key, name: key, valueId, valueKey: valueId, label });
const pair = (a: BaselineScopeItem[], b: BaselineScopeItem[]) => [snapshot("A", [item("root", null), ...a]), snapshot("B", [item("root", null), ...b])] as const;

describe("baseline comparison project isolation", () => {
  it.each([
    ["the B project", (b: ReturnType<typeof pair>[1]) => { b.project = { ...b.project, id: "other" }; b.baseline.projectId = "other"; }],
    ["the A baseline's project", (_b: ReturnType<typeof pair>[1], a: ReturnType<typeof pair>[0]) => { a.baseline.projectId = "other"; }],
    ["the B baseline's project", (b: ReturnType<typeof pair>[1]) => { b.baseline.projectId = "other"; }],
  ] as const)("rejects a comparison when %s differs", (_label, corrupt) => {
    const [a, b] = pair([item("w", "root", "1")], [item("w", "root", "1")]);
    corrupt(b, a);
    expect(() => compareBaselines(a, b)).toThrow("Baselines must belong to the same project.");
  });
});

describe("baseline comparison change context window", () => {
  it("keeps exactly the changes after A and through B, once, in either direction", () => {
    const [a, b] = pair([item("w", "root", "1")], [item("w", "root", "2")]);
    a.changes = [change(1), change(5)];
    b.changes = [change(1), change(5), change(10), change(11), change(7, { scopeItemId: null, phaseId: "p" })];
    for (const [before, after] of [[a, b], [b, a]] as const) {
      const c = compareBaselines(before, after);
      expect(c.changeContext.map(row => row.sequence)).toEqual([5, 10, 7]);
      expect(c.legs.map(leg => leg.changeSetIds)).toEqual([["cs-5", "cs-10"], ["cs-5", "cs-10"]]);
      expect(c.summaries.changeSets.map(row => [row.id, row.label, row.note, row.mode, row.legIds.length])).toEqual([
        ["cs-5", "CS-5 · SCOPE", "internal 5", "NON_ADDITIVE", 2], ["cs-10", "CS-10 · SCOPE", "internal 10", "NON_ADDITIVE", 2],
        ["cs-7", "CS-7 · SCOPE", "internal 7", "NON_ADDITIVE", 0],
      ]);
    }
  });

  it("names a Change Set by identity without a code and prefers the customer explanation", () => {
    const [a, b] = pair([item("w", "root", "1")], [item("w", "root", "2")]);
    b.changes = [change(4, { code: null, customerExplanation: "Customer text" })];
    expect(compareBaselines(a, b).summaries.changeSets[0]).toMatchObject({ label: "cs-4 · SCOPE", note: "Customer text" });
  });

  it("keeps separate rows for one Change Set touching different scope and phases", () => {
    const [a, b] = pair([item("w", "root", "1"), item("v", "root", "1")], [item("w", "root", "2"), item("v", "root", "1")]);
    b.changes = [change(4), change(4, { scopeItemId: "v" }), change(4, { scopeItemId: null, phaseId: "p" }), change(4, { scopeItemId: null, phaseId: "q" })];
    const c = compareBaselines(a, b);
    expect(c.changeContext).toHaveLength(4);
    expect(c.summaries.changeSets).toHaveLength(1);
    expect(c.legs.find(leg => leg.scopeItemId === "v")!.changeSetIds).toEqual(["cs-4"]);
  });
});

describe("baseline comparison estimate change labels", () => {
  const base = (patch: Parameters<typeof estimate>[2] = {}) => estimate("w", "3", {
    components: [component("x/a", "1"), component("x/b", "2")], ...patch,
  });

  it.each([
    ["array element boundaries", [12, 3], [1, 23]],
    ["arrays and objects with numeric keys", [12, 3], { "0": 12, "1": 3 }],
  ] as const)("distinguishes %s when classifying estimate input changes", (_label, before, after) => {
    const [a, b] = pair(
      [item("w", "root", "3", { estimate: base({ inputs: { quantities: before } }) })],
      [item("w", "root", "3", { estimate: base({ revisionId: "estimate-w-r2", inputs: { quantities: after } }) })],
    );
    const c = compareBaselines(a, b);
    expect(c.items.find(row => row.scopeItemId === "w")!.estimateChanges).toEqual(["INPUT_CHANGE"]);
    expect(c.components.map(row => row.causes)).toEqual([["INPUT_CHANGE"], ["INPUT_CHANGE"]]);
    expect(c.delta).toBe("0.000000");
    expect(c.reconciled).toBe(true);
  });

  it("reports no estimate change for unchanged groups and identical estimates with several components", () => {
    const [a, b] = pair([item("g", "root"), item("w", "g", "3", { estimate: base() })], [item("g", "root"), item("w", "g", "3", { estimate: base() })]);
    const c = compareBaselines(a, b);
    expect(c.items.map(row => [row.scopeItemId, row.classifications, row.estimateChanges])).toEqual([
      ["root", ["UNCHANGED"], []], ["g", ["UNCHANGED"], []], ["w", ["UNCHANGED"], []],
    ]);
    expect(c.components.map(row => [row.componentKey, row.classification, row.driver])).toEqual([
      ["x/a", "UNCHANGED", "UNCHANGED_VALUE"], ["x/b", "UNCHANGED", "UNCHANGED_VALUE"],
    ]);
  });

  it("labels each component addition, removal and value change independently", () => {
    const added = compareBaselines(...pair([item("w", "root", "3", { estimate: base() })],
      [item("w", "root", "4", { estimate: base({ expectedEffortHours: "4", quotedEffortHours: "4", components: [component("x/a", "1"), component("x/b", "2"), component("x/c", "1")] }) })]));
    expect(added.items.find(row => row.scopeItemId === "w")!.estimateChanges).toEqual(["COMPONENT_ADDED"]);
    const removed = compareBaselines(...pair([item("w", "root", "3", { estimate: base() })],
      [item("w", "root", "1", { estimate: base({ expectedEffortHours: "1", quotedEffortHours: "1", components: [component("x/a", "1")] }) })]));
    expect(removed.items.find(row => row.scopeItemId === "w")!.estimateChanges).toEqual(["COMPONENT_REMOVED"]);
    const changed = compareBaselines(...pair([item("w", "root", "3", { estimate: base() })],
      [item("w", "root", "4", { estimate: base({ expectedEffortHours: "4", quotedEffortHours: "4", components: [component("x/a", "1"), component("x/b", "3")] }) })]));
    expect(changed.items.find(row => row.scopeItemId === "w")!.estimateChanges).toEqual(["COMPONENT_VALUE_CHANGED"]);
    expect(changed.components.map(row => [row.componentKey, row.classification, row.driver, row.legIds])).toEqual([
      ["x/a", "UNCHANGED", "UNCHANGED_VALUE", ['["A","w","x/a"]', '["B","w","x/a"]']],
      ["x/b", "VALUE_CHANGED", "STORED_VALUE_CHANGE", ['["A","w","x/b"]', '["B","w","x/b"]']],
    ]);
    expect(changed.warnings).toEqual(["Stored component x/b changed for w without a model, lookup, input, or override difference; inspect its immutable revisions."]);
  });

  it("combines replacement, input, allocation and component labels in a fixed order", () => {
    const p = phase("p");
    const allocation = (hours: string) => ({ target: "x/total", category: "EXPECTED" as const, hours, basisType: "HOURS", basisValue: hours, phase: p });
    const before = base({ allocations: [allocation("3")] });
    const after = base({ id: "estimate-w2", revisionId: "estimate-w2-r1", inputs: { hours: "4" }, expectedEffortHours: "4", quotedEffortHours: "4",
      components: [component("x/b", "3"), component("x/c", "1")], allocations: [allocation("4")] });
    const c = compareBaselines(...pair([item("w", "root", "3", { estimate: before })], [item("w", "root", "4", { estimate: after })]));
    expect(c.items.find(row => row.scopeItemId === "w")!.estimateChanges).toEqual([
      "INPUT_CHANGE", "ESTIMATE_REPLACED", "PHASE_ALLOCATION_CHANGED", "COMPONENT_ADDED", "COMPONENT_REMOVED", "COMPONENT_VALUE_CHANGED",
    ]);
  });

  it("treats allocation order and decimal spelling as unchanged", () => {
    const p = phase("p"), q = phase("q");
    const allocation = (target: string, at: typeof p, hours: string) => ({ target, category: "EXPECTED" as const, hours, basisType: "HOURS", basisValue: hours, phase: at });
    const before = base({ allocations: [allocation("x/total", p, "1"), allocation("x/total", q, "2")] });
    const after = base({ revisionId: "estimate-w-r2", allocations: [allocation("x/total", q, "2.000"), allocation("x/total", p, "1.0")] });
    const c = compareBaselines(...pair([item("w", "root", "3", { estimate: before })], [item("w", "root", "3", { estimate: after })]));
    expect(c.items.find(row => row.scopeItemId === "w")).toMatchObject({ classifications: ["MODIFIED"], estimateChanges: [] });
  });
});

describe("baseline comparison causes", () => {
  const withEstimate = (patch: Parameters<typeof estimate>[2]) => item("w", "root", "10", { estimate: estimate("w", "10", patch) });
  const causes = (a: Parameters<typeof estimate>[2], b: Parameters<typeof estimate>[2]) =>
    compareBaselines(...pair([withEstimate(a)], [withEstimate({ revisionId: "estimate-w-r2", ...b })])).components[0]!.causes;

  it("compares inputs canonically: key order is not a change, a nested value is", () => {
    expect(causes({ inputs: { hours: "10", options: { a: "1", b: "2" } } }, { inputs: { options: { b: "2", a: "1" }, hours: "10" } })).toEqual([]);
    expect(causes({ inputs: { hours: "10", options: { a: "1" } } }, { inputs: { hours: "10", options: { a: "2" } } })).toEqual(["INPUT_CHANGE"]);
    expect(causes({ inputs: { hours: "10", list: ["1", "2"] } }, { inputs: { hours: "10", list: ["2", "1"] } })).toEqual(["INPUT_CHANGE"]);
  });

  it("compares lookup identities as a set", () => {
    const l1 = { id: "l1", name: "Base", version: "1" }, l2 = { id: "l2", name: "Planning", version: "1" };
    expect(causes({ lookups: [l1, l2] }, { lookups: [l2, l1] })).toEqual([]);
    expect(causes({ lookups: [l2, l1] }, { lookups: [l1, l2] })).toEqual([]);
    expect(causes({ lookups: [l1] }, { lookups: [{ ...l1, id: "l1-v2" }] })).toEqual(["LOOKUP_CHANGE"]);
  });

  it("labels a changed pinned override setting as an override change only", () => {
    expect(causes({ inputs: { hours: "10", selectedEffortOverride: { hours: "10", reason: "A" } } },
      { inputs: { hours: "10", selectedEffortOverride: { hours: "10", reason: "B" } } })).toEqual(["OVERRIDE_CHANGE"]);
  });

  it("labels changed overridden-component reasons or hours without a pinned override, regardless of order", () => {
    const overridden = (key: string, hours: string, reason: string) => ({ ...component(key, hours), isOverridden: true, overrideReason: reason });
    const pairOf = (first: string, second: string) => [overridden("x/one", first, "R1"), overridden("x/two", second, "R2")];
    expect(causes({ components: pairOf("4", "6") }, { components: pairOf("4", "6").reverse() })).toEqual([]);
    expect(causes({ components: pairOf("4", "6") }, { components: pairOf("5", "5") })).toEqual(["OVERRIDE_CHANGE"]);
    expect(causes({ components: pairOf("4", "6") }, { components: [overridden("x/one", "4", "R1"), overridden("x/two", "6", "Changed")] })).toEqual(["OVERRIDE_CHANGE"]);
    expect(causes({ components: [component("x/one", "4"), component("x/two", "6")] }, { components: [component("x/one", "5"), component("x/two", "5")] })).toEqual([]);
  });
});

describe("baseline comparison rounding drivers", () => {
  it.each([
    ["x/rounding_adjustment", null, true],
    ["x/likely_rounding_adjustment", null, true],
    ["x/serialization_adjustment", null, true],
    ["x/storage_serialization_adjustment", null, true],
    ["x/rounding_adjustment_note", null, false],
    ["x/not-rounding_adjustment", null, false],
    ["x/plain", { classification: "ROUNDING_ADJUSTMENT" }, true],
    ["x/plain", { classification: "OTHER" }, false],
  ] as const)("classifies %s with trace %j as rounding: %s", (key, trace, isRounding) => {
    const rows = (hours: string) => [component("x/main", "10"), { ...component(key, hours), trace }];
    const c = compareBaselines(...pair([item("w", "root", "10.1", { estimate: estimate("w", "10.1", { inputs: {}, components: rows("0.1") }) })],
      [item("w", "root", "10.2", { estimate: estimate("w", "10.2", { revisionId: "estimate-w-r2", inputs: {}, components: rows("0.2") }) })]));
    expect(c.components.find(row => row.componentKey === key)!.driver).toBe(isRounding ? "ROUNDING_ADJUSTMENT" : "STORED_VALUE_CHANGE");
  });
});

describe("baseline comparison scope classification", () => {
  const resource = (patch: Partial<WorkspaceResource> = {}): WorkspaceResource => ({ resourceTypeId: "sw", name: "Software", assignmentUnits: "1", phase: null, resourceDemandHours: null, ...patch });
  const classify = (a: Partial<BaselineScopeItem>, b: Partial<BaselineScopeItem>) => {
    const [before, after] = pair([item("w", "root", "1", a)], [item("w", "root", "1", { revisionId: "w-r2", ...b })]);
    before.phases = after.phases = [phase("p"), phase("q")];
    return compareBaselines(before, after).items.find(row => row.scopeItemId === "w")!.classifications;
  };
  const tag = (id: string) => ({ id, category: "C", name: id });

  it("ignores order and decimal spelling of material sets", () => {
    expect(classify({ tags: [tag("t1"), tag("t2")] }, { tags: [tag("t2"), tag("t1")] })).toEqual(["UNCHANGED"]);
    expect(classify({ dimensions: [machine("m1", "M1"), machine("m2", "M2", "Line")] }, { dimensions: [machine("m2", "M2", "Line"), machine("m1", "M1")] })).toEqual(["UNCHANGED"]);
    expect(classify({ resources: [resource(), resource({ resourceTypeId: "plc", name: "PLC" })] },
      { resources: [resource({ resourceTypeId: "plc", name: "PLC", assignmentUnits: "1.0" }), resource({ assignmentUnits: "1.000000" })] })).toEqual(["UNCHANGED"]);
  });

  it.each([
    ["a tag", { tags: [tag("t1")] }, { tags: [tag("t2")] }],
    ["a dimension value", { dimensions: [machine("m1", "M1")] }, { dimensions: [machine("m2", "M1")] }],
    ["assignment units", { resources: [resource()] }, { resources: [resource({ assignmentUnits: "2" })] }],
    ["a qualitative requirement becoming quantitative", { resources: [resource({ assignmentUnits: null })] }, { resources: [resource()] }],
    ["the resource phase", { resources: [resource({ phase: phase("p") })] }, { resources: [resource({ phase: phase("q") })] }],
    ["only the estimate revision", {}, { estimate: { ...estimate("w", "1"), revisionId: "estimate-w-r2" } }],
  ] satisfies Array<[string, Partial<BaselineScopeItem>, Partial<BaselineScopeItem>]>)("marks %s as MODIFIED", (_label, a, b) => {
    expect(classify(a, b)).toEqual(["MODIFIED"]);
  });
});

describe("baseline comparison warnings and buckets", () => {
  it("combines several Machine values once, in stable value order, and warns", () => {
    const dims = [machine("m2", "Press"), machine("m1", "Lathe", "machine"), machine("x", "Night", "Shift")];
    const c = compareBaselines(...pair([item("w", "root", "4", { code: null, dimensions: dims })], [item("w", "root", "4", { code: null, dimensions: dims })]));
    expect(c.legs.map(leg => leg.machine)).toEqual([{ id: '["m1","m2"]', label: "Lathe + Press" }, { id: '["m1","m2"]', label: "Lathe + Press" }]);
    expect(c.warnings).toEqual(["Work package w has multiple Machine values. Its complete amount is shown once in a combined Machine bucket; no allocation between machines is implied."]);
    expect(c.summaries.machines).toEqual([expect.objectContaining({ id: '["m1","m2"]', label: "Lathe + Press", before: "4.000000", after: "4.000000" })]);
  });

  it("does not warn for one Machine value", () => {
    const dims = [machine("m1", "Lathe")];
    expect(compareBaselines(...pair([item("w", "root", "4", { dimensions: dims })], [item("w", "root", "4", { dimensions: dims })])).warnings).toEqual([]);
  });

  it("names discipline, machine and profile buckets", () => {
    const c = compareBaselines(...pair([item("w", "root", "4", { discipline: "SW", dimensions: [machine("m1", "Lathe")] })],
      [item("w", "root", "4", { discipline: null })]));
    expect(c.summaries.disciplines.map(row => [row.id, row.label])).toEqual([["SW", "SW"], ["UNASSIGNED", "Unassigned department"]]);
    expect(c.summaries.machines.map(row => [row.id, row.label])).toEqual([['["m1"]', "Lathe"], ["UNASSIGNED", "Unassigned machine"]]);
    expect(c.summaries.profiles.map(row => [row.id, row.label])).toEqual([["direct_hours", "Direct hours"]]);
  });

  it("orders drivers by absolute delta", () => {
    const c = compareBaselines(...pair([item("w", "root", "1"), item("v", "root", "10")], [item("w", "root", "2"), item("n", "root", "3")]));
    expect(c.summaries.drivers.map(row => [row.id, row.delta])).toEqual([["REMOVED_SCOPE", "-10.000000"], ["ADDED_SCOPE", "3.000000"], ["INPUT_CHANGE", "1.000000"]]);
  });

  it("does not treat absent codes as one ambiguous code, and ignores member order", () => {
    const noCode = (id: string) => item(id, "root", "1", { code: null });
    expect(compareBaselines(...pair([noCode("w"), noCode("v")], [noCode("w"), noCode("v")])).warnings).toEqual([]);
    const coded = (id: string) => item(id, "root", "1", { code: "C-1" });
    expect(compareBaselines(...pair([coded("w"), coded("v")], [coded("v"), coded("w")])).warnings).toEqual([
      "Code C-1 is ambiguous because it labels multiple stable scope items in a baseline. Use stable identity and full paths.",
    ]);
    expect(compareBaselines(...pair([item("w", "root", "1", { code: "C-1" })], [item("w", "root", "1"), coded("v"), coded("u")])).warnings).toEqual([
      "Code C-1 is ambiguous because it labels multiple stable scope items in a baseline. Use stable identity and full paths.",
      "Code C-1 identifies different stable scope in A and B. Code-based comparison is unsafe; use the stable identity and both paths.",
    ]);
    expect(compareBaselines(...pair([item("w", "root", "1", { code: "C-1" })], [item("w", "root", "1", { code: "C-2" })])).warnings).toEqual([]);
  });

  it("classifies unchanged, modified, added and removed phases", () => {
    const [a, b] = pair([item("w", "root", "1")], [item("w", "root", "1")]);
    a.phases = [phase("same"), phase("edit"), phase("gone")];
    b.phases = [phase("same"), phase("edit", 2), phase("new")];
    expect(compareBaselines(a, b).phaseChanges.map(row => [row.phaseId, row.classification, row.before?.revisionId ?? null, row.after?.revisionId ?? null])).toEqual([
      ["same", "UNCHANGED", "same-r1", "same-r1"], ["edit", "MODIFIED", "edit-r1", "edit-r2"], ["gone", "REMOVED", "gone-r1", null], ["new", "ADDED", null, "new-r1"],
    ]);
  });

  it("warns with the stable identity when a historical quoted total has no code", () => {
    const bad = item("w", "root", "1", { code: null, estimate: estimate("w", "1", { quotedEffortHours: "2" }) });
    const [a, b] = pair([bad], [item("w", "root", "2", { code: null })]);
    a.baseline.totals.quotedEffortHours = "2.000000";
    expect(compareBaselines(a, b, "QUOTED_EFFORT").warnings[0]).toContain("Baseline A, work package w, estimate revision estimate-w-r1:");
  });
});

describe("baseline comparison phase allocation ledger", () => {
  it("keeps only allocations of the compared category and records saved pins and mode", () => {
    const p = phase("p", 2);
    const allocation = (target: string, category: "EXPECTED" | "CONTINGENCY", hours: string, saved?: string) =>
      ({ target, category, hours, basisType: "HOURS", basisValue: hours, phase: p, ...(saved ? { savedPhaseRevisionId: saved } : {}) });
    const est = estimate("w", "4", { contingencyHours: "1", quotedEffortHours: "5", components: [component("x/e", "4"), component("x/c", "1", "CONTINGENCY")],
      allocations: [allocation("x/expected", "EXPECTED", "4", "p-r1"), allocation("x/contingency", "CONTINGENCY", "1")] });
    const [a, b] = pair([item("w", "root", "4", { estimate: est })], [item("w", "root", "4", { estimate: est })]);
    b.baseline.phaseResolutionMode = "CAPTURED_PHASE";
    const c = compareBaselines(a, b);
    expect(c.phaseLedger.available).toBe(true);
    expect(c.phaseLedger.reason).toBe("Only stored allocations are shown. Unallocated effort is not assigned to an invented phase; target totals must not be added across overlapping targets.");
    expect(c.phaseLedger.legs.map(leg => [leg.side, leg.target, leg.savedPhaseRevisionId, leg.phaseResolutionMode, leg.amount, leg.signedAmount])).toEqual([
      ["A", "x/expected", "p-r1", "LEGACY_PINNED", "4.000000", "-4.000000"], ["B", "x/expected", "p-r1", "CAPTURED_PHASE", "4.000000", "4.000000"],
    ]);
    expect(c.phaseLedger.summaries.map(row => [row.id, row.label])).toEqual([['["p","x/expected"]', "Phase p · x/expected"]]);
    expect(compareBaselines(a, b, "CONTINGENCY").phaseLedger.legs.map(leg => [leg.target, leg.savedPhaseRevisionId])).toEqual([["x/contingency", "p-r2"], ["x/contingency", "p-r2"]]);
    expect(compareBaselines(a, b, "COMMERCIAL_BUFFER").phaseLedger).toEqual({ available: false, legs: [], summaries: [],
      reason: "Commercial buffer has no phase allocation in V0. Select expected effort or contingency to compare allocated hours." });
  });
});

describe("baseline comparison resource ledger", () => {
  const p = phase("p", 1, "480"), q = phase("q", 1, "960");
  const resource = (patch: Partial<WorkspaceResource>): WorkspaceResource => ({ resourceTypeId: "sw", name: "Software", assignmentUnits: "0.5", phase: p, resourceDemandHours: "4", ...patch });

  it("computes legacy companions from the matching captured phase and keeps exact signed legs", () => {
    const [a, b] = pair([item("w", "root", "1", { resources: [resource({ phase: q, resourceDemandHours: "6" }), resource({ resourceTypeId: "plc", name: "PLC", assignmentUnits: null, phase: null, resourceDemandHours: null })] })],
      [item("w", "root", "1", { resources: [resource({ phase: q, assignmentUnits: "1", resourceDemandHours: "16", savedPhaseRevisionId: "q-r0" })] })]);
    a.phases = [p, q]; b.phases = [p, q];
    const c = compareBaselines(a, b);
    expect(c.resourceLedger.legs.map(leg => [leg.id, leg.savedPhaseRevisionId, leg.phaseRevisionId, leg.phaseName, leg.companionDemandHours,
      leg.legacyPinningEffectHours, leg.signedAssignmentUnits, leg.signedResourceDemandHours])).toEqual([
      ['["A","w","sw","q","0"]', "q-r1", "q-r1", "Phase q", "8.000000", "2.000000", "-0.500000", "-6.000000"],
      ['["A","w","plc","","1"]', null, null, null, null, null, null, null],
      ['["B","w","sw","q","0"]', "q-r0", "q-r1", "Phase q", "16.000000", "0.000000", "1.000000", "16.000000"],
    ]);
    const sw = c.resourceLedger.summaries.find(row => row.id === '["sw","q"]')!;
    expect(sw).toMatchObject({ label: "Software · Phase q", beforeUnits: "0.500000", afterUnits: "1.000000", deltaUnits: "0.500000",
      beforeHours: "6.000000", afterHours: "16.000000", deltaHours: "10.000000", beforeCompanionHours: "8.000000", afterCompanionHours: "16.000000",
      beforePinningEffectHours: "2.000000", afterPinningEffectHours: "0.000000", realChangeHours: "8.000000", bridgeReconciled: true, qualitativeCount: 0,
      beforePhaseAnnotations: ["Phase q · r1 · 960 working min · Undated → Undated"], afterPhaseAnnotations: ["Phase q · r1 · 960 working min · Undated → Undated"] });
    expect(c.resourceLedger.summaries.find(row => row.id === '["plc","UNASSIGNED"]')).toMatchObject({ label: "PLC · No phase", beforeUnits: "0.000000",
      beforeHours: "0.000000", afterHours: "0.000000", qualitativeCount: 1, beforePhaseAnnotations: ["No phase · Qualitative"], afterPhaseAnnotations: [] });
  });

  it("uses stored demand as the companion for captured-phase baselines", () => {
    const [a, b] = pair([item("w", "root", "1", { resources: [resource({ resourceDemandHours: "5" })] })], [item("w", "root", "1", { resources: [resource({ resourceDemandHours: "5" })] })]);
    a.phases = [p]; b.phases = [p];
    a.baseline.phaseResolutionMode = "CAPTURED_PHASE";
    expect(compareBaselines(a, b).resourceLedger.legs.map(leg => [leg.phaseResolutionMode, leg.companionDemandHours, leg.legacyPinningEffectHours])).toEqual([
      ["CAPTURED_PHASE", "5", "0.000000"], ["LEGACY_PINNED", "4.000000", "-1.000000"],
    ]);
  });

  it("rejects a resource phase missing from the captured phases", () => {
    const [a, b] = pair([item("w", "root", "1", { resources: [resource({})] })], [item("w", "root", "1")]);
    expect(() => compareBaselines(a, b)).toThrow("Phase resolution integrity error: missing captured phase membership.");
  });

  it("keeps hours unknown when any quantitative leg lacks demand, but ignores qualitative legs", () => {
    const [a, b] = pair([item("w", "root", "1", { resources: [resource({}), resource({ resourceDemandHours: null })] })],
      [item("w", "root", "1", { resources: [resource({}), resource({ assignmentUnits: null, resourceDemandHours: null })] })]);
    a.phases = [p]; b.phases = [p];
    const summary = compareBaselines(a, b).resourceLedger.summaries[0]!;
    expect(summary).toMatchObject({ beforeUnits: "1.000000", afterUnits: "0.500000", beforeHours: null, afterHours: "4.000000", deltaHours: null,
      beforePinningEffectHours: null, afterPinningEffectHours: "0.000000", realChangeHours: "-4.000000", bridgeReconciled: null, qualitativeCount: 1 });
    expect(compareBaselines(a, b).resourceLedger.legs[1]).toMatchObject({ resourceDemandHours: null, signedResourceDemandHours: null, companionDemandHours: "4.000000", legacyPinningEffectHours: null });
  });

  it.each(["A", "B"] as const)("keeps the bridge unknown when side %s has no authoritative duration", side => {
    const unknown = phase("p", 1, null);
    const [a, b] = pair([item("w", "root", "1", { resources: [resource({ phase: side === "A" ? unknown : p })] })],
      [item("w", "root", "1", { resources: [resource({ phase: side === "B" ? unknown : p })] })]);
    a.phases = [side === "A" ? unknown : p]; b.phases = [side === "B" ? unknown : p];
    expect(compareBaselines(a, b).resourceLedger.summaries[0]).toMatchObject({ beforeHours: "4.000000", afterHours: "4.000000", realChangeHours: null, bridgeReconciled: null });
  });
});

describe("baseline comparison guards and labels", () => {
  it("still reconciles components for other metrics when the quoted total is historical", () => {
    const bad = item("w", "root", "2", { estimate: estimate("w", "2", { quotedEffortHours: "9", components: [component("x/a", "1")] }) });
    const [a, b] = pair([bad], [item("w", "root", "2")]);
    expect(() => compareBaselines(a, b)).toThrow("Stored EXPECTED_EFFORT components do not reconcile for work package w; no balancing residual is allowed.");
  });

  it("rejects a work package used as a parent", () => {
    const [a, b] = pair([item("w", "root", "1"), item("v", "w", "1")], [item("w", "root", "1")]);
    expect(() => compareBaselines(a, b)).toThrow("A baseline hierarchy must be ancestor-closed through groups.");
  });

  it("labels the historical quoted-total fallback component", () => {
    const bad = item("w", "root", "1", { estimate: estimate("w", "1", { quotedEffortHours: "2" }) });
    const [a, b] = pair([bad], [item("w", "root", "2")]);
    a.baseline.totals.quotedEffortHours = "2.000000";
    const c = compareBaselines(a, b, "QUOTED_EFFORT");
    expect(c.components).toEqual([expect.objectContaining({ componentKey: "stored_totals/quoted_effort", label: "Stored quoted effort (component breakdown unavailable)", before: "2.000000", after: "2.000000" })]);
    expect(c.legs.map(leg => [leg.category, leg.componentLabel])).toEqual([["QUOTED", "Stored quoted effort (component breakdown unavailable)"], ["QUOTED", "Stored quoted effort (component breakdown unavailable)"]]);
  });

  it("labels a removed estimate", () => {
    const c = compareBaselines(...pair([item("w", "root", "1")], [item("w", "root", undefined, { nodeType: "WORK_PACKAGE" })]));
    expect(c.items.find(row => row.scopeItemId === "w")!.estimateChanges).toEqual(["ESTIMATE_REMOVED"]);
  });

  it("names an unexplained stored change by its display code, falling back to the earlier code", () => {
    const at = (code: string | null, hours: string) => item("w", "root", hours, { code, estimate: estimate("w", hours, { inputs: {} }) });
    expect(compareBaselines(...pair([at("W-1", "1")], [at("W-1", "2")])).warnings).toEqual(["Stored component direct_hours/effort changed for W-1 without a model, lookup, input, or override difference; inspect its immutable revisions."]);
    expect(compareBaselines(...pair([at("OLD", "1")], [at(null, "2")])).warnings).toEqual(["Stored component direct_hours/effort changed for OLD without a model, lookup, input, or override difference; inspect its immutable revisions."]);
  });

  it("labels each tag from its own definition and keeps the overlap note", () => {
    const t1 = { id: "t1", category: "Release", name: "MVP" }, t2 = { id: "t2", category: "Review", name: "Safety" };
    const c = compareBaselines(...pair([item("w", "root", "1", { tags: [t1, t2] })], [item("w", "root", "1", { tags: [t1, t2] })]));
    expect(c.summaries.tags.map(row => [row.id, row.label, row.note])).toEqual([
      ["t1", "Release: MVP", "Tags overlap. This is a filtered view, not an additive share or removable saving."],
      ["t2", "Review: Safety", "Tags overlap. This is a filtered view, not an additive share or removable saving."],
    ]);
  });

  it("leaves a combined Machine label unknown on the side that lacks one of its values", () => {
    const c = compareBaselines(...pair([item("w", "root", "1", { dimensions: [machine("m1", "Lathe")] })],
      [item("w", "root", "1", { dimensions: [machine("m1", "Lathe"), machine("m2", "Press")] })]));
    expect(c.summaries.machines.find(row => row.id === '["m1","m2"]')).toMatchObject({ beforeLabel: null, afterLabel: "Lathe + Press" });
  });

  it("labels a resource bucket with its saved phase revision, or the captured phase on a side without rows", () => {
    const saved = { ...phase("p"), name: "Saved name" }, captured = { ...phase("p", 2), name: "Captured name" };
    const row = { resourceTypeId: "sw", name: "Software", assignmentUnits: "1", phase: saved, resourceDemandHours: "8" };
    const [a, b] = pair([item("w", "root", "1")], [item("w", "root", "1", { resources: [row] })]);
    a.phases = [captured]; b.phases = [captured];
    a.vocabulary = { tags: [], dimensionValues: [], resourceTypes: [{ id: "sw", name: "Software" }] };
    expect(compareBaselines(a, b).resourceLedger.summaries[0]).toMatchObject({ beforeLabel: "Software · Captured name", afterLabel: "Software · Saved name" });
  });

  it("labels each resource bucket with its own resource type's pinned phase revision (ADR-045 mixed legacy pins)", () => {
    // Review fix (task 5): two resource types on one stable phase may pin revisions with different names.
    const old = { ...phase("p"), name: "Old name" }, renamed = { ...phase("p", 2), name: "New name" };
    const rows = [{ resourceTypeId: "sw", name: "Software", assignmentUnits: "1", phase: old, resourceDemandHours: "8" },
      { resourceTypeId: "plc", name: "PLC", assignmentUnits: "1", phase: renamed, resourceDemandHours: "8" }];
    const [a, b] = pair([item("w", "root", "1", { resources: rows })], [item("w", "root", "1", { resources: rows })]);
    a.phases = [renamed]; b.phases = [renamed];
    const summaries = compareBaselines(a, b).resourceLedger.summaries;
    expect(summaries.find(row => row.id === '["sw","p"]')).toMatchObject({ beforeLabel: "Software · Old name", afterLabel: "Software · Old name" });
    expect(summaries.find(row => row.id === '["plc","p"]')).toMatchObject({ beforeLabel: "PLC · New name", afterLabel: "PLC · New name" });
  });
});
