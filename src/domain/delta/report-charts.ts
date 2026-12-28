import type { BaselineSummary, ComparisonMetric } from "@/contracts/baseline-delta";
import { decimal, fixedDecimal } from "@/domain/decimal";
import { storedMetric } from "./compare-baselines";
import { customerTableTitles, formatReportUtc, type CustomerReport } from "./customer-report";
import { customerMetrics } from "@/shared/plain-language";

export type ReportBarKind = "driver" | "workPackage" | "remainder" | "total";
export interface ReportBar {
  kind: ReportBarKind;
  label: string;
  delta: string;
}

export interface ReportDriverChart {
  movement: "none" | "offsetting" | "net";
  drivers: ReportBar[];
  workPackages: ReportBar[];
  remainder: (ReportBar & { workPackageCount: number }) | null;
  total: ReportBar;
  maxAbs: string;
}

export const reportChartText = {
  driversHeading: "What changed the total",
  offsets: "Some changes cancel out and show 0.",
  waterfallDescription: (a: string, b: string, drivers: readonly { label: string; value: string }[], net: string, showDetailTable = true) =>
    `Waterfall. Baseline A ${a} h to Baseline B ${b} h. ${drivers.map(({ label, value }) => `${label}: ${value}`).join("; ")}. ` +
    `Total change ${net}.` + (showDetailTable ? ` Values are in ${customerTableTitles.drivers}.` : ""),
  levelLabel: (side: "A" | "B", hours: string) => `${side} · ${hours} h`,
  totalChange: "Total change",
  baselineDifference: "B − A",
  addsUpBeforeRounding: "adds up before rounding",
  increaseLegend: "Increase (+)",
  decreaseLegend: "Decrease (−), hatched",
  packagesHeading: "Where it changed · largest work-package changes (up to five)",
  workPackage: "Work package",
  packagesCaption: "Largest work-package changes",
  directions: "← Decrease · Increase →",
  changeHours: "Change h",
  total: "Whole-project change",
  packageLabel: (code: string, title: string) => `${code} · ${title}`,
  remainder: (count: number) => `All other changed work packages (${count})`,
  noMovement: "No hours changed between Baseline A and Baseline B.",
  noPackages: "No work package's hours changed overall.",
  suppressed: "Charts are hidden because the totals do not match.",
  mismatchSuppressed: "Charts are hidden because the saved baseline totals do not match this report.",
  trendHeading: "Values at saved baselines",
  trendNote: (metric: string) => `${metric} for the whole project, in hours. Dates are UTC. Shows one point per saved baseline, oldest first. The line only connects the points and does not show values in between.`,
  reversed: "Baseline A is newer, so it appears to the right of Baseline B.",
  singleBaseline: "Only one saved baseline is available.",
  trendTitle: (metric: string) => `Values at saved baselines: ${metric}`,
  trendDescription: (count: number, first: string, last: string, a: string, b: string) =>
    `${count} saved ${count === 1 ? "baseline" : "baselines"} from ${first} to ${last} (UTC). Baseline A ${a} h, Baseline B ${b} h. Values are in the table below.`,
  pointTitle: (point: TrendPoint, value: string) => `${point.name} · ${point.savedAt} · ${value} h`,
  pointLabel: (selection: string, value: string) => `${selection} · ${value} h`,
  selection: { A: "A", B: "B", AB: "A and B" },
  baseline: "Baseline",
  version: "Version",
  noVersion: "—",
  savedUtc: "Saved (UTC)",
  metricHours: (metric: string) => `${metric} h`,
  selected: "Selected",
} as const;

export function buildReportDriverChart(report: CustomerReport): ReportDriverChart | null {
  if (!report.reconciled) return null;

  const drivers = report.drivers.map(({ label, delta }): ReportBar => ({ kind: "driver", label, delta }));
  const changed = report.workPackages.filter(row => !decimal(row.delta).isZero());
  const workPackages = changed.slice(0, 5).map(({ code, title, delta }): ReportBar => ({
    kind: "workPackage", label: reportChartText.packageLabel(code, title), delta,
  }));
  const total: ReportBar = { kind: "total", label: reportChartText.total, delta: report.delta };
  const workPackageCount = changed.length - workPackages.length;
  const remainder: ReportDriverChart["remainder"] = workPackageCount > 0 ? {
    kind: "remainder",
    label: reportChartText.remainder(workPackageCount),
    delta: fixedDecimal(workPackages.reduce((remaining, row) => remaining.minus(row.delta), decimal(total.delta)), 6),
    workPackageCount,
  } : null;
  const maxAbs = [...drivers, ...workPackages, ...(remainder ? [remainder] : [])].reduce((max, row) => {
    const magnitude = decimal(row.delta).abs();
    return magnitude.gt(max) ? magnitude : max;
  }, decimal(total.delta).abs());
  const movement = drivers.length === 0 && changed.length === 0
    ? "none" : decimal(total.delta).isZero() ? "offsetting" : "net";

  return { movement, drivers, workPackages, remainder, total, maxAbs: fixedDecimal(maxAbs, 6) };
}

export type TrendSelection = "A" | "B" | "AB" | null;
export interface TrendPoint {
  name: string;
  versionLabel: string | null;
  date: string;
  savedAt: string;
  value: string;
  selection: TrendSelection;
}

export interface BaselineTrend {
  metric: string;
  points: TrendPoint[];
  reversed: boolean;
}

export type BaselineTrendResult = BaselineTrend | "mismatch" | null;

export function buildBaselineTrend(
  baselines: readonly BaselineSummary[],
  metric: ComparisonMetric,
  selected: { a: string; b: string },
  report: Pick<CustomerReport, "totalA" | "totalB" | "reconciled">,
): BaselineTrendResult {
  if (!report.reconciled) return null;

  const ordered = [...baselines].sort((a, b) => a.snapshotSequence - b.snapshotSequence || a.createdAt.localeCompare(b.createdAt));
  const a = ordered.findIndex(row => row.id === selected.a);
  const b = ordered.findIndex(row => row.id === selected.b);
  const points = ordered.map((baseline, index): TrendPoint => {
    const savedAt = formatReportUtc(baseline.createdAt);
    return {
      name: baseline.name,
      versionLabel: baseline.versionLabel,
      date: savedAt.slice(0, 10),
      savedAt,
      value: storedMetric(baseline.totals, metric),
      selection: index === a ? (index === b ? "AB" : "A") : index === b ? "B" : null,
    };
  });
  if (a < 0 || b < 0 || !decimal(points[a]!.value).equals(report.totalA) || !decimal(points[b]!.value).equals(report.totalB)) {
    return "mismatch";
  }
  return { metric: customerMetrics[metric], points, reversed: a > b };
}
