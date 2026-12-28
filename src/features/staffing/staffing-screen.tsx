"use client";

import { contractTypeLabel } from "@/shared/enumerations";
import { useState } from "react";
import type { StaffingEmptyReason, StaffingMatrix as Matrix } from "@/domain/staffing/staffing-matrix";
import { formatExactHours, formatHalfHours } from "@/domain/workspace/project-view";
import { DetailsPaneFrame, DetailsPanePortal } from "@/features/scope/details-pane";
import { StatePanel } from "@/features/scope/state-panel";
import { MessageBar } from "@/features/shell/message-bar";
import { ViewMessages, ViewStatus } from "@/features/shell/shell-slots";
import { StaffingExportButton } from "./staffing-export-button";
import { StaffingMatrix } from "./staffing-matrix";
import { StaffingTimeline } from "./staffing-timeline";
import { displayFte, rowKey, useStaffing, type StaffingMeasureMode, type StaffingSelection } from "./staffing-query";
import "./staffing.css";

const emptyHints: Record<StaffingEmptyReason, { title: string; message: string }> = {
  "no-phases": { title: "No phases yet", message: "Open Scope, switch to Editing, and open Phases to add phases with start and end dates. Staffing will then show hours and FTE for each Department/Expertise and phase." },
  "no-work-packages": { title: "No estimated work packages yet", message: "Staffing uses expected effort from your work packages. Add work packages and estimates in Scope first." },
  "no-departments": { title: "No Department/Expertise on work packages", message: "Open each work package in the item editor and pick a Department/Expertise. Staffing groups rows by Department/Expertise." },
  "no-allocations": { title: "No phase allocations yet", message: "Open each estimate and allocate its expected hours to phases. Staffing uses those phase hours for the columns." },
};

function SelectionDetails({ matrix, selection }: { matrix: Matrix; selection: StaffingSelection }) {
  const column = matrix.columns.find(entry => entry.id === selection.phaseId);
  const row = selection.departmentId === null ? null : matrix.rows.find(entry => rowKey(entry) === selection.departmentId);
  const index = column ? matrix.columns.indexOf(column) : -1;
  const cell = column ? row ? row.cells[index] : matrix.columnTotals[index] : undefined;
  if (!column || !cell || (selection.departmentId !== null && !row)) {
    return <div className="staffing-panel-body"><h2>Cell details</h2><p className="muted">Select a cell to list its work packages and hours.</p></div>;
  }
  const rowName = row?.name ?? "Phase total";
  return <div className="staffing-panel-body">
    <h2>{rowName} · {column.name}</h2>
    <dl className="staffing-facts">
      <dt>Hours</dt><dd>{formatExactHours(cell.hours)} h</dd>
      {column.kind === "phase" ? <><dt>Phase working days</dt><dd>{column.workingDays ?? "—"}{column.startDate || column.finishDate
        ? <small>{column.startDate ?? "no start date"} → {column.finishDate ?? "no end date"} · Monday to Friday, both dates included</small> : null}</dd></> : null}
      <dt>Productive hours per FTE day</dt><dd>{formatExactHours(matrix.productiveHoursPerDay)} h</dd>
      <dt>FTE</dt><dd>{cell.fte === null ? <>—<small>{cell.fteUnavailableReason}</small></>
        : <><strong>{displayFte(cell.fte)} FTE</strong><small>{formatExactHours(cell.hours)} h ÷ ({column.kind === "phase" ? column.workingDays : "—"} d × {formatExactHours(matrix.productiveHoursPerDay)} h/d), phase average</small></>}</dd>
    </dl>
    <h3>Work packages</h3>
    {cell.workPackages.length ? <table className="detail-table staffing-wp-table">
      <thead><tr><th scope="col">Work package</th><th scope="col">Contract type</th><th scope="col" className="numeric">Hours</th></tr></thead>
      <tbody>{cell.workPackages.map(wp => <tr key={wp.id}><td>{wp.code ? <small>{wp.code}</small> : null}{wp.title}</td><td>{contractTypeLabel(wp.contractType)}</td><td className="numeric">{formatExactHours(wp.hours)}</td></tr>)}</tbody>
    </table> : <p className="muted">No work packages.</p>}
  </div>;
}

