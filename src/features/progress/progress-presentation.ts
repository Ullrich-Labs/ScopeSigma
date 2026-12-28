import type {
  ProgressEffortFigures, ProgressPhaseFigures, ProgressPhaseStatus, ProgressScopedFigures, ProgressScopeLevel, ProgressSeriesPoint, ProgressTotals,
} from "@/contracts/progress";
import { progressHourDecimalPlaces } from "@/contracts/progress";
import { decimal } from "@/domain/decimal";
import { formatHours } from "@/domain/workspace/project-view";
import { formatCalendarDate } from "@/shared/calendar-date";
import { dateOfDay, dayOf } from "@/domain/progress/calendar";
import { position, type TimelineRange } from "@/domain/workspace/timeline-axis";

/**
 * Display helpers for the Progress tab (#792, redesigned by #1020 / ADR-115). The figures come from the route and are
 * only rounded, worded and placed here; nothing is recalculated. Dates are whole UTC days, as in Plan.
 */
export const dayNumber = dayOf;
export const dateOf = dateOfDay;

/** Whole percent for display ("48%"), half up; the exact value is in the tooltip. */
export function percentText(value: string): string { return `${decimal(value).toDecimalPlaces(0).toFixed()}%`; }
/** Hours as in Estimates and Scope: one decimal, half up, trailing zeros trimmed, thousands grouped ("1 552", "12.5"). */
export function hoursText(value: string): string { return formatHours(value, progressHourDecimalPlaces); }
/** Chart axis ticks: the same grouping as hoursText, whole hours without a decimal, a half step with one ("2.5"). */
export function tickText(tick: number): string { return formatHours(String(tick), decimal(tick.toFixed(6)).decimalPlaces()); }
/** The exact value behind a rounded percentage, for its tooltip ("43.234536%"). */
export function exactPercentText(value: string): string { return `${decimal(value).toDecimalPlaces(6).toFixed()}%`; }
export function workPackages(count: number): string { return `${count} work package${count === 1 ? "" : "s"}`; }
/** "4 Dec" (the prototype's short date); the year is in the toolbar and the tooltips. */
export function shortDate(isoDate: string): string { return formatCalendarDate(isoDate).replace(/ \d+$/, "").replace(" ", "\u00a0"); }

export type StatusTone = "success" | "warning" | "neutral";
export const statusTone: Record<ProgressPhaseStatus, StatusTone> = {
  FINISHED: "success", ON_TRACK: "success", BEHIND: "warning",
  NOT_STARTED: "neutral", NO_COMPLETION: "neutral", NOT_SCHEDULED: "neutral", NO_PLANNED_HOURS: "neutral", NOT_JUDGED: "neutral",
};

/**
 * Words behind the "calc." mark of a Complete figure (D-221 / ADR-117 decision 4), or null when every completion in it
 * was entered by hand.
 */
export function calculatedTitle(figures: Pick<ProgressEffortFigures, "completionRecorded" | "completionCalculated">): string | null {
  const { completionCalculated: calculated, completionRecorded: recorded } = figures;
  if (!calculated) return null;
  const entered = Math.max(0, recorded - calculated);
  return `Calculated from hours spent ÷ planned hours for ${workPackages(calculated)}${entered ? `; entered for ${entered}` : ""}`;
}

/** Minimum / maximum without spreading into arguments (spread fails on very long arrays). */
function least(values: readonly number[]): number { return values.reduce((low, value) => value < low ? value : low, Infinity); }
function greatest(values: readonly number[]): number { return values.reduce((high, value) => value > high ? value : high, -Infinity); }

/** Scheduled span of the chosen baseline's phases: earliest start to the day after the latest finish. */
export function timelineRange(phases: readonly ProgressPhaseFigures[]): TimelineRange | null {
  const scheduled = phases.filter(phase => phase.scheduled && phase.startDate && phase.finishDate);
  if (!scheduled.length) return null;
  return { startDay: least(scheduled.map(phase => dayNumber(phase.startDate!))), endDay: greatest(scheduled.map(phase => dayNumber(phase.finishDate!))) + 1 };
}

