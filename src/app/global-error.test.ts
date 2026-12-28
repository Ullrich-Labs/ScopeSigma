import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";

const capture = vi.hoisted(() => vi.fn());
vi.mock("@/features/diagnostics/capture", () => ({ captureRootRenderError: capture }));
vi.mock("./globals.css", () => ({}));
// Server rendering skips effects; run them synchronously so the wiring is observable.
vi.mock("react", async original => ({ ...(await original<typeof import("react")>()), useEffect: (effect: () => void) => effect() }));

it("renders the root error document and reports the error through capture", async () => {
    const { default: GlobalError } = await import("./global-error");
    const error = new Error("root layout failed");
    const markup = renderToStaticMarkup(createElement(GlobalError, { error, retry: () => {} }));
    expect(capture).toHaveBeenCalledExactlyOnceWith(error);
    expect(markup).toContain('<html lang="en">');
    expect(markup).toContain("<h1>This page could not start.</h1>");
    expect(markup).toContain('<button type="button">Reload</button>');
    expect(markup).toContain('<a href="/">Return to Scope</a>');
    expect(markup).not.toContain("root layout failed");
});
