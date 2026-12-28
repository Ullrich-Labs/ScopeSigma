/** Cancellation of deferred focus moves (ADR-075 §5.3), including focus moved by assistive technology. */
let latest = Number.NEGATIVE_INFINITY;
let focusVersion = 0;
let listening = false;
let ownFocus: unknown = null;
let guardFallback: HTMLElement | null = null;
let ownMove: { target: unknown; count: number } | null = null;

export interface InteractionStamp {
  at: number;
  /** Focus at the first frame includes the session end's automatic rescues (see focus-return.ts). */
  settledFocus: number | null;
}

function listen() {
  if (listening || typeof window === "undefined") return;
  listening = true;
  const mark = () => { latest = performance.now(); };
  window.addEventListener("keydown", mark, true);
  window.addEventListener("pointerdown", mark, true);
  window.addEventListener("focusin", event => {
    if (!(event.target instanceof Element) || event.target === document.body || event.target === ownFocus) return;
    focusVersion++;
    if (ownMove && event.target === ownMove.target) ownMove.count++;
  }, true);
}

/** Starts listening immediately; focus moves before the first frame are automatic session-end rescues. */
export function interactionStamp(): InteractionStamp {
  listen();
  const stamp: InteractionStamp = { at: typeof performance === "undefined" ? 0 : performance.now(), settledFocus: null };
  if (typeof requestAnimationFrame !== "undefined") requestAnimationFrame(() => { stamp.settledFocus = focusVersion; });
  return stamp;
}

/** An absent stamp never counts as interrupted. Key/pointer presses count even before the first frame. */
export function interactedSince(stamp: InteractionStamp | undefined): boolean {
  return stamp !== undefined && (latest > stamp.at || (stamp.settledFocus !== null && focusVersion > stamp.settledFocus));
}

/** Exclude only the synchronous focus event on this routine's target; nested focus elsewhere still counts. */
export function focusWithoutInteraction(target: { focus(options?: { preventScroll?: boolean }): void } | null | undefined): void {
  if (!target) return;
  const previous = ownFocus;
  ownFocus = target;
  try { target.focus({ preventScroll: true }); } finally { ownFocus = previous; }
}

/**
 * A deferred routine's own focus move on `target` never counts as interrupting that routine's `stamp`; it still counts
 * for every other stamp, and nested focus moved elsewhere still counts for this one (#787).
 */
export function focusOwnMove<T extends { focus(options?: { preventScroll?: boolean }): void }>(stamp: InteractionStamp, target: T,
  focus: (target: T) => void = element => element.focus({ preventScroll: true })): void {
  listen();
  const previous = ownMove;
  const move = { target, count: 0 };
  ownMove = move;
  try { focus(target); } finally {
    ownMove = previous;
    if (stamp.settledFocus !== null) stamp.settledFocus += move.count;
  }
}

/** Mark only the synchronous focus event from the guard's temporary workspace-tab fallback. */
export function focusGuardFallback(target: HTMLElement): void {
  const previous = guardFallback;
  guardFallback = target;
  try { target.focus({ preventScroll: true }); } finally { guardFallback = previous; }
}

export function isGuardFallbackFocus(target: HTMLElement): boolean {
  return target === guardFallback;
}
