import { bufferPercentageLabel } from "@/shared/percentage";
import type { ScopeWorkspace, WorkspaceItem } from "@/contracts/scope-workspace";
import { formatExactHours, type DailyRow, type PhaseFilterSummary } from "@/domain/workspace/project-view";

export type ReviewMode = "Inputs" | "Components" | "Results" | "All";
export interface ReviewColumn {
  key: string; label: string; width: number;
  kind: "input" | "component" | "result" | "provenance";
  value: (row: DailyRow) => string;
}
const inputLabels: Record<string, string> = {
  workPackageType: "Work package type", sizeOrDirectHours: "Size / direct hours", novelty: "Novelty", integration: "Integration",
  safety: "Safety", reusePercent: "Reuse · %", overheadHours: "Overhead · h", documentationHours: "Documentation · h",
  officeTestingHours: "Office testing · h", machineTestingHours: "Machine testing · h", riskLikelihood: "Risk likelihood",
  riskImpact: "Risk impact", commercialMode: "Commercial mode", commercialBufferRate: "Commercial buffer · %",
  selectedEffortOverride: "Approved effort override", directEffortHours: "Direct effort · h", sourceKind: "Input provenance", sourceFormula: "Source formula",
};
const traceLabels: Record<string, string> = {
  optimisticHours: "Optimistic · h", likelyHours: "Likely · h", pessimisticHours: "Pessimistic · h", pertExpectedHours: "PERT · h",
  uncertainty: "Uncertainty", riskBias: "Risk bias", relativeRisk: "Relative risk · fraction", selectedBy: "Selection basis",
};
const resultLabels = {
  expectedEffortHours: "Expected · h", contingencyHours: "Contingency · h", commercialBufferHours: "Buffer · h", quotedEffortHours: "Quoted · h",
} as const;

export function reviewValue(value: unknown): string {
  if (value === null || value === undefined || value === "") return "Not set";
  return typeof value === "object" ? JSON.stringify(value) : String(value);
}
// Exact decimal text, with only insignificant trailing zeroes removed. Never round review evidence.
export function displayReviewValue(value: string): string {
  return /^-?\d+\.\d+$/.test(value) ? formatExactHours(value, false) : value;
}
export function reviewProfiles(items: WorkspaceItem[]) {
  return [...new Map(items.flatMap(item => item.estimate ? [[item.estimate.modelFamilyKey, {
    key: item.estimate.modelFamilyKey, name: item.estimate.modelName,
  }] as const] : [])).values()].sort((a, b) => a.name.localeCompare(b.name));
}
function wholeWpLabel(label: string): string {
  return / · (h|%|fraction)$/.test(label)
    ? label.replace(/ · (h|%|fraction)$/, " · whole WP · $1")
    : `${label} · whole WP`;
}

