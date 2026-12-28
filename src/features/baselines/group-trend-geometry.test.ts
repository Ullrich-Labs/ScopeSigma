import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { CustomerReportGroupTrend } from "./customer-report-group-trend";
import { formatCustomerHours } from "@/domain/delta/customer-report";
import type { GroupTrend } from "@/domain/delta/group-trend";
import { groupDashes, groupMarkers, groupTrendLayout } from "./group-trend-geometry";

const baseline = (index: number, selection: GroupTrend["baselines"][number]["selection"] = null) =>
  ({ name: `B${index}`, versionLabel: null, date: `2026-11-${String(index + 1).padStart(2, "0")}`, savedAt: "", selection });

describe("group trend geometry (#493)", () => {
  it("breaks a line at a gap, gives every line its own marker and dash, and keeps end labels apart", () => {
    const layout = groupTrendLayout({
      baselines: [baseline(0, "A"), baseline(1), baseline(2), baseline(3, "B")],
      series: [
        { id: "g1", label: "1 Mechanics", cells: [{ value: "10" }, { gap: "MISSING" }, { value: "12" }, { value: "12" }] },
        { id: "g2", label: "2 Electrical with a very long name that cannot fit in the label gutter", cells: [{ value: "10" }, { value: "11" }, { value: "12" }, { value: "12.000001" }] },
      ],
    });
    expect(layout.series[0]!.ys[1]).toBeNull();
    expect(layout.series[0]!.segments).toHaveLength(1); // The lone first point has a marker but no segment.
    expect(layout.series[0]!.segments[0]!.split(" ")).toHaveLength(2);
    expect(layout.series[1]!.segments).toHaveLength(1);
    expect(layout.series.map(line => line.marker)).toEqual(groupMarkers.slice(0, 2));
    expect(layout.series.map(line => line.dash)).toEqual(groupDashes.slice(0, 2));
    const [first, second] = layout.series.map(line => line.endLabel);
    expect(Math.abs(first!.y - second!.y)).toBeGreaterThanOrEqual(19.99);
    expect(second!.truncated).toBe(true);
    expect(second!.text.endsWith("…")).toBe(true);
    expect(first!.x).toBeGreaterThan(layout.plot.right);
    expect(layout.selections.map(row => [row.index, row.text])).toEqual([[0, "A"], [3, "B"]]);
    expect(layout.dateLabels.map(row => row.index)).toEqual(expect.arrayContaining([0, 3]));
    expect(layout.ticks.map(tick => tick.value)).toContain("0");
  });

  it("cuts a long uppercase end label so that it ends inside the chart, and keeps ordinary labels whole (#797)", () => {
    const layout = groupTrendLayout({
      baselines: [baseline(0, "A"), baseline(1, "B")],
      series: [
        { id: "g1", label: "MAINTENANCE AND COMMISSIONING WORKS", cells: [{ value: "10" }, { value: "12" }] },
        { id: "g2", label: "WWWWWWWWWWWWWWWWWWWWWWWWWWWWWW", cells: [{ value: "5" }, { value: "6" }] },
        { id: "g3", label: "Electrical cabinets & wiring", cells: [{ value: "1" }, { value: "2" }] },
      ],
    });
    const [upper, wide, ordinary] = layout.series.map(line => line.endLabel);
    // Semi-bold 15px capitals are at least 10.5px wide (W about 14.5px), so the visible text must fit in the space right of the label.
    for (const label of [upper!, wide!]) {
      expect(label.truncated).toBe(true);
      const visible = label.text.slice(0, -1);
      expect(label.x + [...visible].reduce((width, character) => width + (character === "W" ? 14.5 : character === " " ? 4 : 10.5), 0) + 12).toBeLessThanOrEqual(layout.width);
    }
    expect(upper!.text).toMatch(/^MAINTENANCE AND.*…$/);
    expect(ordinary).toMatchObject({ text: "Electrical cabinets & wiring", truncated: false });
  });

  it("cuts a 22-character label of wide capitals (Æ about 14.5px in Report Inter 600 at 15px) before the chart edge (#797 review)", () => {
    const layout = groupTrendLayout({
      baselines: [baseline(0, "A"), baseline(1, "B")],
      series: [
        { id: "g1", label: "Æ".repeat(22), cells: [{ value: "10" }, { value: "12" }] },
        { id: "g2", label: "ÆBCDÉFGHIJKLMNOPQRSTUV", cells: [{ value: "5" }, { value: "6" }] },
      ],
    });
    for (const label of layout.series.map(line => line.endLabel)) {
      expect(label.truncated).toBe(true);
      // Measured bound: every capital at most 15px, the ellipsis at most 13px; the text starts at label.x.
      expect(label.x + [...label.text.slice(0, -1)].length * 15 + 13).toBeLessThanOrEqual(layout.width);
    }
  });

  it("cuts labels outside printable ASCII (16 × Ǳ, 14 CJK characters) as full-width text before the chart edge (#797 review)", () => {
    const layout = groupTrendLayout({
      baselines: [baseline(0, "A"), baseline(1, "B")],
      series: [
        { id: "g1", label: "Ǳ".repeat(16), cells: [{ value: "10" }, { value: "12" }] },
        { id: "g2", label: "包装机械设备调试与安装工作组", cells: [{ value: "5" }, { value: "6" }] },
      ],
    });
    expect([..."包装机械设备调试与安装工作组"]).toHaveLength(14);
    for (const label of layout.series.map(line => line.endLabel)) {
      expect(label.truncated).toBe(true);
      // Full-width bound: at most 20px per character (Ǳ about 19.6px), the ellipsis at most 13px.
      expect(label.x + [...label.text.slice(0, -1)].length * 20 + 13).toBeLessThanOrEqual(layout.width);
    }
  });

  it("keeps 25 baselines and five lines inside the view box with non-overlapping dates", () => {
    const layout = groupTrendLayout({
      baselines: Array.from({ length: 25 }, (_, index) => baseline(index, index === 3 ? "A" : index === 20 ? "B" : null)),
      series: Array.from({ length: 5 }, (_, line) => ({ id: `g${line}`, label: `Group ${line}`,
        cells: Array.from({ length: 25 }, (_, index) => ({ value: String(100 + line) + (index % 2 ? ".5" : "") })) })),
    });
    expect(layout.series.map(line => line.marker)).toEqual([...groupMarkers]);
    const labels = layout.series.map(line => line.endLabel.y).sort((a, b) => a - b);
    labels.slice(1).forEach((y, index) => expect(y - labels[index]!).toBeGreaterThanOrEqual(19.99));
    expect(Math.max(...labels)).toBeLessThan(layout.height);
    const sameLane = layout.dateLabels.filter(label => label.y === layout.dateLabels[0]!.y).map(label => layout.xs[label.index]!);
    sameLane.slice(1).forEach((x, index) => expect(x - sameLane[index]!).toBeGreaterThanOrEqual(45));
  });
});

