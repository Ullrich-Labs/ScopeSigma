import type { BaselineSummary } from "@/contracts/baseline-delta";
import { assert, describe, expect, it } from "vitest";
import { decimal } from "@/domain/decimal";
import { buildGroupTrend, groupOptions, maxTrendGroups, type GroupHistory, type GroupHistoryItem } from "./group-trend";

type Node = [id: string, parent: string | null, kind: "G" | "W", title: string, hours?: string, code?: string];

/** One baseline: the root group "root", then the given nodes in order. Saved totals are exact sums unless overridden. */
function baseline(id: string, sequence: number, nodes: Node[], savedTotal?: string): { summary: BaselineSummary; items: GroupHistoryItem[] } {
  const items: GroupHistoryItem[] = [["root", null, "G", "Project"] as Node, ...nodes].map(([scopeItemId, parentId, kind, title, hours, code], sortOrder) => ({
    baselineId: id, scopeItemId, parentId, sortOrder, title, code: code ?? null, nodeType: kind === "G" ? "GROUP" : "WORK_PACKAGE",
    totals: kind === "W" ? { expectedEffortHours: hours ?? "0", contingencyHours: "1.000000", commercialBufferHours: "0", quotedEffortHours: "0" } : null,
  }));
  const expected = items.reduce((sum, item) => sum.plus(item.totals?.expectedEffortHours ?? "0"), decimal("0")).toFixed(6);
  const contingency = items.reduce((sum, item) => sum.plus(item.totals?.contingencyHours ?? "0"), decimal("0")).toFixed(6);
  return { items, summary: { id, projectId: "p", name: `Baseline ${id}`, versionLabel: null, snapshotSequence: sequence,
    createdAt: `2026-11-${String(sequence + 1).padStart(2, "0")}T10:00:00.000Z`, actorName: "Tester", actorAssurance: "LOCAL_UNVERIFIED",
    totals: { expectedEffortHours: savedTotal ?? expected, contingencyHours: contingency, commercialBufferHours: "0.000000", quotedEffortHours: "0.000000" },
    scopeCount: items.length, workPackageCount: 0, estimateCount: 0, phaseCount: 0 } };
}

function history(...rows: ReturnType<typeof baseline>[]): GroupHistory {
  // Deliberately unordered input: the module orders by snapshot sequence.
  return { baselines: [...rows].reverse().map(row => row.summary), items: rows.flatMap(row => row.items) };
}

const values = (trend: ReturnType<typeof buildGroupTrend>, id: string) => {
  assert(trend.kind === "trend");
  return trend.series.find(line => line.id === id)!.cells.map(cell => "value" in cell ? cell.value : cell.gap);
};

