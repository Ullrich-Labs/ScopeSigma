import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { CustomerReportDocument } from "@/features/baselines/customer-report";
import type { BaselineSnapshot } from "@/contracts/baseline-delta";
import { decimal } from "@/domain/decimal";
import { renderBaselineReport } from "./baseline-report";
import { compareBaselines } from "./compare-baselines";
import { component, estimate, item, phase, snapshot } from "./comparison-fixtures";
import { buildCustomerReport, customerReportTables } from "./customer-report";
import { renderResourceCsv } from "./resource-csv";

const options = { includeInternalReasons: false, branchLevels: "all" as const, generatedAt: "2026-11-03T00:00:00Z" };

describe("empty, unestimated and removed baseline report state", () => {
  it.each(["EXPECTED_EFFORT", "COMMERCIAL_BUFFER"] as const)("reports an empty project for %s with an exactly reconciled ledger", metric => {
    const c = compareBaselines(snapshot("A", []), snapshot("B", []), metric);
    expect(c).toMatchObject({ totalA: "0.000000", totalB: "0.000000", delta: "0.000000", ledgerTotal: "0.000000", reconciled: true, items: [], legs: [] });
    const r = buildCustomerReport(c, options);
    expect(r).toMatchObject({ branches: [], workPackages: [], reasons: [], warningCount: 0 });
    expect(r.headline).toContain("no change");
    expect(customerReportTables(r).some(t => t.title === "Tags")).toBe(false);
    expect(renderBaselineReport(c)).toContain("Reconciliation: PASS");
    expect(renderResourceCsv(c)).toContain('"Exact leg","Side"');
  });

  it("preserves a missing estimate as explicit evidence when the estimate is removed", () => {
    const a = snapshot("A", [item("root", null), item("w", "root", "0.1")]);
    const b = snapshot("B", [item("root", null), item("w", "root", undefined, { nodeType: "WORK_PACKAGE" })]);
    const c = compareBaselines(a, b), report = renderBaselineReport(c);
    expect(c.components[0]).toMatchObject({ driver: "ESTIMATE_REMOVED", before: "0.100000", after: "0.000000", delta: "-0.100000" });
    expect(report).toContain("No estimate");
    expect(report).toContain("estimate-w-r1");
    expect(buildCustomerReport(c, options).workPackages[0]).toMatchObject({ before: "0.100000", after: "0.000000", delta: "-0.100000" });
  });

  it.each([false, true])("shows both estimate-basis sides and types for a retyped work package (reverse %s)", reverse => {
    const group = snapshot("A", [item("root", null), item("x", "root"), item("child", "x", "20")]);
    const wp = snapshot("B", [item("root", null), item("x", "root", "10")]);
    const c = reverse ? compareBaselines(wp, group) : compareBaselines(group, wp);
    const report = renderBaselineReport(c);
    const basis = report.slice(report.indexOf("## Stored estimate basis"), report.indexOf("## Canonical effort ledger"));
    const rows = basis.split("\n").filter(line => /^\| [AB] \| x \/ /.test(line));
    const estimateSide = reverse ? "A" : "B", groupSide = reverse ? "B" : "A";
    expect(rows).toHaveLength(2);
    expect(rows).toContain(`| ${estimateSide} | x / root root / x x | estimate-x-r1 | Direct hours / 1 / model-v1 | None | None | {"hours":"10"} |`);
    expect(rows).toContain(`| ${groupSide} | x / root root / x x | No estimate (group in this baseline) | — | — | — | — |`);
    const structure = report.slice(report.indexOf("## Scope identity and structural changes"), report.indexOf("## Paired component changes"));
    expect(structure).toContain(`| x | ${reverse ? "WORK_PACKAGE → GROUP" : "GROUP → WORK_PACKAGE"} |`);
    expect(structure).toContain("| root | GROUP |");
  });

  it.each([false, true])("reconciles added/removed, moved and retyped items in both directions (reverse %s)", reverse => {
    const a = snapshot("A", [item("root", null), item("old", "root"), item("new", "root"), item("converted", "old"), item("child", "converted", "0.1"), item("retired", "old", "0.2")]);
    const b = snapshot("B", [item("root", null), item("old", "root"), item("new", "root"), item("converted", "new", "0.3"), item("added", "new", "0.1")]);
    const c = reverse ? compareBaselines(b, a) : compareBaselines(a, b);
    expect(c.items.find(i => i.scopeItemId === "converted")!.classifications).toEqual(expect.arrayContaining(["MOVED", "MODIFIED"]));
    expect(c.delta).toBe(reverse ? "-0.100000" : "0.100000");
    expect(c.reconciled).toBe(true);
    const report = buildCustomerReport(c, options);
    expect(report.workPackages.reduce((n, w) => n.plus(w.delta), decimal("0")).toFixed(6)).toBe(c.delta);
    expect(report.workPackages.find(w => w.title === "retired")!.changes).toContain(reverse ? "Added" : "Removed");
    expect(report.structure.find(row => row.after.includes("converted"))!.changes).toContain("Moved");
    expect(renderBaselineReport(c)).toContain("retired");
  });

  // N6-1 / N8: a node that is a GROUP on one side and a WORK_PACKAGE on the other keeps one branch row, placed where it
  // is a group (ADR-055 §5), with the item's own ledger amounts: the group's rollup on its group side and the work
  // package's own estimate on the other. Nothing is added twice.
  it.each([false, true])("keeps a branch row for a node retyped between GROUP and WORK_PACKAGE (reverse %s)", reverse => {
    const groupSide = [item("root", null), item("x", "root"), item("y", "x", "20")];
    const workPackageSide = [item("root", null), item("x", "root", "10")];
    const c = reverse ? compareBaselines(snapshot("A", workPackageSide), snapshot("B", groupSide)) : compareBaselines(snapshot("A", groupSide), snapshot("B", workPackageSide));
    const r = buildCustomerReport(c, options), x = c.items.find(i => i.scopeItemId === "x")!;
    expect(c.reconciled).toBe(true);
    expect(r.delta).toBe(reverse ? "10.000000" : "-10.000000");
    expect(r.branches).toEqual([{ label: `x x (${reverse ? "previously" : "now"} a work package)`, depth: 0, workPackageCount: 2,
      ...(reverse ? { before: "10.000000", after: "20.000000", delta: "10.000000" } : { before: "20.000000", after: "10.000000", delta: "-10.000000" }) }]);
    expect([r.branches[0]!.before, r.branches[0]!.after, r.branches[0]!.delta]).toEqual([x.beforeAmount, x.afterAmount, x.delta]);
    // The branch row covers the whole project here, so it equals the totals exactly; work-package rows still partition the delta.
    expect([r.branches[0]!.before, r.branches[0]!.after]).toEqual([r.totalA, r.totalB]);
    expect(r.workPackages.reduce((n, w) => n.plus(w.delta), decimal("0")).toFixed(6)).toBe(r.delta);
    expect(r.workPackages.find(w => w.title === "x")).toMatchObject(reverse ? { before: "10.000000", after: "0.000000" } : { before: "0.000000", after: "10.000000" });
    expect(r.workPackages.find(w => w.title === "y")).toMatchObject({ branch: "x x", ...(reverse ? { before: "0.000000", after: "20.000000" } : { before: "20.000000", after: "0.000000" }) });
    expect(r.notes).toContain("Changed work packages directly under the project root are not part of any branch.");
    const workPackages = customerReportTables(r).find(t => t.title === "Changed work packages")!;
    expect(workPackages.rows.find(row => row[0] === "x · x")?.slice(3)).toEqual([
      { hours: reverse ? "10.000000" : "0.000000", signed: false },
      { hours: reverse ? "0.000000" : "10.000000", signed: false },
      { hours: reverse ? "-10.000000" : "10.000000", signed: true },
    ]);
    const branches = customerReportTables(r).find(t => t.title === "Branches")!;
    expect(branches.rows).toEqual([[`x x (${reverse ? "previously" : "now"} a work package)`, 1, ...branches.rows[0]!.slice(2, 5), 2]]);
    const html = renderToStaticMarkup(createElement(CustomerReportDocument, { report: r }));
    expect(html).toContain(`<td>x x (${reverse ? "previously" : "now"} a work package)</td><td class="customer-report-number">1</td><td class="customer-report-number">${reverse ? "10" : "20"}</td><td class="customer-report-number">${reverse ? "20" : "10"}</td><td class="customer-report-number customer-report-change">${reverse ? "+10" : "−10"}</td>`);
  });

  it("places a retyped and moved node, and a retyped node below a retyped parent, where each is a group", () => {
    // A: p > x > g > y and q > v. B: p, x and g are work packages; x and g moved under q. Each keeps its A branch place.
    const a = snapshot("A", [item("root", null), item("p", "root", undefined, { sortOrder: 1 }), item("x", "p"), item("g", "x"), item("y", "g", "5"), item("q", "root", undefined, { sortOrder: 2 }), item("v", "q", "1")]);
    const b = snapshot("B", [item("root", null), item("p", "root", "2", { sortOrder: 1 }), item("q", "root", undefined, { sortOrder: 2 }), item("x", "q", "3"), item("g", "q", "4"), item("v", "q", "1")]);
    const c = compareBaselines(a, b), r = buildCustomerReport(c, options);
    expect(c.reconciled).toBe(true);
    expect(r.branches.map(({ label, depth, before, after }) => ({ label, depth, before, after }))).toEqual([
      { label: "p p (now a work package)", depth: 0, before: "5.000000", after: "2.000000" },
      { label: "x x (moved, now a work package)", depth: 1, before: "5.000000", after: "3.000000" },
      { label: "g g (moved, now a work package)", depth: 2, before: "5.000000", after: "4.000000" },
      { label: "q q", depth: 0, before: "1.000000", after: "8.000000" },
    ]);
    expect([r.totalA, r.totalB]).toEqual(["6.000000", "10.000000"]);
    expect(r.workPackages.reduce((n, w) => n.plus(w.delta), decimal("0")).toFixed(6)).toBe(r.delta);
  });

  it.each([false, true])("nests A-only groups under a retyped node and keeps the parent rollup exact (reverse %s)", reverse => {
    const a = snapshot("A", [item("root", null), item("p", "root"), item("x", "p", undefined, { sortOrder: 1 }), item("g", "x"), item("y", "g", "5"), item("z", "x", "7"), item("q", "p", undefined, { sortOrder: 2 }), item("v", "q", "3")]);
    const b = snapshot("B", [item("root", null), item("p", "root"), item("x", "p", "12", { sortOrder: 1 }), item("q", "p", undefined, { sortOrder: 2 }), item("v", "q", "4")]);
    const c = reverse ? compareBaselines(b, a) : compareBaselines(a, b), r = buildCustomerReport(c, options);
    expect(c.reconciled).toBe(true);
    const amounts = (before: string, after: string) => reverse ? { before: after, after: before } : { before, after };
    expect(r.branches.map(({ label, depth, before, after }) => ({ label, depth, before, after }))).toEqual([
      { label: "p p", depth: 0, ...amounts("15.000000", "16.000000") },
      { label: `x x (${reverse ? "previously" : "now"} a work package)`, depth: 1, ...amounts("12.000000", "12.000000") },
      { label: reverse ? "g g" : "g g (removed)", depth: 2, ...amounts("5.000000", "0.000000") },
      { label: "q q", depth: 1, ...amounts("3.000000", "4.000000") },
    ]);
    // Each branch row is the comparison item's own ledger total; the parent is never rebuilt from its children.
    for (const row of r.branches) {
      const scope = c.items.find(i => (i.after ?? i.before)!.title === row.label.split(" ")[0])!;
      expect([row.before, row.after, row.delta]).toEqual([scope.beforeAmount, scope.afterAmount, scope.delta]);
    }
    expect([r.branches[0]!.before, r.branches[0]!.after]).toEqual([r.totalA, r.totalB]);
    expect(r.workPackages.reduce((n, w) => n.plus(w.delta), decimal("0")).toFixed(6)).toBe(r.delta);
    expect(r.notes).not.toContain("Changed work packages directly under the project root are not part of any branch.");
    expect(buildCustomerReport(c, { ...options, branchLevels: 2 }).branches.map(row => row.depth)).toEqual([0, 1, 1]);
    const html = renderToStaticMarkup(createElement(CustomerReportDocument, { report: r }));
    expect(html).toContain(`<td>　　g g${reverse ? "" : " (removed)"}</td><td class="customer-report-number">3</td>`);
  });
});

