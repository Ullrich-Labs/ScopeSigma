"use client";
import { useEffect } from "react";
import { isShellRegion, nextRegion, type ShellRegion } from "@/features/shell/region-cycle";

const focusable = 'button:not(:disabled), [href], input:not(:disabled):not([type="hidden"]), select:not(:disabled), textarea:not(:disabled), summary, [tabindex]:not([tabindex="-1"])';

function shown(element: HTMLElement) {
  return element.getClientRects().length > 0 && getComputedStyle(element).visibility !== "hidden" && !element.closest("[inert]");
}

/** Where F6 puts focus inside a region: its roving stop, selected tab or first control, else the region itself. */
function focusTarget(region: HTMLElement): HTMLElement | null {
  const preferred = region.querySelector<HTMLElement>('[role="row"][tabindex="0"], [role="gridcell"][tabindex="0"], th[tabindex="0"], [role="tab"][aria-selected="true"]');
  if (preferred && shown(preferred)) return preferred;
  // A resize separator (the details splitter) is never a region's entry point (a11y audit F-6).
  const first = Array.from(region.querySelectorAll<HTMLElement>(focusable)).find(element => shown(element) && element.getAttribute("role") !== "separator");
  if (first) return first;
  // A region without controls (status bar, a message stack with text only) still takes focus when it has content.
  return region.getBoundingClientRect().height > 0 && region.textContent?.trim() ? region : null;
}

function regions() {
  const found = new Map<ShellRegion, HTMLElement>();
  for (const element of document.querySelectorAll<HTMLElement>("[data-region]")) {
    const name = element.dataset.region;
    if (isShellRegion(name) && !found.has(name) && shown(element) && focusTarget(element)) found.set(name, element);
  }
  return found;
}

/**
 * Page-level F6 / Shift+F6 cycling between the shell regions (ADR-075 §5.8). It does nothing while a modal
 * dialog is open (native focus confinement applies) and it never handles Escape.
 */
export function useRegionCycle() {
  useEffect(() => {
    const cycle = (event: KeyboardEvent) => {
      if (event.key !== "F6" || event.altKey || event.ctrlKey || event.metaKey || event.defaultPrevented) return;
      if (document.querySelector("dialog:modal")) return;
      const available = regions();
      const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      const holder = active?.closest<HTMLElement>("[data-region]")?.dataset.region;
      const current = isShellRegion(holder) ? holder : null;
      const next = nextRegion([...available.keys()], current, event.shiftKey);
      if (!next) return;
      const target = focusTarget(available.get(next)!);
      if (!target) return;
      event.preventDefault();
      if (target === available.get(next) && !target.hasAttribute("tabindex")) target.tabIndex = -1;
      target.focus();
    };
    document.addEventListener("keydown", cycle);
    return () => document.removeEventListener("keydown", cycle);
  }, []);
}

