import type { ActorAssurance, LifecycleState, ScopeNodeType, ContractType } from "@/shared/enumerations";
export interface WorkspaceProject {
  isTemplate?: boolean;
  templateRevisionId?: string | null;
  role?: "OWNER" | "EDITOR" | "VIEWER";
  id: string; code: string; name: string; hidden: boolean; status: "ACTIVE" | "ARCHIVED"; changeSequence: number;
}
export interface EffortTotals {
  expectedEffortHours: string; contingencyHours: string; commercialBufferHours: string; quotedEffortHours: string;
}
export interface WorkspacePhase {
  lifecycleState?: LifecycleState; endsWithMilestone?: boolean; milestoneLabel?: string | null;
  id: string; revisionId: string; revisionNumber: number; name: string; code: string | null;
  change?: WorkspaceChange;
  workingDurationMinutes: string | null; startDate: string | null; finishDate: string | null; calendarName: string | null;
}
export interface WorkspaceAllocation { savedPhaseRevisionId?: string; target: string; hours: string; phase: WorkspacePhase }
export interface WorkspaceResource {
  lifecycleState?: LifecycleState;
  resourceTypeId: string; name: string; assignmentUnits: string | null;
  savedPhaseRevisionId?: string | null;
  phase: WorkspacePhase | null; resourceDemandHours: string | null;
}
interface WorkspaceChange {
  sequence: number; changeSetId: string; code: string | null; reason: string; explanation: string;
  sourceType: string; sourceReference: string | null; actorName: string; at: string;
}
interface ReviewCalculation {
  inputs: Record<string, unknown>;
  components: Array<{ key: string; label: string; hours: string }>;
  lookups: Array<{ id: string; name: string; version: string }>;
  trace: Record<string, unknown>;
}
export interface WorkspaceItem {
  id: string; revisionId: string; revisionNumber: number; projectSequence: number;
  nodeType: ScopeNodeType; parentId: string | null; sortOrder: number; code: string | null;
  title: string; description: string | null; actualEffortHours: string | null; completionPercent: string | null; contractType: ContractType | null;
  /** D-208: Department/Expertise id and its label at the snapshot sequence (field name kept for compatibility). */
  departmentId: string | null; discipline: string | null; status: string | null;
  /** D-222 / ADR-118: the item's own billing package assignment, and the effective one (own or nearest ancestor's). */
  billingPackageId?: string | null;
  billingPackage?: { id: string; code: string; name: string; inherited: boolean; retired: boolean } | null;
  tags: Array<{ id: string; category: string; name: string; lifecycleState?: LifecycleState }>;
  dimensions: Array<{ id: string; key: string; name: string; valueId: string; valueKey: string; label: string; lifecycleState?: LifecycleState }>;
  resources: WorkspaceResource[];
  estimate: (EffortTotals & {
    id: string; revisionId: string; revisionNumber: number; projectSequence: number;
    modelName: string; modelVersion: string; modelFamilyKey: string; review: ReviewCalculation;
    warnings: Array<{ code: string; message: string }>;
    overrideSummary: string | null; allocations: WorkspaceAllocation[];
  }) | null;
  lastChange: WorkspaceChange;
}
export interface ScopeWorkspace { project: WorkspaceProject; sequence: number; historicalPhaseNotice?: string; items: WorkspaceItem[] }
export const HISTORY_LIMITS = { revisions: 50, valueCharacters: 2048, collectionEntries: 100, baselines: 50, statementTimeoutMs: 5000 } as const;
type HistoryJson = null | boolean | number | string | HistoryJson[] | { [key: string]: HistoryJson };
export interface HistoryValue {
  /** present=false means no predecessor, distinct from a stored JSON null. */
  present: boolean; value: HistoryJson; preview: string | null; truncated: boolean;
  /** True when only the first collectionEntries associations were inspected. */
  collectionTruncated: boolean;
}
export interface HistoryField {
  field: string; status: "ADDED" | "CHANGED" | "UNCHANGED" | "INCOMPLETE";
  /** UNCHANGED means previous equals next; previous omits value/preview but retains presence and bounds flags. */
  previous: Omit<HistoryValue, "value" | "preview"> & Partial<Pick<HistoryValue, "value" | "preview">>;
  next: HistoryValue;
}
export interface WorkspaceHistoryRevision {
  kind: "Scope" | "Estimate"; entityId: string; revisionId: string; revisionNumber: number;
  title: string; lifecycle: string; change: WorkspaceChange;
  actorId: string; actorAssurance: ActorAssurance;
  previousRevision: { revisionId: string; revisionNumber: number; sequence: number } | null;
  comparison: "CREATION" | "REVISION";
  changedFields: string[]; carriedForwardFields: string[]; incompleteFields: string[];
  fields: HistoryField[];
  /** Summary/provenance strings shortened to valueCharacters. Identities are never shortened. */
  metadataTruncated: string[];
}
export interface ScopeItemDetail {
  projectId: string; sequence: number; item: WorkspaceItem;
  calculation: {
    inputs: Record<string, unknown>;
    components: Array<{ key: string; label: string; category: string; hours: string; source: string; overrideReason: string | null; trace: Record<string, unknown> | null }>;
    lookups: Array<{ id: string; name: string; version: string }>;
    rounding: Record<string, unknown>; trace: Record<string, unknown>;
  } | null;
  history: WorkspaceHistoryRevision[];
  historyWindow: {
    limit: number; hasMore: boolean; oldestSequence: number | null;
    /** Last returned row in sequence desc, kind asc, revision ID desc order. */
    oldestKey: { sequence: number; kind: WorkspaceHistoryRevision["kind"]; revisionId: string } | null;
  };
  baselinesWindow: { limit: number; hasMore: boolean };
  baselines: Array<{ id: string; name: string; versionLabel: string | null; sequence: number; scopeRevisionId: string }>;
}
