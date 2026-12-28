import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { describe, expect, it } from "vitest";
import { AboutDialog } from "./about-scopesigma";
import { SOURCE_REPOSITORY_URL } from "@/shared/product-name";

describe("About licence links", () => {
  it("shows source and notices with safe new-tab links even while details load", () => {
    const markup = renderToStaticMarkup(createElement(QueryClientProvider, { client: new QueryClient() },
      createElement(AboutDialog, { details: undefined, error: false, onRetry() {}, onClose() {} })));
    for (const [href, name] of [[SOURCE_REPOSITORY_URL, "Source code"], ["/third-party-notices", "Third-party notices"]] as const) {
      expect(markup).toContain(`href="${href}" target="_blank" rel="noopener noreferrer">${name} (new tab)`);
    }
    expect(markup).toContain('href="/diagnostics" target="_blank" rel="noopener">Open diagnosis');
    expect(markup).toContain("are in the LICENSE and LICENSING.md files.");
    expect(markup.match(/aria-hidden="true"/g)).toHaveLength(3);
  });
});
