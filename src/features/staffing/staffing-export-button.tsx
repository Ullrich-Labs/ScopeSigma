"use client";

import { Download, RefreshCw } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { recordAction } from "@/features/diagnostics/capture";
import { focusWithoutInteraction } from "@/features/shell/user-interaction";
import { plainError } from "@/shared/plain-language";
import { staffingExportDownloadFilename } from "@/shared/staffing-export-filename";

/** Downloads the Staffing Department × Phase workbook (.xlsx) for the current project (#930). */
export function StaffingExportButton({ projectId, onError }: {
  projectId: string;
  onError: (message: string | null) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const inFlight = useRef(false);
  const button = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef(false);

  useEffect(() => {
    if (busy || !returnFocus.current) return;
    returnFocus.current = false;
    if (document.activeElement === document.body && document.hasFocus()) focusWithoutInteraction(button.current);
  }, [busy]);

  const download = async () => {
    if (inFlight.current) return;
    returnFocus.current = document.activeElement === button.current;
    inFlight.current = true;
    setBusy(true);
    setStatus("Exporting staffing to Excel…");
    onError(null);
    try {
      const response = await fetch(`/api/projects/${projectId}/staffing/xlsx`, { cache: "no-store" });
      if (!response.ok) {
        const failure: { error?: { message?: string; code?: string } } | null = await response.json().catch(() => null);
        throw new Error(plainError(failure?.error, response.status, "The staffing table could not be exported. Please try again."));
      }
      const filename = staffingExportDownloadFilename(response.headers.get("Content-Disposition"));
      const blob = await response.blob();
      if (!blob.size) throw new Error("The staffing export was empty. Please try again.");
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = filename;
      link.click();
      recordAction("export.downloaded", { projectId });
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
      setStatus("Staffing export download started.");
    } catch (error) {
      setStatus("");
      onError(error instanceof Error ? error.message : "The staffing table could not be exported. Check the connection and try again.");
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };

  return <>
    <button ref={button} type="button" className="tool-button" disabled={busy} onClick={() => void download()}>
      {busy ? <RefreshCw size={14} className="spin" aria-hidden="true" /> : <Download size={14} aria-hidden="true" />}
      {busy ? "Exporting…" : "Export to Excel"}
    </button>
    <span className="sr-only" role="status">{status}</span>
  </>;
}
