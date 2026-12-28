"use client";
import { useEffect } from "react";

/**
 * The visible name of an icon-only control (#768), shown on hover and on keyboard focus (`.has-tip` on the control,
 * which is its positioning context). The tip is hidden from assistive technology. The control supplies its own
 * accessible name through text content or `aria-label`. Escape hides every tip without moving focus or the pointer
 * (WCAG 1.4.13) and leaves the key available to menus, editors and the pane. Moving focus or the pointer to another
 * control shows tips again.
 */
let installed = 0;
function dismiss(event: KeyboardEvent) { if (event.key === "Escape") document.documentElement.dataset.tipsDismissed = ""; }
function restore() { if ("tipsDismissed" in document.documentElement.dataset) delete document.documentElement.dataset.tipsDismissed; }
function restoreOnEnter(event: PointerEvent) { if (event.target instanceof Element && event.target.closest(".has-tip")) restore(); }

export function ControlTip({ text, align = "start" }: { text: string; align?: "start" | "end" }) {
  useEffect(() => {
    if (installed++ === 0) {
      document.addEventListener("keydown", dismiss);
      document.addEventListener("focusin", restore);
      document.addEventListener("pointerover", restoreOnEnter);
    }
    return () => {
      if (--installed === 0) {
        document.removeEventListener("keydown", dismiss);
        document.removeEventListener("focusin", restore);
        document.removeEventListener("pointerover", restoreOnEnter);
        restore();
      }
    };
  }, []);
  return <span className="control-tip" data-align={align} aria-hidden="true">{text}</span>;
}