/**
 * The status-date line at the end of the status date: a bar fill ending left of it is behind (ADR-115). Always
 * visible: inside the range at its day, otherwise pinned to the nearer edge with its full date.
 */
export interface StatusMarker { at: number; pinned: "before" | "after" | null; label: string }
export function statusMarker(range: TimelineRange, statusDate: string): StatusMarker {
  const end = dayNumber(statusDate) + 1;
  if (end <= range.startDay) return { at: 0, pinned: "before", label: `← Status ${formatCalendarDate(statusDate)}` };
  if (end > range.endDay) return { at: 1, pinned: "after", label: `Status ${formatCalendarDate(statusDate)} →` };
  return { at: position(range, end), pinned: null, label: `Status ${shortDate(statusDate)}` };
}

// ---------------------------------------------------------------------------------------------------------------
// Headline tiles (ADR-115 decision 1): value, small detail and one flag in words.
// ---------------------------------------------------------------------------------------------------------------

/** `minus` adds the neutral CircleMinus icon, as on the matching row statuses. */
export interface Flag { tone: StatusTone; text: string; icon?: "minus" }
/** `detailTitle`: the counts behind "calc." in the detail, as tooltip and screen-reader text (ADR-117 decision 4). */
export interface Tile { value: string | null; detail: string | null; flag: Flag; detailTitle?: string }

function missing(totals: ProgressEffortFigures) { return totals.spentNotRecorded > 0 || totals.completionNotRecorded > 0; }
function shownPositive(hours: string | null) { return hours !== null && decimal(hours).toDecimalPlaces(progressHourDecimalPlaces).gt(0); }

/** The Complete tile says in words when its figure includes calculated completion (ADR-117 decision 4). */
function calculatedDetail(detail: string | null, totals: ProgressTotals): string | null {
  if (!totals.completionCalculated) return detail;
  const words = totals.completionCalculated >= totals.completionRecorded ? "calc. from hours spent" : "partly calc. from hours spent";
  return detail ? `${detail} · ${words}` : words;
}

export function completeTile(totals: ProgressTotals, statusDate: string): Tile {
  const tile = completeTileWords(totals, statusDate);
  const counts = tile.detail ? calculatedTitle(totals) : null;
  return counts ? { ...tile, detailTitle: counts } : tile;
}

function completeTileWords(totals: ProgressTotals, statusDate: string): Tile {
  if (totals.completePercent === null) return { value: null, detail: null, flag: { tone: "neutral", text: "No planned hours for this selection" } };
  const value = percentText(totals.completePercent);
  if (totals.plannedByStatusDatePercent === null) return { value, detail: calculatedDetail(null, totals), flag: { tone: "neutral", text: "No scheduled phases" } };
  // Dated phases exist but this selection has no hours in them: nothing to judge, never "On plan" (#1022 review).
  if (totals.scheduledPlannedByPercent === null || totals.scheduledCompletePercent === null) {
    return { value, detail: calculatedDetail(null, totals), flag: { tone: "neutral", text: "No dated planned hours", icon: "minus" } };
  }
  // Behind judges dated work on its own planned hours (ADR-115 decision 3). With undated hours the headline % is
  // project-wide, so the tile shows the two dated shares the flag compares (#1022 review).
  const dated = decimal(totals.undatedPlannedHours).gt(0) && totals.scheduledCompletePercent !== null && totals.scheduledPlannedByPercent !== null;
  const detail = dated ? `dated work: ${percentText(totals.scheduledCompletePercent!)} done, ${percentText(totals.scheduledPlannedByPercent!)} planned by ${shortDate(statusDate)}`
    : `planned by ${shortDate(statusDate)}: ${percentText(totals.plannedByStatusDatePercent)}`;
  const scope = dated ? " in dated work" : "";
  const flag: Flag = totals.completionRecorded === 0 ? { tone: "neutral", text: "No completion recorded yet" }
    : totals.behindPlan ? { tone: "warning", text: `Behind plan${scope}` } : { tone: "success", text: `On plan${scope}` };
  return { value, detail: calculatedDetail(detail, totals), flag };
}

