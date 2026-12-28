import type { BaselineComponent, BaselineEstimate, BaselineScopeItem, BaselineSnapshot } from "@/contracts/baseline-delta";
import type { EffortTotals, WorkspacePhase } from "@/contracts/scope-workspace";
import { decimal, fixedDecimal } from "@/domain/decimal";

export const total = (values: string[]) => fixedDecimal(values.reduce((value, add) => value.plus(add), decimal("0")), 6);
export const phase = (id: string, revision = 1, duration: string | null = "480"): WorkspacePhase => ({
  id, revisionId: `${id}-r${revision}`, revisionNumber: revision, name: `Phase ${id}`, code: id,
  workingDurationMinutes: duration, startDate: null, finishDate: null, calendarName: null,
});

export function component(key: string, hours: string, category: BaselineComponent["category"] = "EXPECTED"): BaselineComponent {
  return { key, label: key, hours, category, sourceKind: "CALCULATED", isOverridden: false, overrideReason: null, trace: null };
}

export function estimate(id: string, hours: string, patch: Partial<BaselineEstimate> = {}): BaselineEstimate {
  return { id: `estimate-${id}`, revisionId: `estimate-${id}-r1`, revisionNumber: 1, projectSequence: 1, changeSetId: "initial",
    expectedEffortHours: hours, contingencyHours: "0", commercialBufferHours: "0", quotedEffortHours: hours,
    modelVersionId: "model-v1", modelFamilyKey: "direct_hours", modelName: "Direct hours", modelVersion: "1",
    inputs: { hours }, overrideSummary: null, lookups: [], components: [component("direct_hours/effort", hours)],
    allocations: [], ...patch };
}

export function item(id: string, parentId: string | null, hours?: string, patch: Partial<BaselineScopeItem> = {}): BaselineScopeItem {
  return { id, revisionId: `${id}-r1`, revisionNumber: 1, projectSequence: 1, changeSetId: "initial",
    nodeType: hours === undefined ? "GROUP" : "WORK_PACKAGE", parentId, sortOrder: 0, code: id, title: id,
    description: null, discipline: null, status: null, tags: [], dimensions: [], resources: [],
    estimate: hours === undefined ? null : estimate(id, hours), ...patch };
}

export function snapshot(id: string, items: BaselineScopeItem[], phases: WorkspacePhase[] = []): BaselineSnapshot {
  const fields: Array<keyof EffortTotals> = ["expectedEffortHours", "contingencyHours", "commercialBufferHours", "quotedEffortHours"];
  const totals = Object.fromEntries(fields.map(field => [field, total(items.flatMap(scope => scope.estimate ? [scope.estimate[field]] : []))])) as unknown as EffortTotals;
  return { project: { id: "project", code: "DEMO", name: "Synthetic domain test" },
    baseline: { id, projectId: "project", name: id, versionLabel: id, snapshotSequence: id === "A" ? 1 : 10,
      createdAt: "2026-10-02T12:00:00.000Z", actorName: "Test", actorAssurance: "LOCAL_UNVERIFIED", totals,
      scopeCount: items.length, workPackageCount: items.filter(scope => scope.nodeType === "WORK_PACKAGE").length,
      estimateCount: items.filter(scope => scope.estimate).length, phaseCount: phases.length }, items, phases, changes: [] };
}

