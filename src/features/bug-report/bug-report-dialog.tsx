"use client";
import { recordAction } from "@/features/diagnostics/capture";
import { downloadDiagnosticsExport } from "@/features/diagnostics/download-diagnostics-export";
import { PRODUCT_NAME } from "@/shared/product-name";
import { Bug, CircleAlert, Download, ExternalLink, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { BugReportView } from "@/contracts/bug-report";
import { useAbout } from "@/features/about/about-scopesigma";
import { plainLabel } from "@/shared/plain-language";
import { browserFamily, bugReportUrl, contextItems, type BugReportContext } from "./bug-report-link";

export function BugReportDialog({ baseUrl, context, onClose }: { baseUrl: string; context: BugReportContext; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const linkRef = useRef<HTMLAnchorElement>(null);
  const [opened, setOpened] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [downloadCount, setDownloadCount] = useState<number | null>(null);
  const [downloadCut, setDownloadCut] = useState(false);
  const [failed, setFailed] = useState(false);
  // One persistent live region; the latest event (download or link) is announced.
  const [announcement, setAnnouncement] = useState("");
  const url = bugReportUrl(baseUrl, context);
  useEffect(() => {
    const dialog = ref.current;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    dialog?.showModal(); recordAction("dialog.opened");
    linkRef.current?.focus();
    return () => { dialog?.close(); if (opener?.isConnected) opener.focus({ preventScroll: true }); };
  }, []);
  const download = async () => {
    if (downloading) return;
    setDownloading(true); setFailed(false); setDownloadCount(null); setDownloadCut(false); setAnnouncement("Downloading diagnosis log…");
    try {
      const result = await downloadDiagnosticsExport(new URLSearchParams({ from: new Date(Date.now() - 30 * 60_000).toISOString() }));
      const cutNote = result.cut ? " It includes only the newest 50,000 entries from the last 30 minutes." : "";
      setDownloadCount(result.count); setDownloadCut(result.cut); setAnnouncement(`Diagnosis log downloaded: ${result.count} entries.${cutNote}`);
    } catch { setFailed(true); setAnnouncement(""); } finally { setDownloading(false); }
  };
  return <dialog ref={ref} className="editing-dialog bug-report-dialog" data-size="standard" aria-labelledby="bug-report-title" aria-describedby="bug-report-intro"
    onCancel={event => { event.preventDefault(); onClose(); }} onClose={() => { if (!ref.current?.open) onClose(); }}>
    <header role="none" className="editing-dialog-header"><div><span className="editing-eyebrow">Feedback</span><h2 id="bug-report-title">Report a bug</h2></div>
      <button type="button" className="icon-button" aria-label="Close" onClick={onClose}><X size={19} aria-hidden="true" /></button></header>
    <div className="editing-dialog-body">
      <p id="bug-report-intro">You write and submit the report on GitHub with your own GitHub account, so you need one. {PRODUCT_NAME} does not send anything to GitHub.</p>
      <section aria-labelledby="bug-report-context-title" className="bug-report-context">
        <h3 id="bug-report-context-title">Added to the issue text</h3>
        <ul>{contextItems(context).map(item => <li key={item.label}><span>{item.label}:</span> {item.value}</li>)}</ul>
        <p className="muted">No project data, project codes, work package text or profile name is included. You can edit everything on GitHub before submitting.</p>
      </section>
      <section aria-labelledby="bug-report-diagnosis-title" className="bug-report-diagnosis">
        <h3 id="bug-report-diagnosis-title">Diagnosis log (optional)</h3>
        <button type="button" className="tool-button" aria-disabled={downloading} aria-busy={downloading} aria-describedby="bug-report-diagnosis-hint" onClick={() => void download()}><Download size={14} aria-hidden="true" />{downloading ? "Downloading…" : "Download diagnosis log (.txt)"}</button>
        <p id="bug-report-diagnosis-hint" className="bug-report-diagnosis__hint">You can attach the downloaded .txt file to your GitHub issue. It covers the last 30 minutes on this server and includes action names, project IDs, profile names and error codes, but never field values.</p>
        {downloadCount !== null ? <p>Diagnosis log downloaded: {downloadCount} entries.{downloadCut ? " It includes only the newest 50,000 entries from the last 30 minutes." : ""}</p> : null}
        {failed ? <div role="alert" className="editing-notice editing-notice--destructive"><CircleAlert size={16} aria-hidden="true" />Could not download the diagnosis log. Try again, or open Help ▸ Diagnosis.</div> : null}
      </section>
    </div>
    <footer role="none" className="editing-dialog-footer"><span className="editing-footer-note">{opened ? "GitHub opened in a new tab." : "Opens GitHub in a new tab."}</span>
      <div className="editing-footer-actions">
        <button type="button" className="tool-button" onClick={onClose}>{opened ? "Close" : "Cancel"}</button>
        <a ref={linkRef} className="tool-button primary-action" href={url} target="_blank" rel="noopener noreferrer" onClick={() => { recordAction("bug.report_link_opened"); setOpened(true); setAnnouncement("GitHub opened in a new tab."); }}>Open GitHub<ExternalLink size={14} aria-hidden="true" /><span className="sr-only"> (opens in a new tab)</span></a>
      </div>
      <span className="sr-only" role="status">{announcement}</span>
    </footer>
  </dialog>;
}

export function BugReportButton({ url, view }: { url: string; view: BugReportView }) {
  const [context, setContext] = useState<Omit<BugReportContext, "build" | "view"> | null>(null);
  const about = useAbout();
  const build = about.data ? `${about.data.releaseLabel} · rev ${plainLabel(about.data.sourceRevisionShort)}` : null;
  return <>
    <button type="button" className="app-menu__trigger app-bar__icon-button" aria-label="Report a bug" title="Report a bug" aria-haspopup="dialog"
      onClick={() => setContext({ browser: browserFamily(navigator.userAgent), viewport: { width: Math.max(1, Math.round(window.innerWidth)), height: Math.max(1, Math.round(window.innerHeight)) } })}><Bug size={19} aria-hidden="true" /></button>
    {context ? <BugReportDialog baseUrl={url} context={{ ...context, build, view }} onClose={() => setContext(null)} /> : null}
  </>;
}