export function reviewColumns(items: WorkspaceItem[], profile: string, mode: ReviewMode, phaseFilter?: PhaseFilterSummary | null): ReviewColumn[] {
  const estimates = items.flatMap(item => item.estimate?.modelFamilyKey === profile ? [item.estimate] : []);
  const columns: ReviewColumn[] = [];
  if (mode === "Inputs" || mode === "All") {
    const keys = new Set(estimates.flatMap(estimate => Object.keys(estimate.review.inputs)));
    const ordered = [...Object.keys(inputLabels).filter(key => keys.has(key)), ...[...keys].filter(key => !(key in inputLabels)).sort()];
    columns.push(...ordered.map(key => {
      const base = inputLabels[key] ?? key;
      return { key: `input:${key}`, label: phaseFilter ? wholeWpLabel(base) : base,
        width: key === "workPackageType" || key === "selectedEffortOverride" || key === "sourceFormula" ? 240 : 150,
        kind: "input" as const, value: (row: DailyRow) => row.item.estimate ? (key === "commercialBufferRate" ? bufferPercentageLabel(row.item.estimate.review.inputs[key]) : reviewValue(row.item.estimate.review.inputs[key])) : "—" };
    }));
  }
  if (mode === "Components" || mode === "All") {
    const components = new Map(estimates.flatMap(estimate => estimate.review.components.map(component => [component.key, component.label] as const)));
    columns.push(...[...components].map(([key, label]) => ({ key: `component:${key}`, label: phaseFilter ? `${label} · whole WP · h` : `${label} · h`, width: 172,
      kind: "component" as const, value: (row: DailyRow) => row.item.estimate ? row.item.estimate.review.components.find(component => component.key === key)?.hours ?? "Not present" : "—" })));
  }
  if (mode === "Results" || mode === "All") {
    columns.push(...Object.entries(resultLabels).map(([key, label]) => {
      const resultKey = key as keyof typeof resultLabels;
      const isExpected = resultKey === "expectedEffortHours";
      const columnLabel = !phaseFilter ? label
        : isExpected ? `Expected ${phaseFilter.label} · h`
        : wholeWpLabel(label);
      return {
        key: `result:${key}`,
        label: columnLabel,
        width: phaseFilter ? 168 : 148,
        kind: "result" as const,
        value: (row: DailyRow) => {
          if (phaseFilter && !isExpected) {
            return row.item.nodeType === "GROUP" || !row.item.estimate ? "—" : row.item.estimate[resultKey];
          }
          return row.totals[resultKey];
        },
      };
    }));
    if (profile === "legacy_psp") columns.push(...Object.entries(traceLabels).map(([key, label]) => ({ key: `trace:${key}`, label: phaseFilter ? wholeWpLabel(label) : label, width: 145,
      kind: "result" as const, value: (row: DailyRow) => row.item.estimate ? reviewValue(row.item.estimate.review.trace[key]) : "—" })));
  }
  columns.push(
    { key: "review:model", label: "Model version", width: 145, kind: "provenance", value: row => row.item.estimate?.modelVersion ?? "—" },
    { key: "review:lookups", label: "Lookup versions", width: 220, kind: "provenance", value: row => !row.item.estimate ? "—" : row.item.estimate.review.lookups.map(lookup => `${lookup.name} / ${lookup.version}`).join("; ") || "No lookups" },
    { key: "review:status", label: "Overrides / warnings", width: 210, kind: "provenance", value: row => !row.item.estimate ? "Profile rollup" : [
      row.item.estimate.overrideSummary ? `Override: ${row.item.estimate.overrideSummary}` : "",
      ...row.item.estimate.warnings.map(warning => `${warning.code}: ${warning.message}`),
    ].filter(Boolean).join("; ") || "No overrides or warnings" },
  );
  return columns;
}

export function csvCell(value: string): string {
  // Text from titles, inputs and warnings must not become spreadsheet formulas.
  const safe = /^[\s\u0000-\u001f]*[=+@-]/.test(value) && !/^-?\d+(\.\d+)?$/.test(value) ? `'${value}` : value;
  return `"${safe.replaceAll('"', '""')}"`;
}
export function reviewCsv(workspace: ScopeWorkspace, rows: DailyRow[], columns: ReviewColumn[], profile: string, mode: ReviewMode): string {
  const headers = ["Project", "Snapshot", "Profile", "Mode", "Item ID", "Node type", "Outline", "Scope item", ...columns.map(column => `${column.kind}: ${column.label}`), "Actual effort (work packages only) · h"];
  const records = rows.map(row => [workspace.project.code, String(workspace.sequence), profile, mode, row.item.id, row.item.nodeType,
    row.item.code ?? "", row.item.title, ...columns.map(column => column.value(row)), row.item.nodeType === "WORK_PACKAGE" ? row.item.actualEffortHours ?? "" : ""]);
  return "\uFEFF" + [headers, ...records].map(record => record.map(csvCell).join(",")).join("\r\n") + "\r\n";
}
