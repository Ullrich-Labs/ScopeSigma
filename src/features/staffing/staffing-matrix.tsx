"use client";

import type { CSSProperties, ReactNode } from "react";
import { PanelRight } from "lucide-react";
import { machineGroup, machineLabel } from "@/domain/staffing/machine-name";
import type { StaffingMatrix as Matrix, StaffingMatrixCell, StaffingMatrixColumn, StaffingMatrixRow } from "@/domain/staffing/staffing-matrix";
import { formatExactHours } from "@/domain/workspace/project-view";
import { staffingPhasePalette, staffingPhasePaletteIndex } from "@/shared/staffing-phase-palette";
import { displayFte, displayHours, isZeroHours, rowKey, type StaffingMeasureMode, type StaffingSelection } from "./staffing-query";

export function staffingPhaseFill(index: number): CSSProperties {
  return { "--staffing-phase-fill": staffingPhasePalette[staffingPhasePaletteIndex(index)]!.css } as CSSProperties;
}

function cellLabel(rowName: string, column: StaffingMatrixColumn, cell: StaffingMatrixCell) {
  const hours = formatExactHours(cell.hours);
  const fte = cell.fte === null ? `FTE —, ${cell.fteUnavailableReason}` : `${displayFte(cell.fte)} FTE`;
  return `${rowName}, ${column.name}: ${hours} h, ${fte}`;
}

function CellValue({ cell, measure }: { cell: StaffingMatrixCell; measure: StaffingMeasureMode }) {
  if (!cell.workPackages.length) return <span className="staffing-empty" aria-hidden="true">·</span>;
  if (measure === "hours") return <>{displayHours(cell.hours)}</>;
  return cell.fte === null ? <span className="staffing-na" title={cell.fteUnavailableReason ?? undefined}>—</span> : <>{displayFte(cell.fte)}</>;
}

function PeakValue({ row, columns }: { row: StaffingMatrixRow; columns: StaffingMatrixColumn[] }) {
  const peak = row.peakFte;
  if (!peak) return <span className="staffing-na">—</span>;
  const phaseName = columns.find(column => column.id === peak.phaseId)?.name;
  const { machine, shortLabel } = machineGroup(phaseName ?? "");
  const label = machine ? `${machine} ${shortLabel}` : shortLabel;
  return <><strong>{displayFte(peak.fte)}</strong>{label ? <small title={phaseName}>{label}</small> : null}</>;
}

type VisibleColumn = { column: StaffingMatrixColumn; index: number; label: string; style?: CSSProperties };

function visibleColumnGroups({ columns, columnTotals }: Matrix, selectedPhaseId: string | null) {
  const groups = new Map<string | null, VisibleColumn[]>();
  const unallocated: VisibleColumn[] = [];
  for (const [index, column] of columns.entries()) {
    if (column.kind === "not-allocated") {
      unallocated.push({ column, index, label: column.name });
      continue;
    }
    if (column.id !== selectedPhaseId && isZeroHours(columnTotals[index]!.hours)) continue;
    const { machine, shortLabel } = machineGroup(column.name);
    const group = groups.get(machine) ?? [];
    group.push({ column, index, label: shortLabel, style: staffingPhaseFill(index) });
    groups.set(machine, group);
  }
  const grouped = [...groups].some(([machine]) => machine !== null);
  return {
    grouped,
    groups: [...groups].map(([machine, entries]) => ({ label: machine === null ? "Other phases" : machineLabel(machine), entries })),
    unallocated,
  };
}

