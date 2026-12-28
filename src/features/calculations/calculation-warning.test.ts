import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { CalculationWarning } from "./calculation-warning";

it("keeps the sentence primary and the complete warning available as selectable technical evidence", () => {
  const warning = { code: "FIXED_ZERO_LIKELY_RETURNS_BLANK", message: "Excel returns blank PERT and selected effort for a fixed zero-effort row.", extra: "Original evidence" };
  const html = renderToStaticMarkup(createElement(CalculationWarning, { warning }));
  const before = html.slice(0, html.indexOf("<details>"));
  expect(before).toContain(warning.message);
  expect(before).not.toContain(warning.code);
  expect(html).toContain('<details><summary>Technical details</summary>');
  expect(html).not.toContain('<details open');
  expect(html).toContain(warning.code);
  expect(html).toContain(warning.extra);
});
