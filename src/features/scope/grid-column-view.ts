/**
 * Which grid columns are in view, and where one column step scrolls to (#768). Pure: the grid passes its
 * column widths in display order, how many leading columns are pinned, and its horizontal scroll metrics.
 * Pinned columns are always in view; an unpinned column counts only when it is fully visible to the right of
 * the pinned area (1 px tolerance for sub-pixel widths).
 */
export type ColumnScroll = { widths: readonly number[]; pinnedCount: number; scrollLeft: number; clientWidth: number; scrollWidth: number };
export type ColumnView = { inView: number; total: number; canScrollLeft: boolean; canScrollRight: boolean };

const TOLERANCE = 1;

function spans(widths: readonly number[]) {
  let left = 0;
  return widths.map(width => { const span = { left, right: left + width }; left += width; return span; });
}
function pinnedWidth({ widths, pinnedCount }: ColumnScroll) {
  return widths.slice(0, pinnedCount).reduce((sum, width) => sum + width, 0);
}

export function columnView(scroll: ColumnScroll): ColumnView {
  const { widths, pinnedCount, scrollLeft, clientWidth, scrollWidth } = scroll;
  const visibleLeft = scrollLeft + pinnedWidth(scroll), visibleRight = scrollLeft + clientWidth;
  const inView = spans(widths).filter((span, index) => index < pinnedCount
    || (span.left >= visibleLeft - TOLERANCE && span.right <= visibleRight + TOLERANCE)).length;
  return { inView, total: widths.length, canScrollLeft: scrollLeft > TOLERANCE, canScrollRight: scrollLeft + clientWidth < scrollWidth - TOLERANCE };
}

export type ColumnCount = { inView: number; total: number };

/**
 * Reports the in-view count to the status bar only when it changes. `reset` clears the parent's count and the cached
 * key together, so a remeasure after a cleanup (an unmount, a view switch or React Strict Mode's effect replay)
 * always reports again, even when the measurement is unchanged.
 */
export function columnCountReporter(target: () => ((count: ColumnCount | null) => void) | undefined) {
  let reported = "";
  return {
    report(view: ColumnView) {
      const key = `${view.inView}/${view.total}`;
      if (key === reported) return;
      reported = key;
      target()?.({ inView: view.inView, total: view.total });
    },
    reset() { reported = ""; target()?.(null); },
  };
}

/** The scrollLeft that brings the next column fully into view on that side, or null at the end of the range. */
export function columnScrollTarget(scroll: ColumnScroll, direction: -1 | 1): number | null {
  const { pinnedCount, scrollLeft, clientWidth, scrollWidth } = scroll;
  const pinned = pinnedWidth(scroll), visibleLeft = scrollLeft + pinned, visibleRight = scrollLeft + clientWidth;
  const max = Math.max(0, scrollWidth - clientWidth);
  const unpinned = spans(scroll.widths).slice(pinnedCount);
  const target = direction === 1
    ? unpinned.find(span => span.right > visibleRight + TOLERANCE)?.right ?? null
    : [...unpinned].reverse().find(span => span.left < visibleLeft - TOLERANCE)?.left ?? null;
  if (target === null) return null;
  const next = direction === 1 ? target - clientWidth : target - pinned;
  return Math.min(max, Math.max(0, next));
}
