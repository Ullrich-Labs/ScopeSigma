import type { ConfiguredDefinition } from "@/domain/calculators/configured-definition";
import type { EffortTotals, WorkspaceProject } from "@/contracts/scope-workspace";
import type { AnyCalculatorResult as CalculatorResult } from "@/domain/calculators/types";
import type { LifecycleState, MetricCategory, RetiredReason, ScopeNodeType, ContractType } from "@/shared/enumerations";

/** Public editing DTOs contain user inputs only; calculated values are responses. */
/** phaseRevisionId is observed edit context; savedPhaseRevisionId is response evidence only. */
export interface EditingResourceAssignment {
  savedPhaseRevisionId?: string | null;
  resourceTypeId: string; phaseId: string | null; phaseRevisionId: string | null;
  assignmentUnits: string | null; sortOrder: number;
}
export interface EditingScopeValues {
  nodeType: ScopeNodeType; parentScopeItemId: string | null; sortOrder: number;
  outlineCode: string | null; title: string; description: string | null;
  actualEffortHours: string | null; completionPercent: string | null; contractType: ContractType | null; departmentId: string | null; statusCode: string | null;
  /** D-222 / ADR-118: the item's own billing package; null = inherits from the nearest assigned group, or unassigned. */
  billingPackageId?: string | null;
  tagIds: string[]; dimensionValueIds: string[]; resourceAssignments: EditingResourceAssignment[];
}
/** hours are stored allocation hours, independent of the observed phase duration. */
export interface EditingAllocation {
  savedPhaseRevisionId?: string;
  allocationTargetKey: string; phaseId: string; phaseRevisionId: string;
  hours: string; sortOrder: number;
}
export interface EditingEstimateValues {
  modelVersionId: string; inputsJson: Record<string, unknown>;
  lookupSetVersionIds: string[]; allocations: EditingAllocation[];
}
interface EditingEstimate extends EffortTotals {
  projectSequence: number;
  id: string; revisionId: string; revisionNumber: number;
  values: EditingEstimateValues;
}
export interface EditingScopeItem {
  id: string; revisionId: string; revisionNumber: number;
  values: EditingScopeValues; estimate: EditingEstimate | null;
}
export interface EditingPhaseValues {
  parentPhaseId: string | null; phaseCode: string | null; name: string; sortOrder: number;
  startDate: string | null; finishDate: string | null; workingDurationMinutes: string | null;
  calendarName: string | null; notes: string | null;
  endsWithMilestone: boolean; milestoneLabel: string | null;
}
export interface EditingPhase {
  id: string; revisionId: string; revisionNumber: number; isCurrent: boolean;
  values: EditingPhaseValues;
}
export interface EditingModel {
  configuredDefinition?: ConfiguredDefinition | null;
  id: string; familyKey: string; name: string; version: string; editable: boolean;
  inputSchema: Record<string, unknown>; lookupSetVersionIds: string[];
  allocationTargets: Array<{ key: string; metricCategory: MetricCategory; policy: "NONE" | "OPTIONAL" | "REQUIRED" }>;
}
export interface EditingSnapshot {
  project: WorkspaceProject; sequence: number; items: EditingScopeItem[]; phases: EditingPhase[];
  models: EditingModel[];
  lookups: Array<{ id: string; key: string; name: string; version: string }>;
  tags: Array<VocabularyState & { id: string; category: string; name: string }>;
  dimensions: Array<{ id: string; key: string; name: string; isMultiValue: boolean;
    values: Array<VocabularyState & { id: string; key: string; label: string; sortOrder: number }> }>;
  resourceTypes: Array<VocabularyState & { id: string; key: string; name: string; sortOrder: number }>;
  /** D-208: the project's Department/Expertise list, current names with retired entries marked. */
  departments: Array<VocabularyState & { id: string; name: string; sortOrder: number }>;
  /** D-222 / ADR-118: the project's billing packages (current values, retired ones marked). */
  billingPackages?: Array<{ id: string; code: string; name: string; modul: string | null; lifecycleState: LifecycleState; currentRevisionId: string }>;
  changeSets: Array<{ id: string; code: string | null; reasonCode: string; internalReason: string }>;
  reasonCodes: string[];
  /** Productive hours per FTE day of the calculated Staffing view (D-209); revisionId null while the default applies. */
  staffingSetting: { productiveHoursPerDay: string; revisionId: string | null };
  /** The Weekly hours import setting (D-219 / ADR-116 decision 1); off and revisionId null while never set. */
  weeklyHoursSetting: { enabled: boolean; revisionId: string | null };
}

