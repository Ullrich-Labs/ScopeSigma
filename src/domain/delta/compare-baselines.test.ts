import { describe, expect, it } from "vitest";

import {
  comparisonMetrics, type BaselineComparison, type DeltaSummary,
} from "@/contracts/baseline-delta";
import type { WorkspacePhase } from "@/contracts/scope-workspace";
import { decimal, fixedDecimal } from "@/domain/decimal";
import { renderResourceCsv } from "./resource-csv";
import { csvCell } from "@/domain/workspace/calculation-review";
import { renderBaselineReport } from "./baseline-report";
import { compareBaselines } from "./compare-baselines";
import { calculateDirectHours as calculateHistoricalDirectHours } from "@/domain/calculators/versions/260722-v1/direct-hours";

import { total, phase, component, estimate, item, snapshot } from "./comparison-fixtures";

function summarizeExact(comparison: BaselineComparison, summaries: DeltaSummary[]) {
  for (const summary of summaries) {
    const legs = comparison.legs.filter(leg => summary.legIds.includes(leg.id));
    expect(legs).toHaveLength(summary.legIds.length);
    expect(total(legs.map(leg => leg.signedAmount))).toBe(summary.delta);
    expect(total(legs.filter(leg => leg.side === "A").map(leg => leg.amount))).toBe(summary.before);
    expect(total(legs.filter(leg => leg.side === "B").map(leg => leg.amount))).toBe(summary.after);
  }
}

function assertEffortReconciliation(comparison: BaselineComparison) {
  expect(comparison.reconciled).toBe(true);
  expect(total(comparison.legs.map(leg => leg.signedAmount))).toBe(comparison.delta);
  expect(total(comparison.components.map(component => component.delta))).toBe(comparison.delta);
  expect(total(comparison.items.filter(scope => scope.nodeType === "WORK_PACKAGE").map(scope => scope.delta))).toBe(comparison.delta);
  for (const group of Object.values(comparison.summaries)) summarizeExact(comparison, group);
  for (const group of ["drivers", "disciplines", "machines", "profiles"] as const) {
    expect(total(comparison.summaries[group].map(summary => summary.delta))).toBe(comparison.delta);
    const ids = comparison.summaries[group].flatMap(summary => summary.legIds);
    expect(ids.length).toBe(comparison.legs.length);
    expect(new Set(ids).size).toBe(comparison.legs.length);
  }
}

