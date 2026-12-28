"use client";
import { createContext, useCallback, useContext, useEffect, useId, useLayoutEffect, useRef, useState, type AnchorHTMLAttributes, type ButtonHTMLAttributes, type KeyboardEvent, type ReactNode, type RefObject } from "react";

/** Closes the menu, returns focus to its trigger, then runs `after` (for example opening a retained modal). */
export type CloseMenu = (after?: () => void) => void;

const CloseMenuContext = createContext<CloseMenu>(after => after?.());

/** A menu item button. Selecting it closes the menu (focus returns to the trigger) and then runs `onSelect`. */
export function MenuItem({ onSelect, keepOpen = false, className = "app-menu__item", ...props }: Omit<ButtonHTMLAttributes<HTMLButtonElement>, "onClick" | "onSelect"> & {
  onSelect?: () => void;
  /** Keep the menu open, for toggles whose new state the user should see. */
  keepOpen?: boolean;
}) {
  const close = useContext(CloseMenuContext);
  return <button type="button" className={className} {...props} onClick={() => { if (keepOpen) onSelect?.(); else close(onSelect); }} />;
}

/** A menu item link, for example a page that opens in a new tab. Following it closes the menu (focus returns to the trigger). */
export function MenuLink({ className = "app-menu__item", ...props }: Omit<AnchorHTMLAttributes<HTMLAnchorElement>, "onClick">) {
  const close = useContext(CloseMenuContext);
  return <a className={className} {...props} onClick={() => close()} />;
}

/**
 * Places an open popup in the top layer at its trigger (slice 13a review A1): right edges aligned like the former
 * `right:0`, then clamped into the viewport with an 8 px margin, below the trigger or, when it does not fit there,
 * above it (or as tall as the larger side, scrolling inside). The top layer escapes scrolling ancestors (the compact
 * content column) that used to clip it, and a trigger at the start of a wrapped toolbar row no longer pushes the
 * popup past the window's left edge.
 */
export function placeMenuPopup(trigger: DOMRect, popup: { width: number; height: number }, viewport: { width: number; height: number }) {
  const edge = 8, gap = 6;
  const clampY = (value: number) => Math.max(edge, Math.min(value, viewport.height - edge));
  const left = Math.max(edge, Math.min(trigger.right - popup.width, viewport.width - popup.width - edge));
  // A trigger scrolled out of view (or a window that shrank under it) anchors at the nearest viewport edge, so the open
  // menu and its focused item never leave the viewport (R3 release review).
  const top = clampY(trigger.top), bottom = clampY(trigger.bottom);
  const below = viewport.height - edge - (bottom + gap), above = top - gap - edge;
  const place = popup.height <= below || below >= above
    ? { top: bottom + gap, maxHeight: Math.max(0, below) }
    : { top: top - gap - popup.height, maxHeight: Math.max(0, above) };
  const shown = Math.min(popup.height, place.maxHeight);
  return { left, top: Math.max(edge, Math.min(place.top, viewport.height - edge - shown)), maxHeight: place.maxHeight };
}

/** Whether an element is inside the viewport and not clipped away by a scrolling ancestor. */
function inView(element: HTMLElement): boolean {
  const rect = element.getBoundingClientRect();
  if (rect.bottom <= 0 || rect.top >= innerHeight || rect.right <= 0 || rect.left >= innerWidth) return false;
  for (let parent = element.parentElement; parent; parent = parent.parentElement) {
    if (getComputedStyle(parent).overflowY === "visible" && getComputedStyle(parent).overflowX === "visible") continue;
    const box = parent.getBoundingClientRect();
    if (rect.bottom <= box.top || rect.top >= box.bottom || rect.right <= box.left || rect.left >= box.right) return false;
  }
  return true;
}

const focusableItems = "button:not(:disabled), input:not(:disabled), a[href]";
/** Focusable menu items in order; a radio group counts once, at its checked radio (its native Tab stop). */
function menuItems(popup: HTMLElement): HTMLElement[] {
  return Array.from(popup.querySelectorAll<HTMLElement>(focusableItems)).filter(item => !(item instanceof HTMLInputElement && item.type === "radio"
    && !item.checked && item.name && popup.querySelector(`input[type="radio"][name="${CSS.escape(item.name)}"]:checked`)));
}

/** Presses and focus in the guided tour card (Next, Skip, Back) leave an open menu open for the next step. */
function insideTour(node: Node): boolean {
  return (node instanceof Element ? node : node.parentElement)?.closest("[data-tour-overlay]") != null;
}

/**
 * One app-bar menu (D-137 / ADR-075): a disclosure button with `aria-expanded` and a labelled group of
 * native buttons and radios. Opening moves focus to the first item; ↑/↓ (and Home/End) move between
 * items, radios keep their native arrow keys; Escape closes and returns focus to the trigger (before the
 * tour's Escape handling); Tab out of the menu or a pointer press outside it closes it, except presses in
 * the guided tour card. A MenuItem that opens a retained modal closes
 * the menu first, so the trigger already holds focus when the modal records its opener, and focus
 * returns to the trigger when the modal closes.
 */