export function StaffingMatrix({ matrix, measure, selection, onMeasure, onSelect, detailsOpen, onToggleDetails, exportAction }: {
  matrix: Matrix;
  measure: StaffingMeasureMode;
  selection: StaffingSelection;
  onMeasure: (measure: StaffingMeasureMode) => void;
  onSelect: (selection: StaffingSelection) => void;
  detailsOpen: boolean;
  onToggleDetails: () => void;
  exportAction?: ReactNode;
}) {
  const { columns, rows, columnTotals } = matrix;
  const fte = measure === "fte";
  const grandTotal = displayHours(matrix.grandTotalHours);
  const { groups, grouped, unallocated } = visibleColumnGroups(matrix, selection.phaseId);
  const phaseEntries = groups.flatMap(group => group.entries);
  const entries = [...phaseEntries, ...unallocated];
  const headerRows = grouped ? 2 : 1;
  const phaseHeaders = phaseEntries.map(({ column, label, style }) => <th key={column.id} scope="col"
    title={column.kind === "phase" ? column.code ?? undefined : undefined} data-phase style={style}
    className={column.id === selection.phaseId ? "staffing-selected-heading" : undefined}>{label}</th>);
  return <section className="plan-card staffing-matrix-card" aria-labelledby="staffing-matrix-heading">
    <div className="grid-toolbar staffing-toolbar" data-region="toolbar">
      <h2 id="staffing-matrix-heading" className="plan-card__title">Department/Expertise × phase</h2>
      <div className="review-modes" role="group" aria-label="Measure">
        <button type="button" aria-pressed={!fte} onClick={() => onMeasure("hours")}>Hours</button>
        <button type="button" aria-pressed={fte} onClick={() => onMeasure("fte")}>FTE</button>
      </div>
      <span className="staffing-caption">{fte ? "FTE · hours ÷ (phase working days × productive hours per FTE day)" : "h · expected effort rounded to whole hours"}</span>
      <div className="grid-toolbar__end">
        {exportAction}
        <button type="button" className="tool-button details-toggle" aria-pressed={detailsOpen} aria-controls={detailsOpen ? "details-pane" : undefined}
          onClick={onToggleDetails}><PanelRight size={15} aria-hidden="true" />Details</button>
      </div>
    </div>
    <div className="staffing-grid-scroll" data-region="grid" role="region" aria-label="Staffing matrix, scroll horizontally to see all phases" tabIndex={0}>
      <table className="staffing-grid numeric" aria-labelledby="staffing-matrix-heading">
        <colgroup span={1} />
        {groups.map(({ entries }) => <colgroup key={entries[0]!.column.id} span={entries.length} />)}
        {unallocated.length ? <colgroup span={unallocated.length} /> : null}
        <colgroup span={fte ? 2 : 1} />
        <thead><tr>
          <th scope="col" rowSpan={headerRows} className="staffing-row-heading">Department/Expertise</th>
          {grouped ? groups.map(({ label, entries }) => <th key={entries[0]!.column.id} scope="colgroup"
            colSpan={entries.length} className="staffing-machine-heading">{label}</th>) : phaseHeaders}
          {unallocated.map(({ column, label }) => <th key={column.id} scope="col" rowSpan={headerRows}
            className={column.id === selection.phaseId ? "staffing-selected-heading" : undefined}>{label}</th>)}
          <th scope="col" rowSpan={headerRows}>Total h</th>
          {fte ? <th scope="col" rowSpan={headerRows}>Peak FTE</th> : null}
        </tr>
        {grouped ? <tr>{phaseHeaders}</tr> : null}
        <tr className="staffing-duration">
          <th scope="row" className="staffing-row-heading">Working days</th>
          {entries.map(({ column, style }) => <td key={column.id} data-phase={column.kind === "phase" || undefined} style={style}
            title={column.kind === "phase" ? column.fteUnavailableReason ?? undefined : undefined}>
            {column.kind === "phase" ? column.workingDays ?? "—" : null}
          </td>)}
          <td />
          {fte ? <td /> : null}
        </tr></thead>
        <tbody>{rows.map(row => {
          const key = rowKey(row);
          const rowSelected = key === selection.departmentId;
          return <tr key={key}>
            <th scope="row" className={["staffing-row-heading", rowSelected ? "staffing-selected-heading" : ""].filter(Boolean).join(" ")}>
              {row.name}{row.retired ? <small>Retired</small> : null}
            </th>
            {entries.map(({ column, index, style }) => {
              const cell = row.cells[index]!;
              const selected = rowSelected && cell.columnId === selection.phaseId;
              return <td key={cell.columnId} data-phase={column.kind === "phase" || undefined} style={style} className={selected ? "staffing-selected" : rowSelected || cell.columnId === selection.phaseId ? "staffing-related" : undefined}>
                <button type="button" className="staffing-cell" aria-pressed={selected} aria-label={cellLabel(row.name, column, cell)}
                  onClick={() => onSelect({ departmentId: key, phaseId: cell.columnId })}>
                  <CellValue cell={cell} measure={measure} />
                </button>
              </td>;
            })}
            <td className="staffing-total">{displayHours(row.totalHours)}</td>
            {fte ? <td className="staffing-total staffing-peak"><PeakValue row={row} columns={columns} /></td> : null}
          </tr>;
        })}</tbody>
        <tfoot><tr>
          <th scope="row" className="staffing-row-heading">Phase total</th>
          {entries.map(({ column, index, style }) => {
            const cell = columnTotals[index]!;
            return <td key={cell.columnId} data-phase={column.kind === "phase" || undefined} style={style} className={cell.columnId === selection.phaseId && selection.departmentId === null ? "staffing-selected" : undefined}>
              <button type="button" className="staffing-cell" aria-label={cellLabel("Phase total", column, cell)}
                onClick={() => onSelect({ departmentId: null, phaseId: cell.columnId })}>
                <CellValue cell={cell} measure={measure} />
              </button>
            </td>;
          })}
          <td className="staffing-total" aria-label={`Project grand total: ${grandTotal} h`}>{grandTotal}</td>
          {fte ? <td className="staffing-total"><span className="staffing-na" title="FTE is not summed across phases.">—</span></td> : null}
        </tr></tfoot>
      </table>
    </div>
    <p className="staffing-key">· means no work packages{fte ? " · — means FTE cannot be calculated (click the cell to see why) · FTE is never added across phases" : null} · Totals are calculated from exact hours before rounding.</p>
  </section>;
}