// N8b: the internal evidence report's "Hierarchy branches" follows the same rules as the customer report (ADR-055 §5):
// a node that is a group on either side is a branch, named by its group-side path and marked when retyped, with the
// comparison item's own ledger totals and legs. Delta arithmetic and the other rows are unchanged.
describe("evidence report hierarchy branches for retyped nodes", () => {
  const hierarchy = (c: ReturnType<typeof compareBaselines>) => Object.fromEntries(c.summaries.hierarchy.map(row => [row.id, row]));
  const reconcilesToOwnItem = (c: ReturnType<typeof compareBaselines>) => {
    const legs = new Map(c.legs.map(leg => [leg.id, leg]));
    for (const row of c.summaries.hierarchy) {
      const scope = c.items.find(i => i.scopeItemId === row.id)!;
      expect([row.before, row.after, row.delta, row.legIds]).toEqual([scope.beforeAmount, scope.afterAmount, scope.delta, scope.legIds]);
      expect(row.legIds.reduce((n, id) => n.plus(legs.get(id)!.signedAmount), decimal("0")).toFixed(6)).toBe(row.delta);
    }
  };
  const markdownRow = (report: string, label: string) => report.split("\n").find(line => line.startsWith(`| ${label} |`));

  it.each([false, true])("keeps the branch row of a node retyped between GROUP and WORK_PACKAGE (reverse %s)", reverse => {
    const groupSide = [item("root", null), item("x", "root"), item("y", "x", "20")];
    const workPackageSide = [item("root", null), item("x", "root", "10")];
    const c = reverse ? compareBaselines(snapshot("A", workPackageSide), snapshot("B", groupSide)) : compareBaselines(snapshot("A", groupSide), snapshot("B", workPackageSide));
    const mark = reverse ? "previously a work package" : "now a work package";
    expect(c.reconciled).toBe(true);
    expect(c.delta).toBe(reverse ? "10.000000" : "-10.000000");
    const rows = hierarchy(c);
    expect(Object.keys(rows).sort()).toEqual(["root", "x"]);
    expect(rows.x).toMatchObject({ label: `root root / x x (${mark})`, mode: "ADDITIVE",
      ...(reverse ? { before: "10.000000", after: "20.000000", delta: "10.000000" } : { before: "20.000000", after: "10.000000", delta: "-10.000000" }) });
    expect(rows.root!.label).toBe("root root");
    expect(rows.x!.note).toContain("work package's own estimate");
    expect(rows.root!.note).toBe("Each branch includes its descendants; nested branch totals overlap and must not be added together.");
    // The retyped branch covers the whole project here, so it equals the project totals; nothing is counted twice.
    expect([rows.x!.before, rows.x!.after]).toEqual([c.totalA, c.totalB]);
    expect(rows.x!.legIds).toHaveLength(2);
    reconcilesToOwnItem(c);
    const report = renderBaselineReport(c);
    const section = report.slice(report.indexOf("## Hierarchy branches"), report.indexOf("## Departments/Expertise"));
    expect(markdownRow(section, `root root / x x (${mark})`)).toBe(`| root root / x x (${mark}) | ${rows.x!.before} | ${rows.x!.after} | ${rows.x!.delta} | ADDITIVE | ${rows.x!.legIds.join("; ")} |`);
    expect(report).toContain("Reconciliation: PASS");
  });

  it.each([false, true])("keeps A-only groups below a retyped node under its path, each row exact (reverse %s)", reverse => {
    const a = snapshot("A", [item("root", null), item("p", "root"), item("x", "p", undefined, { sortOrder: 1 }), item("g", "x"), item("y", "g", "5"), item("z", "x", "7"), item("q", "p", undefined, { sortOrder: 2 }), item("v", "q", "3")]);
    const b = snapshot("B", [item("root", null), item("p", "root"), item("x", "p", "12", { sortOrder: 1 }), item("q", "p", undefined, { sortOrder: 2 }), item("v", "q", "4")]);
    const c = reverse ? compareBaselines(b, a) : compareBaselines(a, b);
    const amounts = (before: string, after: string) => reverse ? { before: after, after: before } : { before, after };
    expect(c.reconciled).toBe(true);
    const rows = hierarchy(c);
    expect(Object.fromEntries(Object.entries(rows).map(([id, row]) => [id, { label: row.label, before: row.before, after: row.after }]))).toEqual({
      root: { label: "root root", ...amounts("15.000000", "16.000000") },
      p: { label: "root root / p p", ...amounts("15.000000", "16.000000") },
      x: { label: `root root / p p / x x (${reverse ? "previously" : "now"} a work package)`, ...amounts("12.000000", "12.000000") },
      g: { label: "root root / p p / x x / g g", ...amounts("5.000000", "0.000000") },
      q: { label: "root root / p p / q q", ...amounts("3.000000", "4.000000") },
    });
    reconcilesToOwnItem(c);
    const section = renderBaselineReport(c);
    expect(markdownRow(section, "root root / p p / x x / g g")).toContain(`| ${rows.g!.before} | ${rows.g!.after} | ${rows.g!.delta} | ADDITIVE |`);
  });

  it("names a retyped and moved node, and one below a retyped parent, by the path where each is a group", () => {
    const a = snapshot("A", [item("root", null), item("p", "root", undefined, { sortOrder: 1 }), item("x", "p"), item("g", "x"), item("y", "g", "5"), item("q", "root", undefined, { sortOrder: 2 }), item("v", "q", "1")]);
    const b = snapshot("B", [item("root", null), item("p", "root", "2", { sortOrder: 1 }), item("q", "root", undefined, { sortOrder: 2 }), item("x", "q", "3"), item("g", "q", "4"), item("v", "q", "1")]);
    const c = compareBaselines(a, b);
    expect(c.reconciled).toBe(true);
    expect([c.totalA, c.totalB, c.delta]).toEqual(["6.000000", "10.000000", "4.000000"]);
    const rows = hierarchy(c);
    expect(Object.fromEntries(Object.entries(rows).map(([id, row]) => [id, { label: row.label, before: row.before, after: row.after }]))).toEqual({
      root: { label: "root root", before: "6.000000", after: "10.000000" },
      p: { label: "root root / p p (now a work package)", before: "5.000000", after: "2.000000" },
      x: { label: "root root / p p / x x (now a work package)", before: "5.000000", after: "3.000000" },
      g: { label: "root root / p p / x x / g g (now a work package)", before: "5.000000", after: "4.000000" },
      q: { label: "root root / q q", before: "1.000000", after: "8.000000" },
    });
    expect(c.items.find(i => i.scopeItemId === "x")!.classifications).toContain("MOVED");
    reconcilesToOwnItem(c);
  });
});

