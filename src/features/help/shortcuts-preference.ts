"use client";

import { useSyncExternalStore } from "react";

export const shortcutsStorageKey = "scopesigma.shortcuts.v1";
const changed = "scopesigma:shortcuts-changed";
let volatilePreference: boolean | undefined;
export function parseShortcuts(value: string | null): boolean { return value !== "off"; }
export function getShortcuts(): boolean {
  if (volatilePreference !== undefined) return volatilePreference;
  try { return parseShortcuts(window.localStorage.getItem(shortcutsStorageKey)); } catch { return true; }
}
export function setShortcuts(enabled: boolean) {
  volatilePreference = undefined;
  try { window.localStorage.setItem(shortcutsStorageKey, enabled ? "on" : "off"); } catch { volatilePreference = enabled; }
  window.dispatchEvent(new Event(changed));
}
export function subscribeShortcuts(onChange: () => void) {
  const storage = (event: StorageEvent) => {
    if (event.key === shortcutsStorageKey || event.key === null) { volatilePreference = undefined; onChange(); }
  };
  window.addEventListener("storage", storage);
  window.addEventListener(changed, onChange);
  return () => { window.removeEventListener("storage", storage); window.removeEventListener(changed, onChange); };
}
export function useShortcuts() { return useSyncExternalStore(subscribeShortcuts, getShortcuts, () => true); }
