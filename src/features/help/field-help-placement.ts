/**
 * Where a field-help bubble goes (a11y audit F-12): never over its own trigger. Below or above when the whole
 * bubble fits there; otherwise beside the trigger when the bubble fits to its right or left; otherwise on the larger
 * vertical side with its height capped to that space (the bubble scrolls). Pure: rectangles in, position out.
 */
export type HelpRect = { top: number; bottom: number; left: number; right: number };
export type HelpPlacement = { top: number; left: number; maxHeight: number | null };

const EDGE = 8, GAP = 6;

export function placeFieldHelp(anchor: HelpRect, box: { width: number; height: number }, viewport: { width: number; height: number }): HelpPlacement {
  const clampLeft = (left: number) => Math.max(EDGE, Math.min(left, viewport.width - box.width - EDGE));
  const clampTop = (top: number) => Math.max(EDGE, Math.min(top, viewport.height - box.height - EDGE));
  const below = viewport.height - anchor.bottom - EDGE - GAP;
  const above = anchor.top - EDGE - GAP;
  if (below >= box.height) return { top: anchor.bottom + GAP, left: clampLeft(anchor.left), maxHeight: null };
  if (above >= box.height) return { top: anchor.top - GAP - box.height, left: clampLeft(anchor.left), maxHeight: null };
  const right = viewport.width - anchor.right - EDGE - GAP;
  const left = anchor.left - EDGE - GAP;
  if (right >= box.width) return { top: clampTop(anchor.top), left: anchor.right + GAP, maxHeight: null };
  if (left >= box.width) return { top: clampTop(anchor.top), left: anchor.left - GAP - box.width, maxHeight: null };
  const space = Math.max(0, Math.floor(Math.max(below, above)));
  return below >= above
    ? { top: anchor.bottom + GAP, left: clampLeft(anchor.left), maxHeight: space }
    : { top: anchor.top - GAP - space, left: clampLeft(anchor.left), maxHeight: space };
}
