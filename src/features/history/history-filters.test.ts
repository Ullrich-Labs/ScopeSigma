import { describe, expect, it } from "vitest";
import { emptyHistoryFilters, historyFiltersActive, historyRangeInvalid, historySearch } from "./history-filters";

describe("Project history filters (#760)", () => {
  it("sends local calendar days as instants with an inclusive end date", () => {
    const search = new URLSearchParams(historySearch({ personId: "p", from: "2026-11-03", to: "2026-11-05", kind: "phases" }, "abc"));
    expect(search.get("person")).toBe("p");
    expect(search.get("from")).toBe(new Date(2026, 10, 3).toISOString());
    expect(search.get("to")).toBe(new Date(2026, 10, 6).toISOString());
    expect(search.get("kind")).toBe("phases");
    expect(search.get("cursor")).toBe("abc");
  });

  it("omits empty filters and flags an inverted range", () => {
    expect(historySearch(emptyHistoryFilters)).toBe("");
    expect(historyFiltersActive(emptyHistoryFilters)).toBe(false);
    expect(historyFiltersActive({ ...emptyHistoryFilters, kind: "items" })).toBe(true);
    expect(historyRangeInvalid({ ...emptyHistoryFilters, from: "2026-11-06", to: "2026-11-05" })).toBe(true);
    expect(historyRangeInvalid({ ...emptyHistoryFilters, from: "2026-11-05", to: "2026-11-05" })).toBe(false);
  });
});
