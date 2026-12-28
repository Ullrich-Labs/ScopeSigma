import type { HistoryKind } from "@/shared/project-history-events";

/** Filter choices kept per project in the workspace view state, so they survive switching tabs. */
export interface HistoryFilterState { personId: string; from: string; to: string; kind: HistoryKind | "" }
export const emptyHistoryFilters: HistoryFilterState = { personId: "", from: "", to: "", kind: "" };

const localMidnight = (date: string) => {
  const [year, month, day] = date.split("-").map(Number);
  return new Date(year!, month! - 1, day!);
};

/**
 * Query string for the history route. Dates are the user's calendar days: "from" starts at local midnight
 * and "to" is inclusive (the route receives the next local midnight as an exclusive instant).
 */
export function historySearch(filters: HistoryFilterState, cursor?: string | null): string {
  const params = new URLSearchParams();
  if (filters.personId) params.set("person", filters.personId);
  if (/^\d{4}-\d{2}-\d{2}$/.test(filters.from)) params.set("from", localMidnight(filters.from).toISOString());
  if (/^\d{4}-\d{2}-\d{2}$/.test(filters.to)) {
    const end = localMidnight(filters.to); end.setDate(end.getDate() + 1);
    params.set("to", end.toISOString());
  }
  if (filters.kind) params.set("kind", filters.kind);
  if (cursor) params.set("cursor", cursor);
  const text = params.toString();
  return text ? `?${text}` : "";
}

export const historyFiltersActive = (filters: HistoryFilterState) => !!(filters.personId || filters.from || filters.to || filters.kind);

/** A start after the end date returns nothing; say so instead of asking the server. */
export const historyRangeInvalid = (filters: HistoryFilterState) => !!(filters.from && filters.to && filters.from > filters.to);
