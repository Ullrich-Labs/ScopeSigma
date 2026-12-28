"use client";
import { LocalTimestamp } from "@/shared/local-timestamp";
import { useAuth } from "@/features/auth/auth-context";
import { AdminAccessSections } from "./admin-access-sections";
import { AdminErrorDetails, AdminRequestError, type AdminFailureDetails } from "./admin-error";
import { AdminLogoSection } from "./admin-logo-section";
import { recordAction } from "@/features/diagnostics/capture";
import { PRODUCT_NAME } from "@/shared/product-name";
import { countLabel } from "@/shared/display-text";
import { fieldLabel } from "@/shared/plain-language";
import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useEffect, useId, useRef, useState } from "react";
import type { AdminStatus } from "@/application/admin-session";
import type { AdminDirectory, AdminProject, PurgeResult } from "@/contracts/admin";
import { browserActorHeaders } from "@/features/attribution/browser-actor";
import { NameDialog, useCurrentActor, YourName } from "@/features/attribution/your-name";
import { readWorkspace } from "@/features/scope/api";
import { projectPurgeTables } from "@/shared/project-purge-tables";

const configurationMessages = {
  INVALID_PASSWORD_HASH: "The admin password setting is invalid.",
  PURGE_CONNECTION_MISSING: "The database connection for permanently deleting projects is not set up.",
  PURGE_CONNECTION_MISMATCH: "The deletion connection must point to the same database as the app, with the same settings.",
  PURGE_CONNECTION_DEFAULT_PASSWORD: "The deletion connection needs a private password before running in production.",
};

