"use client";

import { useSyncExternalStore } from "react";

export const fieldHelpStorageKey = "scopesigma.fieldHelp.v1";
const changed = "scopesigma:field-help-changed";
let volatilePreference: boolean | undefined;
export function parseFieldHelp(value: string | null): boolean { return value !== "off"; }
export function getFieldHelp(): boolean {
  if (volatilePreference !== undefined) return volatilePreference;
  try { return parseFieldHelp(window.localStorage.getItem(fieldHelpStorageKey)); } catch { return true; }
}
export function setFieldHelp(enabled: boolean) {
  volatilePreference = undefined;
  try { window.localStorage.setItem(fieldHelpStorageKey, enabled ? "on" : "off"); } catch { volatilePreference = enabled; }
  window.dispatchEvent(new Event(changed));
}
export function subscribeFieldHelp(onChange: () => void) {
  const storage = (event: StorageEvent) => {
    if (event.key === fieldHelpStorageKey || event.key === null) { volatilePreference = undefined; onChange(); }
  };
  window.addEventListener("storage", storage);
  window.addEventListener(changed, onChange);
  return () => { window.removeEventListener("storage", storage); window.removeEventListener(changed, onChange); };
}
export function useFieldHelp() { return useSyncExternalStore(subscribeFieldHelp, getFieldHelp, () => true); }
