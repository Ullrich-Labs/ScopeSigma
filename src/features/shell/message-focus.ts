import { focusWithoutInteraction } from "./user-interaction";

/**
 * Focus continuity for message-bar controls (D-137 / ADR-075). A Dismiss, Show missing or Retry
 * button may disappear (its bar closes or changes) or be disabled while its work runs. If that
 * button had focus, focus moves to the next bar's first control, else the previous bar's, else the
 * active workspace tab just above the stack. A Retry that is re-enabled gets its focus back. Focus
 * is never moved once the user has put it somewhere else.
 */
const firstControl = (bar: Element) => bar.querySelector<HTMLElement>("button:not(:disabled), a[href]");

function candidates(from: HTMLElement): HTMLElement[] {
  const bar = from.closest(".message-bar");
  const stack = from.closest(".message-stack");
  if (!bar || !stack) return [];
  const bars = [...stack.querySelectorAll(".message-bar:not(.message-bar--empty)")];
  const index = bars.indexOf(bar);
  return [...bars.slice(index + 1), ...bars.slice(0, Math.max(index, 0)).reverse()]
    .map(firstControl).filter((control): control is HTMLElement => !!control);
}

function moveOn(list: HTMLElement[]) {
  const target = list.find(control => control.isConnected && !(control as HTMLButtonElement).disabled && control.closest(".message-bar:not(.message-bar--empty)"))
    ?? document.querySelector<HTMLElement>('.primary-nav button[aria-pressed="true"]');
  focusWithoutInteraction(target);
}

export function rescueFocus(from: HTMLButtonElement, timeoutMs = 15_000) {
  if (typeof document === "undefined" || document.activeElement !== from) return;
  const list = candidates(from);
  const started = performance.now();
  const tick = () => {
    const active = document.activeElement;
    // The user moved focus elsewhere (Chromium drops focus to body when a focused button is disabled).
    if (active && active !== document.body && active !== from) return;
    if (!from.isConnected) { moveOn(list); return; }
    // Re-enabled after losing focus while disabled (a failed Retry): give it its focus back.
    if (!from.disabled && active !== from) { focusWithoutInteraction(from); return; }
    // Still focused (its state change may land a frame later) or disabled while its work runs.
    if (performance.now() - started < timeoutMs) requestAnimationFrame(tick);
    else if (from.disabled) moveOn(list);
  };
  requestAnimationFrame(tick);
}

/**
 * Focus continuity for a message-bar action that ran later, after the editor guard asked
 * (ADR-075 4.3). The guard dialog took focus, so `rescueFocus` stopped; once the accepted
 * continuation has changed the stack, move focus by the same rules unless the user has put it
 * somewhere else.
 */
export function continueFocusFrom(from: HTMLElement) {
  if (typeof document === "undefined" || !from.closest(".message-bar")) return;
  const list = candidates(from);
  requestAnimationFrame(() => requestAnimationFrame(() => {
    const active = document.activeElement;
    if (active && active !== document.body && active !== from && active.isConnected) return;
    if (from.isConnected && !(from as HTMLButtonElement).disabled) { focusWithoutInteraction(from); return; }
    moveOn(list);
  }));
}