describe("group trend across saved baselines (#493)", () => {
  const b1 = baseline("b1", 1, [["g1", "root", "G", "Mechanical", undefined, "1"], ["g2", "root", "G", "Electrical", undefined, "2"],
    ["wp1", "g1", "W", "Frame", "10"], ["wp2", "g2", "W", "Wiring", "5"], ["wp3", "root", "W", "Root package", "2"]]);
  // wp2 moves into g1; g1 is renamed; a level 2 group appears under g1.
  const b2 = baseline("b2", 2, [["g1", "root", "G", "Mechanics", undefined, "1"], ["g2", "root", "G", "Electrical", undefined, "2"],
    ["g11", "g1", "G", "Sub", undefined, "1.1"], ["wp1", "g11", "W", "Frame", "12.25"], ["wp2", "g1", "W", "Wiring", "5"], ["wp3", "root", "W", "Root package", "2"]]);
  // wp2 moves back out of g1.
  const b3 = baseline("b3", 3, [["g1", "root", "G", "Mechanics", undefined, "1"], ["g2", "root", "G", "Electrical", undefined, "2"],
    ["g11", "g1", "G", "Sub", undefined, "1.1"], ["wp1", "g11", "W", "Frame", "12.25"], ["wp2", "g2", "W", "Wiring", "6"], ["wp3", "root", "W", "Root package", "2"]]);

  it("resolves membership in each baseline's own hierarchy and keeps a renamed group on one line by stable id", () => {
    const trend = buildGroupTrend(history(b1, b2, b3), "EXPECTED_EFFORT", { a: "b1", b: "b3" }, ["g1", "g2"]);
    assert(trend.kind === "trend");
    expect(trend.baselines.map(row => [row.name, row.selection])).toEqual([["Baseline b1", "A"], ["Baseline b2", null], ["Baseline b3", "B"]]);
    expect(values(trend, "g1")).toEqual(["10.000000", "17.250000", "12.250000"]);
    expect(values(trend, "g2")).toEqual(["5.000000", "0.000000", "6.000000"]);
    expect(trend.series.map(line => line.label)).toEqual(["1 Mechanics", "2 Electrical"]);
    expect(trend.explicit).toBe(true);
    expect(trend.reversed).toBe(false);
  });

  it("offers Level 1 and Level 2 groups of Baseline B by their B path, in outline order", () => {
    expect(groupOptions(b3.items)).toEqual([
      { id: "g1", level: 1, path: "1 Mechanics" }, { id: "g11", level: 2, path: "1 Mechanics / 1.1 Sub" }, { id: "g2", level: 1, path: "2 Electrical" },
    ]);
  });

  it("shows a gap with its reason for a group that is missing or a work package, never a zero", () => {
    const trend = buildGroupTrend(history(b1, b2, b3), "EXPECTED_EFFORT", { a: "b1", b: "b3" }, ["g11"]);
    expect(values(trend, "g11")).toEqual(["MISSING", "12.250000", "12.250000"]);
    const retyped = baseline("b0", 0, [["g1", "root", "G", "Mechanical"], ["g11", "g1", "W", "Sub", "4"]]);
    expect(values(buildGroupTrend(history(retyped, b3), "EXPECTED_EFFORT", { a: "b0", b: "b3" }, ["g11"]), "g11")).toEqual(["WORK_PACKAGE", "12.250000"]);
  });

  it("sums stored values exactly for the selected metric without float drift", () => {
    const a = baseline("a", 1, [["g", "root", "G", "G"], ["w1", "g", "W", "W1", "0.1"], ["w2", "g", "W", "W2", "0.2"], ["w3", "g", "W", "W3", "0.000001"]]);
    expect(values(buildGroupTrend(history(a), "EXPECTED_EFFORT", { a: "a", b: "a" }, ["g"]), "g")).toEqual(["0.300001"]);
    expect(values(buildGroupTrend(history(a), "EXPECTED_PLUS_CONTINGENCY", { a: "a", b: "a" }, ["g"]), "g")).toEqual(["3.300001"]);
  });

  it("replaces the chart with a mismatch when Level 1 groups plus root packages miss the saved total", () => {
    const broken = baseline("x", 2, [["g1", "root", "G", "Mechanical"], ["wp1", "g1", "W", "Frame", "10"]], "10.000001");
    const result = buildGroupTrend(history(b1, broken), "EXPECTED_EFFORT", { a: "b1", b: "x" }, null);
    expect(result).toEqual({ kind: "mismatch", options: [{ id: "g1", level: 1, path: "Mechanical" }], selected: ["g1"], explicit: false });
  });

  it("defaults to the Level 1 group with the largest absolute A→B change, ties in outline order", () => {
    // g1: 10 → 12.25 (+2.25); g2: 5 → 6 (+1).
    const chosen = buildGroupTrend(history(b1, b2, b3), "EXPECTED_EFFORT", { a: "b1", b: "b3" }, null);
    assert(chosen.kind === "trend");
    expect(chosen.selected).toEqual(["g1"]);
    expect(chosen.explicit).toBe(false);
    const tieA = baseline("ta", 1, [["g1", "root", "G", "Zeta"], ["g2", "root", "G", "Alpha"], ["w1", "g1", "W", "A", "1"], ["w2", "g2", "W", "B", "1"]]);
    const tieB = baseline("tb", 2, [["g1", "root", "G", "Zeta"], ["g2", "root", "G", "Alpha"], ["w1", "g1", "W", "A", "4"], ["w2", "g2", "W", "B", "-2"]]);
    const tie = buildGroupTrend(history(tieA, tieB), "EXPECTED_EFFORT", { a: "ta", b: "tb" }, null);
    assert(tie.kind === "trend");
    expect(tie.selected).toEqual(["g1"]); // Both change by 3; g1 comes first in Baseline B's outline.
    // A Level 2 group with a larger change is never the default.
    const l2 = buildGroupTrend(history(b1, b3), "EXPECTED_EFFORT", { a: "b1", b: "b3" }, null);
    assert(l2.kind === "trend");
    expect(l2.selected).toEqual(["g1"]);
  });

  it("rejects unknown, non-group, deep, duplicated, empty and over-limit selections instead of dropping them", () => {
    const deep = baseline("d", 4, [["g1", "root", "G", "L1"], ["g2", "g1", "G", "L2"], ["g3", "g2", "G", "L3"], ["w", "g3", "W", "W", "1"]]);
    const h = history(b1, b3, deep);
    for (const requested of [["nope"], ["wp1"], ["root"], ["g1", "g1"], [], Array.from({ length: maxTrendGroups + 1 }, () => "g1")]) {
      expect(buildGroupTrend(h, "EXPECTED_EFFORT", { a: "b1", b: "b3" }, requested)).toEqual({ kind: "invalid" });
    }
    expect(buildGroupTrend(h, "EXPECTED_EFFORT", { a: "b1", b: "d" }, ["g3"])).toEqual({ kind: "invalid" });
    expect(buildGroupTrend(h, "EXPECTED_EFFORT", { a: "b1", b: "foreign" }, null)).toEqual({ kind: "invalid" });
  });

  it("accepts exactly five groups and keeps their requested order", () => {
    const nodes: Node[] = Array.from({ length: 6 }, (_, index): Node[] => [[`g${index}`, "root", "G", `G${index}`], [`w${index}`, `g${index}`, "W", `W${index}`, String(index)]]).flat();
    const five = baseline("f", 1, nodes);
    const ids = ["g4", "g0", "g2", "g1", "g3"];
    const trend = buildGroupTrend(history(five), "EXPECTED_EFFORT", { a: "f", b: "f" }, ids);
    assert(trend.kind === "trend");
    expect(trend.series.map(line => line.id)).toEqual(ids);
    expect(trend.baselines[0]!.selection).toBe("AB");
  });

  it("still reconciles every baseline when Baseline B offers no group", () => {
    const flat = baseline("flat", 2, [["w", "root", "W", "Only package", "9"]], "10.000000");
    expect(buildGroupTrend(history(b1, flat), "EXPECTED_EFFORT", { a: "b1", b: "flat" }, null))
      .toEqual({ kind: "mismatch", options: [], selected: [], explicit: false });
    const earlier = baseline("e", 0, [["g1", "root", "G", "Mechanical"], ["wp1", "g1", "W", "Frame", "10"]], "11.000000");
    const okFlat = baseline("ok", 3, [["w", "root", "W", "Only package", "3"]]);
    expect(buildGroupTrend(history(earlier, okFlat), "EXPECTED_EFFORT", { a: "e", b: "ok" }, null).kind).toBe("mismatch");
    expect(buildGroupTrend(history(flat), "EXPECTED_EFFORT", { a: "flat", b: "flat" }, ["g1"])).toEqual({ kind: "invalid" });
  });

  it("reports when Baseline B has no Level 1 or Level 2 groups", () => {
    const flat = baseline("flat", 1, [["w", "root", "W", "Only package", "3"]]);
    expect(buildGroupTrend(history(flat), "EXPECTED_EFFORT", { a: "flat", b: "flat" }, null)).toEqual({ kind: "none" });
  });
});
