import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { compareBaselines } from "@/domain/delta/compare-baselines";
import { item, snapshot } from "@/domain/delta/comparison-fixtures";
import { ComparisonSummary, ComparisonWarnings, IdentifierWarningList, ReconciliationError, identifierWarnings } from "./comparison-summary";

// D-137 slice 13b: the Baselines summary bar and comparison messages (ADR-075 §2).
const base = compareBaselines(snapshot("A", [item("root", null), item("w", "root", "10")]), snapshot("B", [item("root", null), item("w", "root", "14")]));
const failed = { ...base, reconciled: false };
const warned = { ...base, warnings: ["Code W-1 refers to different items in A and B.", "Stored component x changed without a recorded cause.", "Code W-2 repeats in baseline B."] };
const summary = (c: typeof base) => renderToStaticMarkup(createElement(ComparisonSummary, { comparison: c, onContributions: () => {} }));
const warnings = (c: typeof base, expanded: boolean) => renderToStaticMarkup(createElement(ComparisonWarnings, { comparison: c, expanded, listId: "list-1", onToggle: () => {} }));

describe("Baselines summary bar", () => {
  it("states the reconciliation result in words, with the totals and the contributions launcher", () => {
    const html = summary(base);
    expect(html).toContain('aria-label="Comparison summary"');
    expect(html).toContain('data-testid="delta-total-a">10</span>');
    expect(html).toContain('data-testid="delta-total-b">14</span>');
    expect(html).toContain('<span class="delta-number">+4</span>');
    expect(html).toContain("The change adds up exactly");
    expect(html).not.toContain("Totals do not match");
    expect(html).toContain("View all contributions");
  });

  it("says Totals do not match when reconciliation failed, and the error bar is an alert", () => {
    const html = summary(failed);
    expect(html).toContain("Totals do not match");
    expect(html).not.toContain("The change adds up exactly");
    expect(html).toContain('data-reconciled="false"');
    const error = renderToStaticMarkup(createElement(ReconciliationError, { comparison: failed }));
    expect(error).toContain("message-bar--error");
    expect(error).toContain('role="alert"');
    expect(error).toContain("<strong>Totals do not match.</strong>");
    expect(renderToStaticMarkup(createElement(ReconciliationError, { comparison: base }))).toBe("");
  });
});

describe("Baselines comparison warnings", () => {
  it("shows no bars without warnings, groups identifier warnings, and shows other warnings as notes", () => {
    expect(warnings(base, false)).toBe("");
    expect(identifierWarnings(warned)).toEqual(["Code W-1 refers to different items in A and B.", "Code W-2 repeats in baseline B."]);
    const html = warnings(warned, false);
    expect(html.match(/class="message-bar /g)).toHaveLength(2);
    expect(html).toContain("<strong>Identifier warnings (2).</strong>");
    expect(html).toContain('role="note">Stored component x changed without a recorded cause.');
    // The identifier messages themselves are not in the height-capped message area.
    expect(html).not.toContain("Code W-1");
  });

  it("reports the disclosure state: aria-expanded always, aria-controls only while the list is shown", () => {
    const closed = warnings(warned, false);
    expect(closed).toContain('aria-expanded="false"');
    expect(closed).not.toContain("aria-controls");
    expect(closed).toContain(">Show details</button>");
    const open = warnings(warned, true);
    expect(open).toContain('aria-expanded="true"');
    expect(open).toContain('aria-controls="list-1"');
    expect(open).toContain(">Hide details</button>");
    const list = renderToStaticMarkup(createElement(IdentifierWarningList, { comparison: warned, id: "list-1" }));
    expect(list).toContain('id="list-1"');
    expect(list).toContain('aria-labelledby="list-1-title"');
    expect(list.match(/<li>/g)).toHaveLength(2);
    expect(list).toContain("Code W-2 repeats in baseline B.");
  });
});
