"use client";
import { recordAction } from "@/features/diagnostics/capture";

import { useEffect, useId, useRef, useState } from "react";
import { clampColumnWidth, MIN_COLUMN_WIDTH, MAX_COLUMN_WIDTH } from "./column-widths";

const columnName = (column: { label: string; kind?: string }) => column.kind ? `${column.kind}: ${column.label}` : column.label;

/** Equivalent pointer controls for the D-092 separators (#124, ADR-075 §5.7). */
export function ColumnWidthsDialog({ activity, columns, onToggle, onResize, onFit, onReset, onClose, returnFocus }: {
  activity: "Scope" | "Estimates";
  columns: Array<{ key: string; label: string; kind?: string; width: number; optional?: boolean; shown?: boolean }>;
  onToggle?: (key: string, shown: boolean) => void;
  onResize: (key: string, width: number) => void; onFit: (key: string) => void;
  onReset: () => void; onClose: () => void; returnFocus: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [announcement, setAnnouncement] = useState("");
  const pending = useRef<{ key: string; action: string } | "all" | null>(null);
  // The delivery timer survives unrelated re-renders (a new columns array on every grid render, a refetch landing):
  // only a newer announcement or closing the dialog cancels it.
  const announceTimer = useRef<number | null>(null);
  useEffect(() => () => { if (announceTimer.current !== null) window.clearTimeout(announceTimer.current); }, []);
  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal(); recordAction("dialog.opened");
    return () => { dialog?.close(); returnFocus(); };
  }, [returnFocus]);
  useEffect(() => {
    if (pending.current === null) return;
    const request = pending.current;
    pending.current = null;
    const column = request === "all" ? undefined : columns.find(column => column.key === request.key);
    const message = request === "all" ? "All column widths reset to defaults." : column ? `${request.action} ${columnName(column)}: ${Math.round(column.width)} px` : "";
    // A fresh text insertion announces even a repeated Fit with an unchanged width.
    setAnnouncement("");
    if (announceTimer.current !== null) window.clearTimeout(announceTimer.current);
    announceTimer.current = window.setTimeout(() => { announceTimer.current = null; setAnnouncement(message); }, 50);
  }, [columns]);
  return <dialog ref={ref} className="backup-dialog column-widths-dialog" data-navigation-form="text" aria-labelledby={titleId} onCancel={event => { event.preventDefault(); onClose(); }}>
    <header role="none"><h2 id={titleId}>Columns · {activity}</h2></header>
    <div className="backup-dialog-body">
      <table className="detail-table"><thead><tr><th scope="col">Column</th><th scope="col">Shown</th><th scope="col">Width</th><th scope="col">Adjust</th></tr></thead>
        <tbody>{columns.map(column => <tr key={column.key}><th scope="row" aria-label={columnName(column)}>{column.kind ? <small className="column-widths-kind">{column.kind}</small> : null}{column.label}</th><td>{column.optional ? <input type="checkbox" aria-label={`Show ${columnName(column)}`} checked={column.shown !== false} onChange={event => { if (announceTimer.current !== null) { window.clearTimeout(announceTimer.current); announceTimer.current = null; } onToggle?.(column.key, event.target.checked); setAnnouncement(`${columnName(column)} ${event.target.checked ? "shown" : "hidden"}.`); }} /> : "Always shown"}</td><td>{Math.round(column.width)} px</td><td><div className="column-widths-actions">
          {([-1, 1] as const).map(direction => {
            const bound = column.shown === false || (direction === -1 ? column.width <= MIN_COLUMN_WIDTH : column.width >= MAX_COLUMN_WIDTH);
            const reason = column.shown === false ? "Column hidden" : direction === -1 ? "Minimum width" : "Maximum width";
            const label = direction === -1 ? "Narrower" : "Wider";
            return <button key={direction} type="button" className="tool-button" aria-label={`${label}: ${columnName(column)}`} aria-disabled={bound} aria-describedby={bound ? `${titleId}-${column.key}-${direction}` : undefined} title={bound ? reason : label}
              onClick={() => { if (!bound) { pending.current = { key: column.key, action: label }; onResize(column.key, clampColumnWidth(column.width + direction * 16)); } }}>{label}<span id={`${titleId}-${column.key}-${direction}`} className="sr-only">{bound ? reason : ""}</span></button>;
          })}
          <button type="button" className="tool-button" aria-label={`Fit ${columnName(column)}`} aria-disabled={column.shown === false} aria-describedby={column.shown === false ? `${titleId}-${column.key}-fit` : undefined} title={column.shown === false ? "Column hidden" : "Fit"} onClick={() => { if (column.shown === false) return; pending.current = { key: column.key, action: "Fit" }; onFit(column.key); }}>Fit<span className="sr-only" id={`${titleId}-${column.key}-fit`}>{column.shown === false ? "Column hidden" : ""}</span></button>
        </div></td></tr>)}</tbody>
      </table>
      <p role="status" aria-live="polite" className="sr-only">{announcement}</p>
    </div>
    <footer role="none"><button type="button" className="tool-button" onClick={() => { pending.current = "all"; onReset(); }}>Reset all widths</button><button type="button" className="tool-button primary-action" onClick={onClose}>Close</button></footer>
  </dialog>;
}
