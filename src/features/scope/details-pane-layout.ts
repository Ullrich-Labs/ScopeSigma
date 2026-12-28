/**
 * Docked details-pane geometry and stored layout (D-137 / ADR-075 §3.6–3.9). Pure: no React, DOM or storage.
 *
 * - Each pane activity has a default and a minimum width. Slice 7 hosts only the viewing activity; the
 *   estimate and wide activities are defined here for the editor slices 8–10.
 * - The grid column keeps a minimum width. The pane's maximum is whatever the window leaves after that.
 * - Widths are clamped when applied and never persisted clamped. The stored record holds presentation
 *   preferences only: no drafts, entity IDs or project data.
 */

export type PaneActivity = "view" | "estimate" | "wide";

/** The localStorage key (ADR-075 §3.8). Older images ignore it. */
export const PANE_LAYOUT_KEY = "scopesigma.detailsPane.layout.v1";

/** Grid minimum: the treegrid itself keeps at least this width beside the pane (content audit, 07_UI_UX_SPEC). */
export const GRID_MIN_WIDTH = 520;
/** The grid column's own side gutters while the pane is docked: 24 px left, 16 px before the splitter. */
export const COLUMN_GUTTERS = 40;
/** The splitter's hit area between the column and the pane. */
export const SPLITTER_WIDTH = 8;
/** Horizontal padding inside the pane body (both sides together). */
export const PANE_PADDING = 40;
/** Keyboard steps of the splitter (D-092 conventions). */
export const SPLITTER_STEP = 16;
export const SPLITTER_LARGE_STEP = 64;
/** Stored widths outside this range are corrupt, not preferences. */
const STORED_MAX = 4000;

export const paneActivities: Record<PaneActivity, { defaultWidth: number; minWidth: number }> = {
  // Viewing: item and group details (later also Baseline details). Content audit 2026-11-06.
  view: { defaultWidth: 560, minWidth: 400 },
  // Estimate editor, preview and conflicts: content capped at 720 px (D-134) plus pane padding (D1).
  estimate: { defaultWidth: 720 + PANE_PADDING, minWidth: 720 + PANE_PADDING },
  // Item, phase, retirement and Change Set editors; Contributions: 900–960 px, reflow to ~640 px (D5).
  wide: { defaultWidth: 920, minWidth: 640 },
};

export interface PaneLayout {
  viewWidth: number | null;
  estimateWidth: number | null;
  wideWidth: number | null;
  /** The pane is open by default on first use and restored on reload (ADR-075 §3.5). */
  open: boolean;
}

export const defaultPaneLayout: PaneLayout = { viewWidth: null, estimateWidth: null, wideWidth: null, open: true };

const widthKey = { view: "viewWidth", estimate: "estimateWidth", wide: "wideWidth" } as const satisfies Record<PaneActivity, keyof PaneLayout>;

function storedWidth(value: unknown, activity: PaneActivity): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  const width = Math.round(value);
  return width >= paneActivities[activity].minWidth && width <= STORED_MAX ? width : null;
}

/** Read the stored record. Missing, unreadable or corrupt values fall back to the defaults without an error. */
export function parsePaneLayout(raw: string | null): PaneLayout {
  if (!raw) return defaultPaneLayout;
  let value: unknown;
  try { value = JSON.parse(raw); } catch { return defaultPaneLayout; }
  if (!value || typeof value !== "object" || Array.isArray(value)) return defaultPaneLayout;
  const record = value as Record<string, unknown>;
  return {
    viewWidth: storedWidth(record.viewWidth, "view"),
    estimateWidth: storedWidth(record.estimateWidth, "estimate"),
    wideWidth: storedWidth(record.wideWidth, "wide"),
    open: typeof record.open === "boolean" ? record.open : true,
  };
}

/** Serialize a record. Absent preferences are omitted, so a later default change still applies to them. */
export function serializePaneLayout(layout: PaneLayout): string {
  const record: Record<string, number | boolean> = { open: layout.open };
  for (const activity of Object.keys(widthKey) as PaneActivity[]) {
    const width = layout[widthKey[activity]];
    if (width !== null) record[widthKey[activity]] = width;
  }
  return JSON.stringify(record);
}

export function savedWidth(layout: PaneLayout, activity: PaneActivity): number | null {
  return layout[widthKey[activity]];
}

/** A deliberate resize of one activity. The width is stored as chosen (already within the bounds it was chosen in). */
export function withSavedWidth(layout: PaneLayout, activity: PaneActivity, width: number): PaneLayout {
  return { ...layout, [widthKey[activity]]: Math.round(width) };
}

/** The activity's preferred width: the saved one, otherwise its default. */
export function preferredWidth(layout: PaneLayout, activity: PaneActivity): number {
  return savedWidth(layout, activity) ?? paneActivities[activity].defaultWidth;
}

export interface PaneBounds {
  min: number;
  max: number;
  /** False when even the minimum does not fit beside the grid minimum: the pane is a full-width view (§3.9). */
  fits: boolean;
}

/** Bounds for one activity in a workspace body of `bodyWidth` px (the area beside which the grid column lives). */
export function paneBounds(activity: PaneActivity, bodyWidth: number): PaneBounds {
  const min = paneActivities[activity].minWidth;
  const available = Math.floor(bodyWidth - SPLITTER_WIDTH - GRID_MIN_WIDTH - COLUMN_GUTTERS);
  return { min, max: Math.max(min, available), fits: available >= min };
}

/** Clamp a width to the bounds. Used when applying; the result is never written back as a preference. */
export function clampPaneWidth(width: number, bounds: PaneBounds): number {
  return Math.min(bounds.max, Math.max(bounds.min, Math.round(width)));
}

/**
 * Splitter keyboard (ADR-075 §3.8): the separator sits on the pane's left edge, so Left moves it left and
 * widens the pane; Right narrows it. 16 px steps, Shift 64 px; Home/End jump to the minimum/maximum.
 * Returns the new width, or null for keys the splitter does not handle (Enter is the restore action).
 */
export function splitterKeyWidth(key: string, shift: boolean, width: number, bounds: PaneBounds): number | null {
  const step = shift ? SPLITTER_LARGE_STEP : SPLITTER_STEP;
  if (key === "ArrowLeft") return clampPaneWidth(width + step, bounds);
  if (key === "ArrowRight") return clampPaneWidth(width - step, bounds);
  if (key === "Home") return bounds.min;
  if (key === "End") return bounds.max;
  return null;
}

/** Pointer drag: the pane grows as the pointer moves left from where the drag started. */
export function dragWidth(startWidth: number, startX: number, currentX: number, bounds: PaneBounds): number {
  return clampPaneWidth(startWidth + (startX - currentX), bounds);
}
