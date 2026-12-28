const DAY_MS = 86_400_000;
const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const MAX_ISO_DAY = Math.floor(Date.UTC(9999, 11, 31) / DAY_MS);

function parseIsoDay(iso: string, label: string): number {
  const match = ISO_DATE_RE.exec(iso);
  if (!match) {
    throw new RangeError(`Invalid ${label}: "${iso}". Expected YYYY-MM-DD.`);
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  if (
    year < 1
    || date.getUTCFullYear() !== year
    || date.getUTCMonth() !== month - 1
    || date.getUTCDate() !== day
  ) {
    throw new RangeError(`Invalid ${label}: "${iso}". Expected a valid calendar date.`);
  }
  return Math.floor(date.getTime() / DAY_MS);
}

function formatIsoDay(dayNumber: number): string {
  const date = new Date(dayNumber * DAY_MS);
  const year = String(date.getUTCFullYear()).padStart(4, "0");
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  const day = String(date.getUTCDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function utcDayOfWeek(dayNumber: number): number {
  return new Date(dayNumber * DAY_MS).getUTCDay();
}

/**
 * Counts working days (Monday–Friday, no holiday calendar) from startDate to endDate inclusive.
 * Rejects invalid ISO dates and ranges where endDate precedes startDate.
 */
export function workingDaysBetween(startDate: string, endDate: string): number {
  const startDay = parseIsoDay(startDate, "start date");
  const endDay = parseIsoDay(endDate, "end date");
  if (endDay < startDay) {
    throw new RangeError("End date cannot precede start date.");
  }
  const totalDays = endDay - startDay + 1;
  const fullWeeks = Math.floor(totalDays / 7);
  const remainder = totalDays % 7;
  const startDow = utcDayOfWeek(startDay);
  let extra = 0;
  for (let offset = 0; offset < remainder; offset++) {
    const dow = (startDow + offset) % 7;
    if (dow >= 1 && dow <= 5) extra++;
  }
  return fullWeeks * 5 + extra;
}

/**
 * Computes the inclusive end date for a positive whole number of working days (Monday–Friday,
 * no holiday calendar) starting on startDate. If startDate falls on a weekend, the first counted
 * working day is the following Monday.
 */
export function endDateFromWorkingDays(startDate: string, workingDays: number): string {
  const startDay = parseIsoDay(startDate, "start date");
  if (!Number.isSafeInteger(workingDays) || workingDays < 1) {
    throw new RangeError("Phase duration must be a positive whole number of working days.");
  }
  const startDow = utcDayOfWeek(startDay);
  const firstWorkingDay = startDow === 6 ? startDay + 2 : startDow === 0 ? startDay + 1 : startDay;
  const weekdayIndex = utcDayOfWeek(firstWorkingDay) - 1;
  const offsetFromMonday = weekdayIndex + (workingDays - 1);
  const endDay = (firstWorkingDay - weekdayIndex) + Math.floor(offsetFromMonday / 5) * 7 + (offsetFromMonday % 5);
  if (endDay > MAX_ISO_DAY) {
    throw new RangeError("Calculated end date exceeds 9999-12-31.");
  }
  return formatIsoDay(endDay);
}

/**
 * Derives phase working days from optional start and end dates, returning null when either date is missing.
 */
export function phaseWorkingDays(startDate: string | null, endDate: string | null): number | null {
  if (!startDate || !endDate) return null;
  return workingDaysBetween(startDate, endDate);
}
