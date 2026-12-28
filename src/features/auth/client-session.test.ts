import { QueryClient } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import { workspaceNavigationEvent } from "@/features/scope/workspace-navigation";
import { broadcastSignedOut, trackSessionQueries } from "./client-session";

afterEach(() => vi.unstubAllGlobals());

it("sign-out clears workspace, admin and diagnosis query caches and removes stored project context", () => {
  const clients = Array.from({ length: 3 }, () => new QueryClient());
  const disconnect = clients.map(trackSessionQueries);
  const storage = new Map([
    ["scopesigma.guided-tour.v1", "project state"],
    ["scopesigma.diagnostics.session", "tab identifier"],
    ["scopesigma:local-actor", "local profile"],
    ["scopesigma.calculationReview.columnSizing.v1", "named calculator fields"],
  ]);
  const storageStub = { removeItem: (key: string) => storage.delete(key) };
  vi.stubGlobal("sessionStorage", storageStub);
  vi.stubGlobal("localStorage", storageStub);
  const postMessage = vi.fn();
  vi.stubGlobal("BroadcastChannel", class {
    postMessage = postMessage;
    close() {}
  });

  try {
    for (const client of clients) client.setQueryData(["record"], { sensitive: "synthetic" });
    broadcastSignedOut();
    expect(clients.map(client => client.getQueryCache().getAll())).toEqual([[], [], []]);
    expect([...storage]).toEqual([["scopesigma:local-actor", "local profile"]]);
    expect(postMessage).toHaveBeenCalledExactlyOnceWith("signed-out");
  } finally { disconnect.forEach(stop => stop()); }
});

it.each(["sign-out broadcast", "sign-in required", "a broadcast during a failed sign-out"])("clears session data and replaces the document after %s", async reason => {
  vi.resetModules();
  const { isLeavingInvalidSession, listenForSignOut, redirectIfSignInRequired, signOut, trackSessionQueries: trackQueries } = await import("./client-session");
  const client = new QueryClient();
  const disconnect = trackQueries(client);
  const tabStorage = new Map([
    ["scopesigma.guided-tour.v1", "synthetic project"],
    ["scopesigma.diagnostics.session", "synthetic session"],
  ]);
  const browserStorage = new Map([["scopesigma.calculationReview.columnSizing.v1", "synthetic fields"]]);
  const removeFrom = (storage: Map<string, string>) => ({ removeItem: (key: string) => storage.delete(key) });
  vi.stubGlobal("sessionStorage", removeFrom(tabStorage));
  vi.stubGlobal("localStorage", removeFrom(browserStorage));
  vi.stubGlobal("document", { documentElement: { dataset: { signInMode: "entra" } } });
  const replace = vi.fn(() => {
    expect(client.getQueryCache().getAll()).toEqual([]);
    expect(tabStorage.size).toBe(0);
    expect(browserStorage.size).toBe(0);
    expect(isLeavingInvalidSession()).toBe(true);
  });
  vi.stubGlobal("location", { pathname: "/", search: "?view=estimates", hash: "#item", replace });
  const windowEvents = new EventTarget();
  vi.stubGlobal("window", windowEvents);
  const askToNavigate = vi.fn((event: Event) => event.preventDefault());
  windowEvents.addEventListener(workspaceNavigationEvent, askToNavigate);
  let receive: ((event: { data: string }) => void) | undefined;
  vi.stubGlobal("BroadcastChannel", class {
    set onmessage(listener: (event: { data: string }) => void) { receive = listener; }
    close() {}
  });
  const stop = listenForSignOut();

  async function invalidateDuringFailedSignOut() {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null, { status: 500 })));
    const attempt = signOut();
    receive?.({ data: "signed-out" });
    expect(client.getQueryCache().getAll()).toEqual([]);
    expect(replace).not.toHaveBeenCalled();
    await expect(attempt).rejects.toThrow("Could not sign out.");
  }

  try {
    client.setQueryData(["scope", "synthetic-project"], { cached: "previous session" });
    const expired = () => Response.json({ error: { code: "SIGN_IN_REQUIRED" } }, { status: 401 });
    if (reason === "sign-in required") {
      await redirectIfSignInRequired(expired());
    } else if (reason === "sign-out broadcast") {
      receive?.({ data: "signed-out" });
    } else {
      await invalidateDuringFailedSignOut();
    }
    expect(askToNavigate).not.toHaveBeenCalled();
    expect(replace).toHaveBeenCalledExactlyOnceWith("/sign-in?returnTo=%2F%3Fview%3Destimates%23item");

    // An in-flight redirect still lets later invalidations clear session data.
    client.setQueryData(["scope", "late-broadcast"], { cached: "previous session" });
    receive?.({ data: "signed-out" });
    expect(client.getQueryCache().getAll()).toEqual([]);
    client.setQueryData(["scope", "late-response"], { cached: "previous session" });
    await redirectIfSignInRequired(expired());
    expect(client.getQueryCache().getAll()).toEqual([]);
    expect(replace).toHaveBeenCalledOnce();

    // If Back restores this document, go through sign-in again.
    windowEvents.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: true }));
    expect(replace).toHaveBeenCalledTimes(2);
  } finally {
    stop?.();
    disconnect();
  }
});
