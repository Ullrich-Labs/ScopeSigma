/**
 * Progress view contract (D-200 / ADR-104; tickets #790 completion, #791 figures, #792 Progress tab).
 *
 * Names: `completionPercent` in the API, contracts and domain; `completion_percent` in the database (#790).
 * Decimal values travel as decimal strings and are never rounded before display. Percentages are on a 0–100 scale
 * ("48.25" means 48.25 %). Dates are ISO calendar dates `YYYY-MM-DD`.
 *
 * #791 owns `progressFigures(input: ProgressInput): ProgressFigures` in `src/domain/progress/figures.ts` (pure: no
 * clock, database, network or React; `today` is a parameter; Decimal arithmetic only) and the read-only route
 * `GET /api/projects/[projectId]/progress` returning `ProgressResponse`. #792 renders `ProgressResponse` only and
 * computes no figure itself (labels and status date: D-218 / ADR-115). The section "Progress view contract" in docs/07_UI_UX_SPEC.md describes the same shapes.
 */
import type { BillingPackageView } from "@/contracts/billing-packages";
import { contractTypeLabels, contractTypes, type ContractType, type LifecycleState, type ScopeNodeType } from "@/shared/enumerations";

export const progressContractTypes = ["EFFORT_BASED", ...contractTypes.filter(type => type !== "EFFORT_BASED"), "NOT_SET"] as const;
export const progressHourDecimalPlaces = 1;
export type ProgressContractType = typeof progressContractTypes[number];
export const progressContractLabels = { ...contractTypeLabels, NOT_SET: "Not set" } satisfies Record<ProgressContractType, string>;
export type ProgressByContract<T> = Record<ProgressContractType, T>;

// ---------------------------------------------------------------------------------------------------------------
// #791 module input (built by the route's query layer; passed as parameters)
// ---------------------------------------------------------------------------------------------------------------

/** One phase as captured in the chosen baseline (effective phase revision at the baseline sequence). */
export interface ProgressInputPhase {
  /**
   * Bucket key: the stable phase id, or for a LEGACY_PINNED baseline the saved phase revision id, so each saved pin
   * keeps its own dates and row (ADR-045 decision 2). Allocations use the same key.
   */
  phaseId: string; name: string; code: string | null; sortOrder: number;
  /** Both dates present = scheduled; otherwise the phase is "Not scheduled" and left out of time-based figures. */
  startDate: string | null; finishDate: string | null;
}

/** One item as captured in the chosen baseline. A root is at level 1. */
export interface ProgressInputScopeItem {
  scopeItemId: string; parentId: string | null; sortOrder: number; code: string | null; title: string;
}

/** One work package that is a member of the chosen baseline. */
export interface ProgressInputPlannedWorkPackage {
  scopeItemId: string;
  /** Used when a package in the baseline has since become a group. */
  contractType?: ContractType | null;
  /** Stored expected effort of the baseline estimate; `null` when the work package had no estimate in the baseline. */
  expectedEffortHours: string | null;
  /** EXPECTED-category resolved phase allocation hours of that estimate, summed per phase (`p` in ADR-104 decision 5). */
  allocations: Array<{ phaseId: string; hours: string }>;
}

/** A value in force from `date` on (inclusive) until the next entry; `value: null` means "not recorded" from then on. */
export interface ProgressValueEntry { date: string; value: string | null }

/** One work package of the current working state, including retired ones (their last recorded values count). */
export interface ProgressInputCurrentWorkPackage {
  scopeItemId: string; code: string | null; title: string; lifecycleState: LifecycleState;
  contractType?: ContractType | null;
  actualEffortHours: string | null; completionPercent: string | null;
  /** Expected effort of its current active estimate; blank = no estimate (D-222 / ADR-118: remaining effort). */
  currentExpectedEffortHours?: string | null;
  /** The item at the baseline sequence; explains why a package outside the baseline has no planned hours. */
  stateAtBaseline: "ABSENT" | "RETIRED" | ScopeNodeType;
}

/**
 * Recorded-value history of one baseline work package, whatever its current node type: a package later turned into a
 * group keeps the hours it recorded while it was a work package (#791 review).
 */
export interface ProgressInputHistory {
  scopeItemId: string;
  /** Ascending by date, one entry per date on which the recorded value changed (last change of that date wins). */
  actualHistory: ProgressValueEntry[]; completionHistory: ProgressValueEntry[];
}

export interface ProgressInput {
  phases: ProgressInputPhase[];
  /** Omit when supplying figures without a hierarchy. */
  baselineItems?: ProgressInputScopeItem[];
  /** Every WORK_PACKAGE member of the chosen baseline. */
  planned: ProgressInputPlannedWorkPackage[];
  /** Every work package of the current state (active and retired). */
  current: ProgressInputCurrentWorkPackage[];
  /** One entry per WORK_PACKAGE member of the chosen baseline that has recorded values. */
  histories: ProgressInputHistory[];
  /** The viewer's local calendar date. */
  today: string;
  /** Only work packages of this contract type count in totals, phases and series; omitted = all work. */
  contractType?: ProgressContractType;
}