async function adminFetch<T>(url: string, token: string, body?: unknown, method = body === undefined ? "GET" : "POST"): Promise<T> {
  const response = await fetch(url, { method, headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}),
    ...(body === undefined ? {} : { "Content-Type": "application/json", ...browserActorHeaders() }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }), cache: "no-store" });
  const result = await response.json();
  if (!response.ok) throw new AdminRequestError(result.error?.message ?? "The admin request could not be completed.", result.error?.code ?? "", result.error?.details);
  return result;
}
function PurgeDialog({ project, onClose, onPurge, pending, error, technicalError }: { technicalError: AdminFailureDetails; project: AdminProject; onClose: () => void; onPurge: () => void; pending: boolean; error: string }) {
  const ref = useRef<HTMLDialogElement>(null), [code, setCode] = useState("");
  useEffect(() => { const element = ref.current, opener = document.activeElement as HTMLElement | null; element?.showModal(); recordAction("dialog.opened"); return () => { element?.close(); opener?.focus(); }; }, []);
  return <dialog ref={ref} className="backup-dialog" aria-label="Purge project" onCancel={event => { event.preventDefault(); if (!pending) onClose(); }}>
    <div className="backup-dialog-body"><h2>Purge project permanently</h2><p><strong>{project.code}</strong> · {project.name}</p>
      <p>This cannot be undone. It permanently deletes the whole project, including all saved history, baselines and import records. A full backup is created and checked first. To recover this project later, an operator must restore the whole database. A single project cannot be merged back.</p>
      <label className="admin-code">Type the exact project code<input autoFocus value={code} autoComplete="off" spellCheck={false} onChange={event => setCode(event.target.value)} /></label>
      {error && <><p role="alert">{error}</p><AdminErrorDetails failure={technicalError} /></>}<div role="status">{pending && <p>Creating and checking the backup before deleting the project… Keep this page open.</p>}</div>
    </div><footer><button className="tool-button" onClick={onClose} disabled={pending}>Cancel</button><button className="tool-button primary-action" disabled={code !== project.code || pending} onClick={onPurge}>{pending ? "Purging…" : "Purge permanently"}</button></footer>
  </dialog>;
}
export function AdminLink() {
  const { mode } = useAuth();
  const status = useQuery({ queryKey: ["admin-status"], queryFn: ({ signal }) => readWorkspace<AdminStatus>("/api/admin/status", signal), enabled: mode === "unprotected-local", staleTime: 0 });
  return mode === "unprotected-local" && status.data?.configured ? <Link className="tool-button" href="/admin">Super admin</Link> : null;
}
export function AdminScreen() {
  const { mode } = useAuth();
  const entra = mode === "entra";
  const status = useQuery({ queryKey: ["admin-status"], queryFn: ({ signal }) => readWorkspace<AdminStatus>("/api/admin/status", signal) });
  const actor = useCurrentActor();
  const errorId = useId();
  const [token, setToken] = useState(""), [draftPassword, setDraftPassword] = useState("");
  const [directory, setDirectory] = useState<AdminDirectory | null>(null), [error, setError] = useState("");
  const [errorDetails, setErrorDetails] = useState<AdminFailureDetails>(null);
  const [busy, setBusy] = useState(false), [nameOpen, setNameOpen] = useState(false), [selected, setSelected] = useState<AdminProject | null>(null);
  const [result, setResult] = useState<PurgeResult | null>(null);
  if (status.data?.configured === false && token) {
    setToken(""); setDraftPassword(""); setDirectory(null); setSelected(null); setError(""); setResult(null);
  }
  function clearSession() { setToken(""); setDraftPassword(""); setDirectory(null); setSelected(null); setResult(null); }
  function failed(failure: unknown) {
    if (failure instanceof AdminRequestError && failure.code === "ADMIN_SESSION_EXPIRED") clearSession();
    setErrorDetails(failure instanceof AdminRequestError ? { code: failure.code, message: failure.originalMessage, details: failure.details } : null);
    setError(failure instanceof Error ? failure.message : "The admin request failed. Refresh the page and check the log.");
  }
  async function refresh(secret = token) { setDirectory(await adminFetch<AdminDirectory>("/api/admin/projects", secret)); }
  async function purge() {
    if (!selected || !actor) return;
    setBusy(true); setError("");
    try {
      const purged = await adminFetch<PurgeResult>(`/api/admin/projects/${selected.id}/purge`, token, { confirmCode: selected.code, expected: { changeSequence: selected.changeSequence, rowCounts: selected.rowCounts } });
      setResult(purged); setSelected(null); await refresh();
    } catch (failure) { failed(failure); }
    finally { setBusy(false); }
  }
  return <main className="admin-screen"><header><div><h1>{entra ? "Admin" : "Super admin"}</h1>{!entra && <p>The admin password is a shared server password, not a personal sign-in. Your local name only records who ran each action.</p>}</div><Link className="tool-button" href="/">Workspace</Link></header>
    {entra && <><AdminAccessSections /><AdminLogoSection /><h2>Purge hidden projects</h2></>}
    {status.isPending ? <p role="status">Checking server configuration…</p> : status.isError ? <p role="alert">Admin configuration could not be read. <button className="tool-button" onClick={() => void status.refetch()}>Retry</button></p> : !status.data.configured ? <section className="admin-panel"><h2>Super admin is not configured on this server</h2>{status.data.problem ? <p role="alert">{configurationMessages[status.data.problem]}{` Ask your ${PRODUCT_NAME} administrator to fix the server settings and restart ${PRODUCT_NAME}.`}</p> : <p>{`Your ${PRODUCT_NAME} administrator can turn this on by setting the admin password and restarting ${PRODUCT_NAME}. See the operations guide.`}</p>}</section> : <>
      {!token ? <form className="admin-panel" onSubmit={async event => {
        event.preventDefault(); setBusy(true); setError("");
        try {
          const session = await adminFetch<{ token: string }>("/api/admin/session", "", { password: draftPassword });
          try { await refresh(session.token); setToken(session.token); }
          catch (failure) { await adminFetch("/api/admin/session", session.token, {}, "DELETE").catch(() => undefined); throw failure; }
        }
        catch (failure) { failed(failure); }
        finally { setDraftPassword(""); setBusy(false); }
      }}><label className="admin-code">Admin password<input type="password" autoComplete="current-password" aria-invalid={!!error && errorDetails?.code === "ADMIN_NOT_AUTHORIZED" || undefined} aria-describedby={error ? errorId : undefined} value={draftPassword} onChange={event => setDraftPassword(event.target.value)} /></label><p>The password is cleared as soon as you sign in. Your admin session ends if you reload this page.</p><button className="tool-button" disabled={!draftPassword || busy}>{busy ? "Checking…" : "Enter super admin"}</button></form> : <>
        <div className="admin-banner"><strong>Super admin</strong><YourName editing onOpen={() => setNameOpen(true)} /><button className="tool-button" disabled={busy} onClick={async () => {
          setBusy(true); setError("");
          try { await adminFetch("/api/admin/session", token, {}, "DELETE"); }
          catch (failure) { failed(failure); }
          finally { clearSession(); setBusy(false); }
        }}>Leave super admin</button><button className="tool-button" disabled={busy} onClick={async () => { setBusy(true); setError(""); try { await refresh(); } catch (failure) { failed(failure); } finally { setBusy(false); } }}>Refresh projects</button></div>
        <AdminLogoSection token={token} localActorReady={!!actor} onName={() => setNameOpen(true)} onExpired={failed} />
        {!actor && <p>Enter Your name before deleting a project. <button className="tool-button" onClick={() => setNameOpen(true)}>Your name</button></p>}
        <div role="status">{result && <section className="admin-panel"><h2>Project purged</h2><details><summary>Technical details</summary><p>Purge log ID: {result.purgeId}</p></details><p>Verified backup retained: <strong>{result.backup.filename}</strong> · {result.backup.bytes} bytes</p><p className="admin-hash">SHA-256: {result.backup.sha256}</p></section>}</div>
        <section className="admin-panel"><h2>Projects</h2><div className="admin-table-scroll"><table className="detail-table"><thead><tr><th scope="col">Project / created</th><th scope="col">State</th><th scope="col">Counters and baselines</th><th scope="col">Action</th></tr></thead><tbody>{directory?.projects.map(project => <tr key={project.id}><td><strong>{project.code}</strong><small>{project.name}</small><small><LocalTimestamp iso={project.createdAt} /></small></td><td>{project.hidden ? "Hidden" : "Visible"}<details><summary>Technical details</summary><small>Change sequence {project.changeSequence}</small></details></td><td><details><summary>{Object.values(project.rowCounts).reduce((a, b) => a + b, 0)} rows · {countLabel(project.rowCounts.baselines, "baseline", "baselines")}</summary><dl className="admin-counts">{projectPurgeTables.map(table => <div key={table}><dt>{fieldLabel(table)}</dt><dd>{project.rowCounts[table]}</dd></div>)}</dl>{project.baselines.map((baseline, index) => <div key={index}>{baseline.name}<details><summary>Technical details</summary><small>Baseline sequence {baseline.sequence}</small></details></div>)}</details></td><td>{project.hidden ? <button className="tool-button" disabled={!actor || busy} onClick={() => { setSelected(project); setError(""); }}>Purge…</button> : "Hide in workspace first"}</td></tr>)}</tbody></table></div></section>
        <section className="admin-panel"><h2>Purge log</h2>{directory?.purges.length ? <div className="admin-table-scroll"><table className="detail-table"><thead><tr><th scope="col">Project</th><th scope="col">Purged / by</th><th scope="col">Backup</th></tr></thead><tbody>{directory.purges.map(log => <tr key={log.id}><td>{log.projectCode}<small>{log.projectName}</small></td><td><LocalTimestamp iso={log.purgedAt} /><small>{log.actorName}</small></td><td>{log.backupFilename}<small className="admin-hash">SHA-256: {log.backupSha256}</small></td></tr>)}</tbody></table></div> : <p>No projects have been purged.</p>}</section>
      </>}
    </>}
    {error && !selected && <><p id={errorId} role="alert">{error}</p><AdminErrorDetails failure={errorDetails} /></>}
    <span className="sr-only" role="status">{busy && !selected ? "Working…" : ""}</span>
    {nameOpen && <NameDialog initialProfile={actor} required onClose={() => setNameOpen(false)} onSaved={() => setNameOpen(false)} />}
    {selected && token && <PurgeDialog project={selected} pending={busy} error={error} technicalError={errorDetails} onClose={() => { setSelected(null); setError(""); }} onPurge={() => void purge()} />}
  </main>;
}