export function spentTile(totals: ProgressTotals): Tile {
  const value = `${hoursText(totals.spentHours)} h`, detail = `of ${hoursText(totals.plannedHours)} h planned`;
  if (totals.spentRecorded === 0) return { value, detail, flag: { tone: "neutral", text: "No hours recorded yet" } };
  if (shownPositive(totals.overForCompletedHours)) return { value, detail, flag: { tone: "warning", text: `${hoursText(totals.overForCompletedHours!)} h over for the completed work` } };
  return { value, detail, flag: { tone: missing(totals) ? "neutral" : "success", text: "Within plan for the completed work" } };
}

/** Never a green forecast while entries are missing (#791–#792 review): the forecast depends on every package. */
export function forecastTile(totals: ProgressTotals): Tile {
  if (totals.forecastAtFinishHours === null || totals.forecastOverPlanHours === null) {
    return { value: null, detail: null, flag: { tone: "neutral", text: "Appears once work is completed" } };
  }
  const over = decimal(totals.forecastOverPlanHours);
  const sign = over.gt(0) ? "+" : "";
  const text = `${sign}${hoursText(totals.forecastOverPlanHours)} h vs. plan${totals.forecastOverPlanPercent ? ` (${sign}${percentText(totals.forecastOverPlanPercent)})` : ""}`;
  return { value: `${hoursText(totals.forecastAtFinishHours)} h`, detail: null, flag: { tone: over.gt(0) ? "warning" : missing(totals) ? "neutral" : "success", text } };
}

export function timelineTile(totals: ProgressTotals): Tile {
  if (totals.elapsedPercent === null || totals.elapsedDays === null || totals.totalDays === null || totals.plannedFinish === null) {
    return { value: null, detail: null, flag: { tone: "neutral", text: "No scheduled phases" } };
  }
  return { value: percentText(totals.elapsedPercent), detail: "elapsed",
    flag: { tone: "neutral", text: `Day ${hoursText(String(totals.elapsedDays))} of ${hoursText(String(totals.totalDays))} · finish ${formatCalendarDate(totals.plannedFinish)}` } };
}

/** The one missing-entries notice (ADR-115 decision 4), or null when nothing that should have started is missing. */
export function missingNotice(totals: ProgressEffortFigures): string | null {
  const { completionNotRecorded: completion, spentNotRecorded: spent } = totals;
  if (!completion && !spent) return null;
  const parts = completion ? [`completion missing for ${workPackages(completion)}`, ...(spent ? [`hours missing for ${spent}`] : [])]
    : [`hours missing for ${workPackages(spent)}`];
  return `Figures are incomplete: ${parts.join(", ")}. Only work that should have started is counted. Rows with a gap say “partial”.`;
}

/** Tooltip of a row's "partial" mark; rows without any completion read "No completion yet" instead. */
export function partialTitle(figures: Pick<ProgressScopedFigures, "spentNotRecorded" | "completionNotRecorded" | "completionRecorded">): string | null {
  const { spentNotRecorded: spent, completionNotRecorded: completion } = figures;
  if ((!spent && !completion) || figures.completionRecorded === 0) return null;
  return `Incomplete: ${[completion ? `completion missing for ${completion}` : "", spent ? `hours missing for ${spent}` : ""].filter(Boolean).join(", ")} work package(s)`;
}

// ---------------------------------------------------------------------------------------------------------------
// Gantt rows (ADR-115 decision 5)
// ---------------------------------------------------------------------------------------------------------------

/**
 * Rounds sibling hours to the shown tenths so they add up to their parent as shown (largest remainder, ties to the
 * earlier sibling). The exact figures stay in the response; only the display is reconciled (#1022 review).
 */
export function apportionTenths(target: string, parts: readonly string[]): string[] {
  const tenths = (value: string) => decimal(value).times(10);
  const floors = parts.map(part => tenths(part).floor());
  let left = tenths(target).toDecimalPlaces(0).minus(floors.reduce((sum, value) => sum.plus(value), decimal("0"))).toNumber();
  const order = parts.map((part, index) => ({ index, rest: tenths(part).minus(floors[index]!) }))
    .sort((a, b) => b.rest.comparedTo(a.rest) || a.index - b.index);
  const result = [...floors];
  for (const { index } of order) {
    if (left <= 0) break;
    result[index] = result[index]!.plus(1); left--;
  }
  return result.map(value => value.div(10).toFixed());
}

