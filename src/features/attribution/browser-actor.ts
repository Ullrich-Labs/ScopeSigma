import { isEntraBrowser } from "@/features/auth/client-session";
import { browserProfileSchema, localProfileSchema, type BrowserProfile, type LocalProfile } from "@/contracts/local-attribution";

export const actorStorageKey = "scopesigma:local-actor";
let current: BrowserProfile | null | undefined;
const listeners = new Set<() => void>();

function readStoredActor(): BrowserProfile | null {
  try {
    const stored: unknown = JSON.parse(window.localStorage.getItem(actorStorageKey) ?? "null");
    const result = browserProfileSchema.safeParse(stored);
    return result.success ? result.data : null;
  } catch { return null; }
}
export function getBrowserActor(): BrowserProfile | null {
  if (typeof window === "undefined") return null;
  if (current === undefined) current = readStoredActor();
  return current;
}
function notify() { listeners.forEach(listener => listener()); }
function onStorage(event: StorageEvent) {
  if (event.key === actorStorageKey || event.key === null) { current = readStoredActor(); notify(); }
}
export function subscribeBrowserActor(listener: () => void) {
  if (!listeners.size) window.addEventListener("storage", onStorage);
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (!listeners.size) window.removeEventListener("storage", onStorage);
  };
}
export function setBrowserProfile(value: LocalProfile): void {
  const profile = localProfileSchema.parse(value);
  const previous = getBrowserActor();
  if (profile.displayName === previous?.displayName && profile.email === previous.email && profile.initials === previous.initials) return;
  // A changed name gets a new key; earlier history keeps the recorded name.
  current = { ...profile, actorKey: previous?.displayName === profile.displayName ? previous.actorKey : crypto.randomUUID() };
  try { window.localStorage.setItem(actorStorageKey, JSON.stringify(current)); }
  catch { /* In-memory attribution remains usable when browser storage is blocked. */ }
  notify();
}
export function getWriteActorKey(): string | null {
  return isEntraBrowser() ? document.documentElement.dataset.sessionUser ?? null : getBrowserActor()?.actorKey ?? null;
}
export function browserActorHeaders(): Record<string, string> {
  if (isEntraBrowser()) return {};
  const actor = getBrowserActor();
  return actor ? { "X-ScopeSigma-Actor-Key": actor.actorKey, "X-ScopeSigma-Actor-Name": encodeURIComponent(actor.displayName) } : {};
}
