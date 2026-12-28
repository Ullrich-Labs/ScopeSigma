"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { X } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { projectRoleLabels, type AccessHistoryEvent, type AccessRow, type AddedAccess } from "@/contracts/project-access";
import { useAuth } from "@/features/auth/auth-context";
import { localTime } from "@/features/diagnostics/diagnostics-format";
import { useWorkspaceDraft, useWorkspaceSaveCompletion } from "@/features/editing/editor-session";
import { markNavigationControlSaved } from "@/features/editing/navigation-forms";
import { normalizeAccessAddress } from "@/shared/access-address";
import { AccessRequestError, fetchAccess } from "./access-api";

type Project = { id: string; code: string; name: string };
const roleOptions = Object.entries(projectRoleLabels).map(([role, label]) => <option key={role} value={role}>{label}</option>);
const invalidAddress = "Enter one email address, like name@example.com.";
const refreshed = "Access was updated by someone else. The list has been refreshed.";

function historyText(event: AccessHistoryEvent) {
  const role = projectRoleLabels[event.role];
  switch (event.kind) {
    case "granted": return `${event.actor} gave ${event.person} ${role} access${event.pending ? " (pending)" : ""}`;
    case "changed": return `${event.actor} changed ${event.person} to ${role}`;
    case "removed": return event.pending ? `${event.actor} revoked the invitation for ${event.person}` : `${event.actor} removed ${event.person}`;
    case "activated": return `${event.person} signed in; invitation became active`;
    case "superseded": return `${event.actor} signed in; invitation for ${event.person} was superseded`;
    case "cutover": return `${event.actor} gave ${event.person} Owner access at go-live`;
  }
}

function ownerLoss(error: unknown) {
  if (!(error instanceof AccessRequestError)) return undefined;
  if (error.code === "PROJECT_NOT_FOUND") return true;
  if (error.code === "PROJECT_PERMISSION_DENIED") return false;
}

function AccessHistory({ endpoint, onOwnerLost }: { endpoint: string; onOwnerLost?: (removed: boolean) => void }) {
  const [requested, setRequested] = useState(false);
  const query = useQuery({ queryKey: [endpoint, "history"], enabled: requested, retry: false,
    queryFn: ({ signal }) => fetchAccess<AccessHistoryEvent[]>(endpoint + "/history", { signal }) });
  const lost = ownerLoss(query.error);
  useEffect(() => { if (lost !== undefined) onOwnerLost?.(lost); }, [lost, onOwnerLost]);
  return <details className="access-history" onToggle={event => { if (event.currentTarget.open) setRequested(true); }}>
    <summary>Access history</summary>
    {requested && (query.isPending ? <p role="status">Loading access history…</p> : query.isError
      ? <p role="alert">Access history could not be loaded. <button className="tool-button" onClick={() => void query.refetch()}>Retry</button></p>
      : query.data.length ? <>
        {query.data.length === 50 && <p>Showing the latest 50</p>}
        <ul>{query.data.map(event => <li key={event.id}><time dateTime={event.at} title={event.at}>{localTime(event.at).replace(",", "")}</time> · {historyText(event)}</li>)}</ul>
      </> : <p>No access history yet.</p>)}
  </details>;
}