// ---------------------------------------------------------------------------------------------------------------
// #791 module result (labels and time basis per D-218 / ADR-115)
// ---------------------------------------------------------------------------------------------------------------

/**
 * Row status in words (every status is shown with an icon and words, invariant 20). Evaluated in this order at the end
 * of the status date (ADR-115 decision 3): NO_PLANNED_HOURS (planned 0) → NOT_SCHEDULED (the phase lacks a date) →
 * FINISHED (complete ≥ 100 %) → NOT_STARTED (the phase starts after the status date) → NO_COMPLETION (no contributing
 * work package has a completion) → BEHIND (complete % below the phase's elapsed %) → ON_TRACK.

 * NOT_JUDGED replaces BEHIND and ON_TRACK on level 2 and 3 rows: verdicts appear on phase and level 1 rows only
 * (D-221 / ADR-117 decision 5). Completion is the effective completion (entered, else calculated).
 */
export type ProgressPhaseStatus = "NO_PLANNED_HOURS" | "NOT_SCHEDULED" | "FINISHED" | "NOT_STARTED" | "NO_COMPLETION" | "BEHIND" | "ON_TRACK" | "NOT_JUDGED";

export interface ProgressEffortFigures {
  /** Σ p. */
  plannedHours: string;
  /** Hours spent: Σ actual × p ÷ P. */
  spentHours: string;
  /** Completed hours: Σ p × effective completion ÷ 100 (entered, else hours spent ÷ planned, capped at 100 %). */
  completedHours: string;
  /** Complete: completed ÷ planned × 100; `null` when planned is 0 (shown as "No planned hours"). */
  completePercent: string | null;
  /**
   * Contributing work packages that should have started (a share in a dated phase starting on or before the status
   * date) without recorded hours / completion (ADR-115 decision 4).
   */
  spentNotRecorded: number; completionNotRecorded: number;
  /** Contributing work packages with recorded hours / an effective completion (entered or calculated, D-221 / ADR-117). */
  spentRecorded: number; completionRecorded: number;
  /** Contributing work packages whose completion is calculated from hours spent ÷ planned hours (marked "calc."). */
  completionCalculated: number;
}

export interface ProgressScopedFigures extends ProgressEffortFigures {
  /** Spent − completed when positive and some work is completed, else `null` (warning mark on Spent h). */
  overHours: string | null;
  status: ProgressPhaseStatus;
}

export type ProgressScopeLevel = 1 | 2 | 3;

/** One Gantt row below a phase: a baseline scope item at level 1–3 with its share of that phase (ADR-115 decision 5). */
export interface ProgressScopeRow extends ProgressScopedFigures {
  scopeItemId: string; code: string | null; title: string;
  level: ProgressScopeLevel;
  /** The row's parent row (its baseline parent item); `null` at level 1. */
  parentId: string | null;
  hasChildren: boolean;
}

export interface ProgressPhaseFigures extends ProgressScopedFigures {
  phaseId: string; name: string; code: string | null; sortOrder: number;
  startDate: string | null; finishDate: string | null;
  scheduled: boolean;
  /** Share of the phase's dates elapsed at the end of the status date, 0–100; `null` when not scheduled. */
  elapsedPercent: string | null;
  /** Level 1–3 rows in baseline tree order (pre-order): each row is followed by its descendants. */
  rows: ProgressScopeRow[];
}

export type ProgressWithoutPlannedReason = "ADDED_AFTER_BASELINE" | "RETIRED_BEFORE_BASELINE" | "GROUP_IN_BASELINE"
  | "NO_ESTIMATE_IN_BASELINE" | "NO_PHASE_SHARES_IN_BASELINE";

/** Listed work packages without planned hours. They stay out of phase figures and totals. */
export interface ProgressWithoutPlanned {
  scopeItemId: string; code: string | null; title: string; lifecycleState: LifecycleState;
  actualHours: string | null; completionPercent: string | null;
  reason: ProgressWithoutPlannedReason;
}

/** Totals over the phase figures of the selection (work packages without planned hours excluded). */
export interface ProgressTotals extends ProgressEffortFigures {
  /** Cumulative planned hours due by the end of the status date and their share of planned; `null` without scheduled phases. */
  plannedByStatusDateHours: string | null; plannedByStatusDatePercent: string | null;
  /** Completed hours on scheduled phases only: the figure compared with planned by the status date. */
  scheduledCompletedHours: string;
  /** Completed hours on dated phases as a share of the dated planned hours; `null` without dated planned hours. */
  scheduledCompletePercent: string | null;
  /** Planned by the status date as a share of the dated planned hours; `null` without a dated phase or dated hours. */
  scheduledPlannedByPercent: string | null;
  /** Planned hours in phases without both dates; above zero, the Complete tile shows the two dated shares above. */
  undatedPlannedHours: string;
  /**
   * The whole dated complete percent, half up, below the whole dated planned-by percent (ADR-115 decision 3): dated
   * work judged on its own planned hours, so undated hours never dilute or offset it.
   */
  behindPlan: boolean;
  /** Spent − completed when positive, else `null` ("N h over for the completed work"). */
  overForCompletedHours: string | null;
  /** Timeline over the scheduled span at the end of the status date ("Day x of y"); all `null` without scheduled phases. */
  elapsedPercent: string | null; elapsedDays: number | null; totalDays: number | null;
  plannedStart: string | null; plannedFinish: string | null;
  /** planned × spent ÷ completed; `null` when completed is 0. */
  forecastAtFinishHours: string | null;
  /** forecast − planned and its share of planned × 100; `null` with no forecast or planned 0. */
  forecastOverPlanHours: string | null; forecastOverPlanPercent: string | null;
  plannedWorkPackageCount: number;
  /** Planned work packages that are still work packages and so can record values (a package now a group cannot). */
  recordableWorkPackageCount: number;
}

