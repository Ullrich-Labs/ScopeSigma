"use client";

import { useEffect } from "react";
import { captureRootRenderError } from "@/features/diagnostics/capture";
import { PRODUCT_NAME } from "@/shared/product-name";
import "./globals.css";

/**
 * Replaces the root layout when it fails. Reload deliberately ignores the framework `retry` prop: a full document reload
 * also recovers stale assets after a deploy, which an in-page re-render cannot (#199 Opus review).
 */
export default function GlobalError({ error }: { error: unknown; retry: () => void }) {
  useEffect(() => captureRootRenderError(error), [error]);

  return (
    <html lang="en">
      <head>
        <title>{`Error – ${PRODUCT_NAME}`}</title>
      </head>
      <body>
        <main className="route-state">
          <p className="route-state__label">{PRODUCT_NAME}</p>
          <h1>This page could not start.</h1>
          <p>Reload the page or return to Scope. If this keeps happening, use <strong>Report a bug</strong> once the app opens.</p>
          <div className="route-state__actions">
            <button type="button" onClick={() => window.location.reload()}>Reload</button>
            {/* The root layout may be broken, so use a document navigation. */}
            {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
            <a href="/">Return to Scope</a>
          </div>
        </main>
      </body>
    </html>
  );
}
