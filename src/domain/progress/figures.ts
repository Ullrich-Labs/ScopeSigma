import type { Decimal } from "decimal.js";
import type {
  ProgressByContract, ProgressContractType, ProgressEffortFigures, ProgressFigures, ProgressInput, ProgressInputCurrentWorkPackage, ProgressInputHistory,
  ProgressInputPhase, ProgressInputScopeItem, ProgressPhaseStatus, ProgressScopedFigures, ProgressScopeLevel, ProgressScopeRow,
  ProgressSeriesPoint, ProgressValueEntry, ProgressWithoutPlannedReason,
} from "@/contracts/progress";
import { progressContractTypes } from "@/contracts/progress";
import { decimal } from "@/domain/decimal";
import { remainingEffortHours } from "@/domain/billing-packages";
import { dateOfDay, dayOf, progressStatusDate } from "@/domain/progress/calendar";
import { groupBy } from "@/shared/group-by";

/**
 * Progress figures (D-200 / ADR-104, labels and time basis D-218 / ADR-115). Pure: no clock, database or React; the
 * viewer's date is a parameter and every figure is decimal arithmetic. Time-based figures (elapsed, planned by,
 * Behind) are judged at the end of the status date, the Friday of the previous week. Completion is the effective
 * completion of D-221 / ADR-117: entered by hand, else hours spent ÷ baseline planned hours capped at 100 %; nothing
 * calculated is stored.
 */
const zero = decimal("0");
const day = dayOf;
const dateAt = dateOfDay;

function elapsedDays(start: number, end: number, at: number) {
  return Math.max(0, Math.min(at, end) - start);
}

function percent(numerator: Decimal | number, denominator: Decimal | number) {
  return zero.plus(numerator).times(100).div(denominator);
}

function sharePercent(numerator: Decimal, planned: Decimal) {
  return planned.isZero() ? null : percent(numerator, planned).toFixed();
}

/** Behind compares whole percentages as the page shows them, half up (ExactDecimal rounding) (ADR-115 decision 3): never "45 %, planned 45 %, Behind". */
function belowAsShown(complete: Decimal, planned: Decimal) {
  return complete.toDecimalPlaces(0).lt(planned.toDecimalPlaces(0));
}

function positiveHours(hours: Decimal) {
  return hours.gt(0) ? hours.toFixed() : null;
}

interface Effort {
  planned: Decimal;
  spent: Decimal;
  completed: Decimal;
  spentNotRecorded: number;
  completionNotRecorded: number;
  spentRecorded: number;
  /** Contributing work packages with an effective completion (entered or calculated). */
  completionRecorded: number;
  /** Of those, the ones whose completion is calculated from hours spent (ADR-117 decision 4). */
  completionCalculated: number;
}

interface Span { start: number; end: number }

interface ScopeRollupRow {
  item: ProgressInputScopeItem;
  level: ProgressScopeLevel;
  order: number;
  parent: ScopeRollupRow | null;
}

interface PhaseAccumulator {
  phase: ProgressInputPhase;
  span: Span | null;
  /** The phase started on or before the status date: its blank packages count as missing. */
  due: boolean;
  effort: Effort;
  rows: Map<ScopeRollupRow, Effort>;
}

function emptyEffort(): Effort {
  return { planned: zero, spent: zero, completed: zero, spentNotRecorded: 0, completionNotRecorded: 0, spentRecorded: 0, completionRecorded: 0, completionCalculated: 0 };
}

function accumulate(target: Effort, contribution: Effort) {
  target.planned = target.planned.plus(contribution.planned);
  target.spent = target.spent.plus(contribution.spent);
  target.completed = target.completed.plus(contribution.completed);
  target.spentNotRecorded += contribution.spentNotRecorded;
  target.completionNotRecorded += contribution.completionNotRecorded;
  target.spentRecorded += contribution.spentRecorded;
  target.completionRecorded += contribution.completionRecorded;
  target.completionCalculated += contribution.completionCalculated;
}

const hundred = decimal("100");

/**
 * Effective completion of one work package in percent (ADR-117 decision 1): an entered completion wins; otherwise
 * hours spent ÷ baseline planned hours, capped at 100 %; `null` without planned hours or without hours spent.
 */
export function effectiveCompletion(entered: string | null, actual: string | null, expected: Decimal): { percent: Decimal | null; calculated: boolean } {
  if (entered !== null) return { percent: decimal(entered), calculated: false };
  if (actual === null || expected.lte(0) || !decimal(actual).gt(0)) return { percent: null, calculated: false };
  const percent = decimal(actual).times(100).div(expected);
  return { percent: percent.gt(hundred) ? hundred : percent, calculated: true };
}

