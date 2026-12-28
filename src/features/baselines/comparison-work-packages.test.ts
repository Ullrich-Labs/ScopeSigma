import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { BaselineComparison } from "@/contracts/baseline-delta";
import { decimal } from "@/domain/decimal";
import { workPackageAmounts } from "@/domain/delta/branch-rows";
import { compareBaselines } from "@/domain/delta/compare-baselines";
import { item, snapshot } from "@/domain/delta/comparison-fixtures";
import { ComparisonView, HistoricalBasis } from "./comparison-view";
import { ContributionsPane } from "./comparison-ledger";
import { branchScopeIds } from "./presentation";

const groupSide = [item("root", null), item("p", "root"), item("x", "p"), item("y", "x", "20")];
const wpSide = [item("root", null), item("p", "root"), item("x", "p", "10")];
const pair = (reverse: boolean) => reverse ? compareBaselines(snapshot("A", wpSide), snapshot("B", groupSide)) : compareBaselines(snapshot("A", groupSide), snapshot("B", wpSide));
const render = (c: BaselineComparison, options: Partial<Parameters<typeof ComparisonView>[0]> = {}) =>
  renderToStaticMarkup(createElement(ComparisonView, { comparison: c, initialTab: "Work packages", onContributions: () => {}, ...options }));
const rows = (html: string) => html.slice(html.indexOf("<tbody"), html.indexOf("</tbody>")).match(/<tr>.*?<\/tr>/gs) ?? [];
const row = (html: string, title: string) => rows(html).find(row => row.includes(`>${title}</button>`));
const cells = (row: string) => [...row.matchAll(/<td\b[^>]*>(.*?)<\/td>/gs)].map(match => match[1]!);

function expectRetype(html: string, reverse: boolean, title = "x", hours = "10") {
  const found = row(html, title);
  expect(found).toBeDefined();
  const content = cells(found!);
  expect(content[reverse ? 3 : 2]).toBe(`Group in ${reverse ? "B" : "A"}`);
  expect(content[reverse ? 2 : 3]).toBe(hours);
  expect(content[4]).toContain(`>${reverse ? "-" : "+"}${hours}</span>`);
  expect(content[1]).toContain(reverse ? "Previously a work package" : "Now a work package");
  expect(content[1]).toContain("Shows this item&#x27;s own estimate only. If it was a group in the other baseline, check Summary → Hierarchy branch for its group total.");
  expect(content[0]).toContain(`This item is a group in baseline ${reverse ? "B" : "A"}.`);
  expect(content[0]).not.toContain("This work package was not in this baseline.");
}

