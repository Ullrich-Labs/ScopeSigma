import { expect, it } from "vitest";
import { utcTime, localTime, verboseTimeLeft, validActionFilter } from "./diagnostics-format";
it("formats UTC, browser clock, countdown and action prefixes", () => {
    const iso = "2026-11-14T09:12:03.123Z";
    expect(utcTime(iso)).toBe("2026-11-14 09:12:03.123 UTC");
    expect(localTime(iso)).toMatch(/^14 Nov, \d\d:\d\d$/);
    expect(verboseTimeLeft(iso, Date.parse(iso) - 59999)).toContain("less than 1 min left");
    expect(verboseTimeLeft(iso, Date.parse(iso) - 60001)).toContain("2 min left");
    expect(verboseTimeLeft(iso, Date.parse(iso))).toBeNull();
    expect(validActionFilter("http.request")).toBe(true);
    expect(validActionFilter("private value")).toBe(false);
});

it("bounds restart visibility to 24 hours with five minutes of future skew", async () => {
  const { restartWithin24h, fullDateTime } = await import("./diagnostics-format");
  const at = "2026-11-14T09:12:00Z", start = Date.parse(at), status = {lastDatabaseRestart:{at}};
  expect(restartWithin24h(status,start + 86_340_000)).toBe(at);
  expect(restartWithin24h(status,start + 86_400_000)).toBeNull();
  expect(restartWithin24h(status,start - 300_000)).toBe(at);
  expect(restartWithin24h(status,start - 300_001)).toBeNull();
  expect(restartWithin24h({lastDatabaseRestart:null},start)).toBeNull();
  expect(fullDateTime(at)).toContain("Saturday, 14 November 2026");
});