/** The calculated Staffing view of every project (D-209 / ADR-110). Read-only; the setting is changed in Project setup. */
export function StaffingScreen({ projectId, sequence, measure, selection, onMeasure, onSelect }: {
  projectId: string;
  sequence: number | undefined;
  measure: StaffingMeasureMode;
  selection: StaffingSelection;
  onMeasure: (measure: StaffingMeasureMode) => void;
  onSelect: (selection: StaffingSelection) => void;
}) {
  const query = useStaffing(projectId, sequence);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  if (query.isPending) return <div role="status"><StatePanel headingLevel={1} title="Loading staffing…" message="Calculating hours and FTE across phases." /></div>;
  if (query.isError) return <div role="alert"><StatePanel headingLevel={1} title="Staffing could not be loaded" message={query.error.message} retry={() => void query.refetch()} /></div>;
  const { matrix } = query.data;
  const hint = matrix.emptyReason ? emptyHints[matrix.emptyReason] : null;
  const departments = matrix.rows.filter(row => row.departmentId !== null).length;
  const phases = matrix.columns.filter(column => column.kind === "phase");
  const noDepartment = matrix.rows.find(row => row.departmentId === null);
  const select = (next: StaffingSelection) => { onSelect(next); setDetailsOpen(true); };
  const hasMessages = Boolean(exportError || (noDepartment && !hint));
  return <div className="staffing-workspace">
    <h1 className="sr-only">Staffing</h1>
    <ViewStatus>{departments} {departments === 1 ? "department" : "departments"} · {phases.length} {phases.length === 1 ? "phase" : "phases"} · {measure === "hours" ? "Hours" : "FTE"}</ViewStatus>
    {hasMessages ? <ViewMessages>
      {exportError ? <MessageBar tone="error" role="alert" onDismiss={() => setExportError(null)}>{exportError}</MessageBar> : null}
      {noDepartment && !hint ? <MessageBar tone="warning" role="note">
        Some work packages do not have a Department/Expertise yet. Their hours appear in the No Department/Expertise row.
      </MessageBar> : null}
    </ViewMessages> : null}
    <div className="staffing-layout">
      <dl className="summary-bar staffing-summary" aria-label="Staffing basis">
        <div className="summary-tile" data-testid="staffing-productive-hours"><dt>Productive hours per FTE day</dt><dd>{formatExactHours(matrix.productiveHoursPerDay)} h<small> · change in Project setup (Edit mode)</small></dd></div>
        <div className="summary-tile"><dt>Total expected effort</dt><dd>{formatHalfHours(matrix.grandTotalHours)} h</dd></div>
      </dl>
      {hint ? <StatePanel title={hint.title} message={hint.message} /> : null}
      {matrix.rows.length && matrix.columns.length ? <StaffingMatrix matrix={matrix} measure={measure} selection={selection} onMeasure={onMeasure} onSelect={select}
        detailsOpen={detailsOpen} onToggleDetails={() => setDetailsOpen(open => !open)}
        exportAction={<StaffingExportButton projectId={projectId} onError={setExportError} />} /> : null}
      {phases.length ? <StaffingTimeline columns={matrix.columns} columnTotals={matrix.columnTotals} /> : null}
    </div>
    {detailsOpen ? <DetailsPanePortal explicit>
      <DetailsPaneFrame closeLabel="Close cell details" onClose={() => setDetailsOpen(false)} onBack={() => setDetailsOpen(false)} onEscape={() => setDetailsOpen(false)}>
        <SelectionDetails matrix={matrix} selection={selection} />
      </DetailsPaneFrame>
    </DetailsPanePortal> : null}
  </div>;
}
