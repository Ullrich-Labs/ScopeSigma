import { readFileSync } from "node:fs";
import postcss, { type Document } from "postcss";
import { decimal } from "@/domain/decimal";
import type { TrendPoint } from "@/domain/delta/report-charts";
import { describe, expect, it } from "vitest";
import { barGeometry, niceTicks, trendLayout, waterfallLayout, waterfallTableFontSize } from "./report-chart-geometry";

it("keeps font declarations used by the printed customer report at 12 px or larger", () => {
  const css = readFileSync(new URL("../../app/projects/[projectId]/baselines/report/report.css", import.meta.url), "utf8");
  const stylesheet = postcss.parse(css);
  const undersized: string[] = [];
  stylesheet.walkDecls(/^font(?:-size)?$/, declaration => {
    // Screen-only rules may use their own compact typography.
    for (let parent: typeof declaration.parent | Document = declaration.parent; parent; parent = parent.parent) {
      if (parent instanceof postcss.AtRule && parent.name === "media" &&
        parent.params.split(",").every(query => /^screen\b/.test(query.trim()))) return;
    }
    const size = declaration.value.match(/(?:^|\s)(\d*\.?\d+)(px|pt)(?=\s|\/|$)/);
    const pixels = size ? Number(size[1]) * (size[2] === "pt" ? 4 / 3 : 1) : NaN;
    if (!(pixels >= 12)) undersized.push(`line ${declaration.source?.start?.line}: ${declaration}`);
  });
  expect(undersized).toEqual([]);
});

describe("report bar geometry", () => {
  it.each([
    ["4", "8", "increase", 25],
    ["-8", "8", "decrease", 50],
    ["0.000001", "8", "increase", 0.6],
    ["0", "8", "zero", 0],
    ["0", "0", "zero", 0],
  ])("places %s on the shared %s scale", (delta, maxAbs, direction, halfPercent) => {
    expect(barGeometry(delta, maxAbs)).toEqual({ direction, halfPercent });
  });
});