/** Shown planned and spent hours of every phase and row, keyed as GanttRow keys; children add up to their parent. */
function ganttDisplay(phases: readonly ProgressPhaseFigures[]) {
  const display = new Map<string, { plannedHours: string; spentHours: string; completedHours: string }>();
  const round = (value: string) => decimal(value).toDecimalPlaces(progressHourDecimalPlaces).toFixed();
  const completedShown = (figures: ProgressScopedFigures, plannedShown: string) => decimal(figures.completedHours).gte(figures.plannedHours)
    ? plannedShown : decimal(round(figures.completedHours)).gt(plannedShown) ? plannedShown : round(figures.completedHours);
  for (const phase of phases) {
    const plannedShown = round(phase.plannedHours);
    display.set(phase.phaseId, { plannedHours: plannedShown, spentHours: round(phase.spentHours), completedHours: completedShown(phase, plannedShown) });
    const children = groupByParent(phase.rows);
    const pending: Array<[string | null, string]> = [[null, phase.phaseId]];
    while (pending.length) {
      const [parentId, parentKey] = pending.pop()!;
      const siblings = children.get(parentId) ?? [];
      if (!siblings.length) continue;
      const parent = display.get(parentKey)!;
      const planned = apportionTenths(parent.plannedHours, siblings.map(row => row.plannedHours));
      const spent = apportionTenths(parent.spentHours, siblings.map(row => row.spentHours));
      siblings.forEach((row, index) => {
        const key = `${phase.phaseId}/${row.scopeItemId}`;
        display.set(key, { plannedHours: planned[index]!, spentHours: spent[index]!, completedHours: completedShown(row, planned[index]!) });
        pending.push([row.scopeItemId, key]);
      });
    }
  }
  return display;
}
function groupByParent(rows: readonly ProgressPhaseFigures["rows"][number][]) {
  const children = new Map<string | null, ProgressPhaseFigures["rows"][number][]>();
  for (const row of rows) children.set(row.parentId, [...(children.get(row.parentId) ?? []), row]);
  return children;
}

export interface GanttRow {
  /** Phase id, or `<phaseId>/<scopeItemId>` for a scope row. */
  key: string;
  depth: 0 | ProgressScopeLevel;
  name: string;
  code: string | null;
  hasChildren: boolean;
  phase: ProgressPhaseFigures;
  figures: ProgressScopedFigures;
  /**
   * Planned and spent hours as shown, rounded to tenths so the rows add up to their parent as shown, and completed hours
   * for the tooltip: the shown planned hours once finished, never more than them otherwise.
   */
  display: { plannedHours: string; spentHours: string; completedHours: string };
}

/** Visible rows: every phase, then the rows whose parents are all open, in baseline tree order. */
export function ganttRows(phases: readonly ProgressPhaseFigures[], open: ReadonlySet<string>): GanttRow[] {
  const result: GanttRow[] = [];
  const display = ganttDisplay(phases);
  for (const phase of phases) {
    result.push({ key: phase.phaseId, depth: 0, name: phase.name, code: null, hasChildren: phase.rows.length > 0, phase, figures: phase, display: display.get(phase.phaseId)! });
    if (!open.has(phase.phaseId)) continue;
    // Rows are in pre-order, so a row is visible when its parent row was visible and open.
    const shown = new Set<string | null>([null]);
    for (const row of phase.rows) {
      if (!shown.has(row.parentId) || (row.parentId !== null && !open.has(`${phase.phaseId}/${row.parentId}`))) continue;
      shown.add(row.scopeItemId);
      const key = `${phase.phaseId}/${row.scopeItemId}`;
      result.push({ key, depth: row.level, name: row.title, code: row.code, hasChildren: row.hasChildren, phase, figures: row, display: display.get(key)! });
    }
  }
  return result;
}

/** "Expand to": open every phase and every row above the chosen level (0 = phases only). */
export function expandedToLevel(phases: readonly ProgressPhaseFigures[], level: 0 | ProgressScopeLevel): Set<string> {
  const open = new Set<string>();
  if (level === 0) return open;
  for (const phase of phases) {
    open.add(phase.phaseId);
    for (const row of phase.rows) if (row.level < level && row.hasChildren) open.add(`${phase.phaseId}/${row.scopeItemId}`);
  }
  return open;
}

