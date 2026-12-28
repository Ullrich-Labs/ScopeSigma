const monthInitials = "JFMAMJJASOND";
const labelGap = 8;

const dayMilliseconds = 86_400_000;
type Axis = { start: string; finish: string };
type Tick = { date: string; at: number; label: string };

// The far edge is midnight after the last day, so a one-day phase still has a bar.
export function dateFraction(date: string, { start, finish }: Axis, inclusiveEnd = false) {
  const first = Date.parse(start);
  const span = Date.parse(finish) - first + dayMilliseconds;
  return (Date.parse(date) - first + (inclusiveEnd ? dayMilliseconds : 0)) / span;
}

function fitTicks(ticks: Tick[], width: number, measure: (label: string) => number) {
  let nextLeft = 0;
  return ticks.filter(({ at, label }) => {
    const left = at * width;
    const right = left + measure(label);
    if (right > width || left < nextLeft) return false;
    nextLeft = right + labelGap;
    return true;
  });
}

function monthIndex(date: string) {
  return Number(date.slice(0, 4)) * 12 + Number(date.slice(5, 7)) - 1;
}

export function timelineMonthCount({ start, finish }: Axis) {
  return monthIndex(finish) - monthIndex(start) + 1;
}

export function layoutTimelineAxis(axis: Axis, width: number, measure: (label: string) => number) {
  const { start, finish } = axis;
  const startYear = Number(start.slice(0, 4));
  const startMonth = Number(start.slice(5, 7)) - 1;
  const lastMonth = startMonth + timelineMonthCount(axis) - 1;
  const calendar = [];
  for (let index = startMonth; index <= lastMonth; index++) {
    const year = String(startYear + Math.floor(index / 12)).padStart(4, "0");
    const month = index % 12;
    const boundary = `${year}-${String(month + 1).padStart(2, "0")}-01`;
    if (boundary > finish) break;
    const date = boundary < start ? start : boundary;
    calendar.push({ date, at: dateFraction(date, axis), label: monthInitials[month]!,
      quarter: month % 3 === 0 && date === boundary, year: month === 0 && date === boundary });
  }

  const quarters = calendar.filter(tick => tick.quarter);
  const startLabel = { date: start, at: 0, label: start.slice(0, 4) };
  const yearTicks = quarters.filter(tick => tick.year && tick.at > 0).map(tick => ({ ...tick, label: tick.date.slice(0, 4) }));
  // Keep the calendar boundary when the opening partial year is too narrow.
  const startFits = !yearTicks[0] || measure(startLabel.label) + labelGap <= yearTicks[0].at * width;
  const years = fitTicks(startFits ? [startLabel, ...yearTicks] : yearTicks, width, measure);
  const months = fitTicks(calendar, width, measure);
  return { years, months, quarters };
}
