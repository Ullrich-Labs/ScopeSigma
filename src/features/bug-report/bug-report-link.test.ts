import { expect, expectTypeOf, it } from "vitest";
import { browserFamily, bugReportBody, bugReportUrl, contextItems, MAX_BUG_REPORT_URL_LENGTH, type BugReportContext } from "./bug-report-link";
const context: BugReportContext = { build: "release #1 & two", view: "Scope", browser: "Chrome 142", viewport: { width: 1280, height: 720 } };
it("round-trips Unicode and reserved characters and preserves base parameters", () => {
 const url = new URL(bugReportUrl("https://example.org/new?template=bug", context));
 expect(url.searchParams.get("template")).toBe("bug");
 expect(url.searchParams.get("body")).toBe(bugReportBody(context, { includeHints: true }));
 expect(url.searchParams.get("body")).toContain("1280 × 720");
 expect(url.searchParams.get("body")).toContain("ScopeΣ");
 expect(url.searchParams.has("title")).toBe(false);
});
it("has only the four public context items, no profile or project", () => {
 expectTypeOf<keyof BugReportContext>().toEqualTypeOf<"build" | "view" | "browser" | "viewport">();
 const plantedProfile = "PRIVATE PROFILE";
 // @ts-expect-error Profile data is deliberately not an input.
 const forbidden: keyof BugReportContext = "reporterName";
 void forbidden;
 expect(contextItems(context).map(item => item.label)).toEqual(["App version", "Current view", "Browser", "Window size"]);
 expect(bugReportBody(context, { includeHints: false })).not.toContain(plantedProfile);
 expect(bugReportBody(context, { includeHints: false })).not.toContain("<!--");
});
it("drops environment lines from the end, then hints, then falls back to the base", () => {
 const base = "https://example.org/new?keep=" + "x".repeat(400);
 let previous = 4;
 for (let size = 1; size < 2400; size += 10) {
  const result = bugReportUrl(base, { ...context, build: "b".repeat(size) });
  expect(result.length).toBeLessThanOrEqual(MAX_BUG_REPORT_URL_LENGTH);
  const body = new URL(result).searchParams.get("body") ?? "";
  const present = ["App version:", "Current view:", "Browser:", "Window size:"].map(line => body.includes(line));
  const count = present.filter(Boolean).length;
  expect(present).toEqual(present.map((_, index) => index < count));
  expect(count).toBeLessThanOrEqual(previous); previous = count;
 }
 expect(bugReportUrl("https://example.org/" + "x".repeat(1900), context)).toBe("https://example.org/" + "x".repeat(1900));
});
it.each([
 ["Chrome/142.0 Edg/142.0", "Edge 142"], ["Chrome/142.0 OPR/115.2", "Opera 115"], ["Chrome/142.1", "Chrome 142"], ["Chromium/142.2", "Chrome 142"], ["CriOS/142.2", "Chrome 142"], ["Firefox/140.1", "Firefox 140"], ["FxiOS/140.1", "Firefox 140"], ["Version/18.2 Safari/605.1", "Safari 18"], ["Safari/605.1", "Other browser"], ["unknown", "Other browser"]
])("identifies %s", (ua, expected) => expect(browserFamily(ua)).toBe(expected));

it("uses the approved template and keeps blank structure without hints", () => {
 expect(bugReportBody({ ...context, build: null }, { includeHints: true })).toBe(`### What happened

<!-- The steps you took and what you saw. Do not paste customer or project details. -->

### What did you expect

<!-- Optional. -->

### Environment

- App version: not available
- Current view: Scope
- Browser: Chrome 142
- Window size: 1280 × 720

_Opened from the ScopeΣ “Report a bug” button._`);
 expect(bugReportBody(context, { includeHints: false })).toContain("### What happened\n\n\n### What did you expect");
});
it("keeps a Unicode base within the cap and refuses an oversized serialized base", () => {
  const context: BugReportContext = { build: "v0.3.0 · rev abc1234", view: "Scope", browser: "Chrome 142", viewport: { width: 1440, height: 900 } };
  const fits = "https://example.org/" + "界".repeat(50);
  expect(bugReportUrl(fits, context).length).toBeLessThanOrEqual(MAX_BUG_REPORT_URL_LENGTH);
  expect(() => bugReportUrl("https://example.org/" + "界".repeat(480), context)).toThrow(RangeError);
});
