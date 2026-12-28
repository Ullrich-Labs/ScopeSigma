import type { ProjectTransferDocument, TransferEstimate, TransferPhase } from "@/contracts/project-transfer";
import { decimal } from "@/domain/decimal";
import { largestRemainderHours } from "@/domain/project-transfer/analyze";
import { storedTagName } from "@/domain/project-vocabulary";
import type { Flat, ScopeData } from "./types";

export const totalKeys = ["expectedEffortHours", "contingencyHours", "commercialBufferHours", "quotedEffortHours"] as const;
export const numeric = (value: string | null | undefined) => value == null ? null : decimal(value).toFixed();
export function canonical(value: unknown): string {
  if (value == null) return "null";
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (typeof value === "object") return `{${Object.entries(value).filter(([, v]) => v !== undefined).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(",")}}`;
  return JSON.stringify(value);
}
export const equal = (a: unknown, b: unknown) => canonical(a) === canonical(b);
export const tagKey = (tag: { category: string; name: string }) => JSON.stringify([tag.category, storedTagName(tag.name)]);
export const resourceKey = (row: { resourceType: string; phase?: string | null }) => `${row.resourceType}|${row.phase ?? "-"}`;
export function flatten<T extends { ref: string; children?: T[] }>(roots: readonly T[], kind: "scope" | "phase"): Map<string, Flat<T>> {
  const result = new Map<string, Flat<T>>();
  const stack = roots.map((data, sortOrder) => ({ data, parent: null as string | null, sortOrder, path: kind === "scope" ? "/scope" : `/phases/${sortOrder}` })).reverse();
  while (stack.length) {
    const row = stack.pop()!, { children, ...fields } = row.data;
    result.set(row.data.ref, { ...row, data: fields as T });
    for (let i = (children?.length ?? 0) - 1; i >= 0; i--) stack.push({ data: children![i]!, parent: row.data.ref, sortOrder: i, path: `${row.path}/children/${i}` });
  }
  return result;
}
export const scopeMap = (doc: ProjectTransferDocument) => flatten<ScopeData>(doc.scope ? [doc.scope] : [], "scope");
export const phaseMap = (doc: ProjectTransferDocument) => flatten<TransferPhase>(doc.phases ?? [], "phase");
const inputStrings = new Set(["model", "workPackageType", "commercialMode", "sourceKind", "sourceFormula", "reason", "complexity"]);
function inputValue(value: unknown, key = ""): unknown {
  if (value == null) return null;
  if (typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, inputValue(v, k)]));
  return typeof value === "string" && !inputStrings.has(key) && /^\d+(?:\.\d+)?$/.test(value) ? numeric(value) : value;
}
function inputs(e: TransferEstimate) {
  if (e.model === "pert") {
    return {
      confidenceLevel: e.inputs.confidenceLevel,
      lines: e.inputs.lines.map(line => ({
        label: line.label,
        optimisticHours: numeric(line.optimisticHours),
        mostLikelyHours: numeric(line.mostLikelyHours),
        pessimisticHours: numeric(line.pessimisticHours),
      })),
    };
  }
  const keys = e.model === "direct_hours" ? ["directEffortHours", "commercialMode", "commercialBufferRate", "sourceKind", "sourceFormula"]
    : e.model === "service" ? ["baseHours", "complexity", "experienced", "fteCount", "machineTimeNeeded", "commercialMode", "commercialBufferRate"]
    : e.model === "admin_duration" ? ["hoursPerWeek", "durationWorkingDays", "fteCount", "shareRatio", "commercialMode", "commercialBufferRate"]
    : ["workPackageType", "sizeOrDirectHours", "novelty", "integration", "safety", "reusePercent", "overheadHours", "documentationHours", "officeTestingHours", "machineTestingHours", "riskLikelihood", "riskImpact", "commercialMode", "commercialBufferRate", "selectedEffortOverride"];
  return Object.fromEntries(keys.map(key => [key, inputValue(key === "sourceKind" ? (e.inputs as Record<string, unknown>)[key] ?? "DIRECT" : (e.inputs as Record<string, unknown>)[key], key)]));
}
export function estimateInputsEqual(file: TransferEstimate, side: TransferEstimate | undefined): boolean {
  return !!side && file.model === side.model && equal(inputs(file), inputs(side));
}
export function allocationHours(file: TransferEstimate, side: TransferEstimate): { phase: string; value: string }[] {
  const rows = file.phaseAllocation.rows;
  const hours = file.phaseAllocation.mode === "PERCENT" ? largestRemainderHours(side.calculated?.expectedEffortHours ?? "0", rows.map(r => r.value)) : rows.map(r => r.value);
  return rows.map((row, i) => ({ phase: row.phase, value: numeric(hours[i])! })).sort((a, b) => a.phase.localeCompare(b.phase));
}
/** F is compared against EACH stored side, including that side's version and effort. */
export function estimateEqual(file: TransferEstimate | undefined, side: TransferEstimate | undefined): boolean {
  if (!file || !side) return file === side;
  if ((file.calculatorVersion !== undefined && file.calculatorVersion !== side.calculatorVersion) || !estimateInputsEqual(file, side)) return false;
  try { return equal(allocationHours(file, side), allocationHours(side, side)); } catch { return false; }
}
export function scopeUnits(row: Flat<ScopeData>): Record<string, unknown> {
  const d = row.data;
  const result: Record<string, unknown> = { title: d.title, outlineCode: d.outlineCode ?? null, description: d.description ?? null,
    discipline: d.discipline ?? null, statusCode: d.statusCode ?? null, nodeType: d.type, parent: row.parent };
  if (d.type === "WORK_PACKAGE" && d.actualEffortHours !== undefined) result.actualEffortHours = numeric(d.actualEffortHours);
  if (d.type === "WORK_PACKAGE" && d.contractType !== undefined) result.contractType = d.contractType;
  if (d.type === "WORK_PACKAGE" && d.completionPercent !== undefined) result.completionPercent = numeric(d.completionPercent);
  for (const value of d.dimensionValues ?? []) {
    const key = `dimension:${value.dimension}`, set = result[key] as string[] | undefined;
    result[key] = [...(set ?? []), value.value].sort();
  }
  for (const resource of d.resources ?? []) result[`resource:${resourceKey(resource)}`] = { ...resource, phase: resource.phase ?? null, percent: numeric(resource.percent) };
  return result;
}
export function phaseUnits(row: Flat<TransferPhase>): Record<string, unknown> {
  const d = row.data;
  return { name: d.name, phaseCode: d.phaseCode ?? null, external: [d.externalSource ?? null, d.externalId ?? null],
    workingDurationMinutes: numeric(d.workingDurationMinutes), calendarName: d.calendarName ?? null, notes: d.notes ?? null,
    dates: [d.startDate ?? null, d.finishDate ?? null], parent: row.parent,
    endsWithMilestone: d.endsWithMilestone ?? false, milestoneLabel: d.milestoneLabel ?? null };
}
export function scopeSemantic(row: Flat<ScopeData>) {
  return { ...scopeUnits(row), tags: (row.data.tags ?? []).map(tagKey).sort() };
}
