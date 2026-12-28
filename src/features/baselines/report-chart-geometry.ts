import { decimal } from "@/domain/decimal";
import { formatCustomerDelta, formatCustomerHours } from "@/domain/delta/customer-report";
import { reportChartText as copy, type TrendPoint } from "@/domain/delta/report-charts";

type Direction = "increase" | "decrease" | "zero";
type Amount = ReturnType<typeof decimal>;
type WaterfallStep = { start: Amount; end: Amount; direction: Direction };

function directionOf(value: Amount): Direction {
  return value.isZero() ? "zero" : value.isNegative() ? "decrease" : "increase";
}

export function barGeometry(delta: string, maxAbs: string): {
  direction: Direction;
  halfPercent: number;
} {
  const value = decimal(delta);
  const scale = decimal(maxAbs);
  if (value.isZero() || scale.isZero()) return { direction: "zero", halfPercent: 0 };
  return {
    direction: directionOf(value),
    halfPercent: Math.min(50, Math.max(0.6, value.abs().div(scale).times(50).toNumber())),
  };
}

function chartCoordinate(value: number): number {
  return Number(value.toFixed(2));
}

// Allow up to 13 SVG units per digit or sign at the waterfall-specific 19px print size.
function waterfallTextWidth(text: string): number {
  return [...text].reduce((width, character) => width + (/\s|[.·]/u.test(character) ? 6 : 13), 6);
}

export const waterfallTableFontSize = 12;

export function waterfallLayout(deltas: readonly string[], net: string, levelLabels: readonly string[] = []) {
  const zero = decimal("0");
  const netChange = decimal(net);
  const steps: WaterfallStep[] = [];
  let level = zero;
  let min = netChange.lt(zero) ? netChange : zero;
  let max = netChange.gt(zero) ? netChange : zero;
  for (const delta of deltas) {
    const value = decimal(delta);
    const next = level.plus(value);
    steps.push({ start: level, end: next, direction: directionOf(value) });
    if (next.lt(min)) min = next;
    if (next.gt(max)) max = next;
    level = next;
  }

  // Positions are relative to A. Round only the SVG coordinates, after adding the exact amounts.
  const span = max.minus(min);
  const yFor = (value: Amount) => span.isZero() ? 200 : chartCoordinate(200 - value.minus(min).div(span).times(152).toNumber());
  const width = 980;
  const values = [...deltas, net].map(delta => `${formatCustomerDelta(delta)} h`);
  const inlinePlotLeft = Math.max(112, ...levelLabels.map(text => waterfallTextWidth(text) + 6));
  // A value can only be placed directly by its bar if its box fits wholly
  // in that bar's slot. Otherwise all bars use a numbered table for values.
  const valuesInTable = values.some(value => waterfallTextWidth(value) > (960 - inlinePlotLeft) / values.length - 6);
  const plotLeft = valuesInTable ? 10 : inlinePlotLeft;
  const plotRight = valuesInTable ? 970 : 960;
  const slot = (plotRight - plotLeft) / (steps.length + 1);
  const barWidth = chartCoordinate(Math.min(110, slot * .79));

  function position(step: WaterfallStep, index: number) {
    const startY = yFor(step.start);
    const endY = yFor(step.end);
    // Keep small marks visible without moving the reference lines off the true levels.
    const height = step.direction === "zero" ? 0 : Math.max(5, chartCoordinate(Math.abs(startY - endY)));
    const y = step.direction === "increase" ? chartCoordinate(startY - height) : startY;
    const labelX = chartCoordinate(plotLeft + (index + .5) * slot);
    return {
      direction: step.direction, startY, endY, y, height,
      x: chartCoordinate(labelX - barWidth / 2), width: barWidth,
      labelX, preferredY: y - 12,
    };
  }

  const plotHeight = 244;
  const positioned = [...steps, { start: zero, end: netChange, direction: directionOf(netChange) }].map((step, index) => {
    const bar = { ...position(step, index), value: values[index]!, order: index + 1 };
    // The compact keys have no stroke halo in the reserved band below the plot.
    const halfWidth = valuesInTable ? (String(bar.order).length * 13 + 2) / 2 : waterfallTextWidth(bar.value) / 2;
    const valueY = valuesInTable ? plotHeight : bar.preferredY;
    const valueBounds = {
      left: bar.labelX - halfWidth, right: bar.labelX + halfWidth,
      top: valueY - 22, bottom: valueY + 8,
    };
    return { ...bar, valueY, valueBounds };
  });
  const aY = yFor(zero);
  const bY = yFor(netChange);
  const levelsAreClose = Math.abs(aY - bY) < 26;
  const bIsHigher = netChange.gt(zero);
  return {
    width, height: plotHeight + (valuesInTable ? 12 : 0), valuesInTable, plotLeft, plotRight, aY, bY,
    aLabelY: aY + (levelsAreClose && bIsHigher ? 22 : -5),
    bLabelY: bY + (levelsAreClose && !bIsHigher ? 22 : -5),
    bars: positioned.slice(0, -1), total: positioned.at(-1)!,
  };
}

