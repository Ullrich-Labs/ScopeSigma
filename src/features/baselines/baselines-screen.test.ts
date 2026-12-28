import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { BaselinesScreen } from "./baselines-screen";

function renderBaselines(canCreate: boolean, editing: boolean, archived = false, baselines: object[] = []) {
  const client = new QueryClient();
  client.setQueryData(["baselines", "project"], { baselines });
  return renderToStaticMarkup(createElement(QueryClientProvider, { client },
    createElement(BaselinesScreen, { projectId: "project", canCreate, editing, archived })));
}

describe("empty Baselines screen", () => {
  it("gives editors one primary action in the main area", () => {
    const markup = renderBaselines(true, true);
    const [toolbar, body] = markup.split('data-region="grid"');
    expect(toolbar).not.toContain("Create baseline");
    expect(body).toContain("No baselines yet.");
    expect(body).toMatch(/<button[^>]*class="tool-button primary-action"[^>]*>.*Create baseline<\/button>/);
    expect(markup.match(/>Create baseline<\/button>/g)).toHaveLength(1);
  });

  it("explains why an archived project cannot create a first baseline", () => {
    const markup = renderBaselines(true, false, true);
    expect(markup).toContain("Archived projects cannot have new baselines.");
    expect(markup).not.toContain("Switch to Editing");
    expect(markup).not.toContain("Create baseline");
  });

  it.each([
    { name: "a viewer", canCreate: false, editing: false },
    { name: "an editor in Viewing mode", canCreate: true, editing: false },
  ])("shows the empty text without a create button for $name", ({ canCreate, editing }) => {
    const markup = renderBaselines(canCreate, editing);
    expect(markup).toContain("No baselines yet.");
    expect(markup).not.toContain("Create baseline");
    expect(markup.includes("Switch to Editing to create a baseline.")).toBe(canCreate);
  });
});

it("explains how to create another baseline while Viewing", () => {
  const existing = { id: "baseline", name: "Before changes", createdAt: "2026-12-06T00:00:00Z",
    snapshotSequence: 1, totals: { expectedEffortHours: "0", quotedEffortHours: "0" } };
  const markup = renderBaselines(true, false, false, [existing]);
  expect(markup).toContain("Before changes");
  expect(markup).not.toContain(">Create baseline</button>");
  expect(markup).toContain("Switch to Editing to create a baseline.");
});
