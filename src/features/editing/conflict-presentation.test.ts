import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import type { EditingSnapshot } from "@/contracts/editing";
import { EditingRequestError } from "./api";
import { ConflictPanel } from "./conflict-panel";

it("uses each side's calculator family, preserves free text and safely labels prototype-like fields", () => {
  const id = "01a1946e-2a40-7345-8b27-2c254dec71a8";
  const common = { inputsJson: { commercialMode: "FIXED" }, title: `Title ${id}` };
  const original = { ...common, modelVersionId: "legacy", statusCode: "FIXED", constructor: "__proto__" };
  const proposed = { ...common, modelVersionId: "direct", statusCode: "WIP", constructor: "constructor" };
  const current = { ...common, modelVersionId: "unknown", statusCode: "TBD", constructor: "toString", title: `Updated ${id}` };
  const error = new EditingRequestError(409, { code: "STALE_REVISION", message: "Run preflight again", retryable: false, details: { currentSnapshot: {} as EditingSnapshot } });
  expect(error.message).toBe("Run preflight again");
  const html = renderToStaticMarkup(createElement(ConflictPanel, { error, original, proposed, current,
    modelFamilies: new Map([["legacy", "legacy_psp"], ["direct", "direct_hours"]]), onReload() {}, onReapply() {} }));
  for (const text of ["PERT effort + buffer", "Entered effort + buffer", "Buffer mode (rate may be 0)", "FIXED", "WIP", "TBD", "__proto__", "constructor", "toString", `Title ${id}`, `Updated ${id}`]) expect(html).toContain(`<td>${text}</td>`);
  expect(html).toContain('<summary>Technical details</summary>');
});
