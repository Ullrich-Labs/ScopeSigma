"use client";

import { Check, ChevronDown, ClipboardCopy } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { BillingPackageView } from "@/contracts/billing-packages";
import { progressContractLabels, type ProgressContractType } from "@/contracts/progress";
import type { WeeklyHoursResponse } from "@/contracts/weekly-hours";
import { decimal } from "@/domain/decimal";
import { remainingEffortRows, timeSheetRows, type WorkbookUnassignedItem } from "@/domain/progress/customer-workbook";
import { weeklyHoursText } from "@/domain/progress/weekly-hours";
import { EditorModal } from "@/features/editing/editor-modal";
import { AppMenu, MenuItem } from "@/features/shell/app-menu";

const timeSheet = "Copy time-sheet rows";
const remainingEffort = "Copy remaining effort";
const emptySheet: ReturnType<typeof timeSheetRows> = { text: "", rowCount: 0, unassigned: [], openingExcluded: false };

type Dialog =
  | { kind: "clipboard"; title: string; text: string }
  | { kind: "unassigned"; items: WorkbookUnassignedItem[]; reason: string };

function itemCount(count: number, noun: string) {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

function unassignedHint(count: number) {
  return `${itemCount(count, "work package")} ${count === 1 ? "has" : "have"} no billing package`;
}

function selectedWeeks(view: WeeklyHoursResponse) {
  const first = view.columns[0]!;
  const last = view.columns.at(-1)!;
  const number = (label: string) => label.replace(/^W0?/, "");
  if (first === last) return `week ${number(first.label)}`;
  if (first.isoLabel.slice(0, 4) !== last.isoLabel.slice(0, 4)) return `weeks ${first.isoLabel}–${last.isoLabel}`;
  return `weeks ${number(first.label)}–${number(last.label)}`;
}

function CopyItem({ label, hint, detail, note, unavailable, onSelect }: {
  label: string; hint: string; detail?: string; note?: string; unavailable: boolean; onSelect?: () => void;
}) {
  const id = useId();
  return <MenuItem aria-labelledby={`${id}-label`} aria-describedby={`${id}-hint`} aria-disabled={unavailable || undefined}
    keepOpen={!onSelect} onSelect={onSelect}>
    <span className="progress-workbook__item">
      <span id={`${id}-label`}>{label}</span>
      <span className="progress-workbook__item" id={`${id}-hint`}>
        <span className="app-menu__hint">{hint}</span>
        {detail ? <span className="app-menu__hint">{detail}</span> : null}
        {note ? <span className="app-menu__hint">{note}</span> : null}
      </span>
    </span>
  </MenuItem>;
}

export function CustomerWorkbookCopy({ view, loading, emptyReason, billing, billingLoading, contract, selectionKey, canEdit, onOpenItem, children }: {
  view: WeeklyHoursResponse | undefined; loading: boolean; emptyReason?: string; billing?: BillingPackageView; billingLoading: boolean;
  contract: ProgressContractType | "ALL"; selectionKey: string; canEdit: boolean; onOpenItem: (id: string) => void;
  children: ReactNode;
}) {
  const sheet = useMemo(() => view ? timeSheetRows(view, view.workbookPackages) : emptySheet, [view]);
  const remaining = useMemo(() => remainingEffortRows(billing?.rows ?? []), [billing]);
  const unassigned = useMemo(() => billing?.unassignedWorkPackages
    .filter(item => decimal(item.remainingHours).gt(0))
    .map(({ id, code, title, remainingHours }) => ({ id, code, title, hours: remainingHours })) ?? [], [billing]);
  const [selection, setSelection] = useState(selectionKey);
  const [status, setStatus] = useState<{ message: string } | null>(null);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const attempt = useRef(0);

  // A pending clipboard request may settle after the selection changes or the user leaves Progress.
  useLayoutEffect(() => () => { attempt.current += 1; }, [selectionKey]);
  if (selection !== selectionKey) {
    setSelection(selectionKey);
    setStatus(null);
  }
  useEffect(() => {
    if (!status) return;
    const timeout = window.setTimeout(() => setStatus(null), 8000);
    return () => window.clearTimeout(timeout);
  }, [status]);

  const copy = async (title: string, text: string, success: string) => {
    const id = ++attempt.current;
    setStatus(null);
    try {
      await navigator.clipboard.writeText(text);
      if (id === attempt.current) setStatus({ message: success });
    } catch {
      if (id !== attempt.current) return;
      trigger.current?.focus();
      setDialog({ kind: "clipboard", title, text });
    }
  };
  const showUnassigned = (items: WorkbookUnassignedItem[], reason: string) => {
    attempt.current += 1;
    setStatus(null);
    setDialog({ kind: "unassigned", items, reason });
  };

  const weeks = view ? selectedWeeks(view) : "";
  const contractName = contract === "ALL" ? "All work" : progressContractLabels[contract];
  const rowCount = itemCount(sheet.rowCount, "time-sheet row");
  const packageCount = itemCount(remaining.rowCount, "billing package");
  const sheetUnavailable = !!emptyReason || loading || !view || view.blocked;
  const sheetHint = emptyReason ?? (loading ? "Loading the chosen weeks…"
    : !view ? "Hours by week could not be loaded"
    : view.blocked ? `Blocked until week ${view.lastWeek.label.replace(/^W0?/, "")} is imported`
    : sheet.unassigned.length ? unassignedHint(sheet.unassigned.length)
    : sheet.rowCount ? `${itemCount(sheet.rowCount, "row")} · ${weeks} · ${contractName} · columns A–L`
    : "No hours to copy for this selection");
  const remainingHint = billingLoading ? "Loading remaining effort…"
    : unassigned.length ? unassignedHint(unassigned.length)
    : remaining.rowCount ? `${packageCount} · ${contractName}`
    : "No billing packages to copy for this selection";
  const openTimeSheet = sheetUnavailable ? undefined
    : sheet.unassigned.length ? () => showUnassigned(sheet.unassigned,
      `These work packages have hours in ${weeks} but no billing package, so their hours would be missing from the time sheet.`)
    : sheet.rowCount ? () => void copy(timeSheet, sheet.text,
      `Copied ${rowCount} for ${weeks}. Paste into column A of the first empty row.`)
    : undefined;
  const openRemaining = billingLoading ? undefined
    : unassigned.length ? () => showUnassigned(unassigned,
      "These work packages have remaining effort but no billing package, so their hours would be missing from the monthly report.")
    : remaining.rowCount ? () => void copy(remainingEffort, remaining.text, `Copied remaining effort for ${packageCount}.`)
    : undefined;
  const close = () => setDialog(null);

  return <>
    <AppMenu label="Copy for the customer workbook" className="app-menu--wide" triggerRef={trigger} triggerClassName="tool-button"
      triggerContent={<><ClipboardCopy size={14} aria-hidden="true" />Copy for workbook<ChevronDown size={14} aria-hidden="true" /></>}>
      <p className="app-menu__heading">Copy for the customer workbook</p>
      <CopyItem label={timeSheet} hint={sheetHint} unavailable={sheetUnavailable || !sheet.rowCount}
        detail={!sheetUnavailable && (sheet.rowCount > 0 || sheet.unassigned.length > 0) ? "Fills columns A–L. Columns M–V stay as the workbook calculates them." : undefined}
        note={sheet.openingExcluded && !sheetUnavailable ? "Opening balance not copied" : undefined} onSelect={openTimeSheet} />
      <CopyItem label={remainingEffort} hint={remainingHint} unavailable={billingLoading || !remaining.rowCount || unassigned.length > 0}
        detail="Current remaining effort is independent of the chosen weeks." onSelect={openRemaining} />
    </AppMenu>
    {children}
    <span className={`progress-workbook__status${status ? "" : " sr-only"}`} role="status">
      {status ? <><Check size={14} aria-hidden="true" />{status.message}</> : null}
    </span>
    {dialog?.kind === "clipboard" ? <EditorModal size="standard" title={dialog.title} eyebrow="Customer workbook" onClose={close} cancelLabel="Close" footerNote="">
      <p className="detail-note">Your browser did not allow automatic copying. The text is selected: press Ctrl+C (⌘C on Mac), then paste into column A.</p>
      <div className="editing-field progress-workbook__field">
        <textarea aria-label="Text for the customer workbook" value={dialog.text}
          readOnly wrap="off" rows={12} data-autofocus onFocus={event => event.currentTarget.select()} />
      </div>
    </EditorModal> : null}
    {dialog?.kind === "unassigned" ? <EditorModal size="standard" title="Assign billing packages first" eyebrow="Customer workbook" onClose={close} cancelLabel="Close" footerNote="">
      <p>{dialog.reason}</p>
      <ul className="progress-workbook__unassigned">{dialog.items.map(item => {
        const label = [item.code, item.title].filter(Boolean).join(" ");
        return <li key={item.id}>{label} · {decimal(weeklyHoursText(item.hours)).toFixed()} h{" "}
          <button className="text-action" type="button" aria-label={`Open ${label} in Scope`} onClick={() => {
            close();
            onOpenItem(item.id);
          }}>Open in Scope</button>
        </li>;
      })}</ul>
      <p className="detail-note">{canEdit ? "Set Billing package on the item or on a group above it (Edit mode)."
        : "Ask an editor of this project to assign them."}</p>
    </EditorModal> : null}
  </>;
}
