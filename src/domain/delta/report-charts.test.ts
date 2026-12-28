import { comparisonMetrics } from "@/contracts/baseline-delta";
import { assert, describe, expect, it } from "vitest";
import { compareBaselines } from "./compare-baselines";
import { buildCustomerReport } from "./customer-report";
import { customerReportFixture } from "./customer-report-fixture";
import { component, estimate, item, snapshot, total } from "./comparison-fixtures";
import { buildBaselineTrend, buildReportDriverChart } from "./report-charts";

const options = { includeInternalReasons: false, branchLevels: "all" as const, generatedAt: "2026-11-20T12:00:00Z" };

function changedPackages(deltas: readonly number[]) {
  const a = snapshot("A", deltas.map((_, index) => item(String(index), null, "20")));
  const b = snapshot("B", deltas.map((delta, index) => {
    const id = String(index), hours = String(20 + delta);
    return item(id, null, hours, { title: `Changed package ${index}`, estimate: estimate(id, hours) });
  }));
  return buildCustomerReport(compareBaselines(a, b), options);
}

describe("report driver charts", () => {
  it("keeps ledger order, excludes zero-hour edits and reconciles the five largest changes plus a zero-net remainder", () => {
    const report = changedPackages([5, -5, 8, -7, 6, 2, -2, 0]);
    const chart = buildReportDriverChart(report)!;
    expect(chart.drivers).toEqual(report.drivers.map(({ label, delta }) => ({ kind: "driver", label, delta })));
    expect(chart.workPackages.map(row => row.label)).toEqual([2, 3, 4, 0, 1].map(index => `${index} · Changed package ${index}`));
    expect(chart.remainder).toEqual({ kind: "remainder", label: "All other changed work packages (2)", delta: "0.000000", workPackageCount: 2 });
    expect(chart.total).toEqual({ kind: "total", label: "Whole-project change", delta: "7.000000" });
    expect(total(chart.drivers.map(row => row.delta))).toBe(chart.total.delta);
    expect(total([...chart.workPackages.map(row => row.delta), chart.remainder!.delta])).toBe(chart.total.delta);
    expect(chart.maxAbs).toBe("8.000000");
  });

  it("keeps fewer than five changes and combines a signed remainder only when needed", () => {
    const few = buildReportDriverChart(changedPackages([3, -4, 1]))!;
    expect(few.workPackages.map(row => row.delta)).toEqual(["-4.000000", "3.000000", "1.000000"]);
    expect(few.remainder).toBeNull();
    const many = buildReportDriverChart(changedPackages([-9, -8, -7, -6, -5, -4, 1]))!;
    expect(many.remainder).toMatchObject({ delta: "-3.000000", workPackageCount: 2 });
  });

  it("reverses the signed changes when the baselines are swapped", () => {
    const { a, b, comparison } = customerReportFixture();
    const forward = buildReportDriverChart(buildCustomerReport(comparison, options))!;
    const reverse = buildReportDriverChart(buildCustomerReport(compareBaselines(b, a), options))!;
    expect(reverse.drivers).toEqual(forward.drivers.map(row => ({ ...row, delta: `-${row.delta}` })));
    expect([forward.workPackages[0]!.delta, reverse.workPackages[0]!.delta, reverse.total.delta]).toEqual(["3.000000", "-3.000000", "-3.000000"]);
  });

  it("distinguishes zero-net movement from no numerical change and suppresses unreconciled data", () => {
    const offsets = buildReportDriverChart(changedPackages([5, -5]))!;
    expect(offsets.movement).toBe("offsetting");
    expect(offsets.drivers).toEqual([expect.objectContaining({ delta: "0.000000" })]);
    expect(offsets.total.delta).toBe("0.000000");

    const { a } = customerReportFixture();
    const same = buildCustomerReport(compareBaselines(a, a), options);
    expect(buildReportDriverChart(same)).toMatchObject({ movement: "none", drivers: [], workPackages: [], maxAbs: "0.000000" });
    expect(buildReportDriverChart({ ...same, reconciled: false })).toBeNull();
  });
});

