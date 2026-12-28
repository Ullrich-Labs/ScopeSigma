import type { BaselinePhaseResolutionMode } from "@/domain/phases/resolution";
import type { EffortTotals, WorkspacePhase, WorkspaceResource } from "./scope-workspace";
import type { MetricCategory as StoredMetricCategory, ScopeNodeType, ContractType } from "@/shared/enumerations";

export const comparisonMetrics = ["EXPECTED_EFFORT", "CONTINGENCY", "EXPECTED_PLUS_CONTINGENCY", "COMMERCIAL_BUFFER", "QUOTED_EFFORT"] as const;
export type ComparisonMetric = typeof comparisonMetrics[number];
export type MetricCategory = StoredMetricCategory | "QUOTED";
export type LedgerSide = "A" | "B";

export interface BaselineSummary {
  id: string; projectId: string; name: string; versionLabel: string | null;
  phaseResolutionMode?: BaselinePhaseResolutionMode;
  snapshotSequence: number; createdAt: string; actorName: string; actorAssurance: string;
  totals: EffortTotals; scopeCount: number; workPackageCount: number; estimateCount: number; phaseCount: number;
}
export interface BaselineComponent {
  key: string; label: string; category: MetricCategory; hours: string;
  sourceKind: string; isOverridden: boolean; overrideReason: string | null;
  trace: Record<string, unknown> | null;
}
interface BaselineAllocation {
  savedPhaseRevisionId?: string; target: string; category: "EXPECTED" | "CONTINGENCY"; hours: string;
  basisType: string; basisValue: string; phase: WorkspacePhase;
}
export interface BaselineEstimate extends EffortTotals {
  id: string; revisionId: string; revisionNumber: number; projectSequence: number; changeSetId: string;
  modelVersionId: string; modelFamilyKey: string; modelName: string; modelVersion: string;
  inputs: Record<string, unknown>; overrideSummary: string | null;
  lookups: Array<{ id: string; name: string; version: string }>;
  components: BaselineComponent[]; allocations: BaselineAllocation[];
}
export interface BaselineScopeItem {
  id: string; revisionId: string; revisionNumber: number; projectSequence: number; changeSetId: string;
  nodeType: ScopeNodeType; parentId: string | null; sortOrder: number;
  code: string | null; title: string; description: string | null; contractType?: ContractType | null; departmentId?: string | null; discipline: string | null; status: string | null;
  tags: Array<{ id: string; category: string; name: string }>;
  dimensions: Array<{ id: string; key: string; name: string; valueId: string; valueKey: string; label: string }>;
  resources: WorkspaceResource[]; estimate: BaselineEstimate | null;
}
export interface BaselineChangeContext {
  changeSetId: string; code: string | null; reasonCode: string; internalReason: string;
  customerExplanation: string | null; sourceType: string; sourceReference: string | null;
  sequence: number; scopeItemId: string | null; phaseId: string | null;
}
export interface BaselineSnapshot {
  vocabulary?: { tags: Array<{ id: string; category: string; name: string }>; dimensionValues: Array<{ id: string; label: string }>; resourceTypes: Array<{ id: string; name: string }>; departments?: Array<{ id: string; name: string }> };
  project: { id: string; code: string; name: string };
  baseline: BaselineSummary; items: BaselineScopeItem[]; phases: WorkspacePhase[];
  /** Immutable revision context through this baseline sequence, including retired revisions. */
  changes: BaselineChangeContext[];
}
export type ScopeClassification = "ADDED" | "REMOVED" | "MOVED" | "RENAMED" | "RENUMBERED" | "MODIFIED" | "UNCHANGED";
export type EstimateCause = "MODEL_CHANGE" | "LOOKUP_CHANGE" | "INPUT_CHANGE" | "OVERRIDE_CHANGE";
export type NumericalDriver = "ADDED_SCOPE" | "REMOVED_SCOPE" | "ESTIMATE_ADDED" | "ESTIMATE_REMOVED" | EstimateCause | "COMBINED_ESTIMATE_CHANGE" | "ROUNDING_ADJUSTMENT" | "STORED_VALUE_CHANGE" | "UNCHANGED_VALUE" | "HISTORICAL_QUOTED_TOTAL";
export interface DeltaLeg {
  id: string; pairId: string; side: LedgerSide; scopeItemId: string; scopeRevisionId: string;
  estimateId: string; estimateRevisionId: string; componentKey: string; componentLabel: string;
  category: MetricCategory; amount: string; signedAmount: string; code: string | null; title: string; path: string;
  ancestorIds: string[]; departmentId?: string | null; discipline: string | null; machine: { id: string; label: string } | null;
  tags: BaselineScopeItem["tags"]; modelFamilyKey: string; modelName: string; changeSetIds: string[];
}
export interface ComponentDelta {
  id: string; scopeItemId: string; componentKey: string; label: string; before: string; after: string; delta: string;
  classification: "ADDED" | "REMOVED" | "VALUE_CHANGED" | "UNCHANGED";
  driver: NumericalDriver; causes: EstimateCause[]; legIds: string[];
}
export interface ScopeItemDelta {
  scopeItemId: string; nodeType: ScopeNodeType; before: BaselineScopeItem | null; after: BaselineScopeItem | null;
  beforePath: string | null; afterPath: string | null; classifications: ScopeClassification[];
  estimateChanges: string[]; beforeAmount: string; afterAmount: string; delta: string; legIds: string[];
}
export interface DeltaSummary {
  beforeLabel?: string | null; afterLabel?: string | null;
  id: string; label: string; before: string; after: string; delta: string; legIds: string[];
  mode: "ADDITIVE" | "NON_ADDITIVE"; note?: string;
}
export interface AllocationLeg {
  savedPhaseRevisionId: string; phaseResolutionMode: BaselinePhaseResolutionMode; phaseAnnotation: string;
  id: string; side: LedgerSide; scopeItemId: string; estimateRevisionId: string; target: string;
  phaseId: string; phaseRevisionId: string; phaseName: string; amount: string; signedAmount: string;
}
export interface ResourceLeg {
  phaseResolutionMode: BaselinePhaseResolutionMode; savedPhaseRevisionId: string | null;
  phaseAnnotation: string; companionDemandHours: string | null; legacyPinningEffectHours: string | null;
  id: string; side: LedgerSide; scopeItemId: string; scopeRevisionId: string;
  resourceTypeId: string; resourceName: string; phaseId: string | null; phaseRevisionId: string | null; phaseName: string | null;
  assignmentUnits: string | null; signedAssignmentUnits: string | null;
  resourceDemandHours: string | null; signedResourceDemandHours: string | null;
}
export interface ResourceSummary {
  beforeLabel?: string | null; afterLabel?: string | null;
  beforePhaseAnnotations: string[]; afterPhaseAnnotations: string[];
  beforeCompanionHours: string | null; afterCompanionHours: string | null;
  beforePinningEffectHours: string | null; afterPinningEffectHours: string | null; realChangeHours: string | null; bridgeReconciled: boolean | null;
  id: string; label: string; beforeUnits: string; afterUnits: string; deltaUnits: string;
  beforeHours: string | null; afterHours: string | null; deltaHours: string | null;
  qualitativeCount: number; legIds: string[];
}
export interface BaselineComparison {
  project: BaselineSnapshot["project"]; baselineA: BaselineSummary; baselineB: BaselineSummary; metric: ComparisonMetric;
  totalA: string; totalB: string; delta: string; ledgerTotal: string; reconciled: boolean;
  legs: DeltaLeg[]; components: ComponentDelta[]; items: ScopeItemDelta[];
  summaries: { hierarchy: DeltaSummary[]; drivers: DeltaSummary[]; disciplines: DeltaSummary[]; machines: DeltaSummary[];
    tags: DeltaSummary[]; profiles: DeltaSummary[]; changeSets: DeltaSummary[] };
  phaseLedger: { available: boolean; reason: string | null; legs: AllocationLeg[]; summaries: DeltaSummary[] };
  phaseChanges: Array<{ phaseId: string; before: WorkspacePhase | null; after: WorkspacePhase | null; classification: "ADDED" | "REMOVED" | "MODIFIED" | "UNCHANGED" }>;
  resourceLedger: { legs: ResourceLeg[]; summaries: ResourceSummary[]; note: string };
  changeContext: BaselineChangeContext[]; warnings: string[];
}