/** A point of a cumulative line. */
export interface ProgressSeriesPoint { date: string; hours: string }

export interface ProgressSeries {
  /** Piecewise linear: breakpoints at each scheduled phase's start and at the day after its finish (value at the start of that day). */
  planned: ProgressSeriesPoint[];
  /** Step lines: value from `date` on; the last point is `today`. Empty when nothing was ever recorded. */
  spent: ProgressSeriesPoint[];
  completed: ProgressSeriesPoint[];
}

export interface ProgressFigures {
  /** The viewer's local date. */
  today: string;
  /** Friday of the previous ISO week (ADR-115 decision 2); time-based figures use the end of this day. */
  statusDate: string;
  /** The contract filter applied to totals, phases and series; `null` = all work. */
  contractType: ProgressContractType | null;
  /** Planned work packages of the baseline per contract type, before filtering (the filter shows "Not set" only when > 0). */
  contractCounts: ProgressByContract<number>;
  /** No planned or listed work package has hours spent or completion recorded, whatever the filter. */
  nothingRecorded: boolean;
  totals: ProgressTotals;
  /** Phases in baseline order. The Progress response hides rows for phases since removed from the project. */
  phases: ProgressPhaseFigures[];
  /** Not filtered by contract type. */
  withoutPlanned: ProgressWithoutPlanned[];
  series: ProgressSeries;
}

// ---------------------------------------------------------------------------------------------------------------
// #791 route: GET /api/projects/[projectId]/progress?today=YYYY-MM-DD[&baselineId=<uuid>][&timeZone=<IANA>][&contract=<type>]
//   - today: required, the viewer's local date. timeZone: optional (default UTC), turns revision timestamps into dates.
//   - baselineId: optional; default the latest baseline (highest snapshot sequence). Unknown or other-project id → 404.
//   - contract: optional contract filter (EFFORT_BASED, FIXED_PRICE or NOT_SET); omitted = all work (ADR-115 decision 6).
//   - read access (viewer and up when signed in; local mode as other reads); no project lock; writes nothing.
// ---------------------------------------------------------------------------------------------------------------

export interface ProgressBaselineChoice {
  id: string; name: string; versionLabel: string | null; snapshotSequence: number;
  /** ISO timestamp of creation. */
  createdAt: string;
}

export type ProgressResponse =
  | { status: "NO_BASELINE"; project: { id: string; code: string; name: string }; baselines: [] }
  | {
    status: "READY";
    project: { id: string; code: string; name: string };
    /** Newest first. */
    baselines: ProgressBaselineChoice[];
    baseline: ProgressBaselineChoice;
    baselineIncludesRemovedPhases?: true;
    figures: ProgressFigures;
    /** Billing packages view (D-222 / ADR-118): current work by effective billing package, independent of the baseline. */
    billingPackages?: BillingPackageView;
  };

// ---------------------------------------------------------------------------------------------------------------
// Wording shared by #791 tests and #792 (decision review, ADR-104 decisions 5 and 6)
// ---------------------------------------------------------------------------------------------------------------

export const PROGRESS_WORDING = {
  withoutPlannedHeading: "Without planned hours in this baseline",
  withoutPlannedReason: {
    ADDED_AFTER_BASELINE: "Added after this baseline",
    RETIRED_BEFORE_BASELINE: "Retired before this baseline",
    GROUP_IN_BASELINE: "Was a group in this baseline",
    NO_ESTIMATE_IN_BASELINE: "No estimate in this baseline",
    NO_PHASE_SHARES_IN_BASELINE: "No hours allocated to phases in this baseline",
  } satisfies Record<ProgressWithoutPlannedReason, string>,
  noPlannedHours: "No planned hours",
  notScheduled: "Not scheduled",
  phaseStatus: {
    NO_PLANNED_HOURS: "No planned hours",
    NOT_SCHEDULED: "Not scheduled",
    FINISHED: "Finished",
    NOT_STARTED: "Not started",
    NO_COMPLETION: "No completion yet",
    BEHIND: "Behind",
    ON_TRACK: "On track",
    NOT_JUDGED: "No verdict at this level",
  } satisfies Record<ProgressPhaseStatus, string>,
  allWork: "All work",
} as const;
