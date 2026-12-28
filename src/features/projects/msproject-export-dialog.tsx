"use client";
import { CircleAlert, Download, Info, X } from "lucide-react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { MsProjectExportSummary } from "@/contracts/msproject-export";
import { formatExactHours } from "@/domain/workspace/project-view";
import { recordAction } from "@/features/diagnostics/capture";
import { PRODUCT_NAME, PRODUCT_NAME_ASCII } from "@/shared/product-name";
import { plainError } from "@/shared/plain-language";
import { ExportGroupList } from "./export-group-list";
import { exportGroupIndex, outermostExportGroups } from "./export-group-ticks";

const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;
type Scope = "project" | "groups";

/**
 * Export to MS Project (D-215 / ADR-113, #937): the whole project by default, or the ticked groups; check the totals,
 * then download the `.xlsx` workbook for MS Project's Import Wizard. Read-only: nothing in the project changes and no
 * record of the export is kept. The dialog reuses the Jira export's layout classes.
 */
export function MsProjectExportDialog({ projectId, onClose }: { projectId: string; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId(), introId = useId(), noteId = useId();
  const [scope, setScope] = useState<Scope>("project");
  const [ticked, setTicked] = useState<Set<string>>(new Set());
  const [announcement, setAnnouncement] = useState("");
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const [downloading, setDownloading] = useState(false);

  useEffect(() => {
    const dialog = ref.current;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    dialog?.showModal(); recordAction("dialog.opened");
    return () => { dialog?.close(); if (opener?.isConnected) opener.focus({ preventScroll: true }); };
  }, []);

  // POST so that up to 1,000 ticked groups fit (a URL cannot carry them); the route reads only and writes nothing.
  const post = async (groups: string[], format: "summary" | "xlsx", signal?: AbortSignal) => {
    const response = await fetch(`/api/projects/${projectId}/export/msproject`, { method: "POST", cache: "no-store", signal,
      headers: { "Content-Type": "application/json" }, body: JSON.stringify({ groups, format }) });
    if (!response.ok) {
      const failure: { error?: { message?: string; code?: string } } | null = await response.json().catch(() => null);
      throw new Error(plainError(failure?.error, response.status, "The MS Project export could not be prepared. Please try again."));
    }
    return response;
  };
  const options = { staleTime: 0, gcTime: 0, retry: false, refetchOnWindowFocus: false } as const;
  const whole = useQuery({ queryKey: ["msproject-export", projectId, ""], queryFn: async ({ signal }) => await (await post([], "summary", signal)).json() as MsProjectExportSummary, ...options });

  const groups = useMemo(() => whole.data?.groups ?? [], [whole.data]);
  const index = useMemo(() => exportGroupIndex(groups), [groups]);
  // Groups below a ticked group are already included; only the outermost ticks are sent.
  const outermost = scope === "groups" ? outermostExportGroups(index, ticked) : [];
  const query = outermost.join(",");
  const selection = useQuery({ queryKey: ["msproject-export", projectId, query], queryFn: async ({ signal }) => await (await post(outermost, "summary", signal)).json() as MsProjectExportSummary,
    enabled: query !== "", placeholderData: keepPreviousData, ...options });

  const nothingTicked = scope === "groups" && !query;
  const data = scope === "project" ? whole.data ?? null : query ? selection.data ?? null : null;
  const loading = scope === "project" ? whole.isFetching : query ? selection.isFetching || selection.isPlaceholderData : false;
  const failure = scope === "groups" && query ? selection.error : whole.error;
  const error = failure instanceof Error ? failure.message : null;
  const totals = data?.totals;
  const empty = !!totals && totals.groups + totals.workPackages === 0;
  const ready = !loading && !error && !!data && !empty && !downloading;
  const summary = totals ? [plural(totals.groups, "summary task"), plural(totals.workPackages, "task"), `${formatExactHours(totals.workHours)} hours`].join(", ") : "";
  const reason = nothingTicked ? "Tick at least one group." : downloading ? "Preparing the download…" : loading ? "Preparing the export…" : empty ? "Nothing to export." : error ? "The export could not be prepared." : "";
  const status = announcement || (!loading && totals && !empty && !nothingTicked ? `Ready to export ${summary}.` : "");

  const reset = () => { setAnnouncement(""); setDownloadError(null); };
  const toggle = (id: string, checked: boolean) => { reset(); setTicked(current => { const next = new Set(current); if (checked) next.add(id); else next.delete(id); return next; }); };
  const download = async () => {
    if (!ready || !data) return;
    reset(); setDownloading(true);
    try {
      const blob = await (await post(outermost, "xlsx")).blob();
      if (!blob.size) throw new Error("The MS Project download was empty. Please try again.");
      const url = URL.createObjectURL(blob), link = document.createElement("a");
      link.href = url; link.download = data.file; link.click(); setTimeout(() => URL.revokeObjectURL(url), 60_000);
      // No diagnosis record: the dialog promises that nothing keeps a record of the export.
      setAnnouncement(`${data.file} download started.`);
    } catch (failed) {
      setDownloadError(failed instanceof Error ? failed.message : "The MS Project export could not be downloaded. Check the connection and try again.");
    } finally { setDownloading(false); }
  };

  return <dialog ref={ref} className="editing-dialog jira-export-dialog msproject-export-dialog" data-size="standard" aria-labelledby={titleId} aria-describedby={introId}
    onCancel={event => { event.preventDefault(); onClose(); }} onClose={() => { if (!ref.current?.open) onClose(); }}>
    <header role="none" className="editing-dialog-header"><div><span className="editing-eyebrow">Export</span><h2 id={titleId}>Export to MS Project</h2></div>
      <button type="button" className="icon-button" aria-label="Close" onClick={onClose}><X size={19} aria-hidden="true" /></button></header>
    <div className="editing-dialog-body">
      <p id={introId}>Download an Excel file for the MS Project Import Wizard. Each group becomes a summary task and each work package a task.
        The {PRODUCT_NAME_ASCII} ID column lets later imports update the same tasks without touching tasks added in MS Project.
        {" "}{PRODUCT_NAME} does not connect to MS Project and does not save a record of this export.</p>
      <div className="jira-export-hint" role="note"><Info size={16} aria-hidden="true" /><p><strong>MS Project:</strong> use the import map “{PRODUCT_NAME_ASCII} first import” once,
        then “{PRODUCT_NAME_ASCII} merge” for every later export. The user guide section “Export to MS Project” sets both up.
        Items removed in {PRODUCT_NAME} stay in the file with the status “Removed in {PRODUCT_NAME_ASCII}”.</p></div>
      <div className="jira-export-options">
        <fieldset className="jira-export-choice">
          <legend>Export</legend>
          {([["project", "Whole project", "Every group and work package."], ["groups", "Ticked groups", "The ticked groups with everything inside them."]] as const).map(([value, label, hint]) =>
            <label key={value}><input type="radio" name={`${titleId}-scope`} value={value} checked={scope === value} aria-describedby={`${titleId}-scope-${value}`}
              onChange={() => { reset(); setScope(value); }} />
              <span><span className="jira-export-choice-label">{label}</span><small id={`${titleId}-scope-${value}`}>{hint}</small></span></label>)}
        </fieldset>
      </div>
      {scope === "groups" ? <>
        {whole.data && whole.data.ungroupedWorkPackages > 0 ? <p className="jira-export-note">{plural(whole.data.ungroupedWorkPackages, "work package is", "work packages are")} outside any group and only exported with the whole project.</p> : null}
        <fieldset className="jira-export-groups">
          <legend>Groups</legend>
          {!whole.data && whole.isFetching ? <p className="muted">Loading groups…</p> : null}
          {whole.data && !groups.length ? <p className="muted">This project has no groups to export.</p> : null}
          {groups.length ? <ExportGroupList index={index} ticked={ticked} toggle={toggle} /> : null}
        </fieldset>
      </> : null}
      {error ? <div role="alert" className="editing-notice editing-notice--destructive"><CircleAlert size={16} aria-hidden="true" /><p>{error}</p></div> : null}
      {downloadError && !error ? <div role="alert" className="editing-notice editing-notice--destructive"><CircleAlert size={16} aria-hidden="true" /><p>{downloadError}</p></div> : null}
      {totals && !nothingTicked && !error ? <section className="jira-export-result" aria-labelledby={`${titleId}-result`} aria-busy={loading}>
        <h3 id={`${titleId}-result`}>In the file</h3>
        <p className="jira-export-totals">{loading ? "Preparing the export…" : <>{empty ? "Nothing to export." : summary}
          {totals.removed ? ` · ${plural(totals.removed, "row")} removed in ${PRODUCT_NAME}` : ""}</>}</p>
      </section> : null}
    </div>
    <footer role="none" className="editing-dialog-footer">
      <span className="editing-footer-note" id={noteId}>{ready ? data?.file : reason}</span>
      <div className="editing-footer-actions">
        <button type="button" className="tool-button" aria-disabled={!ready} aria-describedby={ready ? undefined : noteId}
          onClick={() => void download()}><Download size={14} aria-hidden="true" />Download for MS Project (.xlsx)</button>
        <button type="button" className="tool-button primary-action" onClick={onClose}>Close</button>
      </div>
      <span className="sr-only" role="status">{status}</span>
    </footer>
  </dialog>;
}
