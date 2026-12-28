"use client";
import { ChevronRight, Download, Lock, TriangleAlert } from "lucide-react";
import { useState } from "react";
import type { KeyboardEvent, ReactNode } from "react";
import type { BillingPackageView } from "@/contracts/billing-packages";
import { progressContractLabels, type ProgressContractType } from "@/contracts/progress";
import type { WeeklyHoursCell, WeeklyHoursLevel, WeeklyHoursRow, WeeklyHoursResponse } from "@/contracts/weekly-hours";
import { weeklyHoursCsv, weeklyHoursCsvFilename, weeklyHoursText } from "@/domain/progress/weekly-hours";
import { CustomerWorkbookCopy } from "./customer-workbook-copy";
import { formatCalendarDate } from "@/shared/calendar-date";

/** Hours by week (D-219 / ADR-116 decisions 5–7): renders the server's figures; computes none itself. */

export interface WeeklyRange { from?: string; to?: string }

const shortDate = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
export const weekShort = (weekStart: string) => shortDate.format(new Date(weekStart)).replace("Sept", "Sep");
export const weekSpan = (weekStart: string) => {
  const friday = new Date(Date.parse(`${weekStart}T00:00:00Z`) + 4 * 86_400_000).toISOString().slice(0, 10);
  return `${weekShort(weekStart)} – ${weekShort(friday)}`;
};
const weekNumber = (label: string) => label.replace(/^W0?/, "");
const emptyWeekNoteId = "progress-hours-empty-reason";

function emptyWeekReason(settingEnabled: boolean, offersImport: boolean, offersClose: boolean) {
  if (!settingEnabled) {
    return "Weekly hours import is off. To turn it on, switch to Editing in Scope, then open Project setup and change Weekly hours import.";
  }
  const importStep = "Import last week’s Jira file";
  const closeStep = "close the week by hand";
  const reason = "No week recorded yet.";
  if (offersImport) return `${reason} ${importStep}${offersClose ? ` or ${closeStep}` : ""}.`;
  if (offersClose) return `${reason} Close the week by hand.`;
  return `${reason} Ask someone who can edit this project to import last week’s Jira file.`;
}

function Cell({ cell }: { cell: WeeklyHoursCell }) {
  if (cell === null) return <span className="progress-hours__none" title="No import for this week; its hours are in the next imported week.">–<span className="sr-only">No import</span></span>;
  if (cell.correction) {
    return <span className="progress-hours__correction" title={correctionText}>
      {weeklyHoursText(cell.hours)}*<span className="sr-only"> (includes a correction)</span></span>;
  }
  return <>{decimal0(cell.hours) ? "" : weeklyHoursText(cell.hours)}</>;
}
const correctionText = "Includes a correction: a work package’s total was lower than at the import before.";
const decimal0 = (hours: string) => /^-?0(\.0+)?$/.test(hours);

/**
 * The two ways to record a missing week, for editors: the Jira import, or closing the week with the hours entered by
 * hand (D-223, #1042). Absent callbacks (the user cannot edit) render nothing.
 */
export function WeekActions({ week, onImportHours, onCloseWeek, primary = false }: {
  week: string; onImportHours?: (opener: HTMLButtonElement) => void; onCloseWeek?: (opener: HTMLButtonElement) => void; primary?: boolean;
}) {
  if (!onImportHours && !onCloseWeek) return null;
  const number = weekNumber(week);
  return <span className="progress-hours__week-actions">
    {onImportHours ? <button type="button" className={`tool-button${primary ? " primary-action" : ""}`} onClick={event => onImportHours(event.currentTarget)}>Import hours for week {number}</button> : null}
    {onCloseWeek ? <button type="button" className="tool-button" onClick={event => onCloseWeek(event.currentTarget)}>Close week {number} with the hours entered by hand</button> : null}
  </span>;
}