// ---------------------------------------------------------------------------------------------------------------
// Trend chart
// ---------------------------------------------------------------------------------------------------------------

/** Chart scales for the trend: x over all dates shown and the status-date line, y from 0 to a rounded maximum with four steps. */
export interface ChartScale { startDay: number; endDay: number; maxHours: number; ticks: number[] }
export function chartScale(series: { planned: readonly ProgressSeriesPoint[]; spent: readonly ProgressSeriesPoint[]; completed: readonly ProgressSeriesPoint[] }, today: string, statusDate: string): (ChartScale & { lastDay: number }) | null {
  const points = [...series.planned, ...series.spent, ...series.completed];
  if (!points.length) return null;
  // The status-date line sits at the end of the status date; keep it inside the chart even before the first point (#1022 review).
  const days = [...points.map(point => dayNumber(point.date)), dayNumber(today), dayNumber(statusDate) + 1];
  const startDay = least(days), lastDay = greatest(days);
  const endDay = Math.max(lastDay, startDay + 1);
  const top = greatest([1, ...points.map(point => decimal(point.hours).toNumber())]);
  const magnitude = 10 ** Math.floor(Math.log10(top / 4));
  const step = [1, 2, 2.5, 5, 10].map(factor => factor * magnitude).find(candidate => candidate * 4 >= top)!;
  return { startDay, endDay, lastDay, maxHours: step * 4, ticks: [0, 1, 2, 3, 4].map(index => index * step) };
}

/** SVG polyline points: planned is linear between points; spent and completed step on the entry days. */
export function linePoints(points: readonly ProgressSeriesPoint[], scale: ChartScale, size: { left: number; width: number; top: number; height: number }, step: boolean): string {
  const x = (date: string) => size.left + position(scale, dayNumber(date)) * size.width;
  const y = (hours: string) => size.top + size.height - decimal(hours).toNumber() / scale.maxHours * size.height;
  const result: string[] = [];
  points.forEach((point, index) => {
    if (step && index > 0) result.push(`${x(point.date).toFixed(1)},${y(points[index - 1]!.hours).toFixed(1)}`);
    result.push(`${x(point.date).toFixed(1)},${y(point.hours).toFixed(1)}`);
  });
  return result.join(" ");
}

/**
 * A line's value at a date, as the chart draws it: planned is linear between its points; spent and completed hold each
 * step until the next. `null` outside the line's range (the chart draws nothing there). Exact decimals, no rounding.
 */
export function seriesValueAt(points: readonly ProgressSeriesPoint[], date: string, step: boolean): string | null {
  const first = points[0], last = points.at(-1);
  if (!first || !last || date < first.date || date > last.date) return null;
  const index = points.findIndex(point => point.date >= date);
  const after = points[index]!;
  if (after.date === date) return after.hours;
  const before = points[index - 1]!;
  if (step) return before.hours;
  // Exact decimals: multiply by the elapsed days before dividing, so 3.15 h over three days reads 1.05 h at day one.
  const elapsed = dayNumber(date) - dayNumber(before.date), span = dayNumber(after.date) - dayNumber(before.date);
  return decimal(before.hours).plus(decimal(after.hours).minus(before.hours).times(elapsed).div(span)).toFixed();
}

/** An instant as YYYY-MM-DD on the viewer's calendar (as the Baselines tab shows it), not the UTC day. */
export function localDate(instant: string, timeZone?: string): string {
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date(instant));
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find(value => value.type === type)!.value;
  return `${part("year").padStart(4, "0")}-${part("month")}-${part("day")}`;
}

/** The baseline choice label: name, version label and local creation date (Plan's ISO date format). */
export function baselineLabel(baseline: { name: string; versionLabel: string | null; createdAt: string }, timeZone?: string): string {
  return `${baseline.name}${baseline.versionLabel ? ` (${baseline.versionLabel})` : ""} · ${localDate(baseline.createdAt, timeZone)}`;
}