export function ProjectAccessPanel({ project, admin = false, onClose, onOwnerLost }: {
  project: Project; admin?: boolean; onClose: () => void; onOwnerLost?: (removed: boolean) => void;
}) {
  const { user } = useAuth();
  const client = useQueryClient();
  const endpoint = `/api/${admin ? "admin/" : ""}projects/${project.id}/access`;
  const list = useQuery({ queryKey: [endpoint], retry: false, staleTime: 0, refetchOnWindowFocus: true,
    queryFn: ({ signal }) => fetchAccess<AccessRow[]>(endpoint, { signal }) });
  const dialogRef = useRef<HTMLDialogElement>(null);
  const emailRef = useRef<HTMLInputElement>(null);
  const inviteRoleRef = useRef<HTMLSelectElement>(null);
  const titleId = useId();
  const hintId = useId();
  const errorId = useId();
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<AccessRow["role"]>("VIEWER");
  const [addError, setAddError] = useState("");
  const [rowErrors, setRowErrors] = useState<Record<string, string>>({});
  const [confirm, setConfirm] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const pending = useRef(new Set<string>());
  const [saving, setSaving] = useState<ReadonlySet<string>>(new Set());
  const busy = saving.size > 0;
  const resumeAfterSave = useWorkspaceSaveCompletion();
  useWorkspaceDraft({ dirty: email !== "", busy, busyReason: "Updating project access…", discard: onClose });
  const lastOwner = list.data?.filter(row => row.userId && row.role === "OWNER").length === 1;
  const lost = admin ? undefined : ownerLoss(list.error);

  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    const opener = document.activeElement;
    dialog?.showModal();
    emailRef.current?.focus();
    return () => {
      dialog?.close();
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true });
    };
  }, []);

  useEffect(() => { if (lost !== undefined) onOwnerLost?.(lost); }, [lost, onOwnerLost]);

  function setPending(key: string, value: boolean) {
    if (value) pending.current.add(key);
    else pending.current.delete(key);
    setSaving(new Set(pending.current));
  }

  async function refresh() {
    await Promise.all([
      client.invalidateQueries({ queryKey: [endpoint] }),
      ...(admin ? [client.invalidateQueries({ queryKey: ["/api/admin/access"] })] : []),
    ]);
  }

  async function handleFailure(error: unknown, show: (message: string) => void) {
    if (error instanceof AccessRequestError) {
      const removed = ownerLoss(error);
      if (!admin && removed !== undefined) {
        onOwnerLost?.(removed);
        return;
      }
      if (error.code === "GRANT_CHANGED") {
        await refresh();
        setAnnouncement(refreshed);
        return;
      }
      show(error.message);
    } else {
      show("Could not save access changes. Try again.");
    }
  }

  async function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending.current.has("add")) return;
    const address = normalizeAccessAddress(email);
    setAnnouncement("");
    if (!address) {
      setAddError(invalidAddress);
      emailRef.current?.focus();
      return;
    }
    setAddError("");
    setPending("add", true);
    try {
      const added = await fetchAccess<AddedAccess>(endpoint, { body: { email: address, role } });
      setEmail("");
      markNavigationControlSaved(inviteRoleRef.current);
      setAnnouncement(added.userId
        ? `${added.name} added as ${projectRoleLabels[added.role]}.`
        : `Invitation saved. ${added.email} will get ${projectRoleLabels[added.role]} access the next time they sign in.`);
      await refresh();
      resumeAfterSave?.();
    } catch (error) {
      await handleFailure(error, setAddError);
    } finally {
      setPending("add", false);
      emailRef.current?.focus();
    }
  }

  async function change(row: AccessRow, body: { role: AccessRow["role"] } | null) {
    if (pending.current.has(row.id)) return;
    setRowErrors(current => ({ ...current, [row.id]: "" }));
    setAnnouncement("");
    setPending(row.id, true);
    setConfirm(null);
    const person = row.name ?? row.email;
    const rowElement = document.activeElement instanceof HTMLElement ? document.activeElement.closest("tr") : null;
    try {
      await fetchAccess(`${endpoint}/${row.id}/${body ? "role" : "revoke"}`, { body: body ?? {} });
      if (!admin && row.userId === user?.userId && body?.role !== "OWNER") {
        resumeAfterSave?.();
        onOwnerLost?.(body === null);
        return;
      }
      setAnnouncement(body ? `${person} now has ${projectRoleLabels[body.role]} access.`
        : row.userId ? `Removed access for ${person}.` : `Revoked invitation for ${person}.`);
      await refresh();
      resumeAfterSave?.();
    } catch (error) {
      await handleFailure(error, message => setRowErrors(current => ({ ...current, [row.id]: message })));
    } finally {
      setPending(row.id, false);
      requestAnimationFrame(() => {
        if (!dialogRef.current?.open || document.activeElement !== document.body) return;
        (rowElement?.querySelector<HTMLElement>(body ? "select" : "button") ?? emailRef.current)?.focus();
      });
    }
  }

  function close() { if (!pending.current.size) onClose(); }

  return <dialog ref={dialogRef} className="editing-dialog project-access-dialog" aria-labelledby={titleId}
    onCancel={event => { event.preventDefault(); close(); }}>
    <header role="none" className="editing-dialog-header">
      <div><span className="editing-eyebrow">Project</span><h2 id={titleId}>{admin ? "Access to" : "Share"} {project.code}</h2><div className="access-subtitle">{project.name}</div></div>
      <button className="icon-button" type="button" disabled={busy} onClick={close} aria-label={admin ? "Close access dialog" : "Close share dialog"}><X size={19} aria-hidden="true" /></button>
    </header>
    <div className="editing-dialog-body">
      <form noValidate onSubmit={event => void add(event)}>
        <div className="access-add">
          <label className="editing-field"><span>Email address</span><input ref={emailRef} type="email" required autoComplete="off" spellCheck={false}
            readOnly={saving.has("add")} value={email} aria-invalid={!!addError || undefined} aria-describedby={addError ? `${hintId} ${errorId}` : hintId}
            onChange={event => { setEmail(event.target.value); setAddError(""); }} /></label>
          <label className="editing-field"><span>Role</span><select ref={inviteRoleRef} value={role} disabled={saving.has("add")}
            onChange={event => setRole(event.target.value as AccessRow["role"])}>{roleOptions}</select></label>
          <button className="tool-button" type="submit" disabled={saving.has("add")} aria-busy={saving.has("add")}>Add</button>
        </div>
        {addError && <p id={errorId} className="editing-error" role="alert">{addError}</p>}
        <p id={hintId} className="access-hint">Use the email address they sign in with. People in your organisation get access the next time they sign in.</p>
      </form>
      <span className="sr-only" role="status">{announcement}</span>
      {list.isPending ? <p role="status">Loading people with access…</p> : list.isError
        ? <p role="alert">People with access could not be loaded. <button className="tool-button" onClick={() => void list.refetch()}>Retry</button></p>
        : <table className="detail-table access-table" role="table">
          <caption>People with access</caption>
          <thead role="rowgroup"><tr role="row">
            {["Person", "Role", "Status", "Action"].map(label => <th key={label} role="columnheader" scope="col">{label}</th>)}
          </tr></thead>
          <tbody role="rowgroup">{list.data.map(row => {
            const person = row.name ?? row.email ?? "Unknown person";
            const own = row.userId !== null && row.userId === user?.userId;
            const protectedOwner = lastOwner && row.userId && row.role === "OWNER";
            const action = row.userId ? "Remove" : "Revoke";
            const rowBusy = saving.has(row.id);
            const confirming = confirm === row.id;
            return <tr role="row" key={row.userId ? `user:${row.userId}` : `pending:${row.email}`} aria-busy={rowBusy}>
              <th role="rowheader" scope="row"><strong>{person}{own ? " (you)" : ""}</strong>{row.name && row.email && <small>{row.email}</small>}</th>
              <td role="cell">{protectedOwner ? "Owner" : <label className="editing-field">
                <span className="access-row-role-label" aria-hidden="true">Role</span>
                <select data-navigation-immediate="" aria-label={`Role for ${person}`} value={row.role} disabled={rowBusy} onChange={event => void change(row, { role: event.target.value as AccessRow["role"] })}>{roleOptions}</select>
              </label>}</td>
              <td role="cell"><span className="project-tag access-status">{row.userId ? "Active" : "Pending (has not signed in yet)"}</span></td>
              <td role="cell">
                {protectedOwner ? "Only Owner. Add another Owner before changing or removing this person."
                  : confirming ? <div className="access-confirm">
                    <span>{own ? "Remove your own access? You will no longer see this project."
                      : row.userId ? `Remove access for ${person}?` : `Revoke invitation for ${person}?`}</span>
                    <button className="tool-button" autoFocus onClick={() => {
                      setConfirm(null);
                      requestAnimationFrame(() => dialogRef.current?.querySelector<HTMLButtonElement>(`[data-grant="${row.id}"]`)?.focus());
                    }}>Cancel</button>{" "}
                    <button className="tool-button danger-action" onClick={() => void change(row, null)}>{row.userId ? "Remove access" : "Revoke invitation"}</button>
                  </div> : <button className="tool-button" data-grant={row.id}
                    aria-label={`${action} ${person}`} disabled={rowBusy} onClick={() => setConfirm(row.id)}>{action}</button>}
                {rowErrors[row.id] && <p className="editing-error" role="alert">{rowErrors[row.id]}</p>}
              </td>
            </tr>;
          })}</tbody>
        </table>}
      {list.isSuccess && !list.data.length && <p>No people have access yet.</p>}
      <AccessHistory endpoint={endpoint} onOwnerLost={onOwnerLost} />
    </div>
    <footer role="none" className="editing-dialog-footer">
      <span className="editing-footer-note">{busy ? "Saving…" : "Changes apply immediately."}</span>
      <div className="editing-footer-actions"><button className="tool-button primary-action" type="button" disabled={busy} onClick={close}>Done</button></div>
    </footer>
  </dialog>;
}