describe("report export evidence and safety", () => {
  function pair() {
    const p = phase("p", 1, null);
    const e = estimate("w", "0.1", { allocations: [{ target: "effort", category: "EXPECTED", hours: "0.1", basisType: "HOURS", basisValue: "0.1", phase: p }] });
    const a = snapshot("A", [item("root", null), item("w", "root", "0.1", { estimate: e, resources: [
      { resourceTypeId: "sw", name: '=SUM("x")', phase: p, assignmentUnits: "1.25", resourceDemandHours: null },
      { resourceTypeId: "admin", name: "Admin", phase: null, assignmentUnits: null, resourceDemandHours: null },
    ] })], [p]);
    const b = snapshot("B", [item("root", null)], []);
    return { a, b };
  }
  it("keeps unknown duration and qualitative values explicit and protects CSV formula labels", () => {
    const { a, b } = pair(), c = compareBaselines(a, b), csv = renderResourceCsv(c), md = renderBaselineReport(c);
    expect(csv.startsWith("\uFEFF")).toBe(true);
    expect(csv.endsWith("\r\n")).toBe(true);
    expect(csv).toContain('"\'=SUM(""x"")');
    expect(csv).toContain('"1.25","Unknown"');
    expect(csv).toContain('"LEGACY_PINNED","LEGACY_PINNED"');
    expect(md).toContain("Qualitative");
    expect(md).toContain("Unknown");
    expect(md).toContain("Phase p");
    expect(md).toContain("No estimate");
  });
  it("escapes Markdown metacharacters and renders failed reconciliation and warnings explicitly", () => {
    const { a, b } = pair(), c = compareBaselines(a, b);
    c.project.name = "A & B <scope> | !\r\nnext";
    c.baselineA.versionLabel = null;
    c.reconciled = false;
    c.warnings = ["Warning | <bad>!\nNext"];
    const md = renderBaselineReport(c);
    expect(md).toContain("A &amp; B &lt;scope&gt; \\| \\! next");
    expect(md).toContain("Reconciliation: FAIL");
    expect(md).toContain("Warning \\| &lt;bad&gt;\\! Next");
    expect(md).not.toContain("<bad>");
  });
  it.each([
    ["duplicate scope identity", (b: BaselineSnapshot) => { b.items.push(b.items[1]!); }, "Duplicate stable scope identity"],
    ["group estimate", (b: BaselineSnapshot) => { b.items[0]!.estimate = estimate("group", "0"); }, "group cannot own an estimate"],
    ["duplicate component", (b: BaselineSnapshot) => { b.items[1]!.estimate!.components.push(component("direct_hours/effort", "0")); }, "Duplicate component key"],
    ["cycle", (b: BaselineSnapshot) => { b.items[0]!.parentId = "root"; }, "hierarchy contains a cycle"],
  ] as const)("refuses corrupt %s rather than producing a report", (_name, mutate, message) => {
    const a = snapshot("A", [item("root", null), item("w", "root", "0.1")]), b = structuredClone(a);
    mutate(b);
    expect(() => compareBaselines(a, b)).toThrow(message);
  });
});