type TextAnchor = "start" | "middle" | "end";

export const trendFontSize = 16;
// Reserve space for 18px SVG labels in print, where the chart scales down to page width.
const printTrendFontSize = 18;
const lineHeight = 22;
const dateWidth = 108;

function textLeft(x: number, width: number, anchor: TextAnchor): number {
  return x - width * (anchor === "start" ? 0 : anchor === "middle" ? 0.5 : 1);
}

// Conservative advance for grouped hour values and A/B labels.
function labelWidth(text: string): number {
  return text.length * 11 + 4;
}

type Bounds = { left: number; right: number; top: number; bottom: number };

function overlaps(a: Bounds, b: Bounds): boolean {
  return a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
}

export interface TrendLayout {
  width: 960;
  height: number;
  plot: { left: number; right: 936; top: 32; bottom: 236 };
  xs: number[];
  ys: number[];
  ticks: Array<{ value: string; y: number }>;
  dateLabels: Array<{ index: number; text: string; anchor: TextAnchor; y: number }>;
  pointLabels: Array<{ index: number; text: string; anchor: TextAnchor; placement: "above" | "below"; y: number }>;
}

function placePointLabels(
  points: readonly TrendPoint[], xs: number[], ys: number[], plot: TrendLayout["plot"],
): TrendLayout["pointLabels"] {
  const selected = points.flatMap(({ selection, value }, index) => selection ? [{ selection, value, index }] : []);
  // Both the stroked A square and the B diamond extend 7 units from their centre.
  const markers = selected.map(({ index }) => ({
    left: xs[index]! - 7, right: xs[index]! + 7, top: ys[index]! - 7, bottom: ys[index]! + 7,
  }));
  const candidates = selected.map(({ selection, value, index }) => {
    const x = xs[index]!;
    const text = copy.pointLabel(copy.selection[selection], formatCustomerHours(value));
    const width = labelWidth(text);
    const anchor: TextAnchor = x - width / 2 < plot.left ? "start" : x + width / 2 > plot.right ? "end" : "middle";
    const left = textLeft(x, width, anchor);
    const placements = selection === "B" ? ["below", "above"] as const : ["above", "below"] as const;
    return placements.map(placement => {
      const y = ys[index]! + (placement === "above" ? -16 : 26);
      const top = y - printTrendFontSize;
      return {
        label: { index, text, anchor, placement, y },
        bounds: { left, right: left + width, top, bottom: top + lineHeight },
      };
    }).filter(({ bounds }) => markers.every(marker => !overlaps(bounds, marker)));
  });

  // A trend has one combined selection or two separate selections. Trying both
  // sides of both points always allows the higher label above and the lower one below.
  const [first = [], second] = candidates;
  for (const a of first) {
    if (!second) return [a.label];
    const b = second.find(candidate => !overlaps(a.bounds, candidate.bounds));
    if (b) return [a.label, b.label];
  }
  return [];
}

