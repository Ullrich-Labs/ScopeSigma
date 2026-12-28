"use client";
import { useEffect, useRef, type ReactNode } from "react";
import { useOverflows } from "@/features/shell/shell-slots";

/**
 * The shell message stack under the tabs (D-137 / ADR-075), a labelled region:
 * - the lead (the amber editing bar in Edit) and the pinned slot (incomplete-totals warning) always
 *   stay visible;
 * - the shell's own messages, then the view's, sit in a height-capped area that scrolls internally,
 *   so concurrent messages never take the grid's minimum height. On short viewports the pinned
 *   warning and the scrolling area share one row (globals.css). An overflowing area is a keyboard
 *   stop so its hidden messages can be scrolled into view.
 * - error bars lead the scrolling area (the view's errors slot, then the shell's errors), and a newly shown
 *   error scrolls the area back to its start, so an error is never hidden behind an info bar (R1 follow-up c).
 */
export function MessageStack({ pinnedTarget, errorTarget, viewTarget, lead, children }: {
  pinnedTarget: (element: HTMLDivElement | null) => void; errorTarget: (element: HTMLDivElement | null) => void; viewTarget: (element: HTMLDivElement | null) => void;
  /** Always visible before the pinned slot: the amber editing bar while Edit is active (slice 3). */
  lead?: ReactNode;
  children: ReactNode;
}) {
  const scroll = useRef<HTMLDivElement>(null);
  const overflows = useOverflows(scroll);
  useEffect(() => {
    const element = scroll.current;
    if (!element || typeof MutationObserver === "undefined") return;
    const errors = () => element.querySelectorAll(".message-bar--error:not(.message-bar--empty)").length;
    let count = errors();
    const observer = new MutationObserver(() => {
      const next = errors();
      if (next > count) element.scrollTop = 0;
      count = next;
    });
    observer.observe(element, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, []);
  return <section className="message-stack" aria-label="Messages" data-region="messages">
    {lead}
    <div className="message-stack__row">
      <div className="message-stack__pinned" ref={pinnedTarget} />
      <div className="message-stack__scroll" ref={scroll} tabIndex={overflows ? 0 : undefined} aria-label={overflows ? "More messages, scroll to read" : undefined}
        role={overflows ? "group" : undefined}>
        <div className="message-stack__errors" ref={errorTarget} />
        {children}
        <div className="message-stack__view" ref={viewTarget} />
      </div>
    </div>
  </section>;
}