/**
 * The effective completion on each date that changed it (ADR-117 decision 2): the entered completion in force then,
 * or else the completion calculated from the hours spent recorded then.
 */
function effectiveCompletionHistory(history: ProgressInputHistory, expected: Decimal): ProgressValueEntry[] {
  const dates = [...new Set([...history.actualHistory, ...history.completionHistory].map(entry => entry.date))].sort();
  const entries: ProgressValueEntry[] = [];
  let actual: string | null = null, entered: string | null = null;
  let actualIndex = 0, completionIndex = 0;
  for (const date of dates) {
    while (history.actualHistory[actualIndex]?.date === date) actual = history.actualHistory[actualIndex++]!.value;
    while (history.completionHistory[completionIndex]?.date === date) entered = history.completionHistory[completionIndex++]!.value;
    entries.push({ date, value: effectiveCompletion(entered, actual, expected).percent?.toFixed() ?? null });
  }
  return entries;
}

/** For each item, the level 1–3 rows that receive its hours (its ancestors and itself), in baseline tree order. */
function baselineScopeRows(items: ProgressInputScopeItem[]) {
  const children = groupBy(items, item => item.parentId);
  const rowsByItem = new Map<string, ScopeRollupRow[]>();
  // Push siblings in reverse tree order so the next item off the stack is the first sibling (no recursion: any depth).
  for (const siblings of children.values()) {
    siblings.sort((a, b) => b.sortOrder - a.sortOrder || b.scopeItemId.localeCompare(a.scopeItemId));
  }
  const pending: Array<{ item: ProgressInputScopeItem; level: number; ancestors: ScopeRollupRow[] }> =
    (children.get(null) ?? []).map(item => ({ item, level: 1, ancestors: [] }));
  let order = 0;
  while (pending.length) {
    const { item, level, ancestors } = pending.pop()!;
    const rows = level <= 3
      ? [...ancestors, { item, level: level as ProgressScopeLevel, order: order++, parent: ancestors.at(-1) ?? null }]
      : ancestors;
    rowsByItem.set(item.scopeItemId, rows);
    for (const child of children.get(item.scopeItemId) ?? []) {
      pending.push({ item: child, level: level + 1, ancestors: rows });
    }
  }
  return rowsByItem;
}

function effortFigures(effort: Effort): ProgressEffortFigures {
  const { planned, spent, completed, spentNotRecorded, completionNotRecorded, spentRecorded, completionRecorded, completionCalculated } = effort;
  return {
    plannedHours: planned.toFixed(), spentHours: spent.toFixed(), completedHours: completed.toFixed(),
    completePercent: sharePercent(completed, planned),
    spentNotRecorded, completionNotRecorded, spentRecorded, completionRecorded, completionCalculated,
  };
}

/** `judged` is false below level 1: Behind and On track are verdicts for phase and level 1 rows only (ADR-117 decision 5). */
function rowStatus(effort: Effort, span: Span | null, statusEnd: number, elapsed: Decimal | null, judged: boolean): ProgressPhaseStatus {
  const { planned, completed } = effort;
  if (planned.isZero()) return "NO_PLANNED_HOURS";
  if (!span || elapsed === null) return "NOT_SCHEDULED";
  if (completed.gte(planned)) return "FINISHED";
  // Work recorded before the phase starts is started early: judged like started work with nothing elapsed yet.
  if (span.start >= statusEnd && effort.spent.isZero() && completed.isZero()) return "NOT_STARTED";
  if (effort.completionRecorded === 0) return "NO_COMPLETION";
  if (!judged) return "NOT_JUDGED";
  return belowAsShown(percent(completed, planned), elapsed) ? "BEHIND" : "ON_TRACK";
}

function scopedFigures(effort: Effort, span: Span | null, statusEnd: number, elapsed: Decimal | null, judged = true): ProgressScopedFigures {
  const { planned, spent, completed } = effort;
  return {
    ...effortFigures(effort),
    overHours: planned.isZero() || completed.isZero() ? null : positiveHours(spent.minus(completed)),
    status: rowStatus(effort, span, statusEnd, elapsed, judged),
  };
}

