import { PRODUCT_NAME } from "@/shared/product-name";
import Link from "next/link";

export default function NotFoundPage() {
  return (
    <main className="route-state">
      <p className="route-state__label">{PRODUCT_NAME}</p>
      <h1>Page not found</h1>
      <p>This page is not available. Return to Scope to continue.</p>
      <div className="route-state__actions">
        <Link href="/">Return to Scope</Link>
      </div>
    </main>
  );
}
