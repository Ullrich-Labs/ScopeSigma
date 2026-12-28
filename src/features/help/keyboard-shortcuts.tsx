"use client";
import { recordAction } from "@/features/diagnostics/capture";

import { useEffect, useId, useRef } from "react";
import { shortcuts } from "@/features/shell/shortcuts";
import { setShortcuts, useShortcuts } from "./shortcuts-preference";

const editorRows = [
  ["Shift+Enter", "Validate calculation (estimate editor)"],
  ["Enter", "Save when Save is ready. In the estimate editor, validate the calculation first."],
  ["Escape", "Cancel"],
];
const movementRows = [
  ["F6 / Shift+F6", "Move to the next / previous area"],
  ["Alt+↓", "On a column filter button, open its filter"],
  ["← / → / Home / End", "Move between column filter buttons"],
  ["← / →", "On a column resize handle, resize (Shift for larger steps)"],
  ["Home / End", "On a column resize handle, set minimum / maximum width"],
  ["Enter", "On a column resize handle, fit the column"],
  ["Ctrl+← / Ctrl+→", "Move to the previous / next column resize handle"],
  ["← / → / Home / End", "Move between tabs in item details or a comparison"],
  ["← / →", "On the details pane separator, resize (Shift for larger steps)"],
  ["Home / End / Enter", "On the details pane separator, set minimum / maximum / default width"],
  ["Enter / Space", "On a column filter button, open its filter"],
  ["↑ / ↓", "In an open filter, move between values; Enter applies"],
  ["↑ / ↓ / Home / End", "In the project switcher, move between projects; type to jump; Enter / Space chooses"],
  ["↑ / ↓ / Home / End", "Move between items in an app-bar or Add menu"],
  ["↓", "On a menu trigger or the mode toggle, open the menu"],
  ["Escape", "Close menus and popups"],
];
const rowRows = [
  ["↑ / ↓ / Home / End", "Move focus between rows"],
  ["→", "Expand a collapsed group; otherwise enter its first cell"],
  ["←", "Collapse an expanded group; otherwise move to its parent"],
  ["Ctrl+Home / Ctrl+End", "Move to the first / last row"],
  ["PageUp / PageDown", "Move by fully visible rows"],
  ["Space", "Select and open details (focus stays in the grid)"],
  ["Enter", "Select and open details, focusing its tab"],
];
const cellRows = [
  ["← / →", "Move between cells; Left on the first cell returns to the row"],
  ["↑ / ↓", "Move between rows in the same column"],
  ["Home / End", "Move to the first / last cell"],
  ["Ctrl+Home / Ctrl+End", "Move to the first / last row in the same column"],
  ["PageUp / PageDown", "Move by fully visible rows in the same column"],
  ["Escape", "Return to the row"],
  ["Space", "Select and open details (focus stays in the grid)"],
  ["Enter", "Open the focused item, calculation or full cell text; otherwise open item details"],
];
function ShortcutTable({ title, rows }: { title: string; rows: readonly (readonly string[])[] }) {
  return <section><h3>{title}</h3><table className="shortcuts-table"><thead><tr><th scope="col">Key</th><th scope="col">Action</th></tr></thead>
    <tbody>{rows.map(([key, action]) => <tr key={`${key}-${action}`}><td><kbd>{key}</kbd></td><td>{action}</td></tr>)}</tbody></table></section>;
}
export function KeyboardShortcuts({ onClose }: { onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const toggle = useRef<HTMLInputElement>(null);
  const titleId = useId(), hintId = useId();
  const enabled = useShortcuts();
  useEffect(() => {
    const dialog = ref.current;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    dialog?.showModal(); recordAction("dialog.opened");
    // Chromium's dialog focusing steps run after React's autoFocus and pick the scrollable body, so the intended
    // first control is focused explicitly once the dialog is open (a11y audit F-9).
    toggle.current?.focus();
    return () => { dialog?.close(); if (opener?.isConnected) opener.focus({ preventScroll: true }); };
  }, []);
  return <dialog ref={ref} className="backup-dialog keyboard-shortcuts" aria-labelledby={titleId} onCancel={event => { event.preventDefault(); onClose(); }}>
    <header role="none"><h2 id={titleId}>Keyboard shortcuts</h2></header>
    <div className="backup-dialog-body">
      <p>Single-key shortcuts pause while you type in a field, when a menu, dialog or editor is open, or when that action is not available.</p>
      <label className="shortcuts-switch"><input ref={toggle} type="checkbox" checked={enabled} aria-describedby={hintId} onChange={event => setShortcuts(event.target.checked)} />Single-key shortcuts</label>
      <p id={hintId} className="muted">Turn this off if single-key shortcuts get in the way of your screen reader or keyboard tools. Shortcuts inside editors stay on.</p>
      {(["Anywhere", "In Editing"] as const).map(group => <ShortcutTable key={group} title={group} rows={shortcuts.filter(shortcut => shortcut.group === group).map(shortcut => [shortcut.hint, shortcut.action])} />)}
      <ShortcutTable title="In editors" rows={editorRows} /><p>In a multi-line field, Enter adds a new line.</p>
      <ShortcutTable title="Scope grid, row mode" rows={rowRows} />
      <ShortcutTable title="Scope grid, cell mode" rows={cellRows} />
      <ShortcutTable title="Moving around" rows={movementRows} /><p>To resize columns without dragging, open Columns in the Scope or Estimates toolbar (Narrower, Wider, Fit or Reset all widths). Use the Narrow and Widen buttons to resize the details pane.</p>
    </div>
    <footer role="none"><button type="button" className="tool-button primary-action" onClick={onClose}>Close</button></footer>
  </dialog>;
}
