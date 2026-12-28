import { expect, it, vi } from "vitest";
import { catalogue } from "@/application/diagnostics/catalogue";
import { readBugReportConfiguration } from "./bug-report";
import { REMOVED_BUG_REPORT_VARIABLES } from "./bug-report-removed";
it.each([undefined, "  "])("defaults for %s", value => {
  expect(readBugReportConfiguration({ SCOPESIGMA_BUG_REPORT_URL: value })).toEqual({ enabled: true, url: "https://github.com/Ullrich-Labs/ScopeSigma/issues/new" });
});
it("keeps a trimmed custom HTTPS URL", () => {
  expect(readBugReportConfiguration({ SCOPESIGMA_BUG_REPORT_URL: " https://example.org/new?x=1 " })).toEqual({ enabled: true, url: "https://example.org/new?x=1" });
});
it.each(["http://example.org", "javascript:alert(1)", "/relative", "https://user:secret@example.org", "https://example.org/#fragment", "https://example.org/" + "x".repeat(500), "https://example.org/" + "界".repeat(480)])("refuses invalid URLs without logging their value", value => {
  const log = vi.fn();
  expect(readBugReportConfiguration({ SCOPESIGMA_BUG_REPORT_URL: value }, log)).toEqual({ enabled: false });
  expect(log).toHaveBeenCalledTimes(1);
  expect(JSON.stringify(log.mock.calls)).not.toContain(value);
});
it("warns once per process (first legacy call in this file) about removed variable names, never values", () => {
  const log = vi.fn(), secret = "github_pat_DUMMY0123456789abcdefTOKEN";
  const names = REMOVED_BUG_REPORT_VARIABLES;
  const source = Object.fromEntries(names.map(name => [name, secret]));
  readBugReportConfiguration(source, log); readBugReportConfiguration(source, log);
  expect(log).toHaveBeenCalledTimes(1);
  for (const name of names) expect(JSON.stringify(log.mock.calls)).toContain(name);
  expect(JSON.stringify(log.mock.calls)).not.toContain(secret);
});
it("names the removed variables in the production warning message (catalogue), never values", () => {
  const message = catalogue["bug.report_configuration_deprecated"].message;
  for (const name of REMOVED_BUG_REPORT_VARIABLES) expect(message).toContain(name);
});
