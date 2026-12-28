import { browserFocusReturn, type EditorLauncher } from "@/features/scope/focus-return";
import { focusableShown, focusAfterLayout } from "@/features/shell/focus-after-layout";

export type FocusAfterOptions = { force?: boolean; paneFooter?: boolean };
/**
 * Focus after the pane closed or the selection moved (ADR-075 §5.3): the target row, then (optionally) the pane
 * footer, the Details toggle and Search. Unless forced, focus that stayed on a control is not moved. A grid that
 * just reappeared renders its virtual rows a frame or two later, so the row gets a few frames to appear.
 */
export function focusAfterFrames(targetId: string | null, toggle: () => HTMLElement | null, options: FocusAfterOptions, frames = 6) {
  const row = () => targetId ? document.getElementById(`scope-row-${targetId}`) : null;
  focusAfterLayout(() => [
    row(),
    options.paneFooter && targetId ? document.querySelector<HTMLElement>("#details-pane .details-pane__footer button:not(:disabled)") : null,
    toggle(),
    document.querySelector<HTMLInputElement>('input[aria-label="Search scope"]'),
  ], { force: options.force, frames, wait: () => !!targetId && !focusableShown(row()) && !!document.querySelector('[role="treegrid"]') });
}

/**
 * Focus after an editor session ended without a save (ADR-075 §5.3): the launcher (held through the post-save refresh),
 * the row, the Details toggle, Search, then the active workspace tab. The state machine and its timing rules are in `focus-return.ts`.
 */
export function focusAfterEditor(from: EditorLauncher | null, rowId: string | null) {
  browserFocusReturn(from, rowId);
}