function phaseRows(phase: PhaseAccumulator, statusEnd: number, elapsed: Decimal | null): ProgressScopeRow[] {
  const parents = new Set([...phase.rows.keys()].map(row => row.parent));
  return [...phase.rows].sort(([a], [b]) => a.order - b.order).map(([row, effort]) => ({
    scopeItemId: row.item.scopeItemId, code: row.item.code, title: row.item.title,
    level: row.level, parentId: row.parent?.item.scopeItemId ?? null, hasChildren: parents.has(row),
    ...scopedFigures(effort, phase.span, statusEnd, elapsed, row.level === 1),
  }));
}

function accumulateHistory(
  deltas: Map<string, Decimal>, history: ProgressValueEntry[], today: string, toHours: (value: Decimal) => Decimal,
) {
  let previous = zero;
  for (const { date, value } of history) {
    if (date > today) break;
    const hours = value === null ? zero : toHours(decimal(value));
    deltas.set(date, (deltas.get(date) ?? zero).plus(hours.minus(previous)));
    previous = hours;
  }
}

function stepSeries(deltas: Map<string, Decimal>, today: string): ProgressSeriesPoint[] {
  const points: ProgressSeriesPoint[] = [];
  let hours = zero;
  for (const date of [...deltas.keys()].sort()) {
    const delta = deltas.get(date)!;
    if (!points.length || !delta.isZero()) {
      hours = hours.plus(delta);
      points.push({ date, hours: hours.toFixed() });
    }
  }
  if (points.length && points.at(-1)?.date !== today) points.push({ date: today, hours: hours.toFixed() });
  return points;
}

/**
 * One value per date: only the clamped end boundary of a phase finishing on 9999-12-31 can share a date with another
 * break, and then the later (higher) value wins, so the chart, its summary and its table agree.
 */
function plannedSeries(points: ProgressSeriesPoint[]): ProgressSeriesPoint[] {
  return points.filter((point, index) => points[index + 1]?.date !== point.date);
}

