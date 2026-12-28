import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { WorkspaceImportMenu } from "./workspace-import-menu";

// Render the opened disclosure without requiring a browser's Popover API.
vi.mock("@/features/shell/app-menu", async importOriginal => ({
  ...await importOriginal<typeof import("@/features/shell/app-menu")>(),
  AppMenu: ({ children }: { children: ReactNode }) => children,
}));

describe("workspace Import menu", () => {
  it("keeps the item focusable and describes why it cannot run while loading", () => {
    const html = renderToStaticMarkup(createElement(WorkspaceImportMenu, {
      status: "loading", onImport: vi.fn(),
    }));
    expect(html).toMatch(/<button[^>]*aria-disabled="true" aria-describedby="([^"]+)"[^>]*><span>Read logged effort from Jira…<span id="\1" class="app-menu__hint block">Loading editing data…<\/span>/);
    expect(html).not.toMatch(/\sdisabled[\s=>]/);
  });

  it("offers the regular Jira action once editing data is ready", () => {
    const html = renderToStaticMarkup(createElement(WorkspaceImportMenu, { status: "ready", onImport: vi.fn() }));
    expect(html).toMatch(/<button[^>]*>Read logged effort from Jira…<\/button>/);
    expect(html).not.toContain("aria-disabled");
  });
});
