"use client";
import { CircleAlert, Info, X } from "lucide-react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { JiraExportResponse } from "@/contracts/jira-export";
import { jiraEpicGroupsInPlay, jiraImporterTasks, jiraKeyForRequest, jiraKeyProblem, type JiraExportMode, type JiraImporterEpic, type JiraImporterPackage, type JiraIssueType } from "@/domain/jira-export/jira-export";
import { recordAction } from "@/features/diagnostics/capture";
import { useWorkspaceDraft } from "@/features/editing/editor-session";
import { formatExactHours } from "@/domain/workspace/project-view";
import { PRODUCT_NAME } from "@/shared/product-name";
import { plainError } from "@/shared/plain-language";
import { JIRA_EXPORT_REVIEW_NOTE, JIRA_NOTHING_TO_EXPORT, jiraEpicsDownloadAnnouncement, jiraImporterKeysAfterEpicsDownload, jiraImporterKeysReason, jiraImporterShownProblem, jiraNoEpicTasksReason, jiraNothingExported } from "./jira-importer-keys";
import { JiraImporterSteps } from "./jira-importer-steps";
import { ExportGroupList } from "./export-group-list";
import { effectiveEpicGroups, exportGroupIndex, outermostExportGroups } from "./export-group-ticks";
import { ExistingEpicKeyField, JIRA_EXPORT_WAIT_MESSAGE, JiraExportFooter, jiraNoTasksReason, jiraWorkItemWords } from "./jira-export-parts";

const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

const MODES: Array<{ value: JiraExportMode; label: string; hint: string }> = [
  { value: "epics-and-tasks", label: "Epics and work packages", hint: "One epic per Epic group and phase, with the work packages below it." },
  { value: "existing-epics", label: "Work packages under existing epics", hint: "You type the key of an existing Jira epic for each Epic group. No epics are created." },
  { value: "epics-only", label: "Epics only", hint: "One epic per Epic group and phase, without work packages." },
];
type Route = "rovo" | "importer";
/** Typed epic keys reach the server after a short pause, not on every keystroke. */
const KEY_DELAY_MS = 300;

/**
 * Export to Jira (D-198 / ADR-103, #744): tick groups, choose the mode and the work type (#745), check the totals,
 * refusals and notices, then copy or download the Rovo instructions, which carry the data as a CSV block. Rovo only
 * (#753) for the instructions. The importer route (#757) instead gives two CSV files for Jira's own importer: the epics,
 * then the tasks with the Jira keys typed for their epics. Read-only: nothing in the project changes and no epic key is
 * stored.
 */
