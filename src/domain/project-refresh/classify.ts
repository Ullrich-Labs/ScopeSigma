import type { TransferEstimate, TransferPhase } from "@/contracts/project-transfer";
import { decimal, fixedDecimal } from "@/domain/decimal";
import type { CandidateScope, Flat, RefreshAnalysis, RefreshChange, ScopeData } from "./types";
import type { MergeContext } from "./merge";
import { equal, phaseUnits, scopeUnits, tagKey, totalKeys } from "./units";

export function classifyScope(ref: string, local: Flat<ScopeData> | undefined, candidate: CandidateScope, ctx: MergeContext, estimateLabels: string[]): RefreshChange | null {
  const before = local ? scopeUnits(local) : {}, after = scopeUnits(candidate);
  const labels: string[] = [], units: RefreshChange["units"] = [];
  if (!local) labels.push("ADDED");
  else if (candidate.lifecycleState === "RETIRED") {
    labels.push("RETIRED"); units.push({ unit: "existence", before: true, after: false, origin: ctx.origins.get(`scope:${ref}:existence`) ?? "FILE" });
  }
  const label = (unit: string) => unit === "title" ? "RENAMED" : unit === "outlineCode" ? "RENUMBERED" : unit === "parent" ? "MOVED" : unit.startsWith("dimension:") ? "DIMENSIONS" : unit.startsWith("resource:") ? "RESOURCES" : "MODIFIED";
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) if (!equal(before[key] ?? null, after[key] ?? null)) {
    if (local) labels.push(label(key));
    units.push({ unit: key, before: before[key] ?? null, after: after[key] ?? null, origin: ctx.origins.get(`scope:${ref}:${key}`) ?? "FILE" });
  }
  const beforeTags = local?.data.tags?.map(tagKey).sort() ?? [], afterTags = candidate.data.tags?.map(tagKey).sort() ?? [];
  if (!equal(beforeTags, afterTags)) { if (local) labels.push("TAGS"); units.push({ unit: "tags", before: beforeTags, after: afterTags, origin: "FILE" }); }
  if (local && local.sortOrder !== candidate.sortOrder && candidate.lifecycleState === "ACTIVE") { labels.push("RESORTED"); units.push({ unit: "sortOrder", before: local.sortOrder, after: candidate.sortOrder, origin: ctx.origins.get(`children:${candidate.parent ?? "scope-root"}`) ?? "FILE" }); }
  labels.push(...estimateLabels);
  if (estimateLabels.length) units.push({ unit: "estimate", before: local?.data.estimate ?? null, after: candidate.data.estimate ?? null, origin: ctx.origins.get(`scope:${ref}:estimate`) ?? "FILE" });
  if (!labels.length) return null;
  return { kind: "scope", ref, title: candidate.data.title, labels: [...new Set(labels)], before: local?.data ?? null, after: candidate.data, units,
    beforeTotals: local?.data.estimate?.calculated ?? null, afterTotals: candidate.lifecycleState === "RETIRED" ? null : candidate.data.estimate?.calculated ?? null,
    beforeHours: local?.data.estimate?.phaseAllocation.rows ?? [], afterHours: candidate.lifecycleState === "RETIRED" ? [] : candidate.data.estimate?.phaseAllocation.rows ?? [] };
}
export function classifyPhase(ref: string, local: Flat<TransferPhase> | undefined, candidate: Flat<TransferPhase>, ctx: MergeContext): RefreshChange | null {
  const b = local ? phaseUnits(local) : {}, f = phaseUnits(candidate), labels: string[] = local ? [] : ["ADDED"], units: RefreshChange["units"] = [];
  for (const key of Object.keys(f)) if (!equal(b[key], f[key])) { if (local) labels.push(key === "name" ? "RENAMED" : key === "parent" ? "MOVED" : "MODIFIED"); units.push({ unit: key, before: b[key] ?? null, after: f[key], origin: ctx.origins.get(`phase:${ref}:${key}`) ?? "FILE" }); }
  if (local && local.sortOrder !== candidate.sortOrder) { labels.push("RESORTED"); units.push({ unit: "sortOrder", before: local.sortOrder, after: candidate.sortOrder, origin: ctx.origins.get(`children:${candidate.parent ?? "phase-root"}`) ?? "FILE" }); }
  return labels.length ? { kind: "phase", ref, title: candidate.data.name, labels: [...new Set(labels)], before: local?.data ?? null, after: candidate.data, units } : null;
}
export function summarize(result: RefreshAnalysis, local: Map<string, Flat<ScopeData>>, candidate: Map<string, CandidateScope>, phases: Map<string, Flat<TransferPhase>>) {
  const sums = (rows: (TransferEstimate | undefined)[]) => Object.fromEntries(totalKeys.map(key => [key, fixedDecimal(rows.reduce((n, e) => n.plus(e?.calculated?.[key] ?? "0"), decimal("0")), 6)]));
  result.totals = { before: sums([...local.values()].map(s => s.data.estimate)), after: sums([...candidate.values()].filter(s => s.lifecycleState === "ACTIVE").map(s => s.data.estimate)) };
  const hours = (rows: (TransferEstimate | undefined)[]) => {
    const totals = new Map<string, string>();
    for (const e of rows) for (const row of e?.phaseAllocation.rows ?? []) totals.set(row.phase, fixedDecimal(decimal(totals.get(row.phase) ?? "0").plus(row.value), 6));
    return totals;
  };
  const before = hours([...local.values()].map(s => s.data.estimate)), after = hours([...candidate.values()].filter(s => s.lifecycleState === "ACTIVE").map(s => s.data.estimate));
  result.hoursPerPhase = [...phases].map(([ref, p]) => ({ ref, name: p.data.name, beforeHours: before.get(ref) ?? "0.000000", afterHours: after.get(ref) ?? "0.000000" }));
  for (const c of result.changes) for (const label of c.labels) result.counts[label] = (result.counts[label] ?? 0) + 1;
  result.counts.scopeRevisions = result.plan.scope.length; result.counts.phaseRevisions = result.plan.phases.length; result.counts.estimateRevisions = result.plan.estimates.length;
  result.noChanges = result.changes.length === 0;
}
