import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { item, estimate } from "@/domain/delta/comparison-fixtures";
import { HistoricalBasis } from "./comparison-view";

it("keeps user markers verbatim and lookup identities inside estimate evidence", () => {
  const scope = item("scope", null, "20", { status: "FIXED", tags: [{ id: "tag", category: "PLC", name: "EXPORT" }], estimate: estimate("scope", "20", {
    inputs: { commercialMode: "FIXED", commercialBufferRate: "0" },
    lookups: [{ id: "lookup-evidence-full-id", name: "Saved hours", version: "v1" }],
  }) });
  const html = renderToStaticMarkup(createElement(HistoricalBasis, { item: scope, side: "A" }));
  expect(html).toContain("FIXED</dd>");
  expect(html).toContain("PLC: EXPORT</dd>");
  expect(html).toContain("Entered effort + buffer");
  const evidence = html.slice(html.indexOf("<summary>Technical details: estimate in A"));
  expect(evidence).toContain("Saved hours · reference version ID");
  expect(evidence).toContain('class="stable-id">lookup-evidence-full-id</dd>');
  expect(html.slice(0, html.indexOf("<details>"))).not.toContain("lookup-evidence-full-id");
});
