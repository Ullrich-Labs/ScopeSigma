"use client";
import { technicalDetails } from "@/features/shell/technical-details";
import { LocalTimestamp } from "@/shared/local-timestamp";
import { recordAction } from "@/features/diagnostics/capture";
import { plainError } from "@/shared/plain-language";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState, type ReactNode } from "react";
import type { WorkspaceProject } from "@/contracts/scope-workspace";
import { browserActorHeaders } from "@/features/attribution/browser-actor";
import { readWorkspace } from "@/features/scope/api";

class VisibilityError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}
function HideConfirmation({ name, onClose, onConfirm, onRefresh, pending, error }: {
  name: string; onClose: () => void; onConfirm: () => void; onRefresh: () => void; pending: boolean; error: Error | null;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const conflict = error instanceof VisibilityError && error.status === 409;
  useEffect(() => {
    const dialog = ref.current;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    dialog?.showModal(); recordAction("dialog.opened");
    return () => {
      dialog?.close();
      // The opener is the project switcher (its menu closes before the dialog opens). If a concurrent
      // refresh replaced it, return to the surviving switcher.
      if (opener?.isConnected && !opener.matches(":disabled")) opener.focus({ preventScroll: true });
      else document.querySelector<HTMLElement>("[data-project-switcher-trigger]")?.focus({ preventScroll: true });
    };
  }, []);
  return <dialog ref={ref} className="backup-dialog" aria-label="Hide project" onCancel={event => { event.preventDefault(); if (!pending) onClose(); }}>
    <div className="backup-dialog-body"><h2>Hide from project list</h2><p>Hide {name} from the project list? Nothing is deleted and the project stays open. Turn on Show hidden projects in the project switcher to find it again.</p>
      {error && <p role="alert">{conflict ? "Someone else updated this project. Click Refresh project list to see its current state, then try again." : error.message}</p>}</div>
    <footer><button className="tool-button" onClick={onClose} disabled={pending}>Cancel</button>{conflict
      ? <button className="tool-button primary-action" onClick={onRefresh}>Refresh project list</button>
      : <button className="tool-button primary-action" onClick={onConfirm} disabled={pending}>{pending ? "Hiding…" : "Hide project"}</button>}</footer>
  </dialog>;
}

interface VisibilityEvent { id: string; hidden: boolean; sequence: number; name: string; at: string }

/** The project's visibility history (D-102 / ADR-049), shown in the project switcher in View and Edit. */
export function VisibilityHistory({ projectId }: { projectId: string }) {
  const history = useQuery({ queryKey: ["project-visibility", projectId], queryFn: ({ signal }) => readWorkspace<VisibilityEvent[]>(`/api/projects/${projectId}/visibility`, signal) });
  if (history.isPending) return <p className="project-switcher__history-note" role="status">Loading visibility history…</p>;
  if (history.isError) return <p className="project-switcher__history-note" role="alert">{history.error.message}</p>;
  if (!history.data.length) return <p className="project-switcher__history-note">No visibility changes recorded.</p>;
  return <ul className="project-switcher__history">{history.data.map(event => <li key={event.id}>{event.hidden ? "Hidden from project list" : "Shown in project list"} · {event.name} · <LocalTimestamp iso={event.at} />{technicalDetails(<small>Sequence {event.sequence}</small>)}</li>)}</ul>;
}

/**
 * Hide/Unhide for the selected project (D-102 / ADR-049; D-137 moved the launchers into the project
 * switcher). Hide asks for confirmation in a retained modal; Unhide saves directly. A failed Unhide is
 * returned as `error` for the shell message stack. The retry request ID is kept per project and payload.
 */
export function useProjectVisibility(project: WorkspaceProject | undefined, editing: boolean, onSaved: (projectId: string) => void): {
  pending: boolean; start: () => void; error: string | null; dismissError: () => void; dialog: ReactNode;
} {
  const client = useQueryClient();
  const [confirmFor, setConfirmFor] = useState<string | null>(null);
  const attempt = useRef<{ payload: string; requestId: string } | null>(null);
  const refresh = (projectId: string) => Promise.all([client.invalidateQueries({ queryKey: ["projects"] }), client.invalidateQueries({ queryKey: ["scope", projectId] }), client.invalidateQueries({ queryKey: ["project-visibility", projectId] }), client.invalidateQueries({ queryKey: ["editing", projectId] })]);
  const mutation = useMutation({ mutationFn: async (target: WorkspaceProject) => {
    const payload = JSON.stringify({ projectId: target.id, hidden: !target.hidden, expectedHidden: target.hidden });
    if (attempt.current?.payload !== payload) attempt.current = { payload, requestId: crypto.randomUUID() };
    const response = await fetch(`/api/projects/${target.id}/visibility`, { method: "POST", headers: { "Content-Type": "application/json", ...browserActorHeaders() },
      body: JSON.stringify({ requestId: attempt.current.requestId, hidden: !target.hidden, expectedHidden: target.hidden }) });
    const data = await response.json();
    if (!response.ok) throw new VisibilityError(plainError(data.error, response.status, "Project visibility could not be saved."), response.status);
  }, onSuccess: async (_result, target) => { onSaved(target.id); attempt.current = null;
    await refresh(target.id);
  } });
  // Errors and the confirmation belong to the project they were raised for.
  const current = !!project && mutation.variables?.id === project.id;
  const confirming = !!project && editing && confirmFor === project.id;
  const close = () => { setConfirmFor(null); mutation.reset(); };
  return {
    pending: current && mutation.isPending,
    start: () => { if (!project) return; if (project.hidden) mutation.mutate(project); else { mutation.reset(); setConfirmFor(project.id); } },
    error: current && mutation.isError && !confirming ? mutation.error.message : null,
    dismissError: () => mutation.reset(),
    dialog: confirming && project ? <HideConfirmation name={project.name} pending={mutation.isPending} error={current ? mutation.error : null} onClose={close}
      onConfirm={() => mutation.mutate(project, { onSuccess: () => setConfirmFor(null) })}
      onRefresh={() => { const id = project.id; close(); attempt.current = null; void refresh(id); }} /> : null,
  };
}
