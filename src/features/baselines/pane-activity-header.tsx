"use client";
import { useLayoutEffect, useRef, type ReactNode } from "react";
import { useOverflows } from "@/features/shell/shell-slots";

/**
 * The fixed header of a Baselines pane activity (eyebrow + h2), with the heading focused when the activity opens.
 * A long heading (a hierarchy summary names its full ancestor path; a baseline name may be 300 characters) is capped
 * at two lines so the scrolling body and the fixed D-135 footer stay visible at 1280×720. The heading keeps its full
 * text as its accessible name; while it is cut, `fullTitle` repeats the complete text at the top of the scrolling
 * body for sighted users (hidden there from assistive technology, which already reads the full heading).
 */
export function usePaneActivityHeader({ eyebrow, id, title, focusKey }: { eyebrow: string; id: string; title: ReactNode; focusKey?: unknown }) {
  const heading = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => { heading.current?.focus({ preventScroll: true }); }, [focusKey]);
  const cut = useOverflows(heading);
  return {
    header: <header className="pane-activity__header"><p className="pane-activity__eyebrow">{eyebrow}</p>
      <h2 id={id} ref={heading} tabIndex={-1} className="pane-activity__title">{title}</h2></header>,
    fullTitle: cut ? <p className="pane-activity__full-title" aria-hidden="true">{title}</p> : null,
  };
}
