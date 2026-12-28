import { focusWithoutInteraction, isGuardFallbackFocus } from "@/features/shell/user-interaction";

/**
 * Focus return after an editor session ended without a save (ADR-075 §5.3), as a deterministic state machine with
 * injected frame and clock sources. The browser adapter (`browserFocusReturn`) supplies the DOM; the unit tests supply
 * fakes. No React, no globals at module load.
 *
 * Order: the launching control (or its remounted replacement) → the row → the Details toggle → Search → the active workspace tab.
 *
 * - **Waiting** (≤ `waitMs`): a launcher that is present but disabled (the post-save editing refresh) is waited for.
 * - **Holding** (≤ `holdMs` from the start): once the launcher has focus it is kept through the refresh. A browser
 *   drops focus to the page when a focused control becomes disabled or is remounted; focus then returns as soon as the
 *   launcher is usable again.
 * - **Blocked** (≤ `waitMs`): while a modal dialog (for example the editor guard that a successful save just ended) is
 *   still open, the page is inert and a focus call would do nothing; the routine waits for the dialog to go (R3 a).
 * - **Cancellation**, checked before every focus attempt in every phase: a key or pointer press, or focus moving to any
 *   other control (by the user or assistive technology, with or without key events). Focus changes that happened
 *   before the first frame are the session end's own automatic rescues (for example the full-width view moving focus
 *   from a removed control to the active tab); the launcher still wins over those.
 */
export interface FocusTarget { focus(options?: { preventScroll?: boolean }): void }

export interface FocusReturnEnv<T extends FocusTarget> {
  /** Schedule the next frame. */
  frame(callback: () => void): void;
  /** Monotonic milliseconds. */
  now(): number;
  /** The focused control, or null when focus is on the page itself (body) or nowhere. */
  active(): T | null;
  /** The launcher as captured, then its replacement found by `data-launcher` (either may be missing). */
  launchers(): Array<T | null | undefined>;
  row(): T | null;
  /** Last-resort targets in order (the Details toggle, Search). */
  fallbacks(): Array<T | null | undefined>;
  /** Connected, rendered and enabled. */
  usable(target: T): boolean;
  /** Connected and rendered but disabled (it may become usable after the refresh). */
  pending(target: T): boolean;
  /** A modal dialog makes the rest of the page inert, so nothing outside it can take focus yet (optional). */
  blocked?(): boolean;
  /** Subscribe to user interaction (key or pointer press) and focus moves; returns the unsubscribe function. */
  listen(handlers: { interaction(): void; focusIn(target: T | null, guardFallback?: boolean): void }): () => void;
}

export interface FocusReturnOptions { waitMs: number; holdMs: number; rowFrames: number }
export const focusReturnDefaults: FocusReturnOptions = { waitMs: 4_000, holdMs: 10_000, rowFrames: 6 };

export type FocusReturnOutcome = "launcher" | "row" | "fallback" | "none" | "cancelled";

