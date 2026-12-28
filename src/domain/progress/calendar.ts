/**
 * Whole UTC days for Progress (#791, #792). Phase dates may use any four-digit year (0000–9999), so conversions avoid
 * `Date.UTC` (years 0–99 map to 1900–1999) and `toISOString` (year 10000 becomes "+010000").
 */
const DAY_MS = 86_400_000;

/** Day number of an ISO date (days since 1970-01-01). */
export function dayOf(date: string): number {
  return Date.parse(`${date}T00:00:00Z`) / DAY_MS;
}

/** The day number at the start of a calendar month; any year, no two-digit-year mapping. */
export function monthStartDay(year: number, month: number): number {
  const date = new Date(0);
  date.setUTCFullYear(year, month, 1);
  return date.getTime() / DAY_MS;
}

export const FIRST_DAY = dayOf("0000-01-01");
export const LAST_DAY = dayOf("9999-12-31");

/**
 * ISO date of a day number, clamped to 0000-01-01 … 9999-12-31 so it always stays a sortable YYYY-MM-DD string. Only the
 * exclusive end boundary of a phase finishing on 9999-12-31 is clamped in practice: it is drawn on its last day.
 */
export function dateOfDay(day: number): string {
  const date = new Date(Math.min(LAST_DAY, Math.max(FIRST_DAY, day)) * DAY_MS);
  const pad = (value: number, size: number) => String(value).padStart(size, "0");
  return `${pad(date.getUTCFullYear(), 4)}-${pad(date.getUTCMonth() + 1, 2)}-${pad(date.getUTCDate(), 2)}`;
}

/**
 * The Progress status date (D-218 / ADR-115 decision 2): the Friday of the ISO week (Monday–Sunday) before the one
 * containing `today`. Hour reporting runs one week behind, so time-based figures are judged at the end of that day.
 */
export function progressStatusDate(today: string): string {
  const day = dayOf(today);
  // Day 0 (1970-01-01) was a Thursday: (day + 3) mod 7 is 0 on Mondays.
  const monday = day - (((day + 3) % 7) + 7) % 7;
  return dateOfDay(monday - 3);
}
