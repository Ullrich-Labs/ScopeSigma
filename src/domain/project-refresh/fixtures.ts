import type { ProjectTransferDocument, TransferWorkPackage } from "@/contracts/project-transfer";
import { analyzeProjectTransfer } from "@/domain/project-transfer/analyze";
import type { RefreshIdentity } from "./types";
import { phaseMap, scopeMap } from "./units";

export const sid = (n: number) => `s-0192abcd-12ab-7cde-8123-${String(n).padStart(12, "0")}`;
export const pid = (n: number) => `p-0192abcd-12ab-7cde-8123-${String(n).padStart(12, "0")}`;
export function refreshFixture(): ProjectTransferDocument {
  const estimate: TransferWorkPackage["estimate"] = { model: "direct_hours", calculatorVersion: "260722-v2", inputs: { directEffortHours: "10", commercialMode: "FIXED", commercialBufferRate: "0", sourceKind: "DIRECT", sourceFormula: null },
    phaseAllocation: { mode: "HOURS", rows: [{ phase: pid(1), value: "10" }] }, calculated: { expectedEffortHours: "10", contingencyHours: "0", commercialBufferHours: "0", quotedEffortHours: "10" } };
  return { format: "scopesigma.project-transfer", formatVersion: "1.8", project: { code: "REFRESH", name: "Refresh fixture" }, source: { kind: "EXPORT", changeSequence: 5, projectCode: "REFRESH", exportedAt: "2026-10-31T12:00:00Z" },
    resourceTypes: [{ key: "SW", name: "Software" }], tags: [{ category: "FEATURE", name: "Safety" }],
    dimensions: [{ key: "machine", name: "Machine", isMultiValue: false, values: [{ key: "a", label: "A" }, { key: "b", label: "B" }] }],
    phases: [{ ref: pid(1), name: "Design", workingDurationMinutes: "9600" }, { ref: pid(2), name: "Testing" }],
    scope: { ref: sid(1), type: "GROUP", title: "Root", children: [
      { ref: sid(2), type: "GROUP", title: "H", children: [{ ref: sid(4), type: "WORK_PACKAGE", title: "X", outlineCode: "1", estimate }] },
      { ref: sid(3), type: "GROUP", title: "G", children: [{ ref: sid(5), type: "WORK_PACKAGE", title: "Y", outlineCode: "2", estimate: structuredClone(estimate) }] },
      { ref: sid(6), type: "GROUP", title: "K" } ] } };
}
export function fixtureIdentity(base: ProjectTransferDocument, local: ProjectTransferDocument): RefreshIdentity {
  const rows = scopeMap(local), phases = phaseMap(local), bs = scopeMap(base);
  const estimateIdentity = (map: ReturnType<typeof scopeMap>) => [...map].filter(([, r]) => r.data.estimate).map(([ref]) => ({ scopeRef: ref, id: `estimate-${ref}`, revisionId: `er-${ref}`, revisionNumber: 1, lifecycleState: "ACTIVE" as const }));
  return { projectId: "0192abcd-12ab-7cde-8123-000000000999", scope: [...rows].map(([ref, r]) => ({ ref, id: ref.slice(2), revisionId: `sr-${ref}`, revisionNumber: 1, parent: r.parent, sortOrder: r.sortOrder, lifecycleState: "ACTIVE", nodeType: r.data.type, title: r.data.title })),
    phases: [...phases].map(([ref, r]) => ({ ref, id: ref.slice(2), revisionId: `pr-${ref}`, revisionNumber: 1, parent: r.parent, sortOrder: r.sortOrder })),
    baseEstimates: estimateIdentity(bs), localEstimates: estimateIdentity(rows), allocations: [], resources: [], resourceTypes: [], tags: [], dimensions: [], values: [],
    baseReceipt: { createdAt: "2026-10-31T11:59:59Z", commandType: "EDIT" }, nextReceipt: null, sourceReferences: [], refreshSequences: [] };
}
export function analyzeRefreshFile(file: ProjectTransferDocument) { return analyzeProjectTransfer(JSON.stringify(file), "a".repeat(64), { estimates: "none", projectIdentity: "refresh", maxIssues: 30000 }); }