/** Starts the focus return. Returns a cancel function; `onDone` reports how it ended (for tests and diagnostics). */
export function returnFocus<T extends FocusTarget>(env: FocusReturnEnv<T>, options: FocusReturnOptions = focusReturnDefaults,
  onDone?: (outcome: FocusReturnOutcome) => void): () => void {
  const started = env.now();
  let finished = false;
  let firstFrame = true;
  // The element the first frame found focused (automatic rescues so far), and the element this routine focused.
  let baseline: T | null = null;
  let own: T | null = null;
  let holding = false;
  let rowFrames = options.rowFrames;
  const finish = (outcome: FocusReturnOutcome) => {
    if (finished) return;
    finished = true;
    unsubscribe();
    onDone?.(outcome);
  };
  const unsubscribe = env.listen({
    interaction: () => finish("cancelled"),
    focusIn: (target, guardFallback) => {
      // Before the first frame, focus moves are the session end's own rescues. Our own focus calls are ignored.
      if (firstFrame || target === null || target === own) return;
      if (guardFallback) { baseline = target; return; }
      finish("cancelled");
    },
  });
  /** Focus moved to another control after the start (user or assistive technology): never take it back. */
  const movedElsewhere = () => {
    const active = env.active();
    return active !== null && active !== baseline && active !== own;
  };
  const focus = (target: T) => {
    own = target;
    focusWithoutInteraction(target);
  };
  const launcher = () => env.launchers().find((candidate): candidate is T => !!candidate && env.usable(candidate));
  const tick = () => {
    if (finished) return;
    if (firstFrame) { firstFrame = false; baseline = env.active(); }
    if (movedElsewhere()) { finish("cancelled"); return; }
    const elapsed = env.now() - started;
    // The absolute deadline: nothing is focused after it.
    if (elapsed > options.holdMs) { finish(holding ? "launcher" : "none"); return; }
    // An open modal dialog would swallow the focus call while this routine reported success (R3 follow-up a).
    if (!holding && env.blocked?.()) {
      if (elapsed <= options.waitMs) env.frame(tick); else finish("none");
      return;
    }
    if (holding) {
      // Focus fell back to the page (the launcher was disabled or remounted): return it once it is usable.
      const current = env.active() === null ? launcher() : undefined;
      if (current) focus(current);
      env.frame(tick);
      return;
    }
    const found = launcher();
    if (found && elapsed <= options.waitMs) {
      if (env.active() !== found) focus(found);
      holding = true;
      env.frame(tick);
      return;
    }
    const waiting = env.launchers().some(candidate => !!candidate && env.pending(candidate));
    if (waiting && elapsed <= options.waitMs) { env.frame(tick); return; }
    const row = env.row();
    if (row && env.usable(row)) { if (env.active() !== row) focus(row); finish("row"); return; }
    // A virtualised row may render a frame or two later.
    if (rowFrames > 0) { rowFrames--; env.frame(tick); return; }
    fallBack();
  };
  const fallBack = () => {
    // Focus that is on a control (including an automatic rescue) stays; only a page-level focus is moved.
    if (env.active() !== null) { finish("none"); return; }
    const target = env.fallbacks().find((candidate): candidate is T => !!candidate && env.usable(candidate));
    if (target) { focus(target); finish("fallback"); } else finish("none");
  };
  env.frame(tick);
  return () => finish("cancelled");
}

export type EditorLauncher = { element: HTMLElement | null; launcher: string | null };
export function editorLauncher(element = document.activeElement): EditorLauncher {
  return element instanceof HTMLElement && element !== document.body
    ? { element, launcher: element.dataset.launcher ?? null }
    : { element: null, launcher: null };
}

/** The browser adapter: launcher and its replacement, the grid row, then the workspace's persistent controls. */
export function browserFocusReturn(from: EditorLauncher | null, rowId: string | null,
  options?: FocusReturnOptions): () => void {
  return domFocusReturn({
    launchers: () => [from?.element, from?.launcher ? document.querySelector<HTMLElement>(`[data-launcher="${CSS.escape(from.launcher)}"]`) : null],
    row: () => rowId ? document.getElementById(`scope-row-${rowId}`) : null,
    fallbacks: () => [
      document.querySelector<HTMLElement>(".details-toggle"),
      document.querySelector<HTMLElement>('input[aria-label="Search scope"]'),
      document.querySelector<HTMLElement>('.primary-nav button[aria-pressed="true"]'),
    ],
  }, options, from === null);
}

/**
 * The same state machine over caller-chosen DOM targets, for focus returns inside an activity (for example the phase
 * list returning to the saved phase's Edit action, D-137 slice 10).
 */
export function domFocusReturn(targets: Pick<FocusReturnEnv<HTMLElement>, "launchers" | "row" | "fallbacks">,
  options?: FocusReturnOptions, allowGuardFallback = false): () => void {
  const rendered = (element: HTMLElement) => element.isConnected && element.getClientRects().length > 0;
  return returnFocus<HTMLElement>({
    frame: callback => { requestAnimationFrame(callback); },
    now: () => performance.now(),
    active: () => {
      const active = document.activeElement;
      return active instanceof HTMLElement && active !== document.body ? active : null;
    },
    ...targets,
    usable: element => rendered(element) && !element.matches(":disabled"),
    pending: element => rendered(element) && element.matches(":disabled"),
    blocked: () => document.querySelector("dialog:modal") !== null,
    listen: ({ interaction, focusIn }) => {
      const focused = (event: FocusEvent) => {
        const target = event.target instanceof HTMLElement && event.target !== document.body ? event.target : null;
        focusIn(target, allowGuardFallback && target !== null && isGuardFallbackFocus(target));
      };
      window.addEventListener("keydown", interaction, true);
      window.addEventListener("pointerdown", interaction, true);
      window.addEventListener("focusin", focused, true);
      return () => {
        window.removeEventListener("keydown", interaction, true);
        window.removeEventListener("pointerdown", interaction, true);
        window.removeEventListener("focusin", focused, true);
      };
    },
  }, options);
}
