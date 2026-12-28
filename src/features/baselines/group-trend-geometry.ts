import { decimal } from "@/domain/decimal";
import type { GroupTrend } from "@/domain/delta/group-trend";
import { formatCustomerHours } from "@/domain/delta/customer-report";
import { niceTicks } from "./report-chart-geometry";

/** Pure SVG geometry for the group trend (#493). Values stay exact until they become coordinates. */
export const groupTrendFontSize = 15;
// Reserve space for 18px SVG labels in print, where the chart scales down to page width.
const printScale = 18 / groupTrendFontSize;
const lineHeight = 22;
const dateWidth = 108;
const endLabelGap = 23;
const gutter = 340;
const characterWidth = 8.2; // Conservative advance for 15px report text.

/** One marker shape and one dash pattern per line, so lines stay distinct without colour. */
export const groupMarkers = ["circle", "triangle", "triangle-down", "cross", "ring"] as const;
export type GroupMarker = typeof groupMarkers[number];
export const groupDashes = ["", "8 4", "2 4", "12 4 2 4", "4 3"] as const;

type Anchor = "start" | "middle" | "end";

export interface GroupTrendLayout {
  width: 960;
  height: number;
  plot: { left: number; right: number; top: number; bottom: number };
  xs: number[];
  ticks: Array<{ value: string; y: number }>;
  series: Array<{
    marker: GroupMarker;
    dash: string;
    /** null where the baseline has no value for this group. */
    ys: Array<number | null>;
    /** Runs of consecutive points; a gap breaks the line. */
    segments: string[];
    endLabel: { text: string; truncated: boolean; x: number; y: number; fromX: number; fromY: number };
  }>;
  selections: Array<{ index: number; text: string; anchor: Anchor; y: number }>;
  dateLabels: Array<{ index: number; text: string; anchor: Anchor; y: number }>;
}

/**
 * Safe upper bound for the advance of one character of a semi-bold 15px end label (Report Inter, weight 600). The labels are
 * laid out on the server, so they cannot be measured: every character outside printable ASCII (accented, Cyrillic, CJK,
 * digraphs such as Ǳ, combining marks counted one by one) counts as full width, 20px; ASCII capitals count as the widest
 * capital; other ASCII keeps the former average, with wide letters and digits counted wider (#797).
 */
function characterAdvance(character: string) {
  if (character.codePointAt(0)! > 0x7e) return 20;
  if (/[A-Z@%&]/.test(character)) return 15.5;
  if (/[mw]/.test(character)) return 14;
  if (/[0-9]/.test(character)) return 10;
  return characterWidth;
}
const ellipsisWidth = 13;

/** Estimated width of an end label at the report's font size. */
export function endLabelWidth(text: string) {
  return [...text].reduce((width, character) => width + characterAdvance(character) * printScale, 0);
}

function fit(text: string, width: number) {
  if (endLabelWidth(text) <= width) return { text, truncated: false };
  const characters = [...text];
  let end = characters.length - 1;
  while (end > 1 && endLabelWidth(characters.slice(0, end).join("").trimEnd()) + ellipsisWidth * printScale > width) end--;
  return { text: `${characters.slice(0, end).join("").trimEnd()}…`, truncated: true };
}
/** Room for an end label between its marker and the right edge of the chart. */
export const endLabelRoom = gutter - 36;

const round = (value: number) => Number(value.toFixed(2));

