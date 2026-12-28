import { describe, expect, it } from "vitest";
import { layoutTimelineLabels } from "./timeline-label-layout";

describe("layoutTimelineLabels", () => {
  it("uses the free space beside a short bar without extending its box", () => {
    const interval = { start: 40, end: 64, outsideLabelWidth: 85 };
    expect(layoutTimelineLabels([interval], 300, 6)).toEqual([
      { interval, row: 0, beside: { start: 70, end: 155 }, bubble: null },
    ]);
  });

  it("routes coincident bars to distinct anchors and raises the bubble for the lower row", () => {
    const bar = { start: 80, end: 104, outsideLabelWidth: 80 };
    const before = { start: 0, end: 58, outsideLabelWidth: 0 };
    const after = { start: 150, end: 250, outsideLabelWidth: 0 };
    const [upper, lower] = layoutTimelineLabels([before, before, bar, bar, after, after], 250, 6)
      .filter(item => item.interval === bar);
    expect(upper).toMatchObject({ row: 0, beside: null, bubble: { level: 0 } });
    expect(lower).toMatchObject({ row: 1, beside: null, bubble: { level: 1 } });
    const upperBubble = upper!.bubble!;
    const lowerBubble = lower!.bubble!;
    expect(upperBubble.anchor).not.toBe(lowerBubble.anchor);
    expect(lowerBubble.anchor).toBeGreaterThan(bar.start);
    expect(lowerBubble.anchor).toBeLessThan(bar.end);
    expect(lowerBubble.stem - upperBubble.end).toBeGreaterThanOrEqual(6);
    expect(lowerBubble.stem).toBeLessThan(after.start);
  });

  it("keeps an adjacent label when earlier bars and bubbles block the entire route", () => {
    const bar = { start: 0, end: 24, outsideLabelWidth: 80 };
    const blocker = { start: 30, end: 250, outsideLabelWidth: 0 };
    const items = layoutTimelineLabels([bar, bar, bar, blocker, blocker, blocker], 250, 6);
    expect(items[1]).toMatchObject({ row: 3, beside: { start: 30, end: 110 }, bubble: null });
    expect(items[2]).toMatchObject({ row: 4, beside: { start: 30, end: 110 }, bubble: null });
  });
});
