const calendarDate = new Intl.DateTimeFormat("en-GB", {
  day: "numeric", month: "short", year: "numeric", timeZone: "UTC",
});

/** A recorded calendar date has no time zone. */
export function formatCalendarDate(isoDate: string): string {
  return calendarDate.format(new Date(isoDate)).replace("Sept ", "Sep ");
}
