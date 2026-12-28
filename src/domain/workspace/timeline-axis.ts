import { dayOf, monthStartDay } from "@/domain/progress/calendar";

export const timelineResolutions = ["weeks", "months", "quarters", "years"] as const;
export type TimelineResolution = (typeof timelineResolutions)[number];

export interface TimelineRange {
  startDay: number;
  endDay: number;
}

const MONTH_NAMES = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const MONTHS_PER_PERIOD = { months: 1, quarters: 3, years: 12 };
const WEEK_ORIGIN = dayOf("1970-01-05");
const MAX_TICKS = 120;
const utcDate = (day: number) => new Date(day * 86_400_000);
const yearText = (year: number) => (year < 0 ? "-" : "") + String(Math.abs(year)).padStart(4, "0");

function periodIndex(day: number, resolution: TimelineResolution): number {
  if (resolution === "weeks") return Math.floor((day - WEEK_ORIGIN) / 7);
  const date = utcDate(day);
  return Math.floor((date.getUTCFullYear() * 12 + date.getUTCMonth()) / MONTHS_PER_PERIOD[resolution]);
}

function periodStart(index: number, resolution: TimelineResolution): number {
  if (resolution === "weeks") return WEEK_ORIGIN + index * 7;
  const monthIndex = index * MONTHS_PER_PERIOD[resolution];
  const year = Math.floor(monthIndex / 12);
  return monthStartDay(year, monthIndex - year * 12);
}

function periodLabel(index: number, resolution: TimelineResolution): string {
  const start = periodStart(index, resolution);
  if (resolution === "weeks") {
    // ISO weeks belong to the year containing their Thursday.
    const year = utcDate(start + 3).getUTCFullYear();
    const firstMonday = periodStart(periodIndex(monthStartDay(year, 0) + 3, "weeks"), "weeks");
    return `${yearText(year)}-KW${String((start - firstMonday) / 7 + 1).padStart(2, "0")}`;
  }
  const date = utcDate(start);
  const year = yearText(date.getUTCFullYear());
  const month = date.getUTCMonth();
  if (resolution === "years") return year;
  return resolution === "quarters" ? `Q${Math.floor(month / 3) + 1} ${year}` : `${MONTH_NAMES[month]} ${year}`;
}

/** Weeks when the exclusive end is at or before the six-month anniversary. */
export function defaultTimelineResolution(range: TimelineRange | null): TimelineResolution {
  if (!range) return "weeks";
  const start = utcDate(range.startDay);
  const monthStart = monthStartDay(start.getUTCFullYear(), start.getUTCMonth() + 6);
  const monthEnd = monthStartDay(start.getUTCFullYear(), start.getUTCMonth() + 7) - 1;
  const anniversary = Math.min(monthEnd, monthStart + start.getUTCDate() - 1);
  return range.endDay <= anniversary ? "weeks" : "months";
}

export function padTimelineRange(range: TimelineRange, resolution: TimelineResolution): TimelineRange {
  return {
    startDay: periodStart(periodIndex(range.startDay, resolution), resolution),
    endDay: periodStart(periodIndex(range.endDay - 1, resolution) + 1, resolution),
  };
}

export function position(range: TimelineRange, day: number): number {
  return (day - range.startDay) / (range.endDay - range.startDay);
}

interface TimelineTick {
  startDay: number;
  endDay: number;
  at: number;
  label: string;
}

/** Calendar-aligned periods on a linear day scale. Clip the outer periods to the supplied half-open range. */
export function timelineTicks(range: TimelineRange, resolution: TimelineResolution): TimelineTick[] {
  if (range.endDay <= range.startDay) return [];
  const first = periodIndex(range.startDay, resolution);
  const last = periodIndex(range.endDay - 1, resolution);
  // Bound the size of the axis for unusually long spans while keeping tick boundaries in the chosen unit.
  const step = Math.max(1, Math.ceil((last - first) / (MAX_TICKS - 1)));
  const ticks: TimelineTick[] = [];
  for (let index = first; index <= last; ) {
    const startDay = Math.max(range.startDay, periodStart(index, resolution));
    const nextIndex = index === last ? last + 1 : Math.min(index + step, last);
    const endDay = Math.min(range.endDay, periodStart(nextIndex, resolution));
    ticks.push({ startDay, endDay, at: position(range, startDay), label: periodLabel(index, resolution) });
    index = nextIndex;
  }
  return ticks;
}

/** Omit overlapping labels, giving a tick at the plotted endpoint priority over its neighbour. */
export function spacedTimelineLabels(ticks: readonly TimelineTick[], plotWidth: number): TimelineTick[] {
  const labels: TimelineTick[] = [];
  for (const tick of ticks) {
    const previous = labels.at(-1);
    if (!previous || (tick.at - previous.at) * plotWidth >= 76) labels.push(tick);
    else if (tick.at === 1) labels[labels.length - 1] = tick;
  }
  return labels;
}
