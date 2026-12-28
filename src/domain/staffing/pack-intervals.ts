type Interval = { start: number; end: number };

/** Packs intervals in start order, preserving input order for identical spans. */
export function packIntervals<T extends Interval>(intervals: readonly T[], gap: number) {
  const rowEnds: number[] = [];
  return [...intervals].sort((a, b) => a.start - b.start || b.end - a.end).map(interval => {
    const available = rowEnds.findIndex(end => end + gap <= interval.start);
    const row = available === -1 ? rowEnds.length : available;
    rowEnds[row] = interval.end;
    return { interval, row };
  });
}
