"use client";
import { recordAction } from "@/features/diagnostics/capture";

import { useEffect, useId, useRef, useState } from "react";

export interface FullCellValue { label: string; itemTitle: string; text: string }

/** The dialog lives outside virtual rows, so revealing text never changes row height. */
export function CellValueDialog({ value, onClose }: { value: FullCellValue; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const dialog = ref.current;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    dialog?.showModal(); recordAction("dialog.opened");
    dialog?.querySelector<HTMLButtonElement>("button")?.focus({ preventScroll: true });
    return () => { dialog?.close(); if (opener?.isConnected) opener.focus({ preventScroll: true }); };
  }, []);
  return <dialog ref={ref} className="cell-value-dialog" aria-labelledby={titleId} onCancel={event => { event.preventDefault(); onClose(); }}>
    <header><h2 id={titleId}>{value.label} · {value.itemTitle}</h2></header>
    <div className="cell-value-text" tabIndex={0} role="region" aria-label="Full cell value">{value.text}</div>
    <footer role="none" className="dialog-workflow-footer"><button type="button" className="tool-button primary-action" onClick={onClose}>Close full value</button></footer>
  </dialog>;
}

export function CellValue({ text, label, itemTitle, detail = text, onReveal }: FullCellValue & { detail?: string; onReveal: (value: FullCellValue) => void }) {
  const container = useRef<HTMLSpanElement>(null);
  const [truncated, setTruncated] = useState(false);
  useEffect(() => {
    const element = container.current;
    if (!element) return;
    const measure = () => {
      const content = element.querySelector<HTMLElement>(".cell-value-text-inline");
      if (content) setTruncated(content.scrollWidth > content.clientWidth);
    };
    // ResizeObserver delivers the initial measurement as well as width changes.
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [text]);
  // Only overflowing text offers a dialog. The visible text leads its accessible name.
  // The row/cell owns the roving stop; Enter on this gridcell activates the reveal.
  return <span ref={container} className="cell-value">
    {truncated ? <button type="button" tabIndex={-1} className="cell-value-button" title={detail}
      aria-label={`${text}. Show full ${label} for ${itemTitle}`}
      onClick={() => onReveal({ label, itemTitle, text: detail })}><span className="cell-value-text-inline">{text}</span></button>
      : <span className="cell-value-text-inline">{text}</span>}
  </span>;
}