describe("group trend section (#493)", () => {
  const trend: GroupTrend = {
    kind: "trend", metric: "Expected effort", reversed: false, explicit: true, selected: ["g1", "g2"],
    options: [{ id: "g1", level: 1, path: "1 Mechanics" }, { id: "g2", level: 1, path: "2 Electrical" }, { id: "g3", level: 2, path: "2 Electrical / 2.1 Cabinets" }],
    baselines: [baseline(0, "A"), baseline(1, "B")],
    series: [{ id: "g1", label: "1 Mechanics", cells: [{ gap: "WORK_PACKAGE" }, { value: "1234.5" }] },
      { id: "g2", label: "2 Electrical", cells: [{ value: "3" }, { value: "4" }] }],
  };
  const base = { a: "A", b: "B", metric: "EXPECTED_EFFORT", levels: "2" };

  it("renders a named chart, a table with the same numbers and gap reasons, and add or remove controls", () => {
    const html = renderToStaticMarkup(createElement(CustomerReportGroupTrend, { section: { result: trend, baseQuery: base } }));
    expect(html).toContain('role="img"');
    expect(html).toContain("<title id=\"customer-report-group-trend-title\">Group values at saved baselines: Expected effort</title>");
    expect(html).toContain("2 groups across 2 saved baselines, with 1 gap.");
    expect(html).toContain("Work package in this baseline");
    expect(html).toContain(formatCustomerHours("1234.5"));
    expect(html).not.toMatch(/>0<\/td>/);
    expect(html).toContain(`href="?a=A&amp;b=B&amp;metric=EXPECTED_EFFORT&amp;levels=2&amp;groups=g2"`);
    expect(html).toContain('<option value="g3">Level 2 · 2 Electrical / 2.1 Cabinets</option>');
    expect(html).toContain('name="groups" value="g1,g2"');
    expect(html).toContain('aria-label="Remove 2 Electrical">Remove</a>');
  });

  it("shows the mismatch text in place of the chart and table, and offers no remove for a single group", () => {
    const html = renderToStaticMarkup(createElement(CustomerReportGroupTrend, { section: { result: { kind: "mismatch", options: trend.options, selected: ["g1"], explicit: false }, baseQuery: base } }));
    expect(html).toContain("Charts are hidden because the saved baseline totals do not match this report.");
    expect(html).not.toContain("<table");
    expect(html).not.toContain("Remove");
  });

  it("splits a wide print table and retains all five whole-hour group values and their markers", () => {
    const value = "999999999999.999999";
    const series = Array.from({ length: 5 }, (_, index) => ({
      id: `g${index}`, label: `Group ${index + 1}`, cells: [{ value }, { value }],
    }));
    const html = renderToStaticMarkup(createElement(CustomerReportGroupTrend, {
      section: { result: { ...trend, series, options: [], selected: series.map(line => line.id) }, baseQuery: base },
    }));
    const printTables = [...html.matchAll(/<table class="customer-report-group-table customer-report-group-table--print">(.*?)<\/table>/g)]
      .map(([, contents]) => contents!);
    expect(printTables.length).toBeGreaterThan(1);
    expect(html).toContain('class="customer-report-group-table customer-report-group-table--screen"');
    for (const index of [1, 2, 3, 4, 5]) {
      const table = printTables.find(contents => contents.includes(`Group ${index} h</th>`));
      expect(table).toContain(`class="group-series-${index}"`);
    }
    expect(printTables.join("").split(`>${formatCustomerHours(value)}</td>`)).toHaveLength(11);
  });

  it("hides the add control at the five-group limit", () => {
    const options = Array.from({ length: 6 }, (_, index) => ({ id: `g${index}`, level: 1 as const, path: `G${index}` }));
    const series = options.slice(0, 5).map(option => ({ id: option.id, label: option.path, cells: [{ value: "1" }, { value: "1" }] }));
    const html = renderToStaticMarkup(createElement(CustomerReportGroupTrend, { section: { result: { ...trend, options, series, selected: series.map(line => line.id) }, baseQuery: base } }));
    expect(html).toContain("You can show up to 5 groups.");
    expect(html).not.toContain("<select");
  });
});
