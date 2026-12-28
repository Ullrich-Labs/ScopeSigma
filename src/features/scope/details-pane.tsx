"use client";
/**
 * The docked, non-modal details pane (D-137 / ADR-075 §3): a labelled region "Details" to the right of the
 * grid column, full height from below the tabs to the status bar, with a keyboard-operable splitter.
 *
 * - `useDetailsPaneLayout` (the workspace screen) owns open/closed, the per-activity widths, the stored
 *   layout and the measured workspace width.
 * - The Scope and Estimates views render their pane content through `DetailsPanePortal` into the host next to
 *   the grid column, so the content keeps the view's data and the pane spans the full height.
 * - Widths are clamped when applied and never persisted clamped. Only the Details toggle and × write `open`;
 *   a deliberate splitter drag, keyboard resize or pane width button writes a width. Storage failures are tolerated.
 */
import { ArrowLeft, ChevronsLeft, ChevronsRight, X } from "lucide-react";
import { createContext, useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { focusWithoutInteraction } from "@/features/shell/user-interaction";
import { ControlTip } from "@/features/shell/control-tip";
import {
  SPLITTER_LARGE_STEP, clampPaneWidth, defaultPaneLayout, dragWidth, PANE_LAYOUT_KEY, paneBounds, parsePaneLayout, preferredWidth, savedWidth, serializePaneLayout,
  splitterKeyWidth, withSavedWidth, type PaneActivity, type PaneBounds, type PaneLayout,
} from "@/features/scope/details-pane-layout";

function readStored(): PaneLayout {
  try { return parsePaneLayout(localStorage.getItem(PANE_LAYOUT_KEY)); } catch { return defaultPaneLayout; }
}
/** Merge one preference into the stored record; unavailable or full storage is not an error (§3.8). */
function writeStored(update: (layout: PaneLayout) => PaneLayout): boolean {
  try { localStorage.setItem(PANE_LAYOUT_KEY, serializePaneLayout(update(readStored()))); return true; } catch { return false; }
}

export interface DetailsPaneController {
  /** The pane is shown: open, and in the full-width view also explicitly requested in this session. */
  visible: boolean;
  /** The pane is open (docked when it fits). In the full-width view it is shown only once also `presented`. */
  open: boolean;
  /** An explicit request showed the pane in this session and no "Back to grid" or close followed (§3.9). */
  presented: boolean;
  /** Even the activity minimum does not fit beside the grid minimum: the pane is a full-width view (§3.9). */
  fullWidth: boolean;
  activity: PaneActivity;
  width: number;
  bounds: PaneBounds;
  /** Show the pane for an explicit request (row, calculation cell, Details toggle). `persist` only for the toggle. */
  show: (persist?: boolean) => void;
  /** Close the pane. `persist` only for the Details toggle and ×. */
  hide: (persist?: boolean) => void;
  /** "Back to grid" in the full-width view: hides the view for this session without writing storage. */
  back: () => void;
  /** A deliberate resize: applied and written as the current activity's preferred width. */
  resize: (width: number) => void;
  /** Enter or double-click: the saved preferred width (or the default), clamped, without writing storage. */
  restore: () => void;
  /** Transient width while dragging (rAF-throttled); null when not dragging. */
  preview: (width: number | null) => void;
  /** The element that receives the pane (next to the grid column). */
  host: HTMLElement | null;
}

/**
 * The pane controller plus callback refs for the workspace body (whose width decides the bounds) and the host
 * element that receives the pane.
 */
export function useDetailsPaneLayout(activity: PaneActivity = "view", initiallyPresented = false): { pane: DetailsPaneController; attachBody: (element: HTMLElement | null) => void; attachHost: (element: HTMLElement | null) => void } {
  // The pane renders only after client-side project data, so reading storage in the initializer cannot change
  // server-rendered markup. On the server the defaults apply.
  const [stored, setStored] = useState<PaneLayout>(() => typeof window === "undefined" ? defaultPaneLayout : readStored());
  const [open, setOpen] = useState(() => initiallyPresented || stored.open);
  // `stored` mirrors what storage holds (read at start, then successful writes); `current` holds this session's
  // widths per activity. A deliberate resize sets both; a failed write leaves only the session width.
  const [current, setCurrent] = useState<Partial<Record<PaneActivity, number>>>({});
  const [dragging, setDragging] = useState<number | null>(null);
  const [presented, setPresented] = useState(initiallyPresented);
  const [bodyWidth, setBodyWidth] = useState<number | null>(null);
  const [body, setBody] = useState<HTMLElement | null>(null);
  const [host, setHost] = useState<HTMLElement | null>(null);
  useEffect(() => {
    if (!body || typeof ResizeObserver === "undefined") return;
    const measure = () => setBodyWidth(body.clientWidth);
    const observer = new ResizeObserver(measure);
    observer.observe(body); measure();
    return () => observer.disconnect();
  }, [body]);
  const bounds = useMemo(() => paneBounds(activity, bodyWidth ?? 1440), [activity, bodyWidth]);
  const fullWidth = bodyWidth !== null && !bounds.fits;
  const preferred = current[activity] ?? preferredWidth(stored, activity);
  const width = clampPaneWidth(dragging ?? preferred, bounds);
  const show = useCallback((persist = false) => {
    setOpen(true); setPresented(true);
    if (persist) writeStored(layout => ({ ...layout, open: true }));
  }, []);
  const hide = useCallback((persist = false) => {
    setOpen(false); setPresented(false);
    if (persist) writeStored(layout => ({ ...layout, open: false }));
  }, []);
  const back = useCallback(() => setPresented(false), []);
  const resize = useCallback((next: number) => {
    const chosen = Math.round(next);
    setCurrent(widths => ({ ...widths, [activity]: chosen }));
    if (writeStored(layout => withSavedWidth(layout, activity, chosen))) setStored(layout => withSavedWidth(layout, activity, chosen));
  }, [activity]);
  const restore = useCallback(() => {
    setCurrent(widths => ({ ...widths, [activity]: savedWidth(stored, activity) ?? preferredWidth(defaultPaneLayout, activity) }));
  }, [activity, stored]);
  const pane = useMemo<DetailsPaneController>(() => ({
    visible: open && (!fullWidth || presented), open, presented, fullWidth, activity, width, bounds,
    show, hide, back, resize, restore, preview: setDragging, host,
  }), [open, fullWidth, presented, activity, width, bounds, show, hide, back, resize, restore, host]);
  return { pane, attachBody: setBody, attachHost: setHost };
}

const DetailsPaneContext = createContext<DetailsPaneController | null>(null);
export function DetailsPaneProvider({ pane, children }: { pane: DetailsPaneController; children: ReactNode }) {
  return <DetailsPaneContext.Provider value={pane}>{children}</DetailsPaneContext.Provider>;
}
export function useDetailsPane() {
  const pane = useContext(DetailsPaneContext);
  if (!pane) throw new Error("useDetailsPane requires DetailsPaneProvider.");
  return pane;
}

/**
 * Renders the pane next to the grid column while it is visible. `explicit` content (Baselines: Baseline details
 * and Contributions) is shown whenever it is rendered, independent of the Scope pane's open state, which it never
 * changes (ADR-075 §3.5: Baselines shows only those activities).
 */
export function DetailsPanePortal({ explicit = false, children }: { explicit?: boolean; children: ReactNode }) {
  const pane = useDetailsPane();
  return (explicit || pane.visible) && pane.host ? createPortal(children, pane.host) : null;
}

function Splitter({ pane }: { pane: DetailsPaneController }) {
  const drag = useRef<{ pointer: number; startX: number; startWidth: number; x: number; frame: number | null; moved: boolean; body: Element | null } | null>(null);
  const finish = (element: HTMLElement, commit: boolean) => {
    const state = drag.current;
    if (!state) return;
    drag.current = null;
    if (state.frame !== null) cancelAnimationFrame(state.frame);
    if (element.hasPointerCapture(state.pointer)) element.releasePointerCapture(state.pointer);
    state.body?.removeAttribute("data-resizing");
    pane.preview(null);
    // Only a drag that moved writes a preference; a plain click or double-click does not.
    if (commit && state.moved) pane.resize(dragWidth(state.startWidth, state.startX, state.x, pane.bounds));
  };
  // Unmounted mid-drag (the pane closed or switched to full width): never leave the resize cursor or a preview width.
  const { preview } = pane;
  useEffect(() => () => {
    const state = drag.current;
    if (!state) return;
    drag.current = null;
    if (state.frame !== null) cancelAnimationFrame(state.frame);
    state.body?.removeAttribute("data-resizing");
    preview(null);
  }, [preview]);
  const keyboard = (event: KeyboardEvent<HTMLDivElement>) => {
    // Escape during a pointer drag cancels the drag; handled here, it does not reach the pane's close-on-Escape.
    if (event.key === "Escape" && drag.current) { event.preventDefault(); finish(event.currentTarget, false); return; }
    if (event.key === "Enter") { event.preventDefault(); pane.restore(); return; }
    const next = splitterKeyWidth(event.key, event.shiftKey, pane.width, pane.bounds);
    if (next === null) return;
    event.preventDefault();
    pane.resize(next);
  };
  return <div className="details-splitter" role="separator" tabIndex={0} aria-orientation="vertical" aria-label="Resize details pane" aria-controls="details-pane"
    aria-valuenow={pane.width} aria-valuemin={pane.bounds.min} aria-valuemax={pane.bounds.max} aria-valuetext={`${pane.width} pixels`}
    onKeyDown={keyboard} onDoubleClick={() => pane.restore()}
    onPointerDown={(event: PointerEvent<HTMLDivElement>) => {
      if (event.button !== 0 || drag.current) return;
      event.preventDefault();
      event.currentTarget.setPointerCapture(event.pointerId);
      event.currentTarget.focus({ preventScroll: true });
      const body = event.currentTarget.closest(".workspace-body");
      body?.setAttribute("data-resizing", "");
      drag.current = { pointer: event.pointerId, startX: event.clientX, startWidth: pane.width, x: event.clientX, frame: null, moved: false, body };
    }}
    onPointerMove={event => {
      const state = drag.current;
      if (!state || event.pointerId !== state.pointer) return;
      state.x = event.clientX;
      if (state.x !== state.startX) state.moved = true;
      // One layout update per frame protects D-092's ResizeObserver work on large grids.
      if (state.frame === null) state.frame = requestAnimationFrame(() => {
        if (drag.current !== state) return;
        state.frame = null;
        pane.preview(dragWidth(state.startWidth, state.startX, state.x, pane.bounds));
      });
    }}
    onPointerUp={event => finish(event.currentTarget, true)}
    onPointerCancel={event => finish(event.currentTarget, false)}
    onLostPointerCapture={event => finish(event.currentTarget, true)} />;
}

/**
 * The pane landmark. It never traps focus. Escape closes it only while focus is inside it and no inner layer
 * (field help, a menu, the tour) handled the key first (ADR-075 §5.4).
 */
export function DetailsPaneFrame({ onClose, onBack, onEscape, closeLabel = "Close details", children }: {
  onClose: () => void; onBack: () => void; onEscape: () => void;
  /** The ×'s accessible name and tooltip; Contributions keeps "Close contributions". */
  closeLabel?: string;
  children: ReactNode;
}) {
  const pane = useDetailsPane();
  const widthHintId = useId();
  const section = useRef<HTMLElement>(null);
  const lastFocus = useRef<Element | null>(null);
  // The previous render's full-width state (false before the first render, so opening straight into the full-width
  // view counts as a switch) and the element that had focus then.
  const wasFullWidth = useRef(false);
  const seenFocus = useRef<Element | null>(null);
  const rescueFocus = (switched: boolean, active: Element | null, previous: Element | null) => {
    // Content replaced under focus (for example the item became unavailable): keep focus in the pane. Only a
    // removed focused element counts; a click elsewhere on the page never pulls focus back into the pane.
    if (lastFocus.current && !lastFocus.current.isConnected && active === document.body) {
      lastFocus.current = null;
      const element = section.current;
      focusWithoutInteraction(element?.querySelector<HTMLElement>(".details-pane__footer button:not(:disabled)") ?? element?.querySelector<HTMLElement>(".details-pane__bar button:last-child"));
      return;
    }
    // The full-width view hides the grid column (Details toggle at a narrow window, or a resize while the grid had
    // focus): focus that was there moves to the active pane tab, or Back to grid without a selection (§3.9). It is a
    // rescue, never a pull: only on the switch into the full-width view, for focus left on a hidden control, or when
    // the control focused at the previous render was hidden or removed since. Focus on the page body after a click
    // on blank space stays where the user put it (R2 review 4).
    if (!pane.fullWidth || !section.current) return;
    const unseen = (element: Element) => !element.isConnected || (element instanceof HTMLElement && !element.closest("dialog") && !element.getClientRects().length);
    const onBody = !active || active === document.body;
    const hidden = onBody ? switched || (previous !== null && unseen(previous)) : unseen(active);
    if (hidden) focusWithoutInteraction(section.current.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]') ?? section.current.querySelector<HTMLElement>(".details-pane__back"));
  };
  useLayoutEffect(() => {
    const switched = pane.fullWidth && !wasFullWidth.current;
    wasFullWidth.current = pane.fullWidth;
    const active = document.activeElement;
    const previous = seenFocus.current;
    rescueFocus(switched, active, previous);
    // Recorded after any rescue, so the next render compares against where focus actually is now.
    seenFocus.current = document.activeElement && document.activeElement !== document.body ? document.activeElement : null;
  });
  // The splitter is the section's first child (a11y audit F-6): it belongs to the Details landmark, keeps its place
  // first in the pane's Tab order and is drawn over the pane's left edge. F6 and the focus rescue skip it.
  return (
    <section ref={section} id="details-pane" className="details-pane" aria-label="Details" data-region="pane" data-full={pane.fullWidth || undefined}
      style={pane.fullWidth ? undefined : { width: pane.width }}
      onFocus={event => { lastFocus.current = event.target; }}
      onBlur={event => { if (event.relatedTarget instanceof Node && !event.currentTarget.contains(event.relatedTarget)) lastFocus.current = null; }}
      onKeyDown={event => {
        if (event.key !== "Escape" || event.defaultPrevented) return;
        event.preventDefault();
        onEscape();
      }}>
      {pane.fullWidth ? null : <Splitter pane={pane} />}
      <div className="details-pane__bar">
        {pane.fullWidth ? <button type="button" className="tool-button details-pane__back" onClick={onBack}><ArrowLeft size={14} aria-hidden="true" />Back to grid</button>
          : <span className="details-pane__label" aria-hidden="true">Details</span>}
        {!pane.fullWidth ? <>
          <span hidden id={`${widthHintId}-min`}>Minimum width for this activity</span>
          <span hidden id={`${widthHintId}-max`}>Maximum width</span>
          <button type="button" className="icon-button has-tip" aria-label="Narrow details pane"
            aria-disabled={pane.width <= pane.bounds.min} aria-describedby={pane.width <= pane.bounds.min ? `${widthHintId}-min` : undefined}
            onClick={() => { if (pane.width > pane.bounds.min) pane.resize(clampPaneWidth(pane.width - SPLITTER_LARGE_STEP, pane.bounds)); }}><ChevronsRight size={16} aria-hidden="true" /><ControlTip align="end" text={pane.width <= pane.bounds.min ? "Narrow details pane · minimum width for this activity" : "Narrow details pane"} /></button>
          <button type="button" className="icon-button has-tip" aria-label="Widen details pane"
            aria-disabled={pane.width >= pane.bounds.max} aria-describedby={pane.width >= pane.bounds.max ? `${widthHintId}-max` : undefined}
            onClick={() => { if (pane.width < pane.bounds.max) pane.resize(clampPaneWidth(pane.width + SPLITTER_LARGE_STEP, pane.bounds)); }}><ChevronsLeft size={16} aria-hidden="true" /><ControlTip align="end" text={pane.width >= pane.bounds.max ? "Widen details pane · maximum width" : "Widen details pane"} /></button>
        </> : null}
        <button type="button" className="icon-button has-tip" aria-label={closeLabel} onClick={onClose}><X size={16} aria-hidden="true" /><ControlTip align="end" text={closeLabel} /></button>
      </div>
      {children}
    </section>
  );
}

/** Pane content without a selected item, or for a removed one (ADR-075 §3.4). */
export function DetailsPaneMessage({ title, children, onClose, busy = false }: { title: string; children: ReactNode; onClose?: () => void; busy?: boolean }) {
  return <>
    <div className="details-pane__scroll details-pane__state" role="status" aria-busy={busy || undefined}>
      <h2>{title}</h2>
      {children}
    </div>
    {onClose ? <footer className="details-pane__footer dialog-workflow-footer"><button type="button" className="tool-button" onClick={onClose}>Close</button></footer> : null}
  </>;
}
