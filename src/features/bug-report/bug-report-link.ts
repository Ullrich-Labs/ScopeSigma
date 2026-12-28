import type { BugReportView } from "@/contracts/bug-report";
import { PRODUCT_NAME } from "@/shared/product-name";
export type BugReportContext = { build: string | null; view: BugReportView; browser: string; viewport: { width: number; height: number } };
export const MAX_BUG_REPORT_URL_LENGTH = 2000;
export function browserFamily(userAgent: string): string {
  for (const [pattern, family] of [[/Edg\/(\d+)/, "Edge"], [/OPR\/(\d+)/, "Opera"], [/(?:Chrome|Chromium|CriOS)\/(\d+)/, "Chrome"], [/(?:Firefox|FxiOS)\/(\d+)/, "Firefox"], [/Version\/(\d+).*Safari\//, "Safari"]] as const) {
    const match = userAgent.match(pattern);
    if (match) return `${family} ${match[1]}`;
  }
  return "Other browser";
}
export function contextItems(context: BugReportContext) {
  return [
    { label: "App version", value: context.build ?? "not available" },
    { label: "Current view", value: context.view },
    { label: "Browser", value: context.browser },
    { label: "Window size", value: `${context.viewport.width} × ${context.viewport.height}` },
  ];
}
function body(context: BugReportContext, includeHints: boolean, environmentLines: number): string {
  return ["### What happened", "", ...(includeHints ? ["<!-- The steps you took and what you saw. Do not paste customer or project details. -->", ""] : [""]),
    "### What did you expect", "", ...(includeHints ? ["<!-- Optional. -->", ""] : [""]), "### Environment", "",
    ...contextItems(context).slice(0, environmentLines).map(item => `- ${item.label}: ${item.value}`), "",
    `_Opened from the ${PRODUCT_NAME} “Report a bug” button._`].join("\n");
}
export function bugReportBody(context: BugReportContext, { includeHints }: { includeHints: boolean }): string {
  return body(context, includeHints, 4);
}
export function bugReportUrl(base: string, context: BugReportContext): string {
  const url = new URL(base);
  for (let lines = 4; lines >= 0; lines--) {
    url.searchParams.set("body", body(context, true, lines));
    if (url.href.length <= MAX_BUG_REPORT_URL_LENGTH) return url.href;
  }
  url.searchParams.set("body", body(context, false, 0));
  if (url.href.length <= MAX_BUG_REPORT_URL_LENGTH) return url.href;
  // Configuration caps the serialized base at 500 characters, so this always fits; never return an oversized link.
  const fallback = new URL(base); fallback.searchParams.delete("body");
  if (fallback.href.length > MAX_BUG_REPORT_URL_LENGTH) throw new RangeError("Bug-report base URL is too long.");
  return fallback.href;
}
