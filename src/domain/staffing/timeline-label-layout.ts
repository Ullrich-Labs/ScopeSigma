import { packIntervals } from "./pack-intervals";

type Interval = { start: number; end: number };
type LabelledInterval = Interval & { outsideLabelWidth: number };
type Bubble = Interval & { level: number; stem: number; anchor: number };
type Placed<T> = { interval: T; row: number; beside: Interval | null; bubble: Bubble | null };

export function centeredTimelineInterval(center: number, width: number, trackWidth: number) {
  const start = Math.max(0, Math.min(center - width / 2, trackWidth - width));
  return { start, end: start + width };
}

function intersects(a: Interval, b: Interval, gap: number) {
  return a.start < b.end + gap && b.start < a.end + gap;
}

function besideBar(bar: LabelledInterval, width: number, occupied: Interval[], trackWidth: number, gap: number) {
  const options = [
    { start: bar.end + gap, end: bar.end + gap + width },
    { start: bar.start - gap - width, end: bar.start - gap },
  ];
  return options.find(option => option.start >= 0 && option.end <= trackWidth &&
    occupied.every(other => !intersects(option, other, gap))) ?? null;
}

function routeBubble(bounds: Interval, anchor: number, level: number, trackWidth: number, gap: number,
  precedingRows: Interval[], bubbles: Bubble[], clearance: number) {
  const width = bounds.end - bounds.start;
  // A stem passes through every nearer level as well as the preceding bar rows.
  const occupied = [...precedingRows, ...bubbles.filter(bubble => bubble.level < level)];
  const reserved = bubbles.filter(bubble => bubble.level >= level);
  const candidates = [anchor, ...occupied.flatMap(({ start, end }) => [start - clearance, end + clearance])];
  return candidates.filter(stem => stem >= clearance && stem <= trackWidth - clearance &&
    occupied.every(({ start, end }) => stem <= start - clearance || stem >= end + clearance))
    .map(stem => {
      // A small shift lets the leader leave along the edge of a stacked bubble.
      const start = Math.max(0, Math.min(Math.max(bounds.start, stem + clearance - width), stem - clearance, trackWidth - width));
      return { start, end: start + width, stem, anchor, level };
    })
    .filter(bubble => Math.abs(bubble.start - bounds.start) <= width / 2 &&
      reserved.every(other => !intersects(bubble, other, gap)))
    .sort((a, b) => Math.abs(a.start - bounds.start) - Math.abs(b.start - bounds.start) ||
      Math.abs(a.stem - anchor) - Math.abs(b.stem - anchor))[0] ?? null;
}

export function layoutTimelineLabels<T extends LabelledInterval>(intervals: readonly T[], trackWidth: number, gap: number) {
  const placed: Placed<T>[] = packIntervals(intervals, gap).map(item => ({ ...item, beside: null, bubble: null }));
  const rows: Interval[][] = [];
  const coincident = new Map<string, Placed<T>[]>();
  for (const item of placed) {
    (rows[item.row] ??= []).push(item.interval);
    const { start, end, outsideLabelWidth } = item.interval;
    if (!outsideLabelWidth) continue;
    const key = `${start}/${end}`;
    const group = coincident.get(key) ?? [];
    group.push(item);
    coincident.set(key, group);
  }
  const anchors = new Map<Placed<T>, number>();
  for (const group of coincident.values()) {
    const { start, end } = group[0]!.interval;
    const width = end - start;
    const step = Math.min(8, (width - 8) / Math.max(1, group.length - 1));
    group.forEach((item, index) => anchors.set(item, (start + end) / 2 + (index - (group.length - 1) / 2) * step));
  }

  // Reserve adjacent labels in their packed row before looking for leader paths.
  const needsBubble = placed.filter(item => {
    if (!item.interval.outsideLabelWidth) return false;
    const row = rows[item.row]!;
    item.beside = besideBar(item.interval, item.interval.outsideLabelWidth, row, trackWidth, gap);
    if (item.beside) row.push(item.beside);
    return item.beside === null;
  });

  const bubbles: Bubble[] = [];
  for (const item of needsBubble.sort((a, b) => a.row - b.row)) {
    const { start, end, outsideLabelWidth } = item.interval;
    const anchor = anchors.get(item)!;
    const bounds = centeredTimelineInterval((start + end) / 2, Math.min(trackWidth, outsideLabelWidth + 12), trackWidth);
    // Level zero is nearest the bars. A deeper bar's leader starts above any
    // colliding shallower bubble and passes to the side of intervening bars.
    const level = bubbles.reduce((next, bubble) =>
      intersects(bounds, bubble, gap) ? Math.max(next, bubble.level + 1) : next, 0);
    if (level >= 2) continue;
    const precedingRows = rows.slice(0, item.row).flat();
    item.bubble = routeBubble(bounds, anchor, level, trackWidth, gap, precedingRows, bubbles, 6)
      ?? routeBubble(bounds, anchor, level, trackWidth, gap, precedingRows, bubbles, 3);
    if (item.bubble) bubbles.push(item.bubble);
  }

  // When both levels are occupied or the path is blocked, repack the affected
  // bar with its adjacent label as one interval below the original rows.
  const overflow = needsBubble.filter(item => !item.bubble).map(item => {
    const { start, end, outsideLabelWidth } = item.interval;
    const after = trackWidth - end >= start;
    const width = Math.min(outsideLabelWidth, Math.max(0, (after ? trackWidth - end : start) - gap));
    const beside = after ? { start: end + gap, end: end + gap + width } : { start: start - gap - width, end: start - gap };
    return { item, beside, start: Math.min(start, beside.start), end: Math.max(end, beside.end) };
  });
  for (const { interval, row } of packIntervals(overflow, gap)) {
    interval.item.row = rows.length + row;
    interval.item.beside = interval.beside;
  }
  return placed;
}
