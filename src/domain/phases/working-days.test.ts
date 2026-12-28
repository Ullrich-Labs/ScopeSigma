import { describe, expect, it } from "vitest";
import { endDateFromWorkingDays, phaseWorkingDays, workingDaysBetween } from "./working-days";

describe("phase working days (Mon–Fri, inclusive)", () => {
  it("counts the same day as 1 on a weekday and 0 on a weekend", () => {
    expect(workingDaysBetween("2026-11-02", "2026-11-02")).toBe(1); // Monday
    expect(workingDaysBetween("2026-11-06", "2026-11-06")).toBe(1); // Friday
    expect(workingDaysBetween("2026-11-07", "2026-11-07")).toBe(0); // Saturday
    expect(workingDaysBetween("2026-11-08", "2026-11-08")).toBe(0); // Sunday
    expect(workingDaysBetween("2026-11-07", "2026-11-08")).toBe(0); // Sat–Sun
  });

  it("counts ranges spanning one or more weekends, leap years and year boundaries", () => {
    expect(workingDaysBetween("2026-11-02", "2026-11-06")).toBe(5); // Mon–Fri
    expect(workingDaysBetween("2026-11-06", "2026-11-09")).toBe(2); // Fri–Mon
    expect(workingDaysBetween("2026-11-02", "2026-11-13")).toBe(10); // 2 full workweeks
    expect(workingDaysBetween("2026-11-02", "2026-12-02")).toBe(23); // spans 4 weekends
    expect(workingDaysBetween("2026-10-01", "2026-11-13")).toBe(32); // Thu to Fri across 6 weekends
    expect(workingDaysBetween("2024-02-28", "2024-03-01")).toBe(3); // leap day Thu 2024-02-29
    expect(workingDaysBetween("2026-12-31", "2027-01-04")).toBe(3); // Thu, Fri, Mon across new year
    expect(workingDaysBetween("2026-11-02", "2026-11-07")).toBe(5); // Mon–Sat skips Saturday
  });

  it("handles ranges starting on a weekend in both directions", () => {
    expect(workingDaysBetween("2026-11-07", "2026-11-09")).toBe(1); // Sat–Mon
    expect(workingDaysBetween("2026-11-08", "2026-11-10")).toBe(2); // Sun–Tue
    expect(endDateFromWorkingDays("2026-11-07", 1)).toBe("2026-11-09"); // Sat + 1 -> Mon
    expect(endDateFromWorkingDays("2026-11-08", 1)).toBe("2026-11-09"); // Sun + 1 -> Mon
    expect(endDateFromWorkingDays("2026-11-07", 5)).toBe("2026-11-13"); // Sat + 5 -> Fri
    expect(endDateFromWorkingDays("2026-11-08", 6)).toBe("2026-11-16"); // Sun + 6 -> next Mon
  });

  it("computes end dates from weekday starts and round-trips through workingDaysBetween", () => {
    const cases: Array<[string, number, string]> = [
      ["2026-11-02", 1, "2026-11-02"], // Mon -> Mon
      ["2026-11-02", 5, "2026-11-06"], // Mon -> Fri
      ["2026-11-02", 6, "2026-11-09"], // Mon -> next Mon
      ["2026-11-06", 2, "2026-11-09"], // Fri -> Mon
      ["2026-11-04", 23, "2026-12-04"], // Wed + 23 -> Fri
      ["2024-02-28", 3, "2024-03-01"], // across leap day
      ["0001-01-01", 1, "0001-01-01"], // minimum year padding
    ];
    for (const [start, days, expectedEnd] of cases) {
      expect(endDateFromWorkingDays(start, days)).toBe(expectedEnd);
      expect(workingDaysBetween(start, expectedEnd)).toBe(days);
    }
  });

  it("rejects end before start, invalid dates, non-positive durations and year overflow", () => {
    expect(() => workingDaysBetween("2026-11-10", "2026-11-09")).toThrow("End date cannot precede start date.");
    expect(() => workingDaysBetween("2026-02-30", "2026-03-01")).toThrow("Invalid start date");
    expect(() => workingDaysBetween("2026-11-02", "2026-13-01")).toThrow("Invalid end date");
    expect(() => workingDaysBetween("0000-01-01", "2026-11-02")).toThrow("Invalid start date");
    expect(() => workingDaysBetween("not-a-date", "2026-11-02")).toThrow("Invalid start date");
    expect(() => endDateFromWorkingDays("2026-11-02", 0)).toThrow("positive whole number");
    expect(() => endDateFromWorkingDays("2026-11-02", -3)).toThrow("positive whole number");
    expect(() => endDateFromWorkingDays("2026-11-02", 2.5)).toThrow("positive whole number");
    expect(() => endDateFromWorkingDays("2026-11-02", Number.NaN)).toThrow("positive whole number");
    expect(() => endDateFromWorkingDays("9999-12-31", 2)).toThrow("9999-12-31");
  });

  it("derives nullable phase working days from optional start and end dates", () => {
    expect(phaseWorkingDays(null, null)).toBeNull();
    expect(phaseWorkingDays("2026-11-02", null)).toBeNull();
    expect(phaseWorkingDays(null, "2026-11-13")).toBeNull();
    expect(phaseWorkingDays("2026-11-02", "2026-11-13")).toBe(10);
  });
});