describe("saved-baseline trend", () => {
  const values = {
    EXPECTED_EFFORT: ["10.125000", "20.250000", "30.375000"],
    CONTINGENCY: ["1.250000", "2.500000", "3.750000"],
    EXPECTED_PLUS_CONTINGENCY: ["11.375000", "22.750000", "34.125000"],
    COMMERCIAL_BUFFER: ["0.125000", "0.250000", "0.375000"],
    QUOTED_EFFORT: ["11.500000", "23.000000", "34.500000"],
  };

  it.each(comparisonMetrics)("keeps all saved values in snapshot order and reconciles %s to A and B", metric => {
    const saved = ["A", "Intermediate baseline", "B"].map((name, index) => {
      const expected = values.EXPECTED_EFFORT[index]!, contingency = values.CONTINGENCY[index]!, buffer = values.COMMERCIAL_BUFFER[index]!;
      const result = snapshot(name, [item("package", null, expected, { estimate: estimate("package", expected, {
        contingencyHours: contingency, commercialBufferHours: buffer, quotedEffortHours: values.QUOTED_EFFORT[index]!,
        components: [component("effort", expected), component("contingency", contingency, "CONTINGENCY"), component("buffer", buffer, "COMMERCIAL_BUFFER")],
      }) })]);
      result.baseline.id = `019a0000-0000-7000-8000-00000000000${index}`;
      result.baseline.createdAt = `2026-11-20T12:0${index === 0 ? 3 : index}:00.000Z`;
      return result;
    });
    const [a, middle, b] = [saved[0]!, saved[1]!, saved[2]!];
    // A has the lowest sequence despite its later timestamp. Time breaks the tie between the other two.
    expect(middle.baseline.snapshotSequence).toBe(b.baseline.snapshotSequence);
    const report = buildCustomerReport(compareBaselines(a, b, metric), options);
    const trend = buildBaselineTrend([b.baseline, middle.baseline, a.baseline], metric, { a: a.baseline.id, b: b.baseline.id }, report);
    assert(trend && trend !== "mismatch");
    expect(trend.metric).toBe(report.metric);
    expect(trend.reversed).toBe(false);
    expect(trend.points.map(point => point.value)).toEqual(values[metric]);
    expect(trend.points.map(point => point.selection)).toEqual(["A", null, "B"]);
    expect(trend.points[1]).toMatchObject({ name: "Intermediate baseline", date: "2026-11-20", savedAt: "2026-11-20 12:01:00 UTC" });
    expect([trend.points[0]!.value, trend.points[2]!.value]).toEqual([report.totalA, report.totalB]);
    expect(JSON.stringify(trend)).not.toMatch(/019a0000|snapshotSequence|LOCAL_UNVERIFIED/);
  });

  it("keeps equal values with reversed selections and preserves input order on exact ties", () => {
    const { a } = customerReportFixture();
    const older = a.baseline;
    const listing = [{ ...older, id: "B2" }, { ...older, id: "X", name: "Exact tie" }, older];
    const report = buildCustomerReport(compareBaselines(a, a), options);
    const trend = buildBaselineTrend(listing, "EXPECTED_EFFORT", { a: older.id, b: "B2" }, report);
    assert(trend && trend !== "mismatch");
    expect(trend.reversed).toBe(true);
    expect(trend.points.map(point => [point.selection, point.value])).toEqual([["B", "10.000000"], [null, "10.000000"], ["A", "10.000000"]]);
    expect(trend.points[1]!.name).toBe("Exact tie");
  });

  it("marks the single point as both baselines and suppresses even an incomplete list on a failed report", () => {
    const { a } = customerReportFixture();
    const report = buildCustomerReport(compareBaselines(a, a), options);
    const selected = { a: a.baseline.id, b: a.baseline.id };
    const trend = buildBaselineTrend([a.baseline], "EXPECTED_EFFORT", selected, report)!;
    expect(trend).toMatchObject({ reversed: false, points: [{ selection: "AB", value: "10.000000" }] });
    expect(buildBaselineTrend([], "EXPECTED_EFFORT", selected, { ...report, reconciled: false })).toBeNull();
  });

  it("reports absent selections and mismatched exact totals on either side", () => {
    const { a, b, comparison } = customerReportFixture();
    const report = buildCustomerReport(comparison, options);
    const listing = [b.baseline, a.baseline];
    const selected = { a: a.baseline.id, b: b.baseline.id };
    expect(buildBaselineTrend([b.baseline], "EXPECTED_EFFORT", selected, report)).toBe("mismatch");
    expect(buildBaselineTrend([a.baseline], "EXPECTED_EFFORT", selected, report)).toBe("mismatch");
    expect(buildBaselineTrend(listing, "EXPECTED_EFFORT", selected, { ...report, totalA: "10.000001" })).toBe("mismatch");
    expect(buildBaselineTrend(listing, "EXPECTED_EFFORT", selected, { ...report, totalB: "13.000001" })).toBe("mismatch");
  });
});