export function WeeklyHoursView({ data, loading, viewSwitch, contract, onRange, level, onLevel, projectCode, onImportHours, onCloseWeek, onCloseWeekAgain,
  billing, billingLoading, selectionKey, canEdit, onOpenItem }: {
  data: WeeklyHoursResponse | undefined; loading: boolean; viewSwitch: ReactNode; contract: ProgressContractType | "ALL";
  onRange: (range: WeeklyRange) => void; level: WeeklyHoursLevel; onLevel: (level: WeeklyHoursLevel) => void;
  projectCode: string; onImportHours?: (opener: HTMLButtonElement) => void; onCloseWeek?: (opener: HTMLButtonElement) => void;
  onCloseWeekAgain?: (opener: HTMLButtonElement) => void;
  billing?: BillingPackageView; billingLoading: boolean; selectionKey: string;
  canEdit: boolean; onOpenItem: (id: string) => void;
}) {
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set());
  const emptyReason = data && !data.hasImports ? emptyWeekReason(data.settingEnabled, !!onImportHours, !!onCloseWeek) : undefined;
  const disabledWeekControls = { disabled: !!emptyReason, "aria-describedby": emptyReason ? emptyWeekNoteId : undefined };
  const head = (controls: ReactNode, csv?: ReactNode, exportReason?: string) => <div className="progress-view__head" data-region="toolbar">
    {viewSwitch}{controls}
    <span className="progress-hours__spacer" />
    <CustomerWorkbookCopy view={data} loading={loading} emptyReason={emptyReason} billing={billing} billingLoading={billingLoading}
      contract={contract} selectionKey={selectionKey} canEdit={canEdit} onOpenItem={onOpenItem}>
      {csv}
    </CustomerWorkbookCopy>
    {exportReason && !emptyReason ? <span id="progress-hours-export-reason" className="sr-only">{exportReason}</span> : null}
  </div>;
  if (!data) {
    return <>{head(null)}<div className="progress-hours__empty" role="status">{loading ? "Loading hours by week…" : "Hours by week could not be loaded."}</div></>;
  }
  const choices = data.weekChoices;
  const lastWeek = data.lastWeek;
  const option = (week: (typeof choices)[number]) => <option key={week.weekStart} value={week.weekStart}>{week.isoLabel} · {weekShort(week.weekStart)}</option>;
  const weekOptions = emptyReason ? <option value="">—</option> : choices.map(option);
  const exportCsv = () => {
    const blob = new Blob([weeklyHoursCsv(data)], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url; link.download = weeklyHoursCsvFilename(data, projectCode);
    document.body.append(link); link.click(); link.remove();
    URL.revokeObjectURL(url);
  };
  // While a new selection loads the previous figures stay on screen; exporting them would not match the choice.
  const exportBlocked = !!emptyReason || loading || data.blocked || data.rows.length === 0;
  const exportReason = loading ? "Loading the chosen weeks…"
    : data.blocked ? `Blocked until week ${weekNumber(lastWeek.label)} is imported` : "No hours to export for this selection";
  const controls = <>
    <span className="progress-divider" aria-hidden="true" />
    <label className="progress-hours__week">From week
      <select {...disabledWeekControls} value={emptyReason ? "" : data.fromWeek}
        onChange={event => onRange({ from: event.target.value, to: event.target.value > data.toWeek ? event.target.value : data.toWeek })}>{weekOptions}</select>
    </label>
    <label className="progress-hours__week">to
      <select aria-label="To week" {...disabledWeekControls} value={emptyReason ? "" : data.toWeek}
        onChange={event => onRange({ to: event.target.value, from: event.target.value < data.fromWeek ? event.target.value : data.fromWeek })}>{weekOptions}</select>
    </label>
    <button type="button" className="tool-button" {...disabledWeekControls}
      onClick={() => onRange({ from: lastWeek.weekStart, to: lastWeek.weekStart })}>Last week</button>
    <button type="button" className="tool-button" {...disabledWeekControls}
      onClick={() => onRange({ to: lastWeek.weekStart })}>Last 4 weeks</button>
    <span className="progress-divider" aria-hidden="true" />
    <span className="progress-toolbar__label" id="progress-hours-level">Scope level</span>
    <div className="review-modes progress-modes" role="group" aria-labelledby="progress-hours-level">
      {([2, 3] as const).map(value => <button key={value} type="button" {...disabledWeekControls}
        aria-pressed={level === value} onClick={() => onLevel(value)}>Level {value}</button>)}
    </div>
  </>;
  // aria-disabled keeps the reason reachable by keyboard and screen readers.
  const toolbar = head(controls,
    <button type="button" className="tool-button" aria-disabled={exportBlocked || undefined} title={exportBlocked && !emptyReason ? exportReason : undefined}
      aria-describedby={exportBlocked ? (emptyReason ? emptyWeekNoteId : "progress-hours-export-reason") : undefined} onClick={() => { if (!exportBlocked) exportCsv(); }}>
      <Download size={14} aria-hidden="true" />Export hours (.csv)
    </button>, exportBlocked ? exportReason : undefined);

  if (emptyReason) {
    return <>{toolbar}
      <div className="progress-hours__empty">
        <p id={emptyWeekNoteId} role="status">{emptyReason}</p>
        {data.settingEnabled && (onImportHours || onCloseWeek) ? <div className="progress-hours__actions">
          <WeekActions week={lastWeek.label} onImportHours={onImportHours} onCloseWeek={onCloseWeek} primary />
        </div> : null}
      </div></>;
  }

  if (data.blocked) {
    const earlier = choices.length > 1;
    return <>{toolbar}
      <div className="progress-hours__empty progress-hours__blocked" data-testid="progress-hours-blocked">
        <Lock size={22} aria-hidden="true" />
        <h3>Week {weekNumber(lastWeek.label)} ({weekSpan(lastWeek.weekStart)}) is not imported yet</h3>
        <p>The hours for this week and their export are blocked until the week is recorded: import the Jira file for that week, or close the week with the hours entered by hand. Due Tuesday {formatCalendarDate(lastWeek.dueDate)}.</p>
        <div className="progress-hours__actions">
          {onImportHours || onCloseWeek ? <WeekActions week={lastWeek.label} onImportHours={onImportHours} onCloseWeek={onCloseWeek} primary />
            : <p className="progress-view__note">Ask an editor of this project to import the Jira file or close the week.</p>}
          {earlier ? <button type="button" className="tool-button" onClick={() => onRange({ to: choices.at(-2)!.weekStart })}>Show earlier weeks</button> : null}
        </div>
      </div></>;
  }

  const totals = data.contractTotals;
  const columns = data.columns;
  const visible: WeeklyHoursRow[] = [];
  let department: string | null = null;
  for (const row of data.rows) {
    if (row.kind === "DEPARTMENT") department = row.key;
    if (row.kind === "ITEM" && department && collapsed.has(department)) continue;
    visible.push(row);
  }
  const toggle = (key: string, open?: boolean) => {
    const next = new Set(collapsed);
    const opening = open ?? next.has(key);
    if (opening) next.delete(key); else next.add(key);
    setCollapsed(next);
  };
  const twistyKeys = (event: KeyboardEvent<HTMLButtonElement>, key: string) => {
    if (event.key === "ArrowRight") { event.preventDefault(); toggle(key, true); }
    if (event.key === "ArrowLeft") { event.preventDefault(); toggle(key, false); }
  };
  const anyCorrection = data.rows.some(row => row.correction);
  const anyMissing = columns.some(column => column.status === "NO_IMPORT");
  const opening = columns.some(column => column.status === "OPENING");
  const pending = !decimal0(data.sinceLatestImport);
  const closeAgain = data.settingEnabled && data.latestImportedWeek === lastWeek.weekStart && onCloseWeekAgain;
  const lastNumber = weekNumber(lastWeek.label);

  return <>{toolbar}
    <dl className="progress-hours__sums" aria-label="Hours in the chosen weeks by contract type">
      <div><dt>{progressContractLabels.EFFORT_BASED} · to invoice</dt><dd>{weeklyHoursText(totals.EFFORT_BASED)} h</dd></div>
      <div><dt>{progressContractLabels.FIXED_PRICE} · not invoiced by hours</dt><dd>{weeklyHoursText(totals.FIXED_PRICE)} h</dd></div>
      <div><dt>Contract type not set</dt><dd>{weeklyHoursText(totals.NOT_SET)} h{data.notSetCount ? <span className="progress-hours__warn">
        <TriangleAlert size={13} aria-hidden="true" />{data.notSetCount} work package{data.notSetCount === 1 ? "" : "s"}: set the type in Scope</span> : null}</dd></div>
    </dl>
    {data.rows.length === 0 ? <div className="progress-hours__empty"><h3>No hours imported for this selection</h3>
      <p>{contract === "EFFORT_BASED" && data.notSetCount ? `${data.notSetCount} work packages have no contract type yet. Set it in Scope to see the hours to invoice.` : "Hours appear here after the weekly import."}</p></div>
      : <div className="progress-hours" role="region" aria-label="Hours by week, scroll to see all weeks" tabIndex={0}>
        <table className="progress-hours__table">
          <caption className="sr-only">Hours by week by Department/Expertise and scope item level {level}</caption>
          <thead><tr>
            <th scope="col" className="progress-hours__name">Department/Expertise · scope item</th>
            <th scope="col" className="numeric progress-hours__period">In period h</th>
            {columns.map(column => <th key={column.weekStart} scope="col" className="numeric progress-hours__week-col">
              {column.label}{column.isoLabel.slice(0, 4) !== lastWeek.isoLabel.slice(0, 4) ? <span className="sr-only"> {column.isoLabel.slice(0, 4)}</span> : null}
              {column.status === "IMPORTED" ? <small>{weekShort(column.weekStart)}</small>
                : <><small aria-hidden="true">{column.status === "NO_IMPORT" ? "no import" : "opening"}</small>
                  <span className="sr-only">{column.status === "NO_IMPORT" ? ", no import" : ", opening balance"}</span></>}
            </th>)}
          </tr></thead>
          <tbody>{visible.map(row => {
            const open = !collapsed.has(row.key);
            return <tr key={row.key} className={`progress-hours__row is-${row.kind.toLowerCase()}`}>
              <th scope="row" className="progress-hours__name">
                <span className="progress-gantt__name">
                  {row.kind === "DEPARTMENT" ? <button type="button" className="progress-twisty" aria-expanded={open}
                    aria-label={`${open ? "Collapse" : "Expand"} ${row.label}`} onClick={() => toggle(row.key)} onKeyDown={event => twistyKeys(event, row.key)}>
                    <ChevronRight size={14} aria-hidden="true" /></button>
                    : row.kind === "ITEM" ? <span className="progress-twisty-space progress-hours__indent" /> : null}
                  {row.code ? <><span className="progress-gantt__code">{row.code}</span>{" "}</> : null}
                  <span className="progress-gantt__title" title={row.label}>{row.label}</span>
                </span>
              </th>
              <td className="numeric progress-hours__period"><strong>{weeklyHoursText(row.periodHours)}</strong></td>
              {row.cells.map((cell, index) => <td key={columns[index]!.weekStart} className="numeric"><Cell cell={cell} /></td>)}
            </tr>;
          })}</tbody>
        </table>
      </div>}
    {anyCorrection || anyMissing || opening || pending || closeAgain ? <ul className="progress-hours__foot">
      {anyCorrection ? <li>* {correctionText}</li> : null}
      {anyMissing ? <li>– No import for that week; its hours are in the next imported week.</li> : null}
      {opening ? <li>Opening: everything recorded up to the first weekly import, not that week’s hours. It is included in In period and in the sums above.</li> : null}
      {pending ? <li>{weeklyHoursText(data.sinceLatestImport)} h recorded since the latest import count in the next imported week.</li> : null}
      {closeAgain ? <li>
        Week {lastNumber} is recorded. Hours entered after it was recorded count in the next recorded week unless you close week {lastNumber} again.
        <span className="progress-hours__week-actions progress-hours__week-actions--footer">
          <button type="button" className="tool-button" onClick={event => closeAgain(event.currentTarget)}>Close week {lastNumber} again with the hours entered by hand</button>
        </span>
      </li> : null}
    </ul> : null}
  </>;
}
