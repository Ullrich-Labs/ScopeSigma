import { focusWithoutInteraction } from "./user-interaction";

/**
 * Focus after a pane activity closed or the selection moved (ADR-075 §5.3), once the closed content has unmounted
 * and the layout has updated (for example the full-width view gave the grid column back). Candidates are tried in
 * order; the first connected, rendered and enabled one takes focus. Unless forced, focus that is still on a control
 * is never moved. While `wait` returns true (a candidate is about to reappear), up to `frames` more frames are given.
 */
export const focusableShown = (element: Element | null | undefined): element is HTMLElement =>
  element instanceof HTMLElement && element.isConnected && element.getClientRects().length > 0 && !element.matches(":disabled")
  // Content of a closed <details> keeps layout boxes in Chromium (content-visibility: hidden) but cannot take focus.
  && (typeof element.checkVisibility !== "function" || element.checkVisibility({ visibilityProperty: true }));

export function focusAfterLayout(candidates: () => ReadonlyArray<Element | null | undefined>,
  { force = false, frames = 6, wait }: { force?: boolean; frames?: number; wait?: () => boolean } = {}) {
  requestAnimationFrame(() => {
    if (!force && document.activeElement && document.activeElement !== document.body) return;
    if (frames > 0 && wait?.()) { focusAfterLayout(candidates, { force, frames: frames - 1, wait }); return; }
    // The first candidate that actually takes focus wins.
    for (const candidate of candidates()) {
      if (!focusableShown(candidate)) continue;
      focusWithoutInteraction(candidate);
      if (document.activeElement === candidate) return;
    }
  });
}

/**
 * Whether the element fits vertically inside the viewport and every ancestor that clips or scrolls it. A 1 px tolerance
 * absorbs half-pixel layout offsets, so a revealed element does not count as hidden again on the next key.
 */
export function fullyVisibleInScrollers(element: HTMLElement): boolean {
  const rect = element.getBoundingClientRect(), tolerance = 1;
  if (rect.top < -tolerance || rect.bottom > innerHeight + tolerance) return false;
  for (let ancestor = element.parentElement; ancestor; ancestor = ancestor.parentElement) {
    if (getComputedStyle(ancestor).overflowY === "visible") continue;
    const bounds = ancestor.getBoundingClientRect();
    if (rect.top < bounds.top - tolerance || rect.bottom > bounds.bottom + tolerance) return false;
  }
  return true;
}
