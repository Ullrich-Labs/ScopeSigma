import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import postcss from "postcss";
import { describe, expect, it } from "vitest";
import { comparisonMetrics } from "@/contracts/baseline-delta";
import { CustomerReportDocument } from "@/features/baselines/customer-report";
import { customerReportParameters } from "@/application/baseline-comparison-parameters";
import { buildCustomerReport, customerReportTables, formatCustomerHours, formatCustomerDelta } from "./customer-report";
import { customerLabel } from "@/shared/plain-language";
import { compareBaselines } from "./compare-baselines";
import { customerReportFixture } from "./customer-report-fixture";
import { buildBaselineTrend, buildReportDriverChart } from "./report-charts";
import { item, snapshot, estimate, component, total } from "./comparison-fixtures";

const options = { includeInternalReasons: false, branchLevels: "all" as const, generatedAt: "2026-10-31T12:00:00.000Z" };
const forbidden = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[A-Z]{2,}_[A-Z_]+/i;

describe("customer baseline report", () => {
  it("rounds totals after adding exact hours and distinguishes a small change from zero", () => {
    const a = snapshot("A", [item("first", null, "0.5"), item("second", null, "1234.567891")]);
    const b = snapshot("B", [item("first", null, "0.6"), item("second", null, "1234.567891")]);
    const report = buildCustomerReport(compareBaselines(a, b), options);
    expect(report.headline).toBe("Expected effort increased by less than 1 h, from 1 235 h to 1 235 h.");
    expect(formatCustomerDelta("-0.5")).toBe("−1");
    expect(formatCustomerDelta("0.5")).toBe("+1");
    expect(formatCustomerDelta("-0.49")).toBe("−<1");
    expect(formatCustomerDelta("0")).toBe("0");
    const html = renderToStaticMarkup(createElement(CustomerReportDocument, {
      report, charts: { drivers: buildReportDriverChart(report), trend: null },
    }));
    expect(html).toContain('aria-hidden="true">+&lt;1');
    expect(html).toContain('less than 1 hour more');
    expect(html).toContain('customer-report-rounding');
  });

  it("names a branch by its group-side code and title when B retypes and renames it", () => {
    const a = snapshot("A", [item("root", null), item("x", "root", undefined, { code: "G", title: "Original group" }), item("child", "x", "20")]);
    const b = snapshot("B", [item("root", null), item("x", "root", "10", { code: "WP", title: "New work package" })]);
    const report = buildCustomerReport(compareBaselines(a, b), options);
    expect(report.branches).toEqual([expect.objectContaining({ label: "G Original group (renamed, now a work package)", before: "20.000000", after: "10.000000", delta: "-10.000000" })]);
    expect(report.workPackages.find(row => row.code === "WP")!.title).toBe("New work package");
  });

  it("deduplicates mapped change labels in first-occurrence order without changing raw codes", () => {
    const { comparison } = customerReportFixture();
    const changed = comparison.items.find(item => item.nodeType === "WORK_PACKAGE")!;
    changed.classifications = ["MODIFIED"];
    changed.estimateChanges = ["COMPONENT_REMOVED", "MODEL_CHANGE", "COMPONENT_ADDED", "COMPONENT_VALUE_CHANGED"];
    const original = structuredClone(changed.estimateChanges);

    const report = buildCustomerReport(comparison, options);
    expect(report.workPackages.find(row => row.title === (changed.after ?? changed.before)!.title)!.changes)
      .toBe("Details changed; Estimate breakdown changed; Updated calculation method");
    expect(changed.estimateChanges).toEqual(original);
  });

  it.each(comparisonMetrics)("selects exact totals and additive partitions for %s", metric => {
    const { a, b } = customerReportFixture();
    const c = compareBaselines(a, b, metric), r = buildCustomerReport(c, options);
    expect([r.totalA, r.totalB, r.delta]).toEqual([c.totalA, c.totalB, c.delta]);
    for (const rows of [r.drivers, r.disciplines, r.machines, r.workPackages]) expect(total(rows.map(row => row.delta))).toBe(c.delta);
    const html = renderToStaticMarkup(createElement(CustomerReportDocument, { report: r }));
    expect(html).toContain(`data-testid="customer-report-total-a">${formatCustomerHours(c.totalA)}`);
    expect(html).toContain(`data-testid="customer-report-total-b">${formatCustomerHours(c.totalB)}`);
    expect(html).toContain(`data-testid="customer-report-net">${formatCustomerDelta(c.delta)}`);
    expect(html).not.toMatch(forbidden);
  });

  it("uses the same minus sign across the Change tile, waterfall and appendix for a decreasing total", () => {
    const { a, b } = customerReportFixture();
    const report = buildCustomerReport(compareBaselines(b, a), options);
    const charts = { drivers: buildReportDriverChart(report), trend: null };
    const html = renderToStaticMarkup(createElement(CustomerReportDocument, { report, charts }));

    expect(html).toContain('<h2>Expected effort decreased by <em>3 h</em>, from 13 h to 10 h.</h2>');
    expect(html).toContain('data-testid="customer-report-net">−3</span>');
    expect(html).toContain('class="waterfall-value"');
    expect(html).toContain('>−3 h</text>');
    expect(html).toContain('class="customer-report-number customer-report-change">−3</td>');
    expect(customerReportTables(report).filter(table => ["drivers", "disciplines", "machines"].includes(table.id))
      .map(table => table.note)).toEqual(Array(3).fill(expect.stringContaining("total change of −3 h")));
  });

  it("keeps grouped whole hours intact in print tables and waterfall SVG labels", () => {
    const a = snapshot("A", [item("w", null, "1")]);
    const b = snapshot("B", [item("w", null, "123456789012.123456")]);
    const report = buildCustomerReport(compareBaselines(a, b), options);
    const charts = { drivers: buildReportDriverChart(report), trend: null };
    const html = renderToStaticMarkup(createElement(CustomerReportDocument, { report, charts }));

    expect(html).toContain('<td class="customer-report-number">123 456 789 012</td>');
    expect(html).toMatch(/<text class="waterfall-value" x="[^"]+" y="[^"]+">\+123 456 789 011 h<\/text>/);
    const css = postcss.parse(readFileSync(new URL("../../app/projects/[projectId]/baselines/report/report.css", import.meta.url), "utf8"));
    const print = css.nodes.find(node => node instanceof postcss.AtRule && node.name === "media" && node.params === "print");
    const numericRules: string[] = [];
    if (print instanceof postcss.AtRule) print.walkRules(rule => {
      if (rule.selectors.includes(".customer-report-document td.customer-report-number:not(.customer-report-gap)")) {
        rule.walkDecls("white-space", declaration => { numericRules.push(declaration.value); });
        rule.walkDecls("overflow-wrap", declaration => { numericRules.push(declaration.value); });
      }
    });
    expect(numericRules).toEqual(["nowrap", "normal"]);
  });

  it("matches a dense chart's numbered bars to the exact values in table order", () => {
    const report = buildCustomerReport(customerReportFixture().comparison, options);
    report.drivers.push(...Array.from({ length: 12 }, (_, index) => ({
      label: `Driver ${index + 1}`, before: "0", after: "0", workPackageCount: 1,
      delta: index % 2 ? "-123456789012.123456" : "123456789012.123456",
    })));
    const charts = { drivers: buildReportDriverChart(report), trend: null };
    const html = renderToStaticMarkup(createElement(CustomerReportDocument, { report, charts }));
    const keys = Array.from(html.matchAll(/<text class="waterfall-key"[^>]*>(\d+)<\/text>/g), match => match[1]);
    const rows = Array.from(html.matchAll(/<tr><td>(\d+)<\/td><th scope="row">([^<]+)<\/th><td class="customer-report-number waterfall-value">([^<]+)<\/td>/g));
    expect(keys).toHaveLength(report.drivers.length + 1);
    expect(rows.map(row => row[1])).toEqual(keys);
    expect(rows.map(row => row[2])).toEqual([...report.drivers.map(row => row.label), "Total change"]);
    expect(rows.map(row => row[3])).toEqual([...report.drivers.map(row => row.delta), report.delta].map(delta => `${formatCustomerDelta(delta)} h`));
  });

  it("renders five-digit and four-digit whole-hour waterfall totals at their natural width until measured", () => {
    const a = snapshot("A", [item("w", null, "12345")]);
    const b = snapshot("B", [item("w", null, "1234.56")]);
    const report = buildCustomerReport(compareBaselines(a, b), options);
    const charts = { drivers: buildReportDriverChart(report), trend: null };
    const html = renderToStaticMarkup(createElement(CustomerReportDocument, { report, charts }));

    const levels = Array.from(html.matchAll(/<text class="waterfall-level"([^>]*)>([^<]+)<\/text>/g));
    expect(levels.map(([, , text]) => text)).toEqual(["A · 12 345 h", "B · 1 235 h"]);
    expect(levels.every(([, attributes]) => !attributes!.includes("textLength"))).toBe(true);
  });

  it("uses the field allowlist, never summary reason labels or notes, and opts in to internal reasons", () => {
    const { comparison: c } = customerReportFixture();
    c.summaries.changeSets.forEach(row => { row.label = "SECRET_LABEL"; row.note = "SECRET_NOTE"; });
    c.warnings.push("SECRET_WARNING 019a0000-0000-7000-8000-000000000001");
    const r = buildCustomerReport(c, options), encoded = JSON.stringify(r);
    expect(encoded).not.toMatch(/SECRET|Private negotiating|actorName|snapshotSequence|revisionId|legIds/);
    expect(encoded).not.toMatch(forbidden);
    expect(r.reasons[0]).toMatchObject({ reference: "No reference", reason: "New customer requirement", explanation: "No customer explanation recorded", workPackageCount: 1, delta: "3.000000" });
    expect(buildCustomerReport(c, { ...options, includeInternalReasons: true }).reasons[0]!.internalReason).toBe("Private negotiating position");
    expect(r.warningCount).toBe(c.warnings.length);
  });

  it("keeps overlapping and group reasons descriptive, and phase-only reasons explicit", () => {
    const r = buildCustomerReport(customerReportFixture().comparison, options);
    expect(r.reasons.map(row => row.delta)).toEqual(["3.000000", "3.000000", "0.000000"]);
    expect(r.reasons[1]!.workPackageCount).toBe(1);
    expect(r.reasons[2]).toMatchObject({ phaseOnly: true, workPackageCount: 0 });
    expect(r.workPackages[0]!.reasons).toContain("No reference");
    expect(r.workPackages[0]!.reasons).not.toContain("Group note");
    expect(customerReportTables(r).find(table => table.title === "Recorded reasons")!.note).toContain("do not add these rows up");
    expect(customerReportTables(r).find(table => table.title === "Recorded reasons")!.rows[2]![1]).toContain("No effect on work-package hours");
  });

  it("keeps move plus value change and both placements, multiple Machines and non-additive tags", () => {
    const r = buildCustomerReport(customerReportFixture().comparison, options);
    expect(r.delta).toBe("3.000000");
    expect(r.branches.map(row => row.delta)).toEqual(["-10.000000", "13.000000"]);
    expect(r.structure[0]).toMatchObject({ changes: "Moved, Renamed", before: expect.stringContaining("Old place"), after: expect.stringContaining("New place") });
    expect(r.workPackages[0]!.branch).toContain(" → ");
    expect(r.machines.map(row => row.label)).toEqual(["Unassigned machine", "Robot + Press"]);
    expect(r.notes.join(" ")).toContain("Their hours are not split between machines.");
    expect(r.tags[0]!.label).toBe("Customer requirement: Safety");
    expect(customerReportTables(r).find(table => table.title === "Tags")!.note).toContain("overlap");
  });

  it("keeps a cancelling change type, user tag categories, the level column and hierarchy summary amounts", () => {
    const a = snapshot("A", [item("root", null), item("g", "root"), item("x", "g", "10"), item("y", "g", "10")]);
    const b = snapshot("B", [item("root", null), item("g", "root"), item("x", "g", "15", { estimate: estimate("x", "15", { inputs: { hours: "15" } }) }), item("y", "g", "5", { tags: [{ id: "t", category: "PLC area", name: "Cell 1" }], estimate: estimate("y", "5", { inputs: { hours: "5" } }) })]);
    const c = compareBaselines(a, b), r = buildCustomerReport(c, options);
    expect(r.drivers).toEqual([expect.objectContaining({ label: "Changed estimate inputs", delta: "0.000000", workPackageCount: 2 })]);
    expect(r.tags[0]!.label).toBe("PLC area: Cell 1");
    expect(customerLabel("legacy_mvp")).toBe("Legacy mvp"); expect(customerLabel("FEATURE")).toBe("FEATURE");
    const hierarchy = new Map(c.summaries.hierarchy.map(row => [row.label, row]));
    expect(r.branches).toEqual([expect.objectContaining({ label: "g g", depth: 0, ...(({ before, after, delta }) => ({ before, after, delta }))(hierarchy.get("root root / g g")!) })]);
    const branches = customerReportTables(r).find(table => table.title === "Branches")!;
    expect(branches.headings).toEqual(["Branches", "Level", "A h", "B h", "Change h", "Work packages (A or B)"]);
    expect(branches.rows[0]![1]).toBe(1);
    expect(buildCustomerReport(compareBaselines(a, b, "EXPECTED_PLUS_CONTINGENCY"), options).commercial).toBe(true);
  });

  it("uses parent links and sort order for hierarchy and preserves removed A groups", () => {
    const a = snapshot("A", [item("root", null), item("top", "root", undefined, { title: "Title / with slash", sortOrder: 2 }), item("child", "top"), item("gone", "child"), item("w", "gone", "4"), item("other", "root", undefined, { sortOrder: 1 })]);
    const b = snapshot("B", [item("root", null), item("top", "root", undefined, { title: "Renamed top", sortOrder: 0 }), item("child", "top", undefined, { title: "New child" }), item("other", "child")]);
    const c = compareBaselines(a, b);
    const all = buildCustomerReport(c, options).branches;
    expect(all.map(row => [row.label, row.depth])).toEqual([["top Renamed top (renamed)", 0], ["child New child (renamed)", 1], ["gone gone (removed)", 2], ["other other (moved)", 2]]);
    for (const levels of [1, 2, 3] as const) expect(buildCustomerReport(c, { ...options, branchLevels: levels }).branches).toHaveLength(levels === 1 ? 1 : levels === 2 ? 2 : 4);
  });

  it("prints reversed direction, no change, stored-value limitations and reconciliation failures", () => {
    const { a, b } = customerReportFixture();
    expect(buildCustomerReport(compareBaselines(b, a), options).directionNote).toContain("Baseline A is newer");
    expect(buildCustomerReport(compareBaselines(a, a), options).headline).toContain("no change");
    const old = snapshot("A", [item("w", null, "1", { estimate: estimate("w", "1", { quotedEffortHours: "9" }) })]);
    const next = snapshot("B", [item("w", null, "2")]);
    const quoted = buildCustomerReport(compareBaselines(old, next, "QUOTED_EFFORT"), options);
    expect(quoted.notes.join(" ")).toContain("Older quoted totals");
    const stored = snapshot("B", [item("w", null, "2", { estimate: estimate("w", "2", { inputs: { hours: "1" } }) })]);
    const c = compareBaselines(snapshot("A", [item("root", null), item("w", "root", "1")]), { ...stored, items: [item("root", null), { ...stored.items[0]!, parentId: "root" }] });
    expect(buildCustomerReport(c, options).notes.join(" ")).toContain("cause is unknown");
    expect(buildCustomerReport(c, options).notes.join(" ")).toContain("are not part of any branch");
    c.reconciled = false;
    expect(renderToStaticMarkup(createElement(CustomerReportDocument, { report: buildCustomerReport(c, options) }))).toContain("Totals do not match. Do not share this report.");
  });

  it("places the waterfall before the appendix and keeps the trend and detail tables in the appendix", () => {
    const { a, b, comparison } = customerReportFixture();
    const report = buildCustomerReport(comparison, options);
    const charts = {
      drivers: buildReportDriverChart(report),
      trend: buildBaselineTrend([b.baseline, a.baseline], comparison.metric, { a: a.baseline.id, b: b.baseline.id }, report),
    };
    const html = renderToStaticMarkup(createElement(CustomerReportDocument, { report, charts }));
    expect(html).toMatch(/<h2>Notes<\/h2>.*<h2[^>]+>What changed the total<\/h2>.*<svg[^>]+aria-label="Waterfall\..*?<h2[^>]+>Appendix: details<\/h2>.*<h3>Change by type<\/h3>.*<h3>Values at saved baselines<\/h3>/s);
    expect(html).toContain('id="customer-report-hatch"');
    expect(html).toMatch(/<div class="customer-report-chart-figure"><h3>Values at saved baselines<\/h3><p>[^<]*<\/p><svg[^>]*>.*?<\/svg><\/div><table>/s);
    expect(renderToStaticMarkup(createElement(CustomerReportDocument, { report })))
      .not.toMatch(/What changed the total|Values at saved baselines|<svg/);
  });

  it("keeps the alert and replaces charts with a reason when totals fail reconciliation", () => {
    const { a, b, comparison } = customerReportFixture();
    const report = buildCustomerReport(comparison, options);
    const charts = {
      drivers: buildReportDriverChart(report),
      trend: buildBaselineTrend([b.baseline, a.baseline], comparison.metric, { a: a.baseline.id, b: b.baseline.id }, report),
    };
    const html = renderToStaticMarkup(createElement(CustomerReportDocument, { report: { ...report, reconciled: false }, charts }));
    expect(html).toContain('role="alert">Totals do not match. Do not share this report.');
    expect(html).toContain("Charts are hidden because the totals do not match.");
    expect(html).not.toMatch(/What changed the total|Values at saved baselines|<svg/);
  });

  it("keeps the report and warns when the saved-baseline list disagrees with its totals", () => {
    const { a, b, comparison } = customerReportFixture();
    const report = buildCustomerReport(comparison, options);
    expect(report.reconciled).toBe(true);
    const mismatched = { ...b.baseline, totals: { ...b.baseline.totals, expectedEffortHours: "13.000001" } };
    const charts = {
      drivers: buildReportDriverChart(report),
      trend: buildBaselineTrend([a.baseline, mismatched], comparison.metric, { a: a.baseline.id, b: b.baseline.id }, report),
    };
    const html = renderToStaticMarkup(createElement(CustomerReportDocument, { report, charts }));
    expect(html).toContain('role="alert">Could not verify the saved baseline totals. Do not share this report.');
    expect(html).toContain("Charts are hidden because the saved baseline totals do not match this report.");
    expect(html).toContain('data-testid="customer-report-net">+3');
    expect(html).toContain('<caption class="sr-only">Changed work packages</caption>');
    expect(html).not.toMatch(/What changed the total|Values at saved baselines|<svg/);
  });

  it("renders a same-baseline selection with its full name and no connecting line", () => {
    const { a } = customerReportFixture();
    a.baseline.name = "A long saved baseline name " + "LongLabel".repeat(20);
    a.baseline.versionLabel = null;
    const comparison = compareBaselines(a, a);
    const report = buildCustomerReport(comparison, options);
    const charts = {
      drivers: buildReportDriverChart(report),
      trend: buildBaselineTrend([a.baseline], comparison.metric, { a: a.baseline.id, b: a.baseline.id }, report),
    };
    const html = renderToStaticMarkup(createElement(CustomerReportDocument, { report, charts }));
    expect(html).toContain("No hours changed between Baseline A and Baseline B.");
    expect(html).toContain("Only one saved baseline is available.");
    expect(html).toContain("A and B · 10 h");
    expect(html).toContain(`<th scope="row">${a.baseline.name}</th><td>—</td>`);
    expect(html).not.toContain("<polyline");
  });

  it("prints the stored quoted-total limitation when the fallback item was added or removed", () => {
    const odd = item("w", "root", "1", { estimate: estimate("w", "1", { quotedEffortHours: "9" }) });
    const without = snapshot("A", [item("root", null)]), withOdd = snapshot("B", [item("root", null), odd]);
    for (const [a, b] of [[without, withOdd], [withOdd, without]] as const) {
      const r = buildCustomerReport(compareBaselines(a, b, "QUOTED_EFFORT"), options);
      expect(r.notes.join(" ")).toContain("Older quoted totals");
      expect(renderToStaticMarkup(createElement(CustomerReportDocument, { report: r }))).toContain("Older quoted totals");
    }
  });

  it("derives duplicate and reused-code notes independently of technical warning prose", () => {
    for (const [before, after] of [[ [item("one", null, "1", { code: "1" }), item("two", null, "2", { code: "1" })], [] ], [[item("one", null, "1", { code: "1" })], [item("two", null, "2", { code: "1" })]]] as const) {
      const c = compareBaselines(snapshot("A", [...before]), snapshot("B", [...after])); c.warnings = [];
      expect(buildCustomerReport(c, options).notes.join(" ")).toContain("outline code");
    }
  });

  it("counts distinct work packages across component legs, preserves user references and sorts zero-hour edits last", () => {
    const { a, b } = customerReportFixture();
    b.changes[0]!.code = "CUSTOMER_REF";
    a.items.push(item("edit", null, "2", { title: "Before", code: "USER_CODE" }));
    b.items.push(item("edit", null, "2", { title: "After", code: "USER_CODE" }));
    const c = compareBaselines(snapshot("A", a.items), { ...snapshot("B", b.items), changes: b.changes });
    const r = buildCustomerReport(c, options);
    expect(r.workPackages.at(-1)).toMatchObject({ code: "USER_CODE", delta: "0.000000" });
    expect(r.workPackages[0]!.reasons).toContain("CUSTOMER_REF");
    expect(r.drivers[0]!.workPackageCount).toBe(1);
  });

  it("counts one work package once across several changed components and A/B legs", () => {
    const a = snapshot("A", [item("root", null), item("w", "root", "10", { estimate: estimate("w", "10", { components: [component("part/one", "4"), component("part/two", "6")] }) })]);
    const b = snapshot("B", [item("root", null), item("w", "root", "13", { estimate: estimate("w", "13", { components: [component("part/one", "5"), component("part/two", "8")] }) })]);
    const c = compareBaselines(a, b);
    expect(c.legs).toHaveLength(4);
    expect(buildCustomerReport(c, options).drivers).toEqual([expect.objectContaining({ delta: "3.000000", workPackageCount: 1 })]);
  });

  it("excludes the project root from branch depth and identifies root-direct work packages", () => {
    const a = snapshot("A", [item("root", null), item("w", "root", "1")]);
    const b = snapshot("B", [item("root", null), item("w", "root", "2")]);
    const r = buildCustomerReport(compareBaselines(a, b), options);
    expect(r.branches).toEqual([]);
    expect(r.workPackages[0]!.branch).toBe("Project root (no branch)");
    expect(r.notes.join(" ")).toContain("directly under the project root are not part of any branch");
  });

  it("validates identifiers and report options using the shared comparison schema", () => {
    const id = "019a0000-0000-7000-8000-000000000001";
    expect(customerReportParameters.parse({ a: id, b: id })).toMatchObject({ levels: "2", metric: "EXPECTED_EFFORT" });
    for (const patch of [{ a: "invalid" }, { levels: "4" }, { internal: "0" }, { metric: "OTHER" }, { a: [id, id] }]) expect(customerReportParameters.safeParse({ a: id, b: id, ...patch }).success).toBe(false);
  });
});