export function AppMenu({ label, triggerLabel, triggerContent, triggerClassName, className, disabled = false, describedBy, triggerRef, leading, groupLabel, children }: {
  /** A leading split-control segment, sharing this menu's blur/outside handling. */
  leading?: (open: () => void) => ReactNode;
  groupLabel?: string;
  /** Name of the menu group, for example "Help". */
  label: string;
  /** Overrides the name from `triggerContent`. The override must include the visible label (WCAG 2.5.3). */
  triggerLabel?: string;
  triggerContent: ReactNode;
  triggerClassName?: string;
  className?: string;
  disabled?: boolean;
  describedBy?: string;
  /** Receives the trigger element, for focus return from flows that outlive the menu (the guided tour). */
  triggerRef?: RefObject<HTMLButtonElement | null>;
  /** Menu content, rendered only while open. Use MenuItem for items that close the menu. */
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const menuId = useId();
  const wrapper = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const close = useCallback<CloseMenu>(after => {
    // Focus returns to the trigger; a trigger the user scrolled out of view while the menu was open is scrolled back
    // into view, so focus never lands on an off-screen control (R3 release review).
    const element = trigger.current;
    element?.focus({ preventScroll: true });
    if (element && !inView(element)) element.scrollIntoView({ block: "nearest", inline: "nearest" });
    setOpen(false);
    after?.();
  }, []);
  // A menu disabled while open (for example on entering Plan) stays closed when it is enabled again.
  if (disabled && open) setOpen(false);
  const shown = open && !disabled;
  useLayoutEffect(() => {
    const element = popup.current, anchor = trigger.current;
    if (!shown || !element || !anchor || typeof element.showPopover !== "function") return;
    element.showPopover();
    const place = () => {
      // The full content height without clearing max-height, which would reset the popup's own scroll position.
      const height = element.scrollHeight + element.offsetHeight - element.clientHeight;
      const box = placeMenuPopup(anchor.getBoundingClientRect(), { width: element.offsetWidth, height }, { width: innerWidth, height: innerHeight });
      Object.assign(element.style, { left: `${box.left}px`, top: `${box.top}px`, maxHeight: `${box.maxHeight}px` });
      // A shorter menu (shrunken window) scrolls its own content so the focused item stays visible; only the popup's own
      // scroll position changes, never the page's.
      const active = document.activeElement;
      if (active instanceof HTMLElement && element.contains(active)) {
        const item = active.getBoundingClientRect(), frame = element.getBoundingClientRect();
        if (item.top < frame.top + element.clientTop) element.scrollTop -= frame.top + element.clientTop - item.top;
        else if (item.bottom > frame.top + element.clientTop + element.clientHeight) element.scrollTop += item.bottom - (frame.top + element.clientTop + element.clientHeight);
      }
    };
    place();
    // Follow the trigger while the page, a scrolling column or the window moves under the open menu (not when the
    // popup itself scrolls to a focused item).
    const scrolled = (event: Event) => { if (event.target !== element) place(); };
    window.addEventListener("resize", place);
    document.addEventListener("scroll", scrolled, true);
    return () => {
      window.removeEventListener("resize", place); document.removeEventListener("scroll", scrolled, true);
      if (element.matches(":popover-open")) element.hidePopover();
    };
  }, [shown]);
  useEffect(() => {
    if (!shown) return;
    if (popup.current) menuItems(popup.current)[0]?.focus({ preventScroll: true });
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !wrapper.current?.contains(event.target) && !insideTour(event.target)) setOpen(false);
    };
    // The innermost open layer handles Escape first (ADR-075 §5.4): a window capture listener runs before
    // the guided tour's document listener, so Escape closes the menu without asking to exit the tour.
    const escape = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault(); event.stopImmediatePropagation();
      close();
    };
    document.addEventListener("pointerdown", outside, true);
    window.addEventListener("keydown", escape, true);
    return () => { document.removeEventListener("pointerdown", outside, true); window.removeEventListener("keydown", escape, true); };
  }, [shown, close]);
  const keyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    // Radios keep their native arrow keys (Home and End still move between menu items).
    if (event.target instanceof HTMLInputElement && event.target.type === "radio" && event.key.startsWith("Arrow")) return;
    const items = popup.current ? menuItems(popup.current) : [];
    if (!items.length) return;
    event.preventDefault();
    const index = items.indexOf(document.activeElement as HTMLElement);
    const next = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1
      : event.key === "ArrowDown" ? (index + 1) % items.length : (index - 1 + items.length) % items.length;
    items[next]?.focus();
  };
  return <div ref={wrapper} role={groupLabel ? "group" : undefined} aria-label={groupLabel} className={`app-menu${className ? ` ${className}` : ""}`}
    onBlur={event => { if (event.relatedTarget instanceof Node && !event.currentTarget.contains(event.relatedTarget) && !insideTour(event.relatedTarget)) setOpen(false); }}>
    {leading?.(() => { if (!disabled) setOpen(true); })}
    <button ref={element => { trigger.current = element; if (triggerRef) triggerRef.current = element; }} type="button" className={`app-menu__trigger${triggerClassName ? ` ${triggerClassName}` : ""}`} aria-label={triggerLabel}
      aria-expanded={shown} aria-controls={shown ? menuId : undefined} aria-describedby={describedBy} disabled={disabled}
      onClick={() => setOpen(value => !value)}
      onKeyDown={event => {
        if (event.key === "ArrowDown" && !shown) { event.preventDefault(); setOpen(true); }
      }}>{triggerContent}</button>
    {shown ? <div ref={popup} id={menuId} className="app-menu__popup" popover="manual" role="group" aria-label={label} onKeyDown={keyDown}>
      <CloseMenuContext.Provider value={close}>{children}</CloseMenuContext.Provider></div> : null}
  </div>;
}