describe("Work packages tab retyped nodes", () => {
  it.each([false, true])("shows own amounts, group marker and change mark, and rows reconcile (reverse %s)", reverse => {
    const c = pair(reverse), html = render(c);
    expectRetype(html, reverse);
    expect(row(html, "y")).toBeDefined();
    expect(rows(html)).toHaveLength(2);
    // Sum the actual rendered delta cells, rather than the mixed WP/group ScopeSigma totals.
    expect(rows(html).reduce((sum, row) => {
      const value = cells(row)[4]!.replace(/<[^>]+>/g, "").replace(/,/g, "");
      return sum.plus(value);
    }, decimal("0")).toFixed(6)).toBe(c.delta);
  });

  it.each([false, true])("keeps the row under its own and its ancestors' branch filters (reverse %s)", reverse => {
    const c = pair(reverse);
    for (const branch of ["x", "p", "root"]) {
      expect([...branchScopeIds(c.legs, branch)].sort()).toEqual(["x", "y"]);
      expect([...branchScopeIds(c.legs, branch, c.items)].sort()).toEqual(["x", "y"]);
      const html = render(c, { initialBranch: branch });
      expectRetype(html, reverse);
      expect(row(html, "y")).toBeDefined();
      expect(rows(html)).toHaveLength(2);
    }
  });

  it.each([false, true])("handles a moved retype, a group only on one side below it, and moved/retired children (reverse %s)", reverse => {
    const a = snapshot("A", [item("root", null), item("p", "root"), item("q", "root"), item("x", "p"), item("g", "x"),
      item("retired", "g", "5"), item("moved", "g", "7")]);
    const b = snapshot("B", [item("root", null), item("p", "root"), item("q", "root"), item("x", "q", "12"), item("moved", "q", "8")]);
    const c = reverse ? compareBaselines(b, a) : compareBaselines(a, b);
    for (const branch of ["", "x", "p", "root"]) {
      const html = render(c, { initialBranch: branch });
      expectRetype(html, reverse, "x", "12");
      expect(row(html, "x")).toContain("Moved");
      expect(row(html, "x")).not.toContain("Same work package in both baselines");
      expect(row(html, "retired")).toBeDefined();
      expect(row(html, "moved")).toBeDefined();
      expect(row(html, "g")).toBeUndefined();
    }
    const nested = render(c, { initialBranch: "g" });
    expect(row(nested, "x")).toBeUndefined();
    expect(rows(nested)).toHaveLength(2);
    const destination = render(c, { initialBranch: "q" });
    expectRetype(destination, reverse, "x", "12");
    expect(row(destination, "moved")).toBeDefined();
    expect(row(destination, "retired")).toBeUndefined();
  });

  it.each([false, true])("retains retypes in Changed only and supports path and retype-label search (reverse %s)", reverse => {
    const c = pair(reverse);
    for (const query of ["x", "p p / x x", reverse ? "Previously a work package" : "Now a work package"]) {
      expectRetype(render(c, { initialSearch: query }), reverse);
    }
    expect(rows(render(c, { initialSearch: "no such item" }))[0]).toContain("No matching rows");
    const unchanged = compareBaselines(snapshot("A", [...wpSide, item("same", "p", "3")]), snapshot("B", [...wpSide, item("same", "p", "3")]));
    expect(row(render(unchanged), "same")).toBeUndefined();
    expect(row(render(unchanged, { initialChangedOnly: false }), "same")).toBeDefined();
    // A structural retype with no estimate still counts as changed despite a zero own delta.
    const empty = snapshot("Empty", [item("root", null), item("p", "root"), item("x", "p", undefined, { nodeType: "WORK_PACKAGE" })]);
    const structural = reverse ? compareBaselines(empty, snapshot("A", groupSide)) : compareBaselines(snapshot("A", groupSide), empty);
    for (const branch of ["", "x", "p", "root"]) {
      expect(row(render(structural, { initialBranch: branch }), "x")).toBeDefined();
    }
    // Only the hierarchy walk finds an unestimated retype; the legs-only set misses it.
    expect(branchScopeIds(structural.legs, "x").has("x")).toBe(false);
    expect([...branchScopeIds(structural.legs, "x", structural.items)].sort()).toEqual(["x", "y"]);
    // An empty group retyped to an unestimated work package: own delta and rollup delta are both zero.
    const emptyGroup = snapshot("G", [item("root", null), item("p", "root"), item("x", "p")]);
    const bare = reverse ? compareBaselines(empty, emptyGroup) : compareBaselines(emptyGroup, empty);
    const bareX = bare.items.find(entry => entry.scopeItemId === "x")!;
    expect(bareX.delta).toBe("0.000000");
    const bareRow = row(render(bare), "x");
    expect(bareRow).toBeDefined();
    expect(cells(bareRow!)[1]).toContain(reverse ? "Previously a work package" : "Now a work package");
    expect(cells(bareRow!)[reverse ? 3 : 2]).toBe(`Group in ${reverse ? "B" : "A"}`);
  });

  it.each([false, true])("reconciles the own-leg selection in the Contributions pane (reverse %s)", reverse => {
    const c = pair(reverse), x = c.items.find(row => row.scopeItemId === "x")!;
    const own = workPackageAmounts(x, c.legs);
    const html = renderToStaticMarkup(createElement(ContributionsPane, { comparison: c,
      selection: { kind: "effort", title: "Contributions: x", legIds: own.legIds, expected: own.delta }, onClose: () => {} }));
    expect(html).toContain("Exact match");
    expect(html).toContain(`Reported delta: <span class="delta-number">${reverse ? "-" : "+"}10 h</span>`);
    expect(html).toContain("This 1 entry makes up");
    expect(html).not.toContain("Totals do not match");
    expect(html).not.toContain(">y · y<");
  });

  it("distinguishes group, absent and unestimated WP historical basis", () => {
    const basis = (scope: Parameters<typeof HistoricalBasis>[0]["item"]) => renderToStaticMarkup(createElement(HistoricalBasis, { item: scope, side: "A" }));
    expect(basis(item("g", null))).toContain("This item is a group in baseline A.");
    expect(basis(null)).toContain("This work package was not in this baseline.");
    const wp = basis(item("w", null, undefined, { nodeType: "WORK_PACKAGE" }));
    expect(wp).toContain("No estimate");
    expect(wp).not.toContain("is a group");
    expect(wp).not.toContain("This work package was not in this baseline.");
  });
});