describe("M5 canonical signed baseline ledger", () => {
  it.each(["GROUP", "WORK_PACKAGE"] as const)("classifies the first estimate on an existing %s as added, and the reverse as removed", nodeType => {
    const a = snapshot("A", [item("root", null), item("w", "root", undefined, { nodeType })]);
    const b = snapshot("B", [item("root", null), item("w", "root", "5")]);
    const added = compareBaselines(a, b);
    expect(added.components).toEqual([expect.objectContaining({ driver: "ESTIMATE_ADDED", delta: "5.000000" })]);
    expect(added.summaries.drivers[0]!.id).toBe("ESTIMATE_ADDED");
    expect(added.warnings).toEqual([]);
    assertEffortReconciliation(added);
    const removed = compareBaselines(b, a);
    expect(removed.components[0]).toMatchObject({ driver: "ESTIMATE_REMOVED", delta: "-5.000000" });
    expect(removed.reconciled).toBe(true);
    expect(removed.warnings).toEqual([]);
  });

  it("degrades only the historical violating estimate to stored quoted totals, with exact reconciliation", () => {
    // v1 rounded each output independently after accepting more than six input decimals.
    const historical = calculateHistoricalDirectHours({ directEffortHours: "0.0000006", commercialMode: "FIXED",
      commercialBufferRate: "1", sourceFormula: null, sourceKind: "DIRECT" });
    expect(historical).toMatchObject({ expectedEffortHours: "0.000001", commercialBufferHours: "0.000001", quotedEffortHours: "0.000001" });
    const oldEstimate = estimate("bad", historical.expectedEffortHours!, {
      contingencyHours: historical.contingencyHours, commercialBufferHours: historical.commercialBufferHours!, quotedEffortHours: historical.quotedEffortHours!,
      components: historical.components.map(row => component(row.componentKey, row.hours, row.metricCategory)) });
    const old = item("bad", "root", "0.000001", { estimate: oldEstimate });
    const corrected = item("bad", "root", "0.000001", { estimate: { ...oldEstimate, revisionId: "bad-r2", quotedEffortHours: "0.000002", inputs: { hours: "0.000001" } } });
    const a = snapshot("A", [item("root", null), old, item("good", "root", "10")]);
    const b = snapshot("B", [item("root", null), corrected, item("good", "root", "12")]);
    const saved = structuredClone(a);
    for (const [before, after] of [[a, b], [b, a], [a, a]] as const) {
      const comparison = compareBaselines(before, after, "QUOTED_EFFORT");
      assertEffortReconciliation(comparison);
      expect(comparison.components.filter(row => row.scopeItemId === "bad")).toEqual([
        expect.objectContaining({ componentKey: "stored_totals/quoted_effort", driver: "HISTORICAL_QUOTED_TOTAL", causes: [] }),
      ]);
      expect(comparison.components.find(row => row.scopeItemId === "good")!.componentKey).toBe("direct_hours/effort");
      expect(comparison.warnings.join(" ")).toContain("estimate revision estimate-bad-r1");
      expect(comparison.warnings.join(" ")).toContain("component breakdown and cause attribution are unavailable");
      expect(comparison.warnings.join(" ")).not.toContain("without a model");
    }
    for (const metric of comparisonMetrics.filter(metric => metric !== "QUOTED_EFFORT")) {
      const comparison = compareBaselines(a, b, metric);
      assertEffortReconciliation(comparison);
      expect(comparison.warnings).toEqual([]);
      expect(comparison.components.some(row => row.componentKey === "stored_totals/quoted_effort")).toBe(false);
    }
    expect(a).toEqual(saved);
  });

  it("reconciles every supported stored metric at six decimals without binary float arithmetic", () => {
    const create = (expected: string, contingency: string, commercial: string) => {
      const e = estimate("w", expected, { contingencyHours: contingency, commercialBufferHours: commercial,
        quotedEffortHours: total([expected, contingency, commercial]),
        components: [component("test/base", expected), component("test/risk", contingency, "CONTINGENCY"), component("test/buffer", commercial, "COMMERCIAL_BUFFER")] });
      return item("w", "root", expected, { estimate: e });
    };
    const a = snapshot("A", [item("root", null), create("0.100001", "0.200002", "0.300003")]);
    const b = snapshot("B", [item("root", null), create("0.200002", "0.300003", "0.400004")]);
    const expected = ["0.100001", "0.100001", "0.200002", "0.100001", "0.300003"];
    comparisonMetrics.forEach((metric, index) => {
      const result = compareBaselines(a, b, metric);
      expect(result.delta).toBe(expected[index]);
      assertEffortReconciliation(result);
    });
  });

  it("routes move plus value once to old and new ancestors, keeps renumbered identity, and supports reverse comparison", () => {
    const groups = [item("root", null), item("old", "root"), item("new", "root")];
    const a = snapshot("A", [...groups, item("w", "old", "10", { code: "1.1", title: "Old title" })]);
    const b = snapshot("B", [...groups, item("w", "new", "13", { code: "2.5", title: "New title", revisionId: "w-r2" })]);
    const result = compareBaselines(a, b);
    expect(result.delta).toBe("3.000000");
    expect(result.legs).toHaveLength(2);
    expect(result.summaries.hierarchy.find(row => row.id === "old")?.delta).toBe("-10.000000");
    expect(result.summaries.hierarchy.find(row => row.id === "new")?.delta).toBe("13.000000");
    const work = result.items.find(row => row.scopeItemId === "w")!;
    expect(work.classifications).toEqual(["MOVED", "RENAMED", "RENUMBERED"]);
    expect(work.beforePath).toContain("1.1 Old title");
    expect(work.afterPath).toContain("2.5 New title");
    expect(result.components[0]?.driver).toBe("INPUT_CHANGE");
    assertEffortReconciliation(result);
    const reversed = compareBaselines(b, a);
    expect(reversed.delta).toBe("-3.000000");
    assertEffortReconciliation(reversed);
  });

  it("makes a pure structural move zero at project level without losing its branch exit and entry", () => {
    const groups = [item("root", null), item("old", "root"), item("new", "root")];
    const a = snapshot("A", [...groups, item("w", "old", "5")]);
    const b = snapshot("B", [...groups, item("w", "new", "5", { revisionId: "w-r2" })]);
    const result = compareBaselines(a, b);
    expect(result.delta).toBe("0.000000");
    expect(result.summaries.hierarchy.find(row => row.id === "old")?.delta).toBe("-5.000000");
    expect(result.summaries.hierarchy.find(row => row.id === "new")?.delta).toBe("5.000000");
    expect(result.components[0]?.driver).toBe("UNCHANGED_VALUE");
    assertEffortReconciliation(result);
  });

  it("uses stable scope identity for additions/removals and warns about reused customer codes", () => {
    const a = snapshot("A", [item("root", null), item("removed", "root", "10", { code: "10" })]);
    const b = snapshot("B", [item("root", null), item("added", "root", "12", { code: "10" })]);
    const result = compareBaselines(a, b);
    expect(result.components.map(component => component.driver)).toEqual(["REMOVED_SCOPE", "ADDED_SCOPE"]);
    expect(result.items.find(row => row.scopeItemId === "removed")?.classifications).toEqual(["REMOVED"]);
    expect(result.items.find(row => row.scopeItemId === "added")?.classifications).toEqual(["ADDED"]);
    expect(result.warnings[0]).toContain("Code 10 identifies different stable scope");
    assertEffortReconciliation(result);
  });

  it("pairs replacement estimates by work package and qualified component key; unmatched keys remain visible", () => {
    const a = snapshot("A", [item("root", null), item("w", "root", "10", { estimate: estimate("w", "10", {
      components: [component("test/shared", "7"), component("test/old", "3")],
    }) })]);
    const b = snapshot("B", [item("root", null), item("w", "root", "12", { estimate: estimate("w", "12", {
      id: "replacement", revisionId: "replacement-r1", components: [component("test/shared", "8"), component("new_family/new", "4")],
    }) })]);
    const result = compareBaselines(a, b);
    expect(result.components).toHaveLength(3);
    expect(result.components.find(row => row.componentKey === "test/shared")).toMatchObject({ before: "7.000000", after: "8.000000", delta: "1.000000", classification: "VALUE_CHANGED" });
    expect(result.components.find(row => row.componentKey === "test/old")?.classification).toBe("REMOVED");
    expect(result.components.find(row => row.componentKey === "new_family/new")?.classification).toBe("ADDED");
    expect(result.items.find(row => row.scopeItemId === "w")?.estimateChanges).toContain("ESTIMATE_REPLACED");
    assertEffortReconciliation(result);
  });

  it("retains all concurrent model/input/lookup/override labels in one exclusive driver", () => {
    const a = snapshot("A", [item("root", null), item("w", "root", "10")]);
    const overridden = { ...component("direct_hours/effort", "18"), isOverridden: true, sourceKind: "MANUAL_OVERRIDE", overrideReason: "Reviewed correction" };
    const b = snapshot("B", [item("root", null), item("w", "root", "18", { estimate: estimate("w", "18", {
      revisionId: "estimate-w-r2", modelVersionId: "model-v2", inputs: { hours: "14", selectedEffortOverride: { hours: "18", reason: "Reviewed correction" } },
      overrideSummary: "Reviewed correction", lookups: [{ id: "lookup-2", name: "Basis", version: "2" }], components: [overridden],
    }) })]);
    const result = compareBaselines(a, b);
    expect(result.components[0]?.causes).toEqual(["MODEL_CHANGE", "LOOKUP_CHANGE", "INPUT_CHANGE", "OVERRIDE_CHANGE"]);
    expect(result.summaries.drivers).toHaveLength(1);
    expect(result.summaries.drivers[0]).toMatchObject({ id: "COMBINED_ESTIMATE_CHANGE", delta: "8.000000" });
    assertEffortReconciliation(result);
  });

  it("does not double-label an override as an ordinary input change and keeps named rounding separate", () => {
    const a = snapshot("A", [item("root", null), item("w", "root", "10")]);
    const b = snapshot("B", [item("root", null), item("w", "root", "11", { estimate: estimate("w", "11", {
      inputs: { hours: "10", selectedEffortOverride: { hours: "11", reason: "Approved" } }, overrideSummary: "Approved",
      components: [{ ...component("direct_hours/effort", "11.1"), isOverridden: true, overrideReason: "Approved", sourceKind: "MANUAL_OVERRIDE" },
        { ...component("direct_hours/serialization_adjustment", "-0.1"), trace: { classification: "ROUNDING_ADJUSTMENT" } }],
    }) })]);
    const result = compareBaselines(a, b);
    expect(result.components[0]?.causes).toEqual(["OVERRIDE_CHANGE"]);
    expect(result.components.find(row => row.componentKey === "direct_hours/serialization_adjustment")?.driver).toBe("ROUNDING_ADJUSTMENT");
    expect(result.summaries.drivers.find(row => row.id === "OVERRIDE_CHANGE")?.delta).toBe("1.100000");
    expect(result.summaries.drivers.find(row => row.id === "ROUNDING_ADJUSTMENT")?.delta).toBe("-0.100000");
    assertEffortReconciliation(result);
  });

  it("does not mistake a recalculated override adjustment for a change to the pinned override setting", () => {
    const override = { hours: "67", reason: "Approved source override", sourceFormula: null };
    const create = (base: string, adjustment: string, revisionId: string) => item("w", "root", "67", {
      estimate: estimate("w", "67", { revisionId, inputs: { hours: base, selectedEffortOverride: override }, overrideSummary: override.reason,
        components: [component("legacy_psp/base", base), { ...component("legacy_psp/selected_effort_adjustment", adjustment),
          sourceKind: "MANUAL_OVERRIDE", isOverridden: true, overrideReason: override.reason }],
      }),
    });
    const result = compareBaselines(snapshot("A", [item("root", null), create("60", "7", "r1")]),
      snapshot("B", [item("root", null), create("65", "2", "r2")]));
    expect(result.delta).toBe("0.000000");
    expect(result.components.every(row => row.driver === "INPUT_CHANGE")).toBe(true);
    expect(result.components.every(row => !row.causes.includes("OVERRIDE_CHANGE"))).toBe(true);
    expect(result.components.map(row => row.delta)).toEqual(["5.000000", "-5.000000"]);
    assertEffortReconciliation(result);
  });

  it("detects a contract type change with no change to estimate hours", () => {
    const root = item("root", null);
    const before = item("w", "root", "10", { contractType: null });
    const after = { ...before, revisionId: "w-r2", contractType: "EFFORT_BASED" as const };
    const comparison = compareBaselines(snapshot("A", [root, before]), snapshot("B", [root, after]));
    expect(comparison.items.find(row => row.scopeItemId === "w")).toMatchObject({
      classifications: ["MODIFIED"], delta: "0.000000", estimateChanges: [],
    });
  });

  it("routes changed markers per side with exclusive unassigned dimension buckets and overlapping non-additive tags", () => {
    const tagA = { id: "tag-a", category: "Release", name: "MVP" };
    const tagB = { id: "tag-b", category: "Review", name: "Safety" };
    const a = snapshot("A", [item("root", null), item("w", "root", "10", { tags: [tagA, tagB], discipline: "SW" })]);
    const b = snapshot("B", [item("root", null), item("w", "root", "10", { revisionId: "w-r2", tags: [tagB], discipline: null,
      dimensions: [{ id: "machine", key: "Machine", name: "Machine", valueId: "m1", valueKey: "M1", label: "Machine 1" }],
    })]);
    const result = compareBaselines(a, b);
    expect(result.delta).toBe("0.000000");
    expect(result.summaries.tags.find(row => row.id === "tag-a")).toMatchObject({ before: "10.000000", after: "0.000000", delta: "-10.000000", mode: "NON_ADDITIVE" });
    expect(result.summaries.tags.find(row => row.id === "tag-b")).toMatchObject({ before: "10.000000", after: "10.000000", mode: "NON_ADDITIVE" });
    expect(total(result.summaries.tags.map(row => row.delta))).not.toBe(result.delta);
    expect(result.summaries.disciplines.find(row => row.id === "UNASSIGNED")?.after).toBe("10.000000");
    expect(result.summaries.machines.find(row => row.id === "UNASSIGNED")?.delta).toBe("-10.000000");
    expect(result.items.find(row => row.scopeItemId === "w")?.classifications).toEqual(["MODIFIED"]);
    assertEffortReconciliation(result);
  });

  it("keeps phase-only changes in an allocation ledger and records current phase changes separately from pinned allocations", () => {
    const p1 = phase("p1");
    const p2 = phase("p2");
    const allocation = (p: WorkspacePhase, hours: string) => ({ target: "EXPECTED_TOTAL", category: "EXPECTED" as const, hours, basisType: "HOURS", basisValue: hours, phase: p });
    const a = snapshot("A", [item("root", null), item("w", "root", "10", { estimate: estimate("w", "10", { allocations: [allocation(p1, "10")] }) })], [p1, p2]);
    const b = snapshot("B", [item("root", null), item("w", "root", "10", { estimate: estimate("w", "10", { revisionId: "estimate-w-r2", allocations: [allocation(p1, "3"), allocation(p2, "7")] }) })], [phase("p1", 2), p2]);
    const result = compareBaselines(a, b);
    expect(result.delta).toBe("0.000000");
    expect(result.phaseLedger.summaries.map(row => row.delta)).toEqual(["-7.000000", "7.000000"]);
    expect(result.phaseChanges.find(row => row.phaseId === "p1")?.classification).toBe("MODIFIED");
    expect(result.phaseLedger.legs.filter(leg => leg.phaseId === "p1").every(leg => leg.phaseRevisionId === "p1-r1")).toBe(true);
    expect(result.items.find(row => row.scopeItemId === "w")?.estimateChanges).toContain("PHASE_ALLOCATION_CHANGED");
    for (const summary of result.phaseLedger.summaries) {
      expect(total(result.phaseLedger.legs.filter(leg => summary.legIds.includes(leg.id)).map(leg => leg.signedAmount))).toBe(summary.delta);
    }
    expect(compareBaselines(a, b, "COMMERCIAL_BUFFER").phaseLedger.available).toBe(false);
    expect(compareBaselines(a, b, "QUOTED_EFFORT").phaseLedger.available).toBe(false);
    assertEffortReconciliation(result);
  });

  it("separates resource FTE/pinned-version changes, unknown duration, and qualitative requirements from engineering hours", () => {
    const p1 = phase("phase");
    const p2 = phase("phase", 2, null);
    const a = snapshot("A", [item("root", null), item("w", "root", "10", { resources: [{ resourceTypeId: "plc", name: "PLC", assignmentUnits: "0.2", phase: p1, resourceDemandHours: "1.6" }] })], [p1]);
    const b = snapshot("B", [item("root", null), item("w", "root", "10", { revisionId: "w-r2", resources: [
      { resourceTypeId: "plc", name: "PLC", assignmentUnits: "2", phase: p2, resourceDemandHours: null },
      { resourceTypeId: "admin", name: "Admin", assignmentUnits: null, phase: null, resourceDemandHours: null },
    ] })], [p2]);
    const result = compareBaselines(a, b);
    expect(result.delta).toBe("0.000000");
    expect(result.resourceLedger.summaries).toHaveLength(2);
    const revised = result.resourceLedger.summaries.find(row => row.label.includes("PLC"))!;
    expect(revised).toMatchObject({ beforeUnits: "0.200000", afterUnits: "2.000000", deltaUnits: "1.800000", beforeHours: "1.600000", afterHours: null, deltaHours: null });
    expect(result.resourceLedger.summaries.find(row => row.label.includes("Admin"))).toMatchObject({ deltaUnits: "0.000000", qualitativeCount: 1 });
    for (const summary of result.resourceLedger.summaries) {
      const legs = result.resourceLedger.legs.filter(leg => summary.legIds.includes(leg.id));
      expect(total(legs.map(leg => leg.signedAssignmentUnits ?? "0"))).toBe(summary.deltaUnits);
    }
    assertEffortReconciliation(result);
  });

  it("keeps multiple intervening Change Set explanations descriptive with exact overlapping contribution sets", () => {
    const a = snapshot("A", [item("root", null), item("w", "root", "10")]);
    const b = snapshot("B", [item("root", null), item("w", "root", "20")]);
    b.changes = [2, 3].map(sequence => ({ changeSetId: `change-${sequence}`, code: `CS${sequence}`, reasonCode: "CLARIFIED_SCOPE",
      internalReason: "Reviewed scope clarification", customerExplanation: null, sourceType: "MANUAL", sourceReference: null,
      sequence, scopeItemId: "w", phaseId: null }));
    const result = compareBaselines(a, b);
    expect(result.summaries.changeSets).toHaveLength(2);
    expect(result.summaries.changeSets.every(row => row.mode === "NON_ADDITIVE" && row.delta === "10.000000")).toBe(true);
    const report = renderBaselineReport(result);
    expect(report).toContain("Reconciliation: PASS");
    expect(report).toContain("10.000000");
    expect(report).toContain("Test");
    expect(report).not.toContain("LOCAL_" + "UNVERIFIED");
    expect(report).toContain("Reviewed scope clarification");
    expect(report).toContain("Canonical effort ledger");
    expect(report).toContain("not a database backup");
    assertEffortReconciliation(result);
  });

  it("routes a moved group's Change Set context to unchanged descendant work packages", () => {
    const groups = [item("root", null), item("old", "root"), item("new", "root")];
    const a = snapshot("A", [...groups, item("branch", "old"), item("w", "branch", "10")]);
    const b = snapshot("B", [...groups, item("branch", "new", undefined, { revisionId: "branch-r2" }), item("w", "branch", "10")]);
    b.changes = [{ changeSetId: "move-group", code: "MOVE", reasonCode: "STRUCTURAL_REORGANISATION", internalReason: "Move assembly branch",
      customerExplanation: null, sourceType: "MANUAL", sourceReference: null, sequence: 3, scopeItemId: "branch", phaseId: null }];
    const result = compareBaselines(a, b);
    expect(result.summaries.changeSets[0]?.legIds).toHaveLength(2);
    expect(result.summaries.hierarchy.find(row => row.id === "old")?.delta).toBe("-10.000000");
    expect(result.summaries.hierarchy.find(row => row.id === "new")?.delta).toBe("10.000000");
    expect(result.items.find(row => row.scopeItemId === "w")?.classifications).toEqual(["UNCHANGED"]);
    assertEffortReconciliation(result);
  });

  it("warns when duplicate display codes obscure a changed stable identity set", () => {
    const a = snapshot("A", [item("root", null), item("first", "root", "10", { code: "shared" }), item("second", "root", "5", { code: "shared" })]);
    const b = snapshot("B", [item("root", null), item("second", "root", "5", { code: "shared" })]);
    const result = compareBaselines(a, b);
    expect(result.warnings.some(warning => warning.includes("Code shared is ambiguous"))).toBe(true);
    expect(result.warnings.some(warning => warning.includes("Code shared identifies different stable scope"))).toBe(true);
    assertEffortReconciliation(result);
  });

  it("rejects corrupt memberships and mismatched stored values instead of inventing a residual", () => {
    const a = snapshot("A", [item("root", null), item("w", "root", "10")]);
    const corrupt = structuredClone(a);
    corrupt.items[1]!.estimate!.components[0]!.hours = "9";
    expect(() => compareBaselines(a, corrupt)).toThrow("no balancing residual");
    const crossProject = structuredClone(a);
    crossProject.project.id = "other";
    expect(() => compareBaselines(a, crossProject)).toThrow("same project");
    const orphan = snapshot("B", [item("w", "absent", "10")]);
    expect(() => compareBaselines(a, orphan)).toThrow("ancestor-closed");
    const summary = structuredClone(a);
    summary.baseline.totals.expectedEffortHours = "11";
    expect(() => compareBaselines(a, summary)).toThrow("summary totals");
  });
});


  function demandSnapshot(id: string, mode: "LEGACY_PINNED" | "CAPTURED_PHASE", captured: WorkspacePhase, pins: WorkspacePhase[]) {
    const items = [item("root", null), ...pins.map((pin, index) => item(`wp${index}`, "root", "10", {
      resources: [{ resourceTypeId: "sw", name: "Software", phase: pin, assignmentUnits: "0.2",
        resourceDemandHours: pin.workingDurationMinutes === null ? null : fixedDecimal(decimal(pin.workingDurationMinutes).times("0.2").div(60), 6) }],
    }))];
    const value = snapshot(id, items, [captured]); value.baseline.phaseResolutionMode = mode; return value;
  }