export function groupTrendLayout(trend: Pick<GroupTrend, "baselines" | "series">): GroupTrendLayout {
  const { baselines, series } = trend;
  const values = series.flatMap(line => line.cells.flatMap(cell => "value" in cell ? [decimal(cell.value)] : []));
  const min = values.reduce((bound, value) => value.lt(bound) ? value : bound, decimal("0"));
  const max = values.reduce((bound, value) => value.gt(bound) ? value : bound, decimal("0"));
  const tickValues = niceTicks(max.toFixed(), min.toFixed());
  const left = tickValues.reduce((width, value) => Math.max(width, formatCustomerHours(value).length * characterWidth * printScale + 16), 72);
  const plot = { left: round(left), right: 960 - gutter, top: 24, bottom: 236 };
  const last = baselines.length - 1;
  const xs = baselines.map((_, index) => round(last === 0 ? (plot.left + plot.right) / 2 : plot.left + index * (plot.right - plot.left) / last));
  const span = max.minus(min);
  const yFor = (value: ReturnType<typeof decimal>) => round(span.isZero() ? plot.bottom
    : plot.bottom - value.minus(min).div(span).toNumber() * (plot.bottom - plot.top));
  const ticks = tickValues.map(value => ({ value, y: yFor(decimal(value)) }));

  const lines = series.map((line, order) => {
    const ys = line.cells.map(cell => "value" in cell ? yFor(decimal(cell.value)) : null);
    const segments: string[] = [];
    let run: string[] = [];
    ys.forEach((y, index) => {
      if (y === null) { if (run.length > 1) segments.push(run.join(" ")); run = []; return; }
      run.push(`${xs[index]},${y}`);
    });
    if (run.length > 1) segments.push(run.join(" "));
    let end = ys.length - 1;
    while (end > 0 && ys[end] === null) end--;
    return { marker: groupMarkers[order % groupMarkers.length]!, dash: groupDashes[order % groupDashes.length]!, ys, segments,
      endLabel: { ...fit(line.label, endLabelRoom), x: plot.right + 30, y: ys[end] ?? plot.bottom, fromX: xs[end] ?? plot.right, fromY: ys[end] ?? plot.bottom } };
  });

  // Push end labels apart vertically in value order, then pull the stack back inside the plot height if it overflows.
  const order = lines.map((line, index) => ({ index, y: line.endLabel.y })).sort((a, b) => a.y - b.y || a.index - b.index);
  let previous = -Infinity;
  for (const entry of order) { entry.y = Math.max(entry.y, previous + endLabelGap); previous = entry.y; }
  const overflow = (order.at(-1)?.y ?? 0) - (plot.bottom + 10);
  if (overflow > 0) {
    let next = Infinity;
    for (const entry of [...order].reverse()) { entry.y = Math.min(entry.y - overflow, next - endLabelGap); next = entry.y; }
  }
  for (const entry of order) lines[entry.index]!.endLabel.y = round(entry.y);

  const selectionY = plot.bottom + 26;
  const selections = baselines.flatMap((baseline, index) => baseline.selection ? [{
    index, text: baseline.selection === "AB" ? "A and B" : baseline.selection,
    anchor: (last === 0 ? "middle" : index === 0 ? "start" : index === last ? "end" : "middle") as Anchor, y: selectionY,
  }] : []);

  const required = baselines.flatMap((baseline, index) => index === 0 || index === last || baseline.selection ? [index] : []);
  const bucket = Math.ceil(baselines.length / 7);
  const dates: Array<{ index: number; text: string; anchor: Anchor }> = [];
  baselines.forEach((baseline, index) => {
    const x = xs[index]!;
    const before = dates.at(-1);
    if (required.includes(index) || (index % bucket === 0 && baseline.date !== before?.text
      && (!before || x - xs[before.index]! >= dateWidth) && required.every(other => Math.abs(x - xs[other]!) >= dateWidth))) {
      dates.push({ index, text: baseline.date, anchor: last === 0 ? "middle" : index === 0 ? "start" : index === last ? "end" : "middle" });
    }
  });
  const dateY = selectionY + lineHeight + 2;
  const laneEnds: number[] = [];
  const dateLabels = dates.map(label => {
    const x = xs[label.index]!;
    const start = x - dateWidth * (label.anchor === "start" ? 0 : label.anchor === "middle" ? 0.5 : 1);
    const free = laneEnds.findIndex(end => end <= start);
    const lane = free < 0 ? laneEnds.length : free;
    laneEnds[lane] = start + dateWidth;
    return { ...label, y: dateY + lane * lineHeight };
  });
  const height = Math.max(dateLabels.reduce((bound, label) => Math.max(bound, label.y + 8), 0),
    ...lines.map(line => line.endLabel.y + 10), 300);
  return { width: 960, height: round(height), plot, xs, ticks, series: lines, selections, dateLabels };
}
