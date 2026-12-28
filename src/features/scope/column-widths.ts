export const MIN_COLUMN_WIDTH = 56;
export const MAX_COLUMN_WIDTH = 800;
export const DAILY_SHOWN_OPTIONAL_COLUMNS_KEY = "scopesigma.dailyGrid.shownOptionalColumns.v1";
export const DAILY_COLUMN_WIDTHS_KEY = "scopesigma.dailyGrid.columnSizing.v1";
export const REVIEW_COLUMN_WIDTHS_KEY = "scopesigma.calculationReview.columnSizing.v1";

export function clampColumnWidth(value: number): number {
  return Math.min(MAX_COLUMN_WIDTH, Math.max(MIN_COLUMN_WIDTH, value));
}

/** Browser preferences are untrusted; only known columns with finite numeric sizes survive. */
/** `knownKeys = null` keeps every finite entry (used to merge before saving). */
export function parseColumnWidths(raw: string | null, knownKeys: readonly string[] | null): Record<string, number> {
  try {
    const value: unknown = JSON.parse(raw ?? "null");
    if (!value || typeof value !== "object" || Array.isArray(value)) return {};
    const result: Record<string, number> = {};
    for (const key of knownKeys ?? Object.keys(value)) {
      const size: unknown = Object.hasOwn(value, key) ? (value as Record<string, unknown>)[key] : undefined;
      if (typeof size === "number" && Number.isFinite(size)) result[key] = clampColumnWidth(size);
    }
    return result;
  } catch { return {}; }
}

/** Scrollable width the pinned columns always leave free (D-137 slice 7). */
export const MIN_UNPINNED_WIDTH = 160;
export type PinnedColumns = "code-title" | "code" | "none";

/**
 * Outline and title stay pinned while they leave at least MIN_UNPINNED_WIDTH of the grid to scroll through.
 * Beside the docked details pane, enlarged saved widths could otherwise pin more than the grid shows and hide
 * every other column. Then only Outline stays pinned, or nothing; the saved widths themselves never change.
 */
export function pinnedColumns(codeWidth: number, titleWidth: number, viewportWidth: number | null): PinnedColumns {
  if (viewportWidth === null || codeWidth + titleWidth <= viewportWidth - MIN_UNPINNED_WIDTH) return "code-title";
  return codeWidth <= viewportWidth - MIN_UNPINNED_WIDTH ? "code" : "none";
}
