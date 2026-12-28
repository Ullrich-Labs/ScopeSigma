import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { compareBaselines } from "@/domain/delta/compare-baselines";
import { item, snapshot } from "@/domain/delta/comparison-fixtures";
import { ComparisonView } from "./comparison-view";
import { branchLabel, branchScopeIds, retypeLabel } from "./presentation";

// N8b: the comparison view's hierarchy branch summary, group structure table and branch filter show a node retyped
// between GROUP and WORK_PACKAGE like the evidence and customer reports (ADR-055 §5).
describe("comparison view branches for retyped nodes", () => {
  const groupSide = [item("root", null), item("x", "root"), item("y", "x", "20")];
  const workPackageSide = [item("root", null), item("x", "root", "10")];
  const pair = (reverse: boolean) => reverse ? compareBaselines(snapshot("A", workPackageSide), snapshot("B", groupSide)) : compareBaselines(snapshot("A", groupSide), snapshot("B", workPackageSide));

  it.each([false, true])("shows the branch row, its structure change and its filter option (reverse %s)", reverse => {
    const c = pair(reverse), mark = reverse ? "previously a work package" : "now a work package";
    const x = c.items.find(i => i.scopeItemId === "x")!;
    expect(branchLabel(x)).toBe(`root root / x x (${mark})`);
    expect(retypeLabel(x)).toBe(reverse ? "Previously a work package" : "Now a work package");
    expect(retypeLabel(c.items.find(i => i.scopeItemId === "root")!)).toBeNull();
    const summary = renderToStaticMarkup(createElement(ComparisonView, { onContributions: () => {}, comparison: c, initialGroup: "hierarchy" }));
    expect(summary).toContain(`root root / x x (${mark})`);
    const structure = summary.slice(summary.indexOf("Group structure changes"));
    expect(structure).toContain(`>x</button>`);
    expect(structure).toContain(reverse ? "Previously a work package" : "Now a work package");
    const workPackages = renderToStaticMarkup(createElement(ComparisonView, { onContributions: () => {}, comparison: c, initialTab: "Work packages" }));
    expect(workPackages).toContain(`<option value="x">root root / x x (${mark})</option>`);
    // The filter covers the branch's legs in either baseline: its group-side descendants and its own work-package estimate.
    expect([...branchScopeIds(c.legs, "x")].sort()).toEqual(["x", "y"]);
    expect([...branchScopeIds(c.legs, "root")].sort()).toEqual(["x", "y"]);
    // Rendered with the branch filter on x: components of both the group-side descendant y and x's own estimate remain.
    const components = renderToStaticMarkup(createElement(ComparisonView, { onContributions: () => {}, comparison: c, initialTab: "Components", initialBranch: "x" }));
    const componentRows = components.slice(components.indexOf("<tbody"), components.indexOf("</tbody>"));
    expect(componentRows.match(/<tr/g)).toHaveLength(2);
    if (!reverse) {
      // Group in A, work package in B: the Work packages tab lists the A child and x itself under x's filter.
      const filtered = renderToStaticMarkup(createElement(ComparisonView, { onContributions: () => {}, comparison: c, initialTab: "Work packages", initialBranch: "x" }));
      const rows = filtered.slice(filtered.indexOf("<tbody"), filtered.indexOf("</tbody>"));
      expect(rows).toContain(">x</button>");
      expect(rows).toContain(">y</button>");
    }
  });

  it("names an A-only group below a retyped node by its A path", () => {
    const c = compareBaselines(snapshot("A", [item("root", null), item("x", "root"), item("g", "x"), item("y", "g", "5")]), snapshot("B", [item("root", null), item("x", "root", "5")]));
    const g = c.items.find(i => i.scopeItemId === "g")!;
    expect(branchLabel(g)).toBe("root root / x x / g g");
    const html = renderToStaticMarkup(createElement(ComparisonView, { onContributions: () => {}, comparison: c, initialTab: "Work packages" }));
    expect(html).toContain(`<option value="g">root root / x x / g g</option>`);
    expect(html).toContain(`<option value="x">root root / x x (now a work package)</option>`);
  });
});