describe("D-089 demand context decomposition", () => {
  it.each([14400, 19200])("preserves 32 h legacy fact and separates pre-A pinning from real change to %s min", minutes => {
    const a = demandSnapshot("A", "LEGACY_PINNED", phase("p", 2, "14400"), [phase("p", 1, "9600")]);
    const b = demandSnapshot("B", "CAPTURED_PHASE", phase("p", 3, String(minutes)), [phase("p", 3, String(minutes))]);
    const c = compareBaselines(a, b);
    expect(c.resourceLedger.legs[0]).toMatchObject({ resourceDemandHours: "32.000000", companionDemandHours: "48.000000", legacyPinningEffectHours: "16.000000" });
    expect(c.resourceLedger.summaries).toHaveLength(1);
    expect(c.resourceLedger.summaries[0]).toMatchObject({ beforeHours: "32.000000", afterHours: minutes === 14400 ? "48.000000" : "64.000000",
      beforePinningEffectHours: "16.000000", afterPinningEffectHours: "0.000000", realChangeHours: minutes === 14400 ? "0.000000" : "16.000000", deltaUnits: "0.000000", bridgeReconciled: true });
    expect(c.items[1]!.classifications).toEqual(["UNCHANGED"]);
    expect(c.delta).toBe("0.000000"); expect(c.changeContext).toEqual([]);
  });
  it("reconciles mixed legacy pins on both sides without forcing one duration", () => {
    const a = demandSnapshot("A", "LEGACY_PINNED", phase("p", 2, "14400"), [phase("p", 1, "9600"), phase("p", 2, "14400")]);
    const b = demandSnapshot("B", "LEGACY_PINNED", phase("p", 3, "19200"), [phase("p", 1, "9600"), phase("p", 2, "14400")]);
    expect(compareBaselines(a,b).resourceLedger.summaries[0]).toMatchObject({ beforeHours: "80.000000", afterHours: "80.000000", beforePinningEffectHours: "16.000000", afterPinningEffectHours: "48.000000", realChangeHours: "32.000000", bridgeReconciled: true });
    b.phases[0]!.workingDurationMinutes = null;
    expect(compareBaselines(a,b).resourceLedger.summaries[0]).toMatchObject({ afterCompanionHours: null, afterPinningEffectHours: null, bridgeReconciled: null });
  });
  it.each(["EXPECTED_EFFORT", "CONTINGENCY", "COMMERCIAL_BUFFER"] as const)("captured duration-only change affects demand but not %s or allocation hours", metric => {
    const p1=phase("p",1,"9600"),p2=phase("p",2,"14400");
    const a=demandSnapshot("A","CAPTURED_PHASE",p1,[p1]),b=demandSnapshot("B","CAPTURED_PHASE",p2,[p2]);
    for (const snapshot of [a,b]) {
      const owner=snapshot.items.find(i=>i.estimate)!;
      owner.resources[0]!.savedPhaseRevisionId=p1.revisionId;
      owner.estimate!.allocations=[{target:"direct_hours/direct_effort",category:"EXPECTED",hours:"10",basisType:"HOURS",basisValue:"10",savedPhaseRevisionId:p1.revisionId,phase:snapshot.phases[0]!}];
    }
    const c=compareBaselines(a,b,metric);
    expect(c.delta).toBe("0.000000");expect(c.items[1]!.estimateChanges).toEqual([]);expect(c.items[1]!.classifications).toEqual(["UNCHANGED"]);
    expect(c.resourceLedger.summaries[0]).toMatchObject({beforeHours:"32.000000",afterHours:"48.000000",deltaUnits:"0.000000",realChangeHours:"16.000000",beforePinningEffectHours:"0.000000",afterPinningEffectHours:"0.000000",bridgeReconciled:true});
    expect(c.phaseLedger.available).toBe(metric !== "COMMERCIAL_BUFFER");
    expect(c.phaseLedger.summaries.map(summary => summary.delta)).toEqual(metric === "EXPECTED_EFFORT" ? ["0.000000"] : []);
  });
  it("keeps rename/date-only phase edits in annotations without fabricated owner changes",()=>{
    const p1=phase("p",1,"9600"),p2={...p1,revisionId:"p-r2",revisionNumber:2,name:"New phase name",startDate:"2026-11-01",finishDate:"2026-12-31"};
    const c=compareBaselines(demandSnapshot("A","CAPTURED_PHASE",p1,[p1]),demandSnapshot("B","CAPTURED_PHASE",p2,[p2]));
    expect(c.resourceLedger.summaries[0]).toMatchObject({deltaHours:"0.000000",deltaUnits:"0.000000",realChangeHours:"0.000000"});
    expect(c.resourceLedger.summaries[0]!.afterPhaseAnnotations[0]).toContain("2026-11-01");
    expect(c.phaseChanges[0]!.classification).toBe("MODIFIED");expect(c.items[1]!.classifications).toEqual(["UNCHANGED"]);
  });

});


