"use client";
import { useRef, useState, useMemo, useLayoutEffect, type ReactNode } from "react";
import { useVirtualizer, defaultRangeExtractor } from "@tanstack/react-virtual";
import { useTable, tableFeatures, type ColumnDef } from "@tanstack/react-table";
import { Bug, CircleAlert, TriangleAlert, Info, Copy, ChevronDown, ChevronRight } from "lucide-react";
import type { WorkspaceProject } from "@/contracts/scope-workspace";
import { LocalTimestamp } from "@/shared/local-timestamp";
import { localTime, utcTime } from "./diagnostics-format";
export type LogEvent = {
    id: string;
    time: string;
    level: "error" | "warning" | "info" | "debug";
    source: string;
    action: string;
    projectId: string | null;
    actor_name: string | null;
    outcome: string | null;
    duration_ms: number | null;
    request_id: string | null;
    [key: string]: string | number | null;
};
const levelIcons = { error: CircleAlert, warning: TriangleAlert, info: Info, debug: Bug };
export function LevelLabel({ level }: {
    level: LogEvent["level"];
}) { const Icon = levelIcons[level]; return <span className={`diagnosis-level diagnosis-level--${level}`}><Icon size={13} aria-hidden="true"/><span>{level[0]!.toUpperCase() + level.slice(1)}</span></span>; }
const headers = ["Time", "Level", "Source", "Action", "Project", "Profile", "Outcome", "Duration", "Request id"];
const features = tableFeatures({});
const columns: ColumnDef<typeof features, LogEvent>[] = headers.map(id => ({ id, accessorFn: row => row[id] }));
export function DiagnosisLog({ events, projects, loading, fetching, onCopy }: {
    events: LogEvent[];
    projects: WorkspaceProject[];
    loading: boolean;
    fetching: boolean;
    onCopy: (text: string) => void;
}) {
    const scroller = useRef<HTMLDivElement>(null), header = useRef<HTMLDivElement>(null), refs = useRef(new Map<string, HTMLDivElement>());
    // The keyboard cursor, updated synchronously: keys pressed before focus lands on the new row still act on it.
    const cursor = useRef<string | null>(null);
    const [insets, setInsets] = useState({ header: 0, scrollbar: 0 });
    useLayoutEffect(() => {
        const measure = () => {
            const el = scroller.current;
            if (!el) return;
            const next = { header: header.current?.offsetHeight ?? 0, scrollbar: el.offsetHeight - el.clientHeight };
            setInsets(old => old.header === next.header && old.scrollbar === next.scrollbar ? old : next);
        };
        const observer = new ResizeObserver(measure);
        if (scroller.current) observer.observe(scroller.current);
        if (header.current) observer.observe(header.current);
        measure();
        return () => observer.disconnect();
    }, []);
    const [focused, setFocused] = useState<string | null>(null), [expanded, setExpanded] = useState<string | null>(null);
    const table = useTable({ features, columns, data: events, getRowId: row => row.id });
    const rows = table.getRowModel().rows;
    const focusedIndex = Math.max(0, rows.findIndex(row => row.id === focused));
    const expandedIndex = rows.findIndex(row => row.id === expanded);
    // eslint-disable-next-line react-hooks/incompatible-library -- imperative virtualization owns row measurement and focus.
    const virtual = useVirtualizer({ count: rows.length, scrollMargin: insets.header, scrollPaddingStart: insets.header, getItemKey: index => rows[index]!.id, getScrollElement: () => scroller.current, estimateSize: () => 34, overscan: 8,
        rangeExtractor: range => [...new Set([...defaultRangeExtractor(range), focusedIndex])].filter(i => i >= 0).sort((a, b) => a - b) });
    const codes = useMemo(() => new Map(projects.map(p => [p.id, p.code])), [projects]);
    const copy = async (id: string) => { try {
        onCopy("");
        await navigator.clipboard.writeText(id);
        setTimeout(() => onCopy("Request id copied."), 0);
    }
    catch {
        setTimeout(() => onCopy("Could not copy automatically. Select and copy the request ID in the details."), 0);
    } };
    const toggle = (id: string) => setExpanded(current => current === id ? null : id);
    const move = (index: number) => { const next = Math.max(0, Math.min(rows.length - 1, index)); cursor.current = rows[next]!.id; setFocused(rows[next]!.id);
        // An expanded row is one virtual item with its detail; when it is taller than the log, align its own line at the top.
        const visible = (scroller.current?.clientHeight ?? 0) - insets.header;
        virtual.scrollToIndex(next, next === expandedIndex && (virtual.measurementsCache[next]?.size ?? 0) > visible ? { align: "start" } : undefined);
        // Focus a mounted row at once; an unmounted target waits one frame for the virtualizer.
        const target = refs.current.get(rows[next]!.id);
        if (target) target.focus({ preventScroll: true });
        else { const id = rows[next]!.id; requestAnimationFrame(() => { if (cursor.current === id) refs.current.get(id)?.focus({ preventScroll: true }); }); } };
    return <div className="diagnosis-grid" role="grid" aria-label="Log entries" aria-rowcount={events.length + 1 + (expandedIndex >= 0 ? 1 : 0)} aria-busy={fetching}>
 <div className="diagnosis-scroller" ref={scroller}><div ref={header} role="row" aria-rowindex={1} className="diagnosis-row diagnosis-grid__header">{headers.map((h, i) => <div key={h} role="columnheader" className={i !== 0 && i !== 1 && i !== 3 ? "diagnosis-wide" : ""}>{h}</div>)}</div>
 {loading ? <p role="status">Loading entries…</p> : !events.length ? <p className="diagnosis-empty">No entries match these filters.</p> : <div style={{ height: virtual.getTotalSize(), minWidth: "100%", position: "relative" }}>{virtual.getVirtualItems().map(item => {
                const row = rows[item.index]!.original, isOpen = expanded === row.id, project = row.projectId ? (codes.get(row.projectId) ?? row.projectId.slice(0, 8)) : "—";
                const values = [null, null, row.source === "client" ? "Browser" : "Server", row.action, project, row.actor_name ?? "—", row.outcome === "ok" ? "OK" : row.outcome ? row.outcome[0]!.toUpperCase() + row.outcome.slice(1) : "—", row.duration_ms === null ? "—" : `${row.duration_ms} ms`, row.request_id?.slice(0, 8) ?? "—"];
                const detail: Array<[
                    string,
                    ReactNode
                ]> = isOpen ? [["Message", row.message], ["Time", <LocalTimestamp key="event-time" iso={row.time} />], ["Browser time", row.client_time ? <LocalTimestamp key="browser-time" iso={String(row.client_time)} /> : null], ["Route", row.http_route ? `${row.http_method ?? ""} ${row.http_route}` : null], ["Status", row.http_status], ["Error name", row.error_name], ["Error code", row.error_code], ["Detail time", row.detail_time ? <LocalTimestamp key="detail-time" iso={String(row.detail_time)} /> : null], ["Detail count", row.detail_count], ["Detail label", row.detail_label], ["Client session", row.client_session], ["Browser", row.browser], ["Server instance", row.server_instance], ["Request id", row.request_id], ["Event id", row.id]] : [];
                return <div key={row.id} ref={virtual.measureElement} data-index={item.index} style={{ position: "absolute", top: 0, left: 0, width: "100%", transform: `translateY(${item.start - insets.header}px)` }}>
 <div role="row" aria-rowindex={item.index + 2 + (expandedIndex >= 0 && expandedIndex < item.index ? 1 : 0)} tabIndex={item.index === focusedIndex ? 0 : -1} ref={node => { if (node)
                    refs.current.set(row.id, node);
                else
                    refs.current.delete(row.id); }} className={`diagnosis-row${isOpen ? " diagnosis-row--expanded" : ""}`} onFocus={() => { cursor.current = row.id; setFocused(row.id); }} onClick={() => toggle(row.id)} onKeyDown={e => {
                        const step = Math.max(1, Math.floor(((scroller.current?.clientHeight ?? 340) - insets.header) / 34));
                        const found = rows.findIndex(r => r.id === cursor.current), base = found >= 0 ? found : item.index, id = rows[base]!.id;
                        const target: Record<string, number> = { ArrowDown: base + 1, ArrowUp: base - 1, Home: 0, End: rows.length - 1, PageDown: base + step, PageUp: base - step };
                        if (e.key in target) {
                            e.preventDefault();
                            move(target[e.key]!);
                        }
                        else if (["Enter", " ", "ArrowRight", "ArrowLeft"].includes(e.key)) {
                            e.preventDefault();
                            if (e.key === "ArrowRight")
                                setExpanded(id);
                            else if (e.key === "ArrowLeft")
                                setExpanded(null);
                            else
                                toggle(id);
                        }
                    }}>{values.map((value, i) => <div key={headers[i]} role="gridcell" aria-expanded={i===0?isOpen:undefined} aria-controls={i===0&&isOpen?`diagnosis-detail-${row.id}`:undefined} className={`${i !== 0 && i !== 1 && i !== 3 ? "diagnosis-wide " : ""}${i === 7 ? "diagnosis-duration" : ""}`} title={i === 4 ? row.projectId ?? undefined : typeof value === "string" ? value : undefined}>
 {i === 0 ? <>{isOpen ? <ChevronDown size={13} aria-hidden="true"/> : <ChevronRight size={13} aria-hidden="true"/>}<time dateTime={row.time} title={utcTime(row.time)}>{localTime(row.time, "row")}</time></> : i === 1 ? <LevelLabel level={row.level}/> : i === 3 ? <code>{row.action}</code> : i === 4 && row.projectId && !codes.has(row.projectId) ? <code>{value}</code> : i === 8 && row.request_id ? <><code>{value}</code><button type="button" tabIndex={-1} className="diagnosis-copy" aria-label={`Copy request id ${row.request_id}`} title="Copy request id" onClick={e => { e.stopPropagation(); void copy(row.request_id!); }}><Copy size={13} aria-hidden="true"/></button></> : value}</div>)}</div>
 {isOpen ? <div role="row" aria-rowindex={item.index + 3} className="diagnosis-detail-row" id={`diagnosis-detail-${row.id}`}><div role="gridcell" aria-colspan={9}><dl className="diagnosis-detail">{[...[["Source", values[2]], ["Project", row.projectId ? project : null], ["Profile", row.actor_name], ["Outcome", row.outcome ? values[6] : null], ["Duration", row.duration_ms === null ? null : values[7]], ["Request id", row.request_id]].map(([label,value])=>({label,value,compact:true})), ...detail.map(([label,value])=>({label,value,compact:false}))].filter(field => field.value !== null && field.value !== undefined).map(({label, value, compact},index) => <div key={`${label}-${index}`} className={compact ? "diagnosis-compact-detail" : label === "Request id" ? "diagnosis-desktop-detail" : ""}><dt>{String(label)}</dt><dd>{["Route", "Client session", "Server instance", "Request id", "Event id", "Project"].includes(String(label)) ? <code>{value}</code> : value}{label === "Request id" ? <button type="button" className="tool-button" onClick={() => void copy(row.request_id!)}>Copy request id</button> : null}</dd></div>)}</dl>{row.error_stack ? <><p>Stack frames</p><pre className="diagnosis-stack" tabIndex={0} aria-label="Stack frames">{row.error_stack}</pre></> : null}</div></div> : null}</div>;
            })}</div>}</div></div>;
}
