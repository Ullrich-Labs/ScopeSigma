"use client";
import { useEffect } from "react";
import { recordRenderError } from "@/features/diagnostics/capture";
import { PRODUCT_NAME } from "@/shared/product-name";

import Link from "next/link";

export default function ErrorPage({ error, retry }: { error: unknown; retry: () => void }) {
  useEffect(() => recordRenderError(error), [error]);
  return (
    <main className="route-state">
      <p className="route-state__label">{PRODUCT_NAME}</p>
      <h1>Something interrupted this view.</h1>
      <p>Try loading this page again or return to Scope.</p>
      <div className="route-state__actions">
        <button type="button" onClick={retry}>
          Retry
        </button>
        <Link href="/">Return to Scope</Link>
      </div>
    </main>
  );
}
