import type { HistoryFilterState } from "@/features/history/history-filters";
import type { StaffingMeasureMode, StaffingSelection } from "@/features/staffing/staffing-query";
import type { ReviewMode } from "@/domain/workspace/calculation-review";
import { emptyFilters, type WorkspaceFilters } from "@/domain/workspace/project-view";

export interface ViewState { filters: WorkspaceFilters; expanded?: string[]; selectedId: string | null; calculatorVersionId?: string | null; mode: "daily" | "review" | "baselines" | "plan" | "progress" | "calculators" | "staffing" | "history"; historyFilters?: HistoryFilterState; progressBaselineId?: string | null; staffingSelection?: StaffingSelection; staffingMeasure?: StaffingMeasureMode; profile: string; reviewMode: ReviewMode }
export const defaultView: ViewState = { filters: emptyFilters, selectedId: null, mode: "daily", profile: "", reviewMode: "Results" };
