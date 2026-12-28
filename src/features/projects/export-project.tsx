"use client";
import { recordAction } from "@/features/diagnostics/capture";
import { plainError } from "@/shared/plain-language";

import { CalendarRange, ChevronDown, Download, ListTree, RefreshCw } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { FieldHelp } from "@/features/help/field-help-trigger";
import { AppMenu, MenuItem } from "@/features/shell/app-menu";
import { projectExportDownloadFilename } from "@/shared/project-export-filename";
import { focusWithoutInteraction } from "@/features/shell/user-interaction";
import { JiraExportDialog } from "@/features/projects/jira-export-dialog";
import { MsProjectExportDialog } from "@/features/projects/msproject-export-dialog";

export type ExportNotice = { kind: "error" | "warning"; message: string } | null;
/**
 * Export ▾ in the Scope and Estimates grid toolbar (D-137 / ADR-075 §2): Project
 * file (.json) downloads the project export; Estimates adds Visible rows (.csv). File names, content and
 * notice wording are unchanged. Export to Jira… opens the Jira package dialog (D-198 / ADR-103, #744); Export to MS
 * Project… opens the MS Project workbook dialog (D-215 / ADR-113, #937).
 */
export function ExportMenu({ projectId, onNotice, rows }: {
  projectId: string; onNotice: (notice: ExportNotice) => void;
  /** The Estimates visible-rows CSV, when this toolbar offers it. */
  rows?: { disabled: boolean; onSelect: () => void };
}) {
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [jiraOpen, setJiraOpen] = useState(false);
  const [msProjectOpen, setMsProjectOpen] = useState(false);
  const inFlight = useRef(false);
  const button = useRef<HTMLButtonElement>(null), returnFocus = useRef(false);
  useEffect(() => {
    if (busy || !returnFocus.current) return;
    returnFocus.current = false;
    // Disabling the launching button drops focus to body in Chromium. Restore
    // it after enabling, unless the user has moved to another control/window.
    if (document.activeElement === document.body && document.hasFocus()) focusWithoutInteraction(button.current);
  }, [busy]);
  const download = async () => {
    if (inFlight.current) return;
    returnFocus.current = document.activeElement === button.current;
    inFlight.current = true; setBusy(true); setStatus("Exporting…"); onNotice(null);
    try {
      const response = await fetch(`/api/projects/${projectId}/export`, { cache: "no-store" });
      if (!response.ok) {
        const failure: { error?: { message?: string; code?: string } } | null = await response.json().catch(() => null);
        throw new Error(plainError(failure?.error, response.status, "The project could not be exported. Please try again."));
      }
      const filename = projectExportDownloadFilename(response.headers.get("Content-Disposition"));
      const blob = await response.blob();
      if (!blob.size) throw new Error("The project download was empty. Please try again.");
      const url = URL.createObjectURL(blob), link = document.createElement("a");
      link.href = url; link.download = filename; link.click(); recordAction("export.downloaded",{projectId});
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
      const warnings: unknown = JSON.parse(response.headers.get("X-ScopeSigma-Export-Warnings") ?? "[]");
      if (Array.isArray(warnings) && warnings.includes("SIZE_LIMIT_EXCEEDED")) {
        setStatus("");
        onNotice({ kind: "warning", message: "Export download started. This project is larger than the import limits, so you will need to trim the file before importing it back." });
      } else setStatus("Export download started.");
    } catch (error) {
      setStatus("");
      onNotice({ kind: "error", message: error instanceof Error ? error.message : "The project could not be downloaded. Check the connection and try again." });
    } finally { inFlight.current = false; setBusy(false); }
  };
  // The menu closes and returns focus to its trigger before the download starts, so the busy trigger is the
  // launching control whose focus is restored afterwards.
  return <span className="project-export-action">
    <AppMenu label="Export" triggerLabel={busy ? "Exporting…" : "Export"} disabled={busy} triggerRef={button} className="export-menu"
      triggerClassName="tool-button" triggerContent={<>{busy ? <RefreshCw size={14} className="spin" aria-hidden="true" /> : <Download size={14} aria-hidden="true" />}{busy ? "Exporting…" : "Export"}<ChevronDown size={13} aria-hidden="true" /></>}>
      <MenuItem onSelect={() => void download()}><span className="app-menu__icon"><Download size={14} aria-hidden="true" /></span>Project file (.json)</MenuItem>
      <MenuItem onSelect={() => setJiraOpen(true)}><span className="app-menu__icon"><ListTree size={14} aria-hidden="true" /></span>Export to Jira…</MenuItem>
      <MenuItem onSelect={() => setMsProjectOpen(true)}><span className="app-menu__icon"><CalendarRange size={14} aria-hidden="true" /></span>Export to MS Project…</MenuItem>
      {rows ? <MenuItem disabled={rows.disabled} onSelect={rows.onSelect}><span className="app-menu__icon"><Download size={14} aria-hidden="true" /></span>Visible rows (.csv)</MenuItem> : null}
    </AppMenu>{jiraOpen ? <JiraExportDialog projectId={projectId} onClose={() => setJiraOpen(false)} /> : null}
    {msProjectOpen ? <MsProjectExportDialog projectId={projectId} onClose={() => setMsProjectOpen(false)} /> : null}<FieldHelp id="projectExport" /><span className="sr-only" role="status">{status}</span></span>;
}
