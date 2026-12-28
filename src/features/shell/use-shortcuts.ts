"use client";

import { createContext, createElement, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useShortcuts } from "@/features/help/shortcuts-preference";
import { findShortcut, shouldIgnore, type EntryScope, type ShortcutAvailability, type ShortcutId } from "./shortcuts";

type Actions = Partial<Record<ShortcutId, () => void>>;
type Registration = { actions: Actions; context: ShortcutAvailability };
const Registrations = createContext<Map<symbol, Registration> | null>(null);
function entryScopes(node: EventTarget | null): EntryScope[] {
  const result: EntryScope[] = [];
  for (let element = node instanceof Element ? node : null; element; element = element.parentElement) {
    result.push({ tag: element.tagName.toLowerCase(), type: element.getAttribute("type")?.toLowerCase(),
      contentEditable: element.hasAttribute("contenteditable"), role: element.getAttribute("role") });
  }
  return result;
}

/** One document bubble listener; component key handlers and Escape layers run first. */
export function ShortcutsProvider({ editorOpen, children }: { editorOpen: boolean; children: ReactNode }) {
  const enabled = useShortcuts();
  const [registrations] = useState(() => new Map<symbol, Registration>());
  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      if (shouldIgnore(event, { enabled, editorOpen,
        entryScopes: [...entryScopes(event.target), ...entryScopes(document.activeElement)],
        modalOpen: !!document.querySelector("dialog:modal"),
        menuOpen: !!document.querySelector(".app-menu__popup:popover-open"),
        filterOpen: !!document.querySelector(".filter-panel:popover-open"),
        projectSwitcherOpen: !!document.querySelector(".project-switcher__popup"),
        fieldHelpOpen: !!document.querySelector(".field-help-bubble"),
        tourOpen: !!document.querySelector("[data-tour-overlay]"),
      })) return;
      const shortcut = findShortcut(event);
      if (!shortcut) return;
      for (const { actions, context } of registrations.values()) {
        const run = actions[shortcut.id];
        if (run && shortcut.available(context)) { event.preventDefault(); run(); return; }
      }
    };
    document.addEventListener("keydown", keydown);
    return () => document.removeEventListener("keydown", keydown);
  }, [enabled, editorOpen, registrations]);
  return createElement(Registrations.Provider, { value: registrations }, children);
}

/** Keep the current visible-control handlers and availability together, including during refreshes. */
export function useShortcutActions(actions: Actions, context: ShortcutAvailability = {}) {
  const registrations = useContext(Registrations);
  const id = useRef(Symbol());
  useLayoutEffect(() => {
    const key = id.current;
    registrations?.set(key, { actions, context });
    return () => { registrations?.delete(key); };
  });
}
