import type { ProjectTransferDocument, TransferEstimate, TransferPhase, TransferScopeItem } from "@/contracts/project-transfer";
import type { ResolvedEstimate, TransferAnalysis } from "@/domain/project-transfer/analyze";
import type { TransferIssue } from "@/domain/project-transfer/issues";
import type { LifecycleState, ScopeNodeType } from "@/shared/enumerations";

type Choice = "FILE" | "LOCAL";
export type Resolutions = Record<string, Choice>;
interface ScopeIdentity {
  ref: string; id: string; revisionId: string; revisionNumber: number; parent: string | null; sortOrder: number;
  lifecycleState: LifecycleState; nodeType: ScopeNodeType; title: string;
}
interface PhaseIdentity { lifecycleState?: LifecycleState; ref: string; id: string; revisionId: string; revisionNumber: number; parent: string | null; sortOrder: number }
interface EstimateIdentity { scopeRef: string; id: string; revisionId: string; revisionNumber: number; lifecycleState: LifecycleState }
interface AllocationPin { scopeRef: string; target: string; phase: string; pin: string; basisType: string; basisValue: string; hours: string }
interface ResourcePin { scopeRef: string; resourceType: string; phase: string | null; pin: string | null; units: string | null }
export interface RefreshIdentity {
  projectId: string; scope: ScopeIdentity[]; phases: PhaseIdentity[];
  baseEstimates: EstimateIdentity[]; localEstimates: EstimateIdentity[];
  allocations: AllocationPin[]; resources: ResourcePin[];
  resourceTypes: { id: string; key: string; sortOrder: number }[];
  tags: { id: string; category: string; name: string }[];
  dimensions: { id: string; key: string }[];
  values: { id: string; dimension: string; key: string; sortOrder: number }[];
  baseReceipt: { createdAt: string; commandType: string } | null; nextReceipt: { createdAt: string } | null;
  sourceReferences: string[]; refreshSequences: number[];
  /** Any vocabulary revision after the export sequence, including unused definitions. */
  vocabularyChangedSince?: boolean;
}
export interface Flat<T> { data: T; parent: string | null; sortOrder: number; path: string }
export type ScopeData = TransferScopeItem & { resources?: import("@/contracts/project-transfer").TransferResource[]; estimate?: TransferEstimate };
export interface CandidateScope extends Flat<ScopeData> { lifecycleState: LifecycleState }
export interface RefreshConflict {
  id: string; subject: { kind: "scope" | "phase" | "children"; ref: string; title: string; path: string };
  unit: string; base: unknown; local: unknown; file: unknown;
  governedBy?: string; required: boolean; affectedItems?: string[]; localAdditions?: string[];
}
export interface RefreshChange {
  kind: "scope" | "phase" | "resourceType" | "department" | "tag" | "dimension" | "dimensionValue";
  ref: string; title: string; labels: string[]; before: unknown; after: unknown;
  units: { unit: string; before: unknown; after: unknown; origin: string }[];
  sortKeyOnly?: boolean;
  beforeTotals?: TransferEstimate["calculated"] | null; afterTotals?: TransferEstimate["calculated"] | null;
  beforeHours?: { phase: string; value: string }[]; afterHours?: { phase: string; value: string }[];
}
export interface RefreshWritePlan {
  vocabulary: Pick<ProjectTransferDocument, "resourceTypes" | "departments" | "tags" | "dimensions">;
  phases: { kind: "phase"; ref: string; id: string | null; baseRevisionId: string | null; revisionNumber: number; target: Flat<TransferPhase> }[];
  scope: { kind: "scope"; ref: string; id: string | null; baseRevisionId: string | null; revisionNumber: number; target: CandidateScope; resourcePins: (string | null)[] }[];
  estimates: { kind: "estimate"; ref: string; id: string | null; baseRevisionId: string | null; revisionNumber: number;
    retired: boolean; target: ResolvedEstimate | null; allocationPins: (string | null)[] }[];
  phaseRefs: string[];
}
export interface RefreshAnalysis {
  source: ProjectTransferDocument["source"]; sha256: string; baseSequence: number; observedSequence: number; sourceFormatVersion: TransferAnalysis["sourceFormatVersion"];
  baseReceipt: RefreshIdentity["baseReceipt"]; fingerprint?: string;
  changes: RefreshChange[]; keptLocalChanges: { kind: string; ref: string; unit: string; base: unknown; local: unknown }[];
  conflicts: RefreshConflict[]; resolutions: Resolutions; ignoredResolutions: { id: string; choice: Choice; reason: string }[];
  totals: { before: Record<string, string>; after: Record<string, string> };
  hoursPerPhase: { ref: string; name: string; beforeHours: string; afterHours: string }[];
  counts: Record<string, number>; noChanges: boolean;
  calculationDifferences: TransferAnalysis["calculationDifferences"];
  errors: TransferIssue[]; warnings: TransferIssue[]; truncatedIssueCount: number; omittedIssueCountUnknown?: boolean;
  reviewNotes: ProjectTransferDocument["reviewNotes"]; rationales: TransferAnalysis["rationales"]; changeSet: ProjectTransferDocument["changeSet"];
  plan: RefreshWritePlan;
}
/** Display-only lookup; excluded from the write plan and fingerprint. */
export interface RefreshNames {
  items: Record<string, string>; paths: Record<string, string>;
  codes: Record<string, string>; kinds: Record<string, string>; locations: Record<string, string>;
  resourceTypes: Record<string, string>; dimensions: Record<string, string>; dimensionValues: Record<string, string>;
}
export type RefreshPreview = Omit<RefreshAnalysis, "plan"> & { fingerprint: string; names?: RefreshNames };
