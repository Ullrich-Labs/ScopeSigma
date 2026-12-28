"use client";
import { downloadDiagnosticsExport } from "./download-diagnostics-export";
import { useCallback, useEffect, useId, useState } from "react";
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { Activity, Check, CircleAlert, Download, RefreshCw } from "lucide-react";
import { PRODUCT_NAME, PRODUCT_WORDMARK } from "@/shared/product-name";
import { browserActorHeaders } from "@/features/attribution/browser-actor";
import { MessageBar, MessageAction } from "@/features/shell/message-bar";
import type { WorkspaceProject } from "@/contracts/scope-workspace";
import { localTime, utcTime, validActionFilter, verboseTimeLeft } from "./diagnostics-format";
import { DiagnosisLog, LevelLabel, type LogEvent } from "./diagnosis-log";
import { useDatabaseRestart } from "./database-restart";
import { diagnosticsStatus, refreshDiagnosticsStatus, subscribeDiagnosticsStatus } from "./capture";
type Status = {
    lastDatabaseRestart: { at: string; detectedAt: string } | null;
    serverStartedAt: string;
    databaseStartedAt: string | null;
    verbose: {
        on: boolean;
        until?: string;
    };
};
async function read<T>(url: string): Promise<T> { const response = await fetch(url, { cache: "no-store" }); if (!response.ok)
    throw Error("Read failed"); return response.json(); }
