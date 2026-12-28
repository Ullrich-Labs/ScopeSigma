"use client";
import { useEffect, useState, useSyncExternalStore } from "react";
import { diagnosticsStatus, subscribeDiagnosticsStatus } from "./capture";
import { restartWithin24h } from "./diagnostics-format";
export const restartDismissedKey = "scopesigma.diagnostics.restart-dismissed.v1";
const changed = "scopesigma:restart-dismissed";
let volatileDismissed: string | undefined;
let rememberedDismissed: string | null = null;
function getDismissed() {
  if (volatileDismissed !== undefined) return volatileDismissed;
  try { return rememberedDismissed = localStorage.getItem(restartDismissedKey); } catch { return rememberedDismissed; }
}
function subscribe(listener: () => void) {
  window.addEventListener(changed, listener);
  window.addEventListener("storage", listener);
  return () => { window.removeEventListener(changed, listener); window.removeEventListener("storage", listener); };
}
export function useRestartDismissal() {
  const dismissed = useSyncExternalStore(subscribe, getDismissed, () => null);
  const dismiss = (at: string) => {
    rememberedDismissed = at;
    volatileDismissed = undefined;
    try { localStorage.setItem(restartDismissedKey, at); } catch { volatileDismissed = at; }
    window.dispatchEvent(new Event(changed));
  };
  return { dismissed, dismiss };
}
/** Reads capture's shared status poll (one read per tab per minute and on window focus, ADR-087 decision 7). */
export function useDatabaseRestart() {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), 60_000); return () => clearInterval(timer); }, []);
  const status = useSyncExternalStore(subscribeDiagnosticsStatus, diagnosticsStatus, () => undefined);
  return { at: restartWithin24h(status, now) };
}
