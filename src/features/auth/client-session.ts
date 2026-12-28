import type { QueryClient } from "@tanstack/react-query";
import { REVIEW_COLUMN_WIDTHS_KEY } from "@/features/scope/column-widths";
import { tourStorageKey } from "@/features/tour/storage-key";

const channelName = "scopesigma-auth";
const signedOut = "signed-out";
const queryClients = new Set<QueryClient>();
let signOutAttempt: { invalidated: boolean } | undefined;
let leavingInvalidSession = false;

export function isEntraBrowser(): boolean {
  return typeof document !== "undefined" && document.documentElement.dataset.signInMode === "entra";
}

export function trackSessionQueries(client: QueryClient) {
  queryClients.add(client);
  return () => { queryClients.delete(client); };
}

function clearSessionData() {
  for (const client of queryClients) client.clear();
  // Tour progress includes a project ID and name. Diagnosis uses a tab session ID.
  try {
    sessionStorage.removeItem(tourStorageKey);
    sessionStorage.removeItem("scopesigma.diagnostics.session");
  } catch { /* Browser storage may be unavailable. */ }
  // Configured calculators can contribute project-specific input and component keys.
  try { localStorage.removeItem(REVIEW_COLUMN_WIDTHS_KEY); }
  catch { /* Browser storage may be unavailable. */ }
}

export function broadcastSignedOut() {
  clearSessionData();
  if (typeof BroadcastChannel !== "undefined") {
    const channel = new BroadcastChannel(channelName);
    channel.postMessage(signedOut);
    channel.close();
  }
}

export function isLeavingInvalidSession() {
  return leavingInvalidSession;
}

function restoreInvalidSession(event: PageTransitionEvent) {
  if (!event.persisted) return;
  leavingInvalidSession = false;
  leaveInvalidSession();
}

function leaveInvalidSession() {
  clearSessionData();
  if (leavingInvalidSession || ["/sign-in", "/signed-out"].includes(location.pathname)) return;
  if (signOutAttempt) {
    signOutAttempt.invalidated = true;
    return;
  }
  // Enforce a fresh load even if browser history restores the old document.
  window.addEventListener("pageshow", restoreInvalidSession);
  leavingInvalidSession = true;
  const query = new URLSearchParams({ returnTo: location.pathname + location.search + location.hash });
  location.replace(`/sign-in?${query}`);
}

export function listenForSignOut() {
  if (typeof BroadcastChannel === "undefined") return;
  const channel = new BroadcastChannel(channelName);
  channel.onmessage = event => {
    if (event.data === signedOut) leaveInvalidSession();
  };
  return () => channel.close();
}

export async function signOut() {
  // A polling request can see the cleared cookie before this POST completes.
  // Keep that 401 from replacing the provider's sign-out navigation.
  const attempt = { invalidated: false };
  signOutAttempt = attempt;
  try {
    const response = await fetch("/api/auth/sign-out", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: "{}",
    });
    if (!response.ok) throw new Error("Could not sign out. Try again.");
    const { endSessionUrl } = await response.json() as { endSessionUrl: string };
    broadcastSignedOut();
    location.assign(endSessionUrl);
  } catch (error) {
    signOutAttempt = undefined;
    if (attempt.invalidated) leaveInvalidSession();
    throw error;
  }
}

export async function redirectIfSignInRequired(response: Response) {
  if (!isEntraBrowser() || response.status !== 401) return;
  const failure = await response.clone().json().catch(() => null);
  if (failure?.error?.code === "SIGN_IN_REQUIRED") leaveInvalidSession();
}

export async function refreshProjectsAfterAccessFailure(response: Response, pathname: string) {
  if (!isEntraBrowser() || (response.status !== 403 && response.status !== 404)) return;
  const project = /^\/api\/projects\/([a-f0-9-]{36})\/(.+)$/i.exec(pathname);
  if (!project || project[2] === "scope") return;
  const failure = await response.clone().json().catch(() => null);
  const code = failure?.error?.code;
  if (code !== "PROJECT_NOT_FOUND" && code !== "PROJECT_PERMISSION_DENIED") return;
  for (const client of queryClients) {
    if (code === "PROJECT_NOT_FOUND") {
      void client.invalidateQueries({ queryKey: ["scope", project[1]] });
    }
    void client.invalidateQueries({ queryKey: ["projects"] });
  }
}