export function progressFigures(input: ProgressInput): ProgressFigures {
  const statusDate = progressStatusDate(input.today);
  // The status date counts as a whole elapsed day: time-based figures use the start of the following day.
  const statusEnd = day(statusDate) + 1;
  const filter = input.contractType ?? null;
  const phases = new Map<string, PhaseAccumulator>(input.phases.map(phase => {
    const span = phase.startDate && phase.finishDate ? { start: day(phase.startDate), end: day(phase.finishDate) + 1 } : null;
    return [phase.phaseId, { phase, span, due: span !== null && span.start < statusEnd, effort: emptyEffort(), rows: new Map() }];
  }));
  const scopeRows = baselineScopeRows(input.baselineItems ?? []);
  const current = new Map(input.current.map(item => [item.scopeItemId, item]));
  const histories = new Map(input.histories.map(history => [history.scopeItemId, history]));
  const outsideReason: Record<ProgressInputCurrentWorkPackage["stateAtBaseline"], ProgressWithoutPlannedReason> = {
    ABSENT: "ADDED_AFTER_BASELINE", RETIRED: "RETIRED_BEFORE_BASELINE", GROUP: "GROUP_IN_BASELINE",
    // Unreachable: baseline capture includes every active work package.
    WORK_PACKAGE: "ADDED_AFTER_BASELINE",
  };
  const withoutPlanned = new Map<string, ProgressWithoutPlannedReason>(
    input.current.map(item => [item.scopeItemId, outsideReason[item.stateAtBaseline]]),
  );

  const contractCounts = Object.fromEntries(progressContractTypes.map(type => [type, 0])) as ProgressByContract<number>;
  let plannedWorkPackageCount = 0;
  let recordableWorkPackageCount = 0;
  let anyPlannedRecorded = false;
  // Project hours from each package's recorded value with one division (its share total over expected), not the sum
  // of rounded phase splits: an on-budget project never reads as a 1e-39 h overrun (#791 review).
  const project = emptyEffort();
  const spentDeltas = new Map<string, Decimal>();
  const completedDeltas = new Map<string, Decimal>();

  for (const { scopeItemId, expectedEffortHours, allocations, contractType } of input.planned) {
    const item = current.get(scopeItemId);
    // Every baseline work package counts towards its contract option, with or without planned hours (ADR-115 §6).
    const contract: ProgressContractType = (item ? item.contractType : contractType) ?? "NOT_SET";
    contractCounts[contract]++;
    if (expectedEffortHours === null) {
      withoutPlanned.set(scopeItemId, "NO_ESTIMATE_IN_BASELINE");
      continue;
    }
    const expected = decimal(expectedEffortHours);
    const shares = new Map<PhaseAccumulator, Decimal>();
    for (const { phaseId, hours } of allocations) {
      const phase = phases.get(phaseId);
      if (phase) shares.set(phase, (shares.get(phase) ?? zero).plus(hours));
    }
    const positiveShares = [...shares].filter(([, hours]) => hours.gt(0));
    if (expected.isZero() || !positiveShares.length) {
      withoutPlanned.set(scopeItemId, "NO_PHASE_SHARES_IN_BASELINE");
      continue;
    }

    withoutPlanned.delete(scopeItemId);
    const actual = item?.actualEffortHours ?? null;
    const completion = item?.completionPercent ?? null;
    // A baseline package that is no longer a work package (now a group) cannot record values: not "missing".
    const canRecord = item !== undefined;
    if (canRecord && (actual !== null || completion !== null)) anyPlannedRecorded = true;
    if (filter !== null && contract !== filter) continue;

    plannedWorkPackageCount++;
    if (canRecord) recordableWorkPackageCount++;
    const effective = effectiveCompletion(completion, actual, expected);
    const spentOn = (hours: Decimal) => actual === null ? zero : decimal(actual).times(hours).div(expected);
    // A calculated completion uses the same single division as hours spent, capped at the share's planned hours, so an
    // on-budget package never reads a hair below its hours spent (no "+0 h" overrun; fix round 0, item 3).
    const completedOn = (hours: Decimal) => {
      if (effective.percent === null) return zero;
      if (!effective.calculated) return hours.times(effective.percent).div(100);
      const spent = spentOn(hours);
      return spent.gt(hours) ? hours : spent;
    };
    const contribution = (hours: Decimal, due: boolean): Effort => ({
      planned: hours,
      spent: spentOn(hours),
      completed: completedOn(hours),
      spentNotRecorded: Number(canRecord && due && actual === null),
      completionNotRecorded: Number(canRecord && due && effective.percent === null),
      spentRecorded: Number(canRecord && actual !== null),
      completionRecorded: Number(canRecord && effective.percent !== null),
      completionCalculated: Number(canRecord && effective.calculated),
    });
    const shareTotal = positiveShares.reduce((sum, [, hours]) => sum.plus(hours), zero);
    accumulate(project, contribution(shareTotal, positiveShares.some(([phase]) => phase.due)));
    const rows = scopeRows.get(scopeItemId) ?? [];
    let scheduledHours = zero;
    for (const [phase, hours] of positiveShares) {
      const effort = contribution(hours, phase.due);
      accumulate(phase.effort, effort);
      for (const row of rows) {
        let rollup = phase.rows.get(row);
        if (!rollup) {
          rollup = emptyEffort();
          phase.rows.set(row, rollup);
        }
        accumulate(rollup, effort);
      }
      if (phase.span) scheduledHours = scheduledHours.plus(hours);
    }
    // History by baseline member, not by current work package: a package later turned into a group keeps its entries.
    const history = histories.get(scopeItemId);
    if (history && scheduledHours.gt(0)) {
      accumulateHistory(spentDeltas, history.actualHistory, input.today, value => value.times(scheduledHours).div(expected));
      accumulateHistory(completedDeltas, effectiveCompletionHistory(history, expected), input.today, value => value.times(scheduledHours).div(100));
    }
  }

  const { planned, spent, completed } = project;
  let scheduledPlanned = zero;
  let scheduledCompleted = zero;
  let undatedPlanned = zero;
  const breaks = new Set<number>();
  const scheduled: Array<{ start: number; end: number; hours: Decimal }> = [];
  const phaseFigures = [...phases.values()].map(row => {
    let elapsed: Decimal | null = null;
    if (row.span) {
      const { start, end } = row.span;
      elapsed = percent(elapsedDays(start, end, statusEnd), end - start);
      scheduledCompleted = scheduledCompleted.plus(row.effort.completed);
      scheduledPlanned = scheduledPlanned.plus(row.effort.planned);
      scheduled.push({ start, end, hours: row.effort.planned });
      breaks.add(start);
      breaks.add(end);
    } else {
      undatedPlanned = undatedPlanned.plus(row.effort.planned);
    }
    return {
      ...row.phase, scheduled: row.span !== null,
      ...scopedFigures(row.effort, row.span, statusEnd, elapsed),
      elapsedPercent: elapsed?.toFixed() ?? null,
      rows: phaseRows(row, statusEnd, elapsed),
    };
  });

  const plannedAt = (date: number) => scheduled.reduce((sum, { start, end, hours }) =>
    sum.plus(hours.times(elapsedDays(start, end, date)).div(end - start)), zero);
  const orderedBreaks = [...breaks].sort((a, b) => a - b);
  const start = orderedBreaks[0];
  const end = orderedBreaks.at(-1);
  const span = start === undefined || end === undefined ? null : { start, end };
  const totalDays = span ? span.end - span.start : null;
  const elapsed = span ? elapsedDays(span.start, span.end, statusEnd) : null;
  const due = span ? plannedAt(statusEnd) : null;
  // D-222 / ADR-118 decision 8: Σ (hours spent + remaining effort) over the current work packages in the filter,
  // active and retired (retired: no remaining effort), so it equals the Billing packages total under the same filter.
  // Remaining effort = current planned × (1 − effective completion, ADR-117: entered, else spent ÷ current planned).
  const forecast = input.current.reduce((sum, item) => {
    if (filter !== null && (item.contractType ?? "NOT_SET") !== filter) return sum;
    const spentHours = decimal(item.actualEffortHours ?? "0");
    if (item.lifecycleState !== "ACTIVE") return sum.plus(spentHours);
    const plannedHours = item.currentExpectedEffortHours ?? null;
    const { percent, calculated } = effectiveCompletion(item.completionPercent, item.actualEffortHours, decimal(plannedHours ?? "0"));
    // A calculated completion is spent ÷ planned (at most 100 %), so planned × (1 − it) is exactly planned − spent, floored at 0.
    return sum.plus(spentHours).plus(remainingEffortHours({ plannedHours, spentHours: item.actualEffortHours, completionPercent: calculated ? null : percent?.toFixed() ?? null }));
  }, zero);
  const forecastOver = forecast?.minus(planned) ?? null;
  const listed = input.current.flatMap(({ scopeItemId, code, title, lifecycleState, actualEffortHours, completionPercent }) => {
    const reason = withoutPlanned.get(scopeItemId);
    if (!reason || (reason === "RETIRED_BEFORE_BASELINE" && actualEffortHours === null && completionPercent === null)) return [];
    return [{ scopeItemId, code, title, lifecycleState, actualHours: actualEffortHours, completionPercent, reason }];
  });

  return {
    today: input.today,
    statusDate,
    contractType: filter,
    contractCounts,
    // An explicit 0 is a recorded value; a baseline package now a group never counts.
    nothingRecorded: !anyPlannedRecorded && listed.every(item => item.actualHours === null && item.completionPercent === null),
    totals: {
      ...effortFigures(project),
      plannedByStatusDateHours: due?.toFixed() ?? null,
      plannedByStatusDatePercent: due === null ? null : sharePercent(due, planned),
      scheduledCompletedHours: scheduledCompleted.toFixed(),
      scheduledCompletePercent: sharePercent(scheduledCompleted, scheduledPlanned),
      scheduledPlannedByPercent: due === null ? null : sharePercent(due, scheduledPlanned),
      undatedPlannedHours: undatedPlanned.toFixed(),
      // Dated work is judged on its own planned hours, so undated hours never offset or dilute late dated work (#1022 review).
      behindPlan: due !== null && !scheduledPlanned.isZero() && belowAsShown(percent(scheduledCompleted, scheduledPlanned), percent(due, scheduledPlanned)),
      overForCompletedHours: positiveHours(spent.minus(completed)),
      elapsedDays: elapsed, totalDays,
      elapsedPercent: elapsed === null || totalDays === null ? null : percent(elapsed, totalDays).toFixed(),
      plannedStart: span ? dateAt(span.start) : null, plannedFinish: span ? dateAt(span.end - 1) : null,
      forecastAtFinishHours: forecast?.toFixed() ?? null, forecastOverPlanHours: forecastOver?.toFixed() ?? null,
      forecastOverPlanPercent: forecastOver === null ? null : sharePercent(forecastOver, planned),
      plannedWorkPackageCount, recordableWorkPackageCount,
    },
    phases: phaseFigures,
    withoutPlanned: listed,
    series: {
      planned: plannedSeries(orderedBreaks.map(date => ({ date: dateAt(date), hours: plannedAt(date).toFixed() }))),
      spent: stepSeries(spentDeltas, input.today),
      completed: stepSeries(completedDeltas, input.today),
    },
  };
}