describe("report waterfall geometry", () => {
  it("starts each driver at the preceding level and measures the net change from A", () => {
    const { bars, total, aY, bY } = waterfallLayout(["62.5", "31.25", "20", "-15", "-1.25"], "97.5");
    expect(bars.map(bar => bar.direction)).toEqual(["increase", "increase", "increase", "decrease", "decrease"]);
    expect(bars.map(bar => [bar.startY, bar.endY])).toEqual([
      [200, 116.48], [116.48, 74.73], [74.73, 48], [48, 68.04], [68.04, 69.71],
    ]);
    expect([total.startY, total.endY]).toEqual([aY, bY]);
    expect(bars.at(-1)?.endY).toBe(bY);
  });

  it("rounds coordinates after accumulating exact decimal values", () => {
    const { bars, total, aLabelY, bLabelY } = waterfallLayout(["0.1", "0.2", "-0.299999"], "0.000001");
    expect(bars.at(-1)?.endY).toBe(total.endY);
    expect(total.direction).toBe("increase");
    expect(bars[2]?.direction).toBe("decrease");
    expect(bars[2]?.height).toBe(152);
    expect(bLabelY).toBeLessThan(aLabelY);
  });

  it("extends tiny bars from their start level in the direction of movement", () => {
    const { bars } = waterfallLayout(["10", "0.000001", "-0.000001"], "10");
    expect(bars[1]).toMatchObject({ direction: "increase", startY: 48, endY: 48, y: 43, height: 5 });
    expect(bars[2]).toMatchObject({ direction: "decrease", startY: 48, endY: 48, y: 48, height: 5 });
  });

  it("keeps a chain of decreases and its total below the A reference line", () => {
    const { bars, total, aY, bY } = waterfallLayout(["-3", "-1"], "-4");
    expect([aY, bY]).toEqual([48, 200]);
    expect(bars.map(bar => [bar.startY, bar.endY])).toEqual([[48, 162], [162, 200]]);
    expect(total).toMatchObject({ y: 48, height: 152, direction: "decrease" });
  });

  it("keeps each value or table key in its own space at A4 size for every driver count from 2 to 30", () => {
    const css = readFileSync(new URL("../../app/projects/[projectId]/baselines/report/report.css", import.meta.url), "utf8");
    let svgPrintFontSize = 0;
    postcss.parse(css).walkRules(rule => {
      if (rule.selectors.includes(".customer-report-chart .customer-report-waterfall-figure text")) {
        rule.walkDecls("font-size", declaration => { svgPrintFontSize = parseFloat(declaration.value); });
      }
    });
    // A4's 180 mm printable width less both 14px card insets and 1px borders.
    const a4ChartWidth = Math.floor(180 * 96 / 25.4) - 30;
    const modes = new Set<boolean>();
    for (let count = 2; count <= 30; count++) {
      const cases = [
        Array.from({ length: count }, (_, index) => index % 2 ? "-123456789012.123456" : "123456789012.123456"),
        Array.from({ length: count }, (_, index) => String(35 + (index % 13) * 7)),
        Array.from({ length: count }, (_, index) => index === 0 ? "100000" : String(index % 3 - 1)),
      ];
      for (const deltas of cases) {
        const net = deltas.reduce((sum, delta) => sum.plus(delta), decimal("0")).toFixed();
        const layout = waterfallLayout(deltas, net, ["A · 123 456.123456 h", "B · 123 456.123456 h"]);
        const bars = [...layout.bars, layout.total];
        modes.add(layout.valuesInTable);
        expect(svgPrintFontSize * a4ChartWidth / layout.width).toBeGreaterThanOrEqual(12);
        expect(bars.some(bar => "leader" in bar)).toBe(false);
        expect(bars.map(bar => bar.order)).toEqual(Array.from({ length: count + 1 }, (_, index) => index + 1));
        for (const [index, bar] of bars.entries()) {
          const a = bar.valueBounds;
          expect(a.left).toBeGreaterThanOrEqual(0);
          expect(a.right).toBeLessThanOrEqual(layout.width);
          expect(a.top).toBeGreaterThanOrEqual(0);
          expect(a.bottom).toBeLessThan(layout.height);
          for (const { valueBounds: b } of bars.slice(index + 1)) {
            expect(a.right < b.left || b.right < a.left || a.bottom < b.top || b.bottom < a.top).toBe(true);
          }
          for (const { x, width, y, height } of bars) {
            expect(a.right < x - 1 || x + width + 1 < a.left || a.bottom < y - 1 || y + height + 1 < a.top).toBe(true);
          }
        }
      }
    }
    expect(modes).toEqual(new Set([true, false]));
    expect(waterfallTableFontSize).toBeGreaterThanOrEqual(12);
  });

  it("marks zero values and keeps the A and B levels coincident when the drivers cancel out", () => {
    const offsetting = waterfallLayout(["2", "0", "-2"], "0");
    expect(offsetting.bars[1]).toMatchObject({ direction: "zero", y: 48, height: 0 });
    expect(offsetting.aY).toBe(offsetting.bY);
    const zero = waterfallLayout(["0"], "0");
    expect(zero.total).toMatchObject({ direction: "zero", y: 200, height: 0 });
    expect(zero.aY).toBe(zero.bY);
  });
});

