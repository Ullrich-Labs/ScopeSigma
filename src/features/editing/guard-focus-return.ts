import { focusGuardFallback, focusOwnMove, interactedSince, type InteractionStamp } from "@/features/shell/user-interaction";

const usable = (element: Element | null | undefined): element is HTMLElement =>
  element instanceof HTMLElement && element.isConnected && element.getClientRects().length > 0 && !element.matches(":disabled");
/**
 * After a continued transition, focus returns to the control that requested it (for example the Baselines tab), never
 * to a disabled or removed control. Fallbacks: the pressed workspace tab, the Details toggle, Search. Focus the
 * continuation already placed on a usable control is kept, and nothing is focused once the user pressed a key or the
 * pointer after the transition continued (ADR-075 §5.3).
 *
 * The first attempt runs at once, after the transition rendered: an unusable requester is bridged by the fallback so
 * focus never rests on the page. Up to `frames` later frames still move it to the requester once that is usable.
 */
export function focusRequester(requester: HTMLElement | null, allowRowReturn: boolean, stamp: InteractionStamp, frames = 2) {
  let bridge: Element | null = null;
  const attempt = (last: boolean) => {
    const active = document.activeElement;
    if (active && active !== document.body && active !== bridge && usable(active) && !active.closest("dialog.editor-guard-dialog")) return true;
    if (usable(requester)) { if (active !== requester) requester.focus({ preventScroll: true }); return true; }
    if (bridge && active === bridge) return last;
    const tab = document.querySelector('.primary-nav [aria-pressed="true"]');
    const target = [tab, document.querySelector(".details-toggle"), document.querySelector('input[aria-label="Search scope"]')].find(usable);
    // On a queued discard, the tab can bridge the gap while the pane's selected row remounts.
    // The bridge is this routine's own move, so it never stops the later frames from reaching the requester (#787).
    if (target) focusOwnMove(stamp, target, target === tab && allowRowReturn ? focusGuardFallback : undefined);
    bridge = target ?? null;
    return last;
  };
  const next = (left: number) => requestAnimationFrame(() => {
    if (interactedSince(stamp)) return;
    if (!attempt(left === 0) && left > 0) next(left - 1);
  });
  if (!attempt(false)) next(frames);
}
