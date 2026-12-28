import { systemAdminPageAllowed } from "@/application/project-access";
import type { Metadata } from "next";
import { PRODUCT_NAME } from "@/shared/product-name";
import { DiagnosticsProvider } from "@/features/diagnostics/diagnostics-provider";
import "./diagnostics.css";
export const metadata: Metadata = { title: "Diagnosis · " + PRODUCT_NAME };
export const dynamic = "force-dynamic";
export default async function DiagnosisPage() {
  if (!await systemAdminPageAllowed()) return <main><h1>Admins only</h1></main>;
  return <DiagnosticsProvider />;
}