describe("D-089 export review regressions", () => {
  it("matches header and separator cell counts in every Markdown table", () => {
    const a = demandSnapshot("A", "LEGACY_PINNED", phase("p", 2, "14400"), [phase("p", 1, "9600")]);
    const b = demandSnapshot("B", "CAPTURED_PHASE", phase("p", 3, "19200"), [phase("p", 1, "9600")]);
    const lines = renderBaselineReport(compareBaselines(a, b)).split("\n");
    const cells = (line: string) => line.split(/(?<!\\)\|/).slice(1, -1);
    let tables = 0;
    lines.forEach((line, index) => {
      if (!/^\|[ :|\-]+\|$/.test(line)) return;
      tables++;
      expect(cells(line), `table header: ${lines[index - 1]}`).toHaveLength(cells(lines[index - 1]!).length);
    });
    expect(tables).toBe(19);
  });
  it("exports negative bridge amounts as numeric cells and guards formula text with leading controls", () => {
    const a = demandSnapshot("A", "LEGACY_PINNED", phase("p", 2, "4800"), [phase("p", 1, "9600")]);
    const b = demandSnapshot("B", "CAPTURED_PHASE", phase("p", 2, "4800"), [phase("p", 1, "9600")]);
    const comparison = compareBaselines(a, b);
    expect(comparison.resourceLedger.summaries[0]!.beforePinningEffectHours).toBe("-16.000000");
    const csv = renderResourceCsv(comparison);
    expect(csv).toContain('"-16.000000"');
    expect(csv).not.toContain("'-16.000000");
    expect(csvCell(" \t=1+1")).toBe('"\' \t=1+1"');
    expect(csvCell("\u0000@SUM(A1)")).toBe('"\'\u0000@SUM(A1)"');
  });
});
