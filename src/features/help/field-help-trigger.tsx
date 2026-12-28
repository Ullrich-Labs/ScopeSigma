"use client";

import { CircleHelp } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { columnFieldHelp, fieldHelp, type FieldHelpId } from "./field-help";
import { placeFieldHelp } from "./field-help-placement";
import { useFieldHelp } from "./help-preference";

export function FieldHelp({ id, label, inHeader = false }: { id: FieldHelpId; label?: string; inHeader?: boolean }) {
  const enabled = useFieldHelp();
  if (!enabled) return null;
  const entry = inHeader ? columnFieldHelp(id) : fieldHelp[id];
  const title = label ?? entry.title;
  return <HelpTooltip className="field-help-trigger" label={inHeader ? `Help: ${title}` : undefined}
    trigger={<><CircleHelp size={14} aria-hidden="true" />{!inHeader && <span className="sr-only">Help: {title}</span>}</>}>
    <strong>{inHeader ? title : entry.title}</strong>
    <dl><dt>What it is</dt><dd>{entry.meaning}</dd><dt>Expected input</dt><dd>{entry.expectedInput}</dd><dt>Example</dt><dd>{entry.example}</dd></dl>
  </HelpTooltip>;
}

export function HelpTooltip({ className, label, trigger: triggerContent, children, inline = false }: {
  className: string; label?: string; trigger: ReactNode; children: ReactNode; inline?: boolean;
}) {
  const bubbleId = useId();
  const Bubble = inline ? "span" : "div";
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null), bubble = useRef<HTMLElement>(null);
  const openedBy = useRef<"hover" | "focus" | "press" | null>(null);
  const leaveTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const cancelLeave = () => { clearTimeout(leaveTimer.current); };
  const close = () => { cancelLeave(); openedBy.current = null; setOpen(false); };
  const show = (source: NonNullable<typeof openedBy.current>) => {
    cancelLeave();
    // Hovering an already focused/clicked trigger must not turn it into hover-only help.
    if (source !== "hover" || !openedBy.current) openedBy.current = source;
    setOpen(true);
  };
  const leave = () => {
    cancelLeave();
    leaveTimer.current = setTimeout(() => {
      if (document.activeElement === trigger.current || bubble.current?.contains(document.activeElement)) return;
      if (openedBy.current === "hover") { openedBy.current = null; setOpen(false); }
    }, 160);
  };
  useEffect(() => () => clearTimeout(leaveTimer.current), []);
  useLayoutEffect(() => {
    if (!open || !trigger.current || !bubble.current) return;
    const button = trigger.current, tooltip = bubble.current;
    // Native popovers enter the top layer even inside a scrolling modal dialog.
    // Older browsers still render positioned help without the Popover API.
    const nativePopover = typeof tooltip.showPopover === "function";
    if (nativePopover) tooltip.showPopover();
    else tooltip.removeAttribute("popover");
    const place = () => {
      // Measure the bubble's natural height: a cap from the previous placement must not shrink it.
      tooltip.style.maxHeight = "";
      const placement = placeFieldHelp(button.getBoundingClientRect(), tooltip.getBoundingClientRect(), { width: window.innerWidth, height: window.innerHeight });
      tooltip.style.left = `${placement.left}px`;
      tooltip.style.top = `${placement.top}px`;
      tooltip.style.maxHeight = placement.maxHeight === null ? "" : `${placement.maxHeight}px`;
    };
    place();
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault(); event.stopPropagation(); clearTimeout(leaveTimer.current); openedBy.current = null; setOpen(false);
      // Window capture runs before the tour's document capture and dialog cancel.
      // Focus stays where it was, including an editor input under hovered help.
    };
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !button.contains(event.target) && !tooltip.contains(event.target)) {
        clearTimeout(leaveTimer.current); openedBy.current = null; setOpen(false);
      }
    };
    window.addEventListener("resize", place);
    document.addEventListener("scroll", place, true);
    window.addEventListener("keydown", escape, true);
    document.addEventListener("pointerdown", outside, true);
    return () => {
      if (nativePopover && tooltip.matches(":popover-open")) tooltip.hidePopover();
      window.removeEventListener("resize", place);
      document.removeEventListener("scroll", place, true);
      window.removeEventListener("keydown", escape, true);
      document.removeEventListener("pointerdown", outside, true);
    };
  }, [open]);
  // Native button text keeps form-label queries unambiguous. Header names use
  // aria-label so their text content remains the column label alone.
  return <>
    <button ref={trigger} type="button" className={className} aria-label={label} aria-describedby={open ? bubbleId : undefined}
      onPointerEnter={event => { if (event.pointerType !== "touch") show("hover"); }} onPointerLeave={event => { if (event.pointerType !== "touch") leave(); }} onFocus={() => show("focus")}
      onBlur={event => { if (!(event.relatedTarget instanceof Node && bubble.current?.contains(event.relatedTarget))) close(); }}
      onPointerDown={event => event.stopPropagation()} onMouseDown={event => event.stopPropagation()} onTouchStart={event => event.stopPropagation()}
      onClick={event => { event.stopPropagation(); show("press"); }}>{triggerContent}</button>
    {open ? <Bubble ref={element => { bubble.current = element; }} id={bubbleId} role="tooltip" tabIndex={-1} popover="manual" className="field-help-bubble" onPointerEnter={cancelLeave} onPointerLeave={leave}
      onBlur={event => { if (event.relatedTarget !== trigger.current && !(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))) close(); }}>
      {children}
    </Bubble> : null}
  </>;
}
