import { describe, expect, it } from "vitest";
import { columnCountReporter, columnScrollTarget, columnView, type ColumnScroll } from "./grid-column-view";

// Two pinned columns (100 + 200) and four unpinned 150 px columns: 900 px of content in a 600 px viewport.
const base: ColumnScroll = { widths: [100, 200, 150, 150, 150, 150], pinnedCount: 2, scrollLeft: 0, clientWidth: 600, scrollWidth: 900 };

describe("columnView", () => {
  it("counts pinned and fully visible columns at the start", () => {
    expect(columnView(base)).toEqual({ inView: 4, total: 6, canScrollLeft: false, canScrollRight: true });
  });
  it("does not count a partly visible column", () => {
    expect(columnView({ ...base, scrollLeft: 75 }).inView).toBe(3);
  });
  it("reports the end of the scroll range", () => {
    expect(columnView({ ...base, scrollLeft: 300 })).toEqual({ inView: 4, total: 6, canScrollLeft: true, canScrollRight: false });
  });
  it("counts every column when nothing overflows", () => {
    expect(columnView({ ...base, clientWidth: 900 })).toEqual({ inView: 6, total: 6, canScrollLeft: false, canScrollRight: false });
  });
  it("treats unpinned grids from the left edge", () => {
    expect(columnView({ ...base, pinnedCount: 0, scrollLeft: 100 }).inView).toBe(3);
  });
});

describe("columnScrollTarget", () => {
  it("brings the next column on the right fully into view", () => {
    expect(columnScrollTarget(base, 1)).toBe(150);
    expect(columnScrollTarget({ ...base, scrollLeft: 150 }, 1)).toBe(300);
  });
  it("brings the previous column on the left next to the pinned area", () => {
    expect(columnScrollTarget({ ...base, scrollLeft: 300 }, -1)).toBe(150);
    expect(columnScrollTarget({ ...base, scrollLeft: 75 }, -1)).toBe(0);
  });
  it("returns null at either end", () => {
    expect(columnScrollTarget(base, -1)).toBeNull();
    expect(columnScrollTarget({ ...base, scrollLeft: 300 }, 1)).toBeNull();
  });
  it("clamps to the scroll range", () => {
    expect(columnScrollTarget({ ...base, widths: [100, 200, 150, 150, 150, 100], scrollWidth: 850, scrollLeft: 150 }, 1)).toBe(250);
  });
});

describe("columnCountReporter", () => {
  const view = { inView: 4, total: 12, canScrollLeft: false, canScrollRight: true };
  it("reports a count once while it stays the same", () => {
    const calls: unknown[] = [];
    const reporter = columnCountReporter(() => count => calls.push(count));
    reporter.report(view); reporter.report(view);
    expect(calls).toEqual([{ inView: 4, total: 12 }]);
  });
  it("reports the same count again after a reset (Strict Mode effect replay, remount)", () => {
    const calls: unknown[] = [];
    const reporter = columnCountReporter(() => count => calls.push(count));
    reporter.report(view); reporter.reset(); reporter.report(view);
    expect(calls).toEqual([{ inView: 4, total: 12 }, null, { inView: 4, total: 12 }]);
  });
});