describe("saved-baseline geometry", () => {
  it.each([
    ["12345.5", "0", ["0", "5000", "10000"]],
    ["0", "0", ["0"]],
    ["5", "-5", ["-5", "0", "5"]],
    ["0.000001", "0", ["0"]],
  ])("uses whole-hour, zero-inclusive ticks for %s to %s", (max, min, expected) => {
    expect(niceTicks(max, min)).toEqual(expected);
  });

  it("keeps the grid distinct at subhour and fractional-hour ranges", () => {
    expect(niceTicks("0.4", "0")).toEqual(["0"]);
    expect(niceTicks("4.4", "0")).toEqual(["0", "2", "4"]);
  });

  const point: TrendPoint = { name: "Saved baseline", versionLabel: null, date: "2026-11-20", savedAt: "2026-11-20 12:00:00 UTC", value: "0.000000", selection: "AB" };

  it("centres a single zero baseline horizontally and places it on the only tick", () => {
    const layout = trendLayout([point]);
    expect(layout.xs).toEqual([510]);
    expect(layout.ys).toEqual([236]);
    expect(layout.ticks).toEqual([{ value: "0", y: 236 }]);
    expect(layout.dateLabels).toEqual([expect.objectContaining({ index: 0, anchor: "middle" })]);
    expect(layout.pointLabels).toEqual([{ index: 0, text: "A and B · 0 h", anchor: "middle", placement: "above", y: 220 }]);
  });

  it.each([[14, 15], [15, 14]])("separates the labels for neighbouring A (%s) and B (%s) at different heights", (a, b) => {
    const points = Array.from({ length: 30 }, (_, index): TrendPoint => ({
      ...point,
      value: index === a ? "82.000000" : index === b ? "100.000000" : "50.000000",
      selection: index === a ? "A" : index === b ? "B" : null,
    }));
    const { pointLabels: [first, second] } = trendLayout(points);
    expect(first).toMatchObject({ index: 14, anchor: "middle" });
    expect(second).toMatchObject({ index: 15, anchor: "middle" });
    // The labels are less than 30 units apart on x, so they need a full line of vertical clearance.
    expect(Math.abs(first!.y - second!.y)).toBeGreaterThanOrEqual(20);
  });

  it.each([[39, 40], [40, 39]])("keeps the labels clear of both markers in a dense trend (A at %s, B at %s)", (a, b) => {
    const points = Array.from({ length: 80 }, (_, index): TrendPoint => ({
      ...point,
      value: index === 39 ? "90.000000" : index === 40 ? "100.000000" : "50.000000",
      selection: index === a ? "A" : index === b ? "B" : null,
    }));
    const { xs, ys, pointLabels } = trendLayout(points);
    expect(xs[40]! - xs[39]!).toBeCloseTo(10.8, 1);
    expect(pointLabels.map(label => label.index)).toEqual([39, 40]);
    for (const label of pointLabels) {
      // Centred labels span both markers here. The 16px text and its descent
      // must clear the 14-unit marker bounds.
      expect(label.anchor).toBe("middle");
      for (const markerY of [ys[a]!, ys[b]!]) {
        expect(label.y + 4 <= markerY - 7 || label.y - 16 >= markerY + 7).toBe(true);
      }
    }
    expect(Math.abs(pointLabels[0]!.y - pointLabels[1]!.y)).toBeGreaterThanOrEqual(20);
  });

  it("thins close and repeated dates, keeping both selections and the endpoints", () => {
    const points = Array.from({ length: 30 }, (_, index): TrendPoint => ({
      ...point, value: "8.000000", selection: index === 5 ? "B" : index === 6 ? "A" : null,
      date: index < 17 ? "2026-11-20" : index < 29 ? "2026-11-21" : "2026-11-22",
    }));
    const layout = trendLayout(points);
    expect(layout.xs.at(0)).toBe(84);
    expect(layout.xs.at(-1)).toBe(936);
    expect(layout.ys).toEqual(Array.from({ length: 30 }, () => 32));
    expect(layout.dateLabels.map(label => [label.index, label.anchor, label.y])).toEqual([
      [0, "start", 258], [5, "middle", 280], [6, "middle", 258], [20, "middle", 258], [29, "end", 258],
    ]);
    expect(layout.pointLabels).toEqual([
      { index: 5, text: "B · 8 h", anchor: "middle", placement: "below", y: 58 },
      { index: 6, text: "A · 8 h", anchor: "middle", placement: "above", y: 16 },
    ]);
  });
});
