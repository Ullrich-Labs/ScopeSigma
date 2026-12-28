"use client";
import { recordAction } from "@/features/diagnostics/capture";
import { PRODUCT_NAME } from "@/shared/product-name";
import { plainError } from "@/shared/plain-language";

import { Download, RefreshCw, X } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";

export function BackupDialog({ onClose }: { onClose: () => void }) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const inFlight = useRef(false);
  const descriptionId = useId();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [downloadName, setDownloadName] = useState<string | null>(null);
  useEffect(() => {
    const dialog = dialogRef.current;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (dialog && !dialog.open) {dialog.showModal();recordAction("dialog.opened");}
    return () => { dialog?.close(); if (opener?.isConnected) opener.focus({ preventScroll: true }); };
  }, []);
  const requestClose = () => { if (!inFlight.current) onClose(); };
  const download = async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true); setError(null); setDownloadName(null);
    try {
      const response = await fetch("/api/backups/download", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: "{}", cache: "no-store",
      });
      if (!response.ok) {
        const failure: { error?: { message?: string; code?: string } } | null = await response.json().catch(() => null);
        throw new Error(plainError(failure?.error, response.status, "The backup could not be created. Please try again."));
      }
      const filename = /(?:^|;)\s*filename="([^"]+)"/i.exec(response.headers.get("Content-Disposition") ?? "")?.[1];
      if (!filename || !/^[a-zA-Z0-9._-]+\.tar\.gz$/.test(filename)) throw new Error("The backup file came back in an unexpected format. Try again.");
      const archive = await response.blob();
      if (!archive.size) throw new Error("The backup download was empty. Please try again.");
      const url = URL.createObjectURL(archive);
      const link = document.createElement("a");
      link.href = url; link.download = filename; link.click();
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
      setDownloadName(filename);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "The backup could not be downloaded. Check the connection and try again.");
    } finally { inFlight.current = false; setBusy(false); }
  };
  return <dialog ref={dialogRef} className="backup-dialog" aria-label="Download backup" aria-describedby={descriptionId}
    onCancel={event => { event.preventDefault(); requestClose(); }}>
    <header role="none"><h2>Download backup</h2><button type="button" className="icon-button" aria-label="Close backup dialog" disabled={busy} onClick={requestClose}><X size={19} /></button></header>
    <div className="backup-dialog-body" data-tour="backup-read">
      <p id={descriptionId}>Create a fresh backup of <strong>all projects</strong>, including saved history and baselines. Unsaved edits are not included.</p>
      <p>The backup downloads through this browser to your device. Store it somewhere safe so you can find it if you need to recover.</p>
      <p className="backup-storage-note">Keeping the backup on the same device as {PRODUCT_NAME} will not protect you if that device fails or is lost. Copy it to separate storage.</p>
      {busy ? <p className="backup-progress" role="status"><RefreshCw size={15} className="spin" />Creating a fresh backup… Keep this window open.</p> : null}
      {error ? <p className="backup-error" role="alert">{error}</p> : null}
      {downloadName ? <div className="backup-success" data-tour="backup-success" role="status"><strong>Download started.</strong><p>Check your browser downloads to make sure the backup file saved.</p><small>{downloadName}</small></div> : null}
    </div>
    <footer role="none"><button type="button" className="tool-button" disabled={busy} onClick={requestClose}>Close</button>
      <button type="button" className="tool-button primary-action" disabled={busy} onClick={() => void download()}><Download size={14} />{busy ? "Creating backup…" : error ? "Try again" : downloadName ? "Create another backup" : "Create and download backup"}</button></footer>
  </dialog>;
}