/** The bounds include zero, as does every set of ticks. */
export function niceTicks(max: string, min: string): string[] {
  const lower = decimal(min).abs();
  const upper = decimal(max);
  const span = upper.plus(lower);
  if (span.isZero()) return ["0"];

  // Starting with the widest steps, take the first with at least three ticks.
  // Use the one-hour step even if fewer than three ticks fit.
  for (let exponent = Math.max(0, span.e); ; exponent--) {
    const unit = decimal(`1e${exponent}`);
    for (const factor of [5, 2.5, 2, 1]) {
      const step = unit.times(factor);
      if (!step.isInteger()) continue;
      const left = lower.div(step).floor().toNumber();
      const right = upper.div(step).floor().toNumber();
      if (left + right >= 2 || step.eq(1)) {
        return Array.from({ length: left + right + 1 }, (_, index) => step.times(index - left).toFixed());
      }
    }
  }
}

export function trendLayout(points: readonly TrendPoint[]): TrendLayout {
  const values = points.map(point => decimal(point.value));
  const min = values.reduce((bound, value) => value.lt(bound) ? value : bound, decimal("0"));
  const max = values.reduce((bound, value) => value.gt(bound) ? value : bound, decimal("0"));
  const tickValues = niceTicks(max.toFixed(), min.toFixed());
  const left = tickValues.reduce((gutter, value) => Math.max(gutter, labelWidth(formatCustomerHours(value)) + 8), 84);
  const plot = { left, right: 936, top: 32, bottom: 236 } as const;
  const last = points.length - 1;
  const xs = points.map((_, index) => last === 0
    ? (plot.left + plot.right) / 2
    : plot.left + index * (plot.right - plot.left) / last);

  const span = max.minus(min);
  const yFor = (value: ReturnType<typeof decimal>) => span.isZero() ? plot.bottom
    : plot.bottom - value.minus(min).div(span).toNumber() * (plot.bottom - plot.top);
  const ys = values.map(yFor);
  const ticks = tickValues.map(value => ({ value, y: yFor(decimal(value)) }));

  const required = points.flatMap((point, index) => index === 0 || index === last || point.selection ? [index] : []);
  const bucket = Math.ceil(points.length / 8);
  const dates: Array<Omit<TrendLayout["dateLabels"][number], "y">> = [];
  points.forEach((point, index) => {
    const x = xs[index]!;
    const previous = dates.at(-1);
    if (required.includes(index) || (index % bucket === 0 &&
      point.date !== previous?.text &&
      (!previous || x - xs[previous.index]! >= dateWidth) &&
      required.every(other => Math.abs(x - xs[other]!) >= dateWidth))) {
      dates.push({ index, text: point.date, anchor: last === 0 ? "middle" : index === 0 ? "start" : index === last ? "end" : "middle" });
    }
  });

  const pointLabels = placePointLabels(points, xs, ys, plot);
  // A low point label can cross the date row. Leave one line of clearance, and
  // stagger dates whose anchors would put their text on top of each other.
  const dateY = pointLabels.reduce((y, label) => label.placement === "below" ? Math.max(y, label.y + lineHeight) : y, 258);
  const laneEnds: number[] = [];
  const dateLabels = dates.map(label => {
    const left = textLeft(xs[label.index]!, dateWidth, label.anchor);
    const free = laneEnds.findIndex(end => end <= left);
    const lane = free < 0 ? laneEnds.length : free;
    laneEnds[lane] = left + dateWidth;
    return { ...label, y: dateY + lane * lineHeight };
  });

  const height = dateLabels.reduce((bound, label) => Math.max(bound, label.y + 6), 300);
  return { width: 960, height, plot, xs, ys, ticks, dateLabels, pointLabels };
}
