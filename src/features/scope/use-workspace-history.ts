"use client";
import { useEffect, useEffectEvent, useRef } from "react";

import { readWorkspaceAddress, workspaceHref, type WorkspaceAddress } from "./workspace-address";
import { automaticProjectKey, workspacePopStateEvent, type WorkspaceTraversal } from "./workspace-history-bootstrap";
import { requestWorkspaceNavigation, workspaceNavigationEvent } from "./workspace-navigation";

type Entry = WorkspaceAddress & { href: string; automatic: boolean };
/** A copied URL has no entry metadata, so its project is an explicit choice. */
export function isAutomaticProjectEntry(projectId: string | null) {
  return projectId !== null && typeof window !== "undefined" && window.history.state?.[automaticProjectKey] === projectId;
}

function entryState(entry: Entry) {
  return { [automaticProjectKey]: entry.automatic ? entry.projectId : null };
}

function rememberProjectChoice(entry: Entry) {
  const state = entryState(entry);
  const historyState = window.history.state;
  if ((historyState?.[automaticProjectKey] ?? null) !== state[automaticProjectKey]) {
    // Preserve the router's state while updating project metadata at the same URL.
    window.history.replaceState({ ...historyState, ...state }, "");
  }
}

function withoutHash(href: string) {
  return href.split("#", 1)[0];
}
type Restore = { from: number; to: number; returned: boolean; approved: boolean };

function currentHref() {
  return window.location.pathname + window.location.search + window.location.hash;
}

/**
 * Restores workspace state and guards same-document traversals and in-app departures. `replaceFromMode` names a view the
 * workspace cannot show (Staffing without staffing data, #767): leaving the same project's entry with that view is a
 * correction, so it replaces the entry instead of adding one, and Back never returns to the unshowable address.
 */
export function useWorkspaceHistory({ projectId, mode, selectedId }: WorkspaceAddress, automaticProject: boolean,
  guard: (intent: () => void) => void, onRestore: (address: WorkspaceAddress, automatic: boolean, addressChanged: boolean) => void,
  replaceFromMode: WorkspaceAddress["mode"] | null = null) {
  const current = useRef<Entry | null>(null);
  const returning = useRef<Restore | null>(null);
  const replay = useRef<number | null>(null);

  const restore = useEffectEvent(({ event, from, to, sourceUrl }: WorkspaceTraversal) => {
    if (!current.current || from === to) return;
    const inWorkspace = window.location.pathname === "/";
    const pending = returning.current;
    if (pending && to === pending.from) {
      returning.current = null;
      pending.returned = true;
      if (pending.approved) {
        replay.current = pending.to;
        window.history.go(pending.to - pending.from);
      }
      return;
    }

    const href = currentHref();
    const sourceHref = sourceUrl
      ? sourceUrl.slice(window.location.origin.length)
      : current.current.href;
    if (inWorkspace && href !== sourceHref && withoutHash(href) === withoutHash(sourceHref)) {
      const previous = current.current;
      const automatic = isAutomaticProjectEntry(previous.projectId);
      current.current = { ...previous, href, automatic };
      if (automatic !== previous.automatic) onRestore(previous, automatic, false);
      return;
    }

    const accept = () => {
      if (!inWorkspace) return; // Next handles the accepted route change.
      const params = new URLSearchParams(window.location.search);
      const address = readWorkspaceAddress(name => params.get(name));
      const automatic = isAutomaticProjectEntry(address.projectId);
      current.current = { ...address, href, automatic };
      onRestore(address, automatic, true);
    };
    if (replay.current === to || href === current.current.href) {
      replay.current = null;
      accept();
      return;
    }

    // popstate fires after the browser moved. If the guard waits for the user, restore the
    // current entry by index so Keep editing preserves both the URL and the Forward stack.
    let blocked: Restore | undefined;
    let accepted = false;
    requestWorkspaceNavigation(() => {
      if (!blocked) {
        accepted = true;
        accept();
      } else {
        blocked.approved = true;
        if (blocked.returned) {
          replay.current = blocked.to;
          window.history.go(blocked.to - blocked.from);
        }
      }
    });
    if (!accepted) {
      // Prevent Next from unmounting the workspace while the guard is waiting.
      event.stopImmediatePropagation();
      blocked = { from, to, returned: false, approved: false };
      returning.current = blocked;
      window.history.go(from - to);
    }
  });

  const guardNavigation = useEffectEvent((event: CustomEvent<() => void>) => {
    event.preventDefault();
    guard(event.detail);
  });

  useEffect(() => {
    const pop = (event: Event) => restore((event as CustomEvent<WorkspaceTraversal>).detail);
    const navigate = (event: Event) => guardNavigation(event as CustomEvent<() => void>);
    function followLink(event: MouseEvent) {
      if (event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      const link = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>("a[href]") : null;
      if (!link || link.hasAttribute("download") || (link.target && link.target.toLowerCase() !== "_self")) return;
      const destination = new URL(link.href, window.location.href);
      if (!["http:", "https:"].includes(destination.protocol)) return;
      if (destination.origin === window.location.origin && destination.pathname === "/") return;

      let deferred = false;
      let accepted = false;
      requestWorkspaceNavigation(() => {
        if (!deferred) accepted = true;
        else if (link.isConnected && link.href === destination.href) link.click();
        else window.location.assign(destination.href);
      });
      if (!accepted) {
        event.preventDefault();
        event.stopImmediatePropagation();
        deferred = true;
      }
    }
    window.addEventListener(workspacePopStateEvent, pop);
    window.addEventListener(workspaceNavigationEvent, navigate);
    document.addEventListener("click", followLink, true);
    return () => {
      window.removeEventListener(workspacePopStateEvent, pop);
      window.removeEventListener(workspaceNavigationEvent, navigate);
      document.removeEventListener("click", followLink, true);
    };
  }, []);

  useEffect(() => {
    if (window.location.pathname !== "/" || returning.current || replay.current !== null) return;
    const before = current.current;
    const address = { projectId, mode, selectedId };
    const href = workspaceHref(new URL(window.location.href), address);
    if (before?.href === href && before.automatic === automaticProject) return;
    const entry = { ...address, href, automatic: automaticProject };
    const sameProject = before?.projectId === projectId;
    // Keep the first item opening as a step so Back can close Details. Within
    // Details, replace the selected item in the same project and view.
    const itemChange = sameProject && before.mode === mode && before.selectedId !== null;
    const correction = sameProject && before.mode === replaceFromMode && mode !== replaceFromMode;

    if (currentHref() !== href) {
      if (!before || correction || itemChange || (automaticProject && !sameProject)) {
        window.history.replaceState(entryState(entry), "", href);
      } else {
        window.history.pushState(entryState(entry), "", href);
      }
    } else {
      rememberProjectChoice(entry);
    }
    current.current = entry;
  }, [automaticProject, mode, projectId, selectedId, replaceFromMode]);
}