export function JiraExportDialog({ projectId, onClose }: { projectId: string; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId(), introId = useId();
  const [ticked, setTicked] = useState<Set<string>>(new Set());
  // The person's own Epic ticks (#1040); a group without a choice is an Epic group when it is an outermost exported group.
  const [epicChoices, setEpicChoices] = useState<ReadonlyMap<string, boolean>>(new Map());
  // A failed copy leaves the package available: the download and another Copy still work.
  const [copyError, setCopyError] = useState<string | null>(null);
  // Copy and download events; selection changes clear them so the live region reports the new result.
  const [announcement, setAnnouncement] = useState("");
  const [mode, setMode] = useState<JiraExportMode>("epics-and-tasks");
  const [issueType, setIssueType] = useState<JiraIssueType>("Task");
  // Epic keys per ticked group (mode "existing-epics"); kept in the dialog only, never stored.
  const [keys, setKeys] = useState<Record<string, string>>({});
  const [sentKeys, setSentKeys] = useState<Record<string, string>>({});
  // Key fields show their message after they were left or an export was attempted, not while the key is being typed.
  const [touched, setTouched] = useState<Set<string>>(new Set());
  const [attempted, setAttempted] = useState(false);
  useEffect(() => { const timer = setTimeout(() => setSentKeys(keys), KEY_DELAY_MS); return () => clearTimeout(timer); }, [keys]);
  const [route, setRoute] = useState<Route>("rovo");
  // Importer route (#757): the keys of the epics created from the epics file, by epic reference.
  const [importerKeys, setImporterKeys] = useState<Record<string, string>>({});
  const [importerTouched, setImporterTouched] = useState<Set<string>>(new Set());
  const [tasksAttempted, setTasksAttempted] = useState(false);
  // True after a new epics file download cleared typed keys, until a key is typed again (#785).
  const [keysCleared, setKeysCleared] = useState(false);
  // The response whose epics file was downloaded, kept in dialog memory only: the tasks file is made from it, never from
  // a later fetch, so a project change between the two downloads cannot reach the tasks file or change its run label.
  const [held, setHeld] = useState<{ selectionKey: string; importer: JiraImporterPackage; name: string; runLabel: string } | null>(null);
  // True after Copy or a download was chosen while the export was still being prepared (#797); any change clears it.
  const [waiting, setWaiting] = useState(false);
  useWorkspaceDraft({ dirty: Object.values(keys).some(Boolean) || Object.values(importerKeys).some(Boolean), discard: onClose });

  useEffect(() => {
    const dialog = ref.current;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    dialog?.showModal(); recordAction("dialog.opened");
    return () => { dialog?.close(); if (opener?.isConnected) opener.focus({ preventScroll: true }); };
  }, []);

  // POST so that up to 1,000 ticked groups fit (a URL cannot carry them); the route reads only and writes nothing.
  const read = async (body: { groups: string[]; epics?: string[]; mode?: JiraExportMode; issueType?: JiraIssueType; epicKeys?: Record<string, string> }, signal: AbortSignal) => {
    const response = await fetch(`/api/projects/${projectId}/export/jira`, { method: "POST", cache: "no-store", signal,
      headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    if (!response.ok) {
      const failure: { error?: { message?: string; code?: string } } | null = await response.json().catch(() => null);
      throw new Error(plainError(failure?.error, response.status, "The Jira export could not be prepared. Please try again."));
    }
    return await response.json() as JiraExportResponse;
  };
  const options = { staleTime: 0, gcTime: 0, retry: false, refetchOnWindowFocus: false } as const;
  // The group tree comes from the unselected request; the selection request reports totals, refusals and the package.
  const tree = useQuery({ queryKey: ["jira-export", projectId, ""], queryFn: ({ signal }) => read({ groups: [] }, signal), ...options });

  // Groups below a ticked group are already included; only the outermost Export ticks are sent, with every Epic group (#1040).
  const groups = useMemo(() => tree.data?.groups ?? [], [tree.data]);
  const index = useMemo(() => exportGroupIndex(groups), [groups]);
  const outermost = outermostExportGroups(index, ticked);
  const epicGroups = effectiveEpicGroups(index, ticked, epicChoices);
  const query = outermost.join(",");
  const epicQuery = epicGroups.join(",");
  const existing = mode === "existing-epics";
  // Mode "existing-epics": one key per Epic group in play, the same rule as on the server.
  const keyGroups = existing ? jiraEpicGroupsInPlay(groups, new Set(outermost), new Set(epicGroups)) : [];
  // Bounded for the request without ever turning a malformed key into a valid one (see jiraKeyForRequest).
  const keyOf = (id: string, from: Record<string, string>) => jiraKeyForRequest(from[id] ?? "");
  const epicKeys = existing ? Object.fromEntries(keyGroups.map(id => [id, keyOf(id, sentKeys)])) : {};
  const keysPending = existing && keyGroups.some(id => keyOf(id, keys) !== keyOf(id, sentKeys));
  const importer = route === "importer";
  const body = { groups: outermost, epics: epicGroups, mode, issueType, epicKeys };
  const result = useQuery({ queryKey: ["jira-export", projectId, query, epicQuery, mode, issueType, JSON.stringify(epicKeys)],
    queryFn: ({ signal }) => read(body, signal), enabled: query !== "", placeholderData: keepPreviousData, ...options });
  const data = query ? result.data ?? null : tree.data ?? null;
  const loading = query ? result.isFetching || result.isPlaceholderData || keysPending : tree.isFetching;
  const failure = query ? result.error : tree.error;
  const error = failure instanceof Error ? failure.message : null;

  const selection = data?.selection;
  // Copy and Download also need every key field valid here, not only the server's answer.
  const localKeysValid = !existing || keyGroups.every(id => jiraKeyProblem(keys[id]) === null);
  const ready = !loading && !error && !!selection?.instructions && localKeysValid;
  // The key fields are checked here, the same way as on the server, so each message sits at its field.
  const keyProblems = existing ? keyGroups.flatMap(id => { const problem = jiraKeyProblem(keys[id]); return problem ? [{ id, problem }] : []; }) : [];
  const keysRefused = keyProblems.length > 0;
  const workRefused = !!selection && (selection.refusals.unallocated.length + selection.refusals.titleTooLong.length + selection.refusals.phaseLabelClash.length) > 0;
  const { item, items } = jiraWorkItemWords(issueType);
  const summary = (totals: { epics: number; tasks: number; hours: string }, separator: string) => mode === "epics-only" ? plural(totals.epics, "epic")
    : mode === "existing-epics" ? [plural(totals.tasks, item, items), `${formatExactHours(totals.hours)} hours`, `under ${plural(keysRefused || keysPending || loading ? keyGroups.length : selection?.existingEpics.length ?? 0, "existing epic")}`].join(separator)
      : [plural(totals.epics, "epic"), plural(totals.tasks, item, items), `${formatExactHours(totals.hours)} hours`].join(separator);
  const keysReason = "Enter a valid Jira epic key for every Epic group.";
  const waitShown = waiting && loading;
  const status = announcement || (waitShown ? JIRA_EXPORT_WAIT_MESSAGE : !query || loading || !selection ? "" : workRefused ? "Cannot export yet. Fix the listed work packages first."
    : keysRefused || selection.refused ? `Export blocked. ${keysReason}` : jiraNothingExported(selection) ? JIRA_NOTHING_TO_EXPORT : `Ready to export ${summary(selection.totals, ", ")}.`);
  const reset = () => { setAnnouncement(""); setCopyError(null); setWaiting(false); };
  // A new mode or group selection starts the key messages afresh: only fields left or a new attempt show them.
  const restartKeyMessages = () => { setAttempted(false); setTouched(new Set()); setTasksAttempted(false); setImporterTouched(new Set()); setKeysCleared(false); };
  const toggle = (id: string, checked: boolean) => { reset(); restartKeyMessages(); setTicked(current => { const next = new Set(current); if (checked) next.add(id); else next.delete(id); return next; }); };
  const toggleEpic = (id: string, checked: boolean) => { reset(); restartKeyMessages(); setEpicChoices(current => new Map(current).set(id, checked)); };
  const epicTicks = { epics: new Set(epicGroups), toggle: toggleEpic };
  // A blocked Copy or Download with key problems shows every key message and moves focus to the first such field. While the
  // export is still being prepared the footer says so instead (JiraExportFooter calls onWait, #797).
  const showKeyMessages = () => {
    setAttempted(true);
    document.getElementById(`${titleId}-key-${keyProblems[0]!.id}`)?.focus();
  };
  const save = (content: string, name: string, type: string) => {
    const url = URL.createObjectURL(new Blob([content], { type })), link = document.createElement("a");
    link.href = url; link.download = name; link.click(); setTimeout(() => URL.revokeObjectURL(url), 60_000);
    // No diagnosis record: the dialog promises that nothing keeps a record of the export.
    setAnnouncement(`${name} download started.`);
  };
  // Importer route: the epics file (not in mode "existing-epics") and the tasks file (not in mode "epics-only").
  const files = selection?.importer;
  const epicsReady = !loading && !error && !!files?.epicsCsv;
  // Two steps: the tasks file comes from the held response of the epics download, as long as the choices are unchanged.
  // Existing epics: one step, from the current response.
  const selectionKey = JSON.stringify([query, epicQuery, mode, issueType]);
  const twoSteps = mode === "epics-and-tasks";
  const heldNow = twoSteps && held?.selectionKey === selectionKey ? held : null;
  const source = twoSteps ? heldNow?.importer ?? null : mode === "existing-epics" && !loading && !error ? files ?? null : null;
  const tasks = useMemo(() => source ? jiraImporterTasks(source, importerKeys) : null, [source, importerKeys]);
  const tasksReady = !!tasks?.tasksCsv;
  const importerEpics = tasks?.epics ?? [];
  const epicKeyProblems = importerEpics.filter(epic => epic.problem);
  const tasksReason = !query || !files ? null
    : twoSteps && !heldNow ? "Download and import the epics file in Jira first, then type each new epic's Jira key below."
      : source && !source.taskRows.length ? jiraNoEpicTasksReason(selection?.notExported ?? []) ?? jiraNoTasksReason(issueType)
        : jiraImporterKeysReason(importerEpics);
  // The epic's own problem from jiraImporterTasks, so a key typed twice shows "duplicate" at the field (#785).
  const shownEpicProblem = (epic: JiraImporterEpic) => jiraImporterShownProblem(epic, { attempted: tasksAttempted, touched: importerTouched });
  const downloadEpics = () => {
    save(files!.epicsCsv!, data!.files.importerEpics, "text/csv;charset=utf-8");
    if (twoSteps) {
      setHeld({ selectionKey, importer: files!, name: data!.files.importerTasks, runLabel: selection!.runLabel });
      // Keys typed for an earlier epics file belong to other Jira epics: a new download clears them (#785).
      setAnnouncement(jiraEpicsDownloadAnnouncement(data!.files.importerEpics, importerKeys));
      const next = jiraImporterKeysAfterEpicsDownload(importerKeys);
      setKeysCleared(next.cleared); setImporterKeys(next.keys); setImporterTouched(next.touched); setTasksAttempted(next.attempted);
    }
  };
  const downloadTasks = () => save(tasks!.tasksCsv!, heldNow?.name ?? data!.files.importerTasks, "text/csv;charset=utf-8");
  const showEpicKeyMessages = () => {
    setTasksAttempted(true);
    document.getElementById(`${titleId}-epic-${epicKeyProblems[0]!.ref}`)?.focus();
  };
  const copy = async () => {
    try { await navigator.clipboard.writeText(selection!.instructions!); setCopyError(null); setAnnouncement("Instructions copied. Paste them into Rovo in Thinking mode."); }
    catch { setAnnouncement(""); setCopyError("Could not copy the instructions. Try again, or click Download instructions."); }
  };
  const reason = !query ? "Tick at least one group." : loading ? "Preparing the export…" : workRefused ? "Correct the listed work packages first."
    : keysRefused || selection?.refused ? keysReason : "Nothing to export.";
  const intro = mode === "existing-epics" ? `Tick Export on the groups to export and Epic on the groups whose existing Jira epic takes their work, then enter each epic's key. Each work package becomes one ${item} per phase under the epic of the nearest Epic group above it, using expected effort as the original estimate.`
    : mode === "epics-only" ? "Tick Export on the groups to export and Epic on the groups that become epics. Each Epic group becomes one Jira epic for each phase its work uses. No work packages are exported."
      : `Tick Export on the groups to export and Epic on the groups that become epics. Each Epic group becomes one Jira epic per phase, and each work package becomes one ${item} per phase under the nearest Epic group above it, using expected effort as the original estimate.`;

  return <dialog ref={ref} className="editing-dialog jira-export-dialog" data-size="standard" aria-labelledby={titleId} aria-describedby={introId}
    onCancel={event => { event.preventDefault(); onClose(); }} onClose={() => { if (!ref.current?.open) onClose(); }}>
    <header role="none" className="editing-dialog-header"><div><span className="editing-eyebrow">Export</span><h2 id={titleId}>Export to Jira</h2></div>
      <button type="button" className="icon-button" aria-label="Close" onClick={onClose}><X size={19} aria-hidden="true" /></button></header>
    <div className="editing-dialog-body">
      <p id={introId}>{intro} {PRODUCT_NAME} does not connect to Jira and does not save a record of this export.</p>
      {importer ? <div className="jira-export-hint" role="note"><Info size={16} aria-hidden="true" /><p><strong>Jira importer:</strong> {mode === "epics-and-tasks" ? "load the epics file first, type the keys of the new epics, then load the tasks file." : "load the file with Jira’s CSV importer."} No Rovo needed.</p></div>
        : <div className="jira-export-hint" role="note"><Info size={16} aria-hidden="true" /><p><strong>Rovo:</strong> Switch Rovo to <strong>Thinking</strong> mode before pasting these instructions. Auto mode is unreliable for this import.</p></div>}
      <p className="jira-export-note">{JIRA_EXPORT_REVIEW_NOTE}</p>
      {data && data.ungroupedWorkPackages > 0 ? <p className="jira-export-note">{plural(data.ungroupedWorkPackages, "work package is", "work packages are")} outside any group and cannot be exported. To include a work package in the export, move it into a group.</p> : null}
      <div className="jira-export-options">
        <fieldset className="jira-export-choice">
          <legend>Hand over with</legend>
          {([["rovo", "Rovo instructions", "Copy or download one text for Rovo, the AI assistant in Jira. Rovo checks for duplicates."],
            ["importer", "Jira importer (CSV files)", "Download CSV files for Jira’s own importer. No Rovo needed, no duplicate check."]] as const).map(([value, label, hint]) =>
            <label key={value}><input type="radio" name={`${titleId}-route`} value={value} checked={route === value} aria-describedby={`${titleId}-route-${value}`}
              onChange={() => { reset(); restartKeyMessages(); setRoute(value); }} />
              <span><span className="jira-export-choice-label">{label}</span><small id={`${titleId}-route-${value}`}>{hint}</small></span></label>)}
        </fieldset>
        <fieldset className="jira-export-choice">
          <legend>Create in Jira</legend>
          {MODES.map(option => <label key={option.value}><input type="radio" name={`${titleId}-mode`} value={option.value} checked={mode === option.value}
            aria-describedby={`${titleId}-mode-${option.value}`} onChange={() => { reset(); restartKeyMessages(); setMode(option.value); }} />
            <span><span className="jira-export-choice-label">{option.label}</span><small id={`${titleId}-mode-${option.value}`}>{option.hint}</small></span></label>)}
        </fieldset>
        {mode !== "epics-only" ? <fieldset className="jira-export-choice">
          <legend>Work type of work packages</legend>
          {(["Task", "Story"] as const).map(type => <label key={type}><input type="radio" name={`${titleId}-type`} value={type} checked={issueType === type}
            aria-describedby={`${titleId}-type-hint`} onChange={() => { reset(); restartKeyMessages(); setIssueType(type); }} /><span className="jira-export-choice-label">{type}</span></label>)}
          <small id={`${titleId}-type-hint`}>If the Jira space has no such work type, Rovo skips those rows and reports them.</small>
        </fieldset> : null}
      </div>
      <fieldset className="jira-export-groups">
        <legend>Groups</legend>
        {!data && loading ? <p className="muted">Loading groups…</p> : null}
        {data && !groups.length ? <p className="muted">This project has no groups to export.</p> : null}
        {groups.length ? <p className="jira-export-note"><strong>Export</strong> includes the group and everything inside it. <strong>Epic</strong> makes the group a Jira epic;
          each work package goes under the nearest Epic group above it. A ticked group starts as an Epic group.</p> : null}
        {groups.length ? <ExportGroupList index={index} ticked={ticked} toggle={toggle} epic={epicTicks} /> : null}
      </fieldset>
      {existing && keyGroups.length ? <fieldset className="jira-export-keys">
        <legend>Existing Jira epics</legend>
        <p className="jira-export-note">{PRODUCT_NAME} cannot check if these epic keys exist in Jira. Rovo will skip and report any work package whose epic it cannot find.</p>
        {groups.filter(group => keyGroups.includes(group.id)).map(group => {
          const problem = jiraKeyProblem(keys[group.id]);
          return <ExistingEpicKeyField key={group.id} inputId={`${titleId}-key-${group.id}`} title={group.title} value={keys[group.id] ?? ""}
            shown={problem && (attempted || touched.has(group.id)) ? problem : null}
            onChange={value => { reset(); setKeys(current => ({ ...current, [group.id]: value })); }}
            onBlur={() => setTouched(current => new Set(current).add(group.id))} />;
        })}
      </fieldset> : null}
      {error ? <div role="alert" className="editing-notice editing-notice--destructive"><CircleAlert size={16} aria-hidden="true" /><p>{error}</p></div> : null}
      {copyError && !error ? <div role="alert" className="editing-notice editing-notice--destructive"><CircleAlert size={16} aria-hidden="true" /><p>{copyError}</p></div> : null}
      {selection && query && !error ? <section className="jira-export-result" aria-labelledby={`${titleId}-result`} aria-busy={loading}>
        <h3 id={`${titleId}-result`}>What will be exported</h3>
        {/* While the new mode, work type or selection loads, the previous response is not shown as if it were the new one. */}
        <p className="jira-export-totals">{loading ? "Preparing the export…" : workRefused ? "Nothing ready to export. Fix the issues below first." : summary(selection.totals, " · ")}</p>
        {selection.refusals.unallocated.length ? <div className="editing-notice editing-notice--destructive"><CircleAlert size={16} aria-hidden="true" /><div>
          <p><strong>Export refused:</strong> expected effort is not fully allocated to phases. Open each work package below and allocate all of its expected hours.</p>
          <ul>{selection.refusals.unallocated.map(item => <li key={item.id}>{item.path} &gt; {item.title}: {formatExactHours(item.allocatedHours)} of {formatExactHours(item.expectedHours)} h allocated</li>)}</ul></div></div> : null}
        {selection.refusals.titleTooLong.length ? <div className="editing-notice editing-notice--destructive"><CircleAlert size={16} aria-hidden="true" /><div>
          <p><strong>Export refused:</strong> Jira accepts titles of up to 255 characters, phase suffix included. Shorten these titles.</p>
          <ul>{selection.refusals.titleTooLong.map(item => <li key={`${item.id}:${item.summary}`}>{item.path} &gt; {item.title.length > 80 ? `${item.title.slice(0, 80)}…` : item.title} ({item.length} characters)</li>)}</ul></div></div> : null}
        {selection.refusals.phaseLabelClash.length ? <div className="editing-notice editing-notice--destructive"><CircleAlert size={16} aria-hidden="true" /><div>
          <p><strong>Export refused:</strong> these phases produce the same Jira phase label, so Rovo could not tell them apart. Rename one phase in each pair.</p>
          <ul>{selection.refusals.phaseLabelClash.map(clash => <li key={clash.label}>{clash.phases.join(", ")} → {clash.label}</li>)}</ul></div></div> : null}
        <NotExported items={selection.notExported.filter(item => item.reason === "no-epic")} heading="Not exported: no Epic group above"
          hint="Tick Epic on a group above these work packages to include them." />
        <NotExported items={selection.notExported.filter(item => item.reason === "no-estimate")} heading="Not exported: no estimate" />
      </section> : null}
      {importer && selection && query && !error && !selection.refused ? <JiraImporterSteps idPrefix={titleId} mode={mode} issueType={issueType} epics={importerEpics} keys={importerKeys}
        taskRows={(twoSteps ? heldNow?.importer ?? files : files)?.taskRows ?? []}
        onKey={(ref, value) => { reset(); setKeysCleared(false); setImporterKeys(current => ({ ...current, [ref]: value })); }} shown={shownEpicProblem} keysCleared={keysCleared}
        onLeave={ref => setImporterTouched(current => new Set(current).add(ref))} tasksReasonId={`${titleId}-tasks-reason`} tasksReason={tasksReason}
        hours={mode === "epics-only" ? null : formatExactHours(selection.totals.hours)} /> : null}
    </div>
    <JiraExportFooter noteId={`${titleId}-reason`} tasksDescribedBy={selection && !selection.refused && tasksReason ? `${titleId}-tasks-reason` : `${titleId}-reason`}
      route={route} mode={mode} response={selection ?? null} held={heldNow} ready={ready} epicsReady={epicsReady} tasksReady={tasksReady} loading={loading}
      keysRefused={keysRefused} epicKeyProblems={epicKeyProblems.length > 0} waiting={waiting} reason={reason} status={status}
      onCopy={() => void copy()} onDownloadInstructions={() => save(selection!.instructions!, data!.files.instructions, "text/markdown;charset=utf-8")}
      onDownloadEpics={downloadEpics} onDownloadTasks={downloadTasks} onShowKeyMessages={showKeyMessages} onShowEpicKeyMessages={showEpicKeyMessages}
      onWait={() => setWaiting(true)} onClose={onClose} />
  </dialog>;
}

/** Work packages of the export that are left out, with the reason as heading and their count (#1040: never dropped silently). */
function NotExported({ items, heading, hint }: { items: Array<{ id: string; title: string; path: string }>; heading: string; hint?: string }) {
  if (!items.length) return null;
  return <div className="editing-notice"><p><strong>{heading} ({items.length})</strong>{hint ? ` ${hint}` : ""}</p>
    <ul>{items.map(item => <li key={item.id}>{item.path} &gt; {item.title}</li>)}</ul></div>;
}