const levels = ["error", "warning", "info", "debug"] as const;
export function DiagnosticsScreen() {
    const client = useQueryClient();
    const title = useId(), verboseId = useId(), levelId = useId(), hintId = useId();
    const [selected, setSelected] = useState<string[]>(["error", "warning", "info"]), [source, setSource] = useState(""), [windowMs, setWindowMs] = useState(86400000), [action, setAction] = useState(""), [debounced, setDebounced] = useState(""), [project, setProject] = useState(""), [auto, setAuto] = useState(false), [now, setNow] = useState(() => Date.now());
    const [busy, setBusy] = useState(false), [failed, setFailed] = useState(false), [copy, setCopy] = useState("");
    const [downloading, setDownloading] = useState(false), [downloadError, setDownloadError] = useState(false), [downloadCut, setDownloadCut] = useState(false);
    const status = useQuery({ queryKey: ["diagnosis-status"], queryFn: () => read<Status>("/api/diagnostics/status") });
    const counts = useQuery({ queryKey: ["diagnosis-counts"], queryFn: () => read<{
            error: number;
            warning: number;
        }>("/api/diagnostics/counts") });
    const about = useQuery({ queryKey: ["diagnosis-about"], queryFn: () => read<{
            releaseLabel: string;
        }>("/api/about") });
    const projects = useQuery({ queryKey: ["diagnosis-projects"], queryFn: () => read<WorkspaceProject[]>("/api/projects") });
    useEffect(() => { const timer = setTimeout(() => setDebounced(action.toLowerCase().trim()), 300); return () => clearTimeout(timer); }, [action]);
    const valid = validActionFilter(debounced), enabled = valid && selected.length > 0;
    // The restart bar follows capture's one status poll per tab (60 s and window focus), like the workspace.
    const { at: restartAt } = useDatabaseRestart();
    const logParams = () => { const params = new URLSearchParams({ from: new Date(Date.now() - windowMs).toISOString() }); selected.forEach(level => params.append("level", level)); if (source)
            params.set("source", source); if (debounced)
            params.set("action", debounced); if (project)
            params.set("projectId", project); return params; };
    const download = async () => {
        if (!enabled || downloading) return;
        setDownloading(true); setDownloadError(false); setDownloadCut(false);
        try {
            const result = await downloadDiagnosticsExport(logParams());
            setCopy(`Log downloaded: ${result.count} entries.`);
            setDownloadCut(result.cut);
        } catch { setDownloadError(true); } finally { setDownloading(false); }
    };
    const log = useInfiniteQuery({ queryKey: ["diagnosis-log", selected, source, windowMs, debounced, project], enabled, initialPageParam: null as string | null,
        queryFn: ({ pageParam }) => { const params = logParams(); if (pageParam)
            params.set("cursor", pageParam); return read<{
            events: LogEvent[];
            cursor: string | null;
        }>(`/api/diagnostics/events?${params}`); }, getNextPageParam: page => page.cursor ?? undefined });
    const { refetch: refetchLog } = log, { refetch: refetchStatus } = status, { refetch: refetchCounts } = counts;
    const refresh = useCallback(() => { if (enabled) {
        void refetchLog();
    } void refetchStatus(); void refetchCounts(); }, [enabled, refetchLog, refetchStatus, refetchCounts]);
    // Infinite-query cache is trimmed before refreshing so polling always returns to newest.
    const resetPages = useCallback(() => { client.setQueriesData<{
        pages: unknown[];
        pageParams: unknown[];
    }>({ queryKey: ["diagnosis-log"] }, data => data ? { ...data, pages: data.pages.slice(0, 1), pageParams: data.pageParams.slice(0, 1) } : data); }, [client]);
    const newest = useCallback(() => { resetPages(); refresh(); }, [resetPages, refresh]);
    useEffect(() => { if (!auto)
        return; const timer = setInterval(() => { if (document.visibilityState === "visible")
        newest(); }, 5000); return () => clearInterval(timer); }, [auto, newest]);
    useEffect(() => { const timer = setInterval(() => { const time = Date.now(); setNow(time);  }, 15000); return () => clearInterval(timer); }, []);
    // Capture reads the status once per window focus (and each minute); the page takes that read instead of its own (#200).
    useEffect(() => subscribeDiagnosticsStatus(() => { const data = diagnosticsStatus(); if (data) client.setQueryData(["diagnosis-status"], data as Status); }), [client]);
    useEffect(() => { const focus = () => setNow(Date.now()); window.addEventListener("focus", focus); return () => window.removeEventListener("focus", focus); }, []);
    const verboseUntil = status.data?.verbose.on ? status.data.verbose.until : undefined;
    // An expired switch is re-read through capture, which joins a read already in flight (focus, minute poll); a failed read retries on the next clock tick.
    useEffect(() => { if (verboseUntil && Date.parse(verboseUntil) <= now && !refreshDiagnosticsStatus()) void refetchStatus(); }, [verboseUntil, now, refetchStatus]);
    const timeLeft = verboseTimeLeft(verboseUntil, now);
    const on = !!timeLeft;
    const toggle = async () => { if (busy)
        return; setBusy(true); setFailed(false); try {
        const response = await fetch("/api/diagnostics/verbose", { method: "POST", headers: { "Content-Type": "application/json", ...browserActorHeaders() }, body: JSON.stringify({ on: !on }) });
        if (!response.ok)
            throw Error();
        await status.refetch();
        setNow(Date.now());
    }
    catch {
        setFailed(true);
    }
    finally {
        setBusy(false);
    } };
    const events = enabled ? log.data?.pages.flatMap(page => page.events) ?? [] : [];
    const retryStatus = () => { void status.refetch(); void counts.refetch(); void about.refetch(); };
    const date = (iso: string | null | undefined) => iso ? <time dateTime={iso} title={utcTime(iso)}>{localTime(iso)}</time> : <span className="muted">{iso === null ? "Unavailable" : "—"}</span>;
    return <div className="diagnosis-page"><header className="app-header"><div className="brand" role="group" aria-label={PRODUCT_NAME}><div className="brand__wordmark">{PRODUCT_WORDMARK.lead}<span>{PRODUCT_WORDMARK.accent}</span></div></div></header>
 <main className="diagnosis" aria-labelledby={title}><div><h1 id={title} className="diagnosis__title">Diagnosis</h1><p className="diagnosis__lead">Recent errors, warnings, requests and actions from the last 7 days.</p></div>
 <div className="message-stack diagnosis__messages"><MessageBar tone="info" role="note">Anyone who can open this app can view this page. It logs action names, project IDs and profile names, never field values or file contents.</MessageBar><MessageBar live shown={!!restartAt} tone="warning" className="diagnosis-restart-message">{restartAt ? <>The database restarted at <time dateTime={restartAt} title={utcTime(restartAt)}>{localTime(restartAt, "card")}</time>. Any saves sent during the restart may have failed. Check the log entries around that time.</> : null}</MessageBar>{status.isError || counts.isError || about.isError ? <MessageBar tone="error" role="alert" actions={<MessageAction onClick={retryStatus}>Retry</MessageAction>}>Server status could not be loaded.</MessageBar> : null}</div>
 <div className="diagnosis-status"><dl className="summary-bar diagnosis-summary" aria-label="Server status"><div className="summary-tile"><dt>Server started</dt><dd>{date(status.data?.serverStartedAt)}{about.data ? <small>{about.data.releaseLabel}</small> : null}</dd></div><div className="summary-tile"><dt>Database started</dt><dd>{date(status.data?.databaseStartedAt)}</dd></div><div className="summary-tile"><dt>Errors (24 h)</dt><dd>{counts.data ? counts.data.error : <span className="muted">—</span>}</dd></div><div className="summary-tile"><dt>Warnings (24 h)</dt><dd>{counts.data ? counts.data.warning : <span className="muted">—</span>}</dd></div></dl>
 <section className="diagnosis-verbose" aria-labelledby={verboseId}><h2 id={verboseId}>Verbose logging</h2><button type="button" className="tool-button" aria-disabled={busy} aria-busy={busy} onClick={() => void toggle()}>{on ? "Turn off now" : "Turn on for 30 minutes"}</button><p className="diagnosis-verbose__state" role="status" aria-live="polite">{verboseUntil && timeLeft ? <><Activity size={14} aria-hidden="true"/><span>On until <time dateTime={verboseUntil} title={utcTime(verboseUntil)}>{localTime(verboseUntil, "clock")}</time>, {timeLeft}</span></> : "Off"}</p><p className="diagnosis-verbose__hint">Logs extra detail for all users, then turns itself off after 30 minutes.</p>{failed ? <p role="alert"><CircleAlert size={14} aria-hidden="true"/>Could not change verbose logging. Try again.</p> : null}</section></div>
 <section className="grid-card diagnosis-log" aria-labelledby="log-heading"><h2 id="log-heading" className="sr-only">Log entries</h2><div className="grid-toolbar diagnosis-toolbar" role="group" aria-label="Log filters">
 <div className="diagnosis-levels" role="group" aria-labelledby={levelId}><span id={levelId} className="diagnosis-field__label">Level</span>{levels.map(level => <button type="button" key={level} className="diagnosis-chip" aria-pressed={selected.includes(level)} onClick={() => { resetPages(); setSelected(current => current.includes(level) ? current.filter(v => v !== level) : [...current, level]); }}>{selected.includes(level) ? <Check size={13} aria-hidden="true"/> : null}<LevelLabel level={level}/></button>)}</div><span className="grid-toolbar__divider"/>
 <label className="diagnosis-field"><span className="diagnosis-field__label">Source</span><select value={source} onChange={e => { resetPages(); setSource(e.target.value); }}><option value="">All</option><option value="server">Server</option><option value="client">Browser</option></select></label>
 <label className="diagnosis-field"><span className="diagnosis-field__label">Time</span><select value={windowMs} onChange={e => { resetPages(); setWindowMs(Number(e.target.value)); }}><option value={3600000}>Last hour</option><option value={86400000}>Last 24 hours</option><option value={604800000}>Last 7 days</option></select></label>
 <label className="diagnosis-field"><span className="diagnosis-field__label">Action</span><input type="search" spellCheck={false} autoComplete="off" placeholder="e.g. http.request" value={action} onChange={e => { resetPages(); setAction(e.target.value); }} aria-describedby={!valid ? hintId : undefined}/></label>
 <label className="diagnosis-field"><span className="diagnosis-field__label">Project</span><select value={project} onChange={e => { resetPages(); setProject(e.target.value); }}><option value="">All projects</option>{[...projects.data ?? []].sort((a, b) => a.code.localeCompare(b.code)).map(p => <option key={p.id} value={p.id}>{p.code} · {p.name}</option>)}</select></label>
 <div className="diagnosis-toolbar__end"><button type="button" className="tool-button" aria-disabled={log.isFetching} onClick={() => { if (!log.isFetching)
        newest(); }}><RefreshCw size={15} aria-hidden="true" className={log.isFetching ? "spin" : ""}/>Refresh</button><label className="diagnosis-toggle"><input type="checkbox" role="switch" checked={auto} onChange={e => { setAuto(e.target.checked); if (e.target.checked)
        newest(); }}/>Auto-refresh</label><button type="button" className="tool-button" aria-disabled={!enabled || downloading} aria-busy={downloading} onClick={() => void download()}><Download size={15} aria-hidden="true" />{downloading ? "Preparing download…" : "Download log (.txt)"}</button></div>{!valid ? <p id={hintId} className="diagnosis-field__hint">Enter a lowercase action name, such as http.request.</p> : null}</div>
 {downloadCut ? <MessageBar tone="info" role="status" onDismiss={() => setDownloadCut(false)}>This download includes only the newest 50,000 matching entries. Narrow the time range or filters to download older entries.</MessageBar> : null}
 {downloadError ? <MessageBar tone="error" role="alert" actions={<MessageAction onClick={() => void download()}>Retry</MessageAction>} onDismiss={() => setDownloadError(false)}>The log could not be downloaded.</MessageBar> : null}
 {enabled && log.isError ? <MessageBar tone="error" role="alert" actions={<MessageAction onClick={() => void log.refetch()}>Retry</MessageAction>}>The log could not be loaded.</MessageBar> : null}
 {!(enabled && log.isError && !log.data) ? <><DiagnosisLog events={events} projects={projects.data ?? []} loading={enabled && log.isPending} fetching={log.isFetching} onCopy={setCopy}/>
 <div className="diagnosis-log__footer"><p role="status">Showing {events.length} entries, newest first.</p>{enabled && log.hasNextPage ? <button type="button" className="tool-button" aria-disabled={log.isFetchingNextPage} onClick={() => { setAuto(false); if (!log.isFetchingNextPage)
        void log.fetchNextPage(); }}>{log.isFetchingNextPage ? "Loading older entries…" : "Load older"}</button> : events.length > 0 ? <span>No older entries in this time range.</span> : null}</div></> : null}</section><p className="sr-only" role="status">{copy}</p></main></div>;
}
