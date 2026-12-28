"use client";
import { useCallback, useEffect, useRef, type ReactNode } from "react";

/**
 * A disclosure whose panel is shown in the top layer (native Popover API, D-137 slice 7 review fix). Beside the
 * docked details pane the summary bar scrolls sideways, and an absolutely positioned panel inside it would be
 * clipped. The panel stays in DOM order, so Tab moves from the summary into it as before. Without the Popover
 * API the panel keeps its absolute position.
 */
export function TopLayerDetails({ className, panelClassName, summary, label, children }: {
  className: string; panelClassName: string; summary: ReactNode; label: string; children: ReactNode;
}) {
  const details = useRef<HTMLDetailsElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const place = useCallback(() => {
    const anchor = details.current?.querySelector("summary"), element = panel.current;
    if (!anchor || !element || !element.matches(":popover-open")) return;
    const box = anchor.getBoundingClientRect(), edge = 8;
    const width = element.offsetWidth, height = element.offsetHeight;
    element.style.left = `${Math.max(edge, Math.min(box.left, innerWidth - width - edge))}px`;
    const below = box.bottom + 4;
    element.style.top = `${below + height <= innerHeight - edge ? below : Math.max(edge, box.top - height - 4)}px`;
  }, []);
  const toggle = () => {
    const element = panel.current;
    if (!element || typeof element.showPopover !== "function") return;
    if (details.current?.open) { if (!element.matches(":popover-open")) element.showPopover(); place(); }
    else if (element.matches(":popover-open")) element.hidePopover();
  };
  useEffect(() => {
    window.addEventListener("resize", place);
    document.addEventListener("scroll", place, true);
    return () => { window.removeEventListener("resize", place); document.removeEventListener("scroll", place, true); };
  }, [place]);
  return <details ref={details} className={className} onToggle={toggle}>{summary}
    <div ref={panel} className={panelClassName} popover="manual" role="region" aria-label={label} tabIndex={0}>{children}</div>
  </details>;
}