export interface ProjectSetupValues {
  tags: Array<{ category: string; name: string }>;
  dimensions: Array<{ key: string; name: string; isMultiValue: boolean }>;
  dimensionValues: Array<{ dimensionId?: string; newDimensionIndex?: number; key: string; label: string }>;
  resourceTypes: Array<{ key: string; name: string }>;
  departments: Array<{ name: string }>;
}

interface EditingMutation { requestId: string; changeSetId: string }
export type VocabularyKind = "TAG" | "DIMENSION_VALUE" | "RESOURCE_TYPE" | "DEPARTMENT";
export interface VocabularyState { lifecycleState?: LifecycleState; currentRevisionId?: string | null }
export type EditingCommand =
  | (EditingMutation & { action: "vocabulary.rename"; kind: VocabularyKind; id: string; baseRevisionId: string | null; name: string })
  | (EditingMutation & { action: "vocabulary.retire"; kind: VocabularyKind; id: string; baseRevisionId: string | null })
  | (EditingMutation & { action: "projectSetup.add"; values: ProjectSetupValues; returnCreatedChoice?: true })
  | (EditingMutation & { action: "staffingSetting.set"; baseRevisionId: string | null; productiveHoursPerDay: string })
  | (EditingMutation & { action: "weeklyHoursSetting.set"; baseRevisionId: string | null; enabled: boolean })
  | { action: "weeklyHours.closeWeek"; requestId: string; weekStart: string; expectedLatestImportedWeek: string | null; timeZone?: string }
  | (EditingMutation & { action: "billingPackage.create"; code: string; name: string; modul: string | null })
  | (EditingMutation & { action: "billingPackage.revise"; billingPackageId: string; baseRevisionId: string; code: string; name: string; modul: string | null })
  | (EditingMutation & { action: "billingPackage.retire"; billingPackageId: string; baseRevisionId: string })
  | { action: "changeSet.create"; requestId: string; code: string | null; reasonCode: string; internalReason: string; customerExplanation: string | null }
  | (EditingMutation & { action: "scope.create"; values: EditingScopeValues })
  | (EditingMutation & { action: "scope.revise"; scopeItemId: string; baseRevisionId: string; patch: Partial<EditingScopeValues> })
  | (EditingMutation & { action: "phase.create"; values: EditingPhaseValues })
  | (EditingMutation & { action: "phase.retire"; phaseId: string; baseRevisionId: string; childBaseRevisionIds: Record<string, string> })
  | (EditingMutation & { action: "phase.revise"; phaseId: string; baseRevisionId: string; patch: Partial<EditingPhaseValues> })
  | { action: "estimate.preview"; scopeItemId: string; estimateId?: string; baseRevisionId?: string;
      values: Omit<EditingEstimateValues, "allocations"> & { allocations?: EditingAllocation[] } }
  | (EditingMutation & { action: "estimate.create"; scopeItemId: string; values: EditingEstimateValues })
  | (EditingMutation & { action: "estimate.revise"; estimateId: string; baseRevisionId: string; patch: Partial<EditingEstimateValues> })
  | { action: "retirement.preview"; rootScopeItemId: string }
  | (EditingMutation & { action: "scope.retire"; rootScopeItemId: string;
      baseRevisionIds: Record<string, string>; baseEstimateRevisionIds: Record<string, string>;
      retiredReason: RetiredReason });

export interface EditingPreview {
  kind: "estimate.preview"; sequence: number; calculation: CalculatorResult;
  valid: boolean; issues: Array<{ code: string; message: string }>;
  allocations: EditingAllocation[];
  allocationSummary: Array<{ target: string; totalHours: string; allocatedHours: string; unallocatedHours: string }>;
}
export interface EditingRetirementPreview {
  kind: "retirement.preview"; sequence: number; rootScopeItemId: string;
  items: Array<{ id: string; title: string; nodeType: ScopeNodeType; estimateId: string | null }>;
  baseRevisionIds: Record<string, string>; baseEstimateRevisionIds: Record<string, string>;
}
export interface EditingMutationResult {
  entityType: string; entityId: string; committedSequence: number; replayed: boolean;
}
export type EditingResult = EditingSnapshot | EditingPreview | EditingRetirementPreview | EditingMutationResult;
export interface EditingError {
  code: string; message: string; retryable: boolean;
  details?: { issues?: Array<{ path: Array<string | number>; message: string }>;
    currentSnapshot?: EditingSnapshot; [key: string]: unknown };
}
