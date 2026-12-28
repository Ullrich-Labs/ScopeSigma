import type Decimal from "decimal.js";
import { decimal } from "@/domain/decimal";
import { machineGroup } from "./machine-name";
import { workingDaysBetween } from "@/domain/phases/working-days";
import type { MetricCategory, ContractType } from "@/shared/enumerations";

/**
 * Calculated Staffing matrix (D-209 / ADR-110, #929): Department/Expertise × phase from the project's own data.
 * Pure: no clock, database or browser. Every figure is an exact decimal string; the screen rounds for display.
 */

export const DEFAULT_PRODUCTIVE_HOURS_PER_DAY = "7.1";
export const NOT_ALLOCATED_COLUMN_ID = "not-allocated";
export const NOT_ALLOCATED_LABEL = "Not allocated to a phase";
export const NO_DEPARTMENT_LABEL = "No Department/Expertise";

export interface StaffingMatrixInput {
  /** Productive hours per FTE day, a positive decimal string (project setting, default 7.1). */
  productiveHoursPerDay: string;
  /** The project's Department/Expertise list in list order, matched by stable ID (D-208 / ADR-109). */
  departments: ReadonlyArray<{ id: string; name: string; retired: boolean }>;
  /** Phases in plan order. Dates are ISO `YYYY-MM-DD` or null. */
  phases: ReadonlyArray<{ id: string; name: string; code: string | null; startDate: string | null; finishDate: string | null; endsWithMilestone?: boolean; milestoneLabel?: string | null }>;
  workPackages: ReadonlyArray<{
    id: string; code: string | null; title: string; departmentId: string | null; contractType?: ContractType | null; retired: boolean;
    /** Expected effort of the current active estimate; null without one. */
    expectedEffortHours: string | null;
    /** Phase allocations of that estimate with the metric of their allocation target (null when unknown). */
    allocations: ReadonlyArray<{ phaseId: string; hours: string; metric: MetricCategory | null }>;
  }>;
}

export interface StaffingMatrixWorkPackage { id: string; code: string | null; title: string; hours: string; contractType: ContractType | null }

export type StaffingMatrixColumn =
  | {
    kind: "phase"; id: string; name: string; code: string | null; startDate: string | null; finishDate: string | null;
    endsWithMilestone: boolean; milestoneLabel: string | null; resolvedMilestoneLabel: string;
    /** Monday–Friday from start to end date, both included; null when not calculable. */
    workingDays: number | null;
    /** Why FTE is not calculable for this phase ("—" on screen); null when it is. */
    fteUnavailableReason: string | null;
  }
  | { kind: "not-allocated"; id: typeof NOT_ALLOCATED_COLUMN_ID; name: typeof NOT_ALLOCATED_LABEL };

export interface StaffingMatrixCell {
  columnId: string;
  /** Exact decimal hours, "0" when nothing is planned. */
  hours: string;
  /** Exact decimal FTE; null when not calculable (see `fteUnavailableReason`). */
  fte: string | null;
  fteUnavailableReason: string | null;
  workPackages: StaffingMatrixWorkPackage[];
}

export interface StaffingMatrixRow {
  /** Stable department ID; null for the No Department/Expertise row. */
  departmentId: string | null;
  name: string;
  retired: boolean;
  /** One cell per column, in column order. */
  cells: StaffingMatrixCell[];
  /** All expected effort of the row, unallocated included. */
  totalHours: string;
  /** Highest phase FTE of the row; null when no phase FTE with hours is calculable. */
  peakFte: { fte: string; phaseId: string } | null;
}

export type StaffingEmptyReason = "no-phases" | "no-work-packages" | "no-departments" | "no-allocations";

export interface StaffingMatrix {
  productiveHoursPerDay: string;
  columns: StaffingMatrixColumn[];
  rows: StaffingMatrixRow[];
  /** Per column, across departments. */
  columnTotals: StaffingMatrixCell[];
  grandTotalHours: string;
  /** Why the view has nothing meaningful to show yet; null when it has. */
  emptyReason: StaffingEmptyReason | null;
}

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

function utcDay(value: string): number | null {
  const match = ISO_DATE.exec(value);
  if (!match) return null;
  const [, y, m, d] = match.map(Number) as [number, number, number, number];
  const time = Date.UTC(y, m - 1, d);
  const check = new Date(time);
  return check.getUTCFullYear() === y && check.getUTCMonth() === m - 1 && check.getUTCDate() === d ? time / 86_400_000 : null;
}

/** Monday–Friday working days from start to finish, both included, no holiday calendar: the shared D-207 count (#927). */
export function inclusiveWorkingDays(startDate: string, finishDate: string): number | null {
  try { return workingDaysBetween(startDate, finishDate); } catch (error) { if (error instanceof RangeError) return null; throw error; }
}

function phaseCapacity(phase: StaffingMatrixInput["phases"][number]): { workingDays: number | null; reason: string | null } {
  if (!phase.startDate || !phase.finishDate) {
    return { workingDays: null, reason: !phase.startDate && !phase.finishDate ? "The phase has no start or end date."
      : !phase.startDate ? "The phase has no start date." : "The phase has no end date." };
  }
  const start = utcDay(phase.startDate), finish = utcDay(phase.finishDate);
  if (start === null || finish === null) return { workingDays: null, reason: "The phase dates are not valid." };
  if (finish < start) return { workingDays: null, reason: "The phase ends before it starts." };
  const days = inclusiveWorkingDays(phase.startDate, phase.finishDate)!;
  return days === 0 ? { workingDays: 0, reason: "The phase has no working day (Monday to Friday)." } : { workingDays: days, reason: null };
}

interface Accumulator { hours: Decimal; workPackages: Map<string, StaffingMatrixWorkPackage & { exact: Decimal }> }

function accumulator(): Accumulator { return { hours: decimal("0"), workPackages: new Map() }; }

function add(target: Accumulator, wp: StaffingMatrixInput["workPackages"][number], hours: Decimal) {
  target.hours = target.hours.plus(hours);
  const entry = target.workPackages.get(wp.id);
  if (entry) entry.exact = entry.exact.plus(hours);
  else target.workPackages.set(wp.id, { id: wp.id, code: wp.code, title: wp.title, hours: "", contractType: wp.contractType ?? null, exact: hours });
}

export function buildStaffingMatrix(input: StaffingMatrixInput): StaffingMatrix {
  const rate = decimal(input.productiveHoursPerDay);
  if (!rate.isFinite() || !rate.gt(0)) throw new RangeError("Productive hours per FTE day must be greater than 0.");

  const phaseColumns = input.phases.map(phase => {
    const capacity = phaseCapacity(phase);
    return { kind: "phase" as const, id: phase.id, name: phase.name, code: phase.code, startDate: phase.startDate, finishDate: phase.finishDate,
      endsWithMilestone: phase.endsWithMilestone ?? false, milestoneLabel: phase.milestoneLabel ?? null,
      resolvedMilestoneLabel: phase.milestoneLabel ?? machineGroup(phase.name).shortLabel,
      workingDays: capacity.workingDays, fteUnavailableReason: capacity.reason };
  });
  const phaseIndex = new Map(phaseColumns.map((column, index) => [column.id, index]));
  const departmentIds = new Set(input.departments.map(department => department.id));
  const notAllocatedIndex = phaseColumns.length;
  const rowsByDepartment = new Map<string | null, Accumulator[]>();
  const row = (departmentId: string | null) => {
    let cells = rowsByDepartment.get(departmentId);
    if (!cells) rowsByDepartment.set(departmentId, cells = Array.from({ length: phaseColumns.length + 1 }, accumulator));
    return cells;
  };

  let activeWithEffort = 0, withDepartment = 0, withAllocation = 0;
  for (const wp of input.workPackages) {
    if (wp.retired || wp.expectedEffortHours === null) continue;
    activeWithEffort++;
    const departmentId = wp.departmentId !== null && departmentIds.has(wp.departmentId) ? wp.departmentId : null;
    if (departmentId !== null) withDepartment++;
    const cells = row(departmentId);
    let allocated = decimal("0");
    for (const allocation of wp.allocations) {
      if (allocation.metric !== "EXPECTED") continue;
      const index = phaseIndex.get(allocation.phaseId);
      if (index === undefined) continue; // An unknown phase cannot be shown; its hours stay in Not allocated.
      const hours = decimal(allocation.hours);
      allocated = allocated.plus(hours);
      add(cells[index]!, wp, hours);
    }
    if (wp.allocations.some(allocation => allocation.metric === "EXPECTED" && phaseIndex.has(allocation.phaseId))) withAllocation++;
    const rest = decimal(wp.expectedEffortHours).minus(allocated);
    if (rest.gt(0) || (wp.allocations.every(allocation => allocation.metric !== "EXPECTED" || !phaseIndex.has(allocation.phaseId)))) {
      add(cells[notAllocatedIndex]!, wp, rest.gt(0) ? rest : decimal("0"));
    }
  }

  const fteFor = (hours: Decimal, column: StaffingMatrixColumn) => column.kind === "phase" && column.workingDays && !column.fteUnavailableReason
    ? { fte: hours.div(rate.times(column.workingDays)).toString(), fteUnavailableReason: null }
    : { fte: null, fteUnavailableReason: column.kind === "phase" ? column.fteUnavailableReason : "Hours not allocated to a phase have no FTE." };

  const hasNotAllocated = [...rowsByDepartment.values()].some(cells => cells[notAllocatedIndex]!.workPackages.size > 0);
  const columns: StaffingMatrixColumn[] = hasNotAllocated
    ? [...phaseColumns, { kind: "not-allocated", id: NOT_ALLOCATED_COLUMN_ID, name: NOT_ALLOCATED_LABEL }] : [...phaseColumns];

  const toCell = (acc: Accumulator, column: StaffingMatrixColumn): StaffingMatrixCell => ({
    columnId: column.id, hours: acc.hours.toString(), ...fteFor(acc.hours, column),
    workPackages: [...acc.workPackages.values()].map(({ exact, ...entry }) => ({ ...entry, hours: exact.toString() })),
  });

  const rowOrder: Array<{ departmentId: string | null; name: string; retired: boolean }> = [
    ...input.departments.filter(department => !department.retired || rowsByDepartment.has(department.id))
      .map(department => ({ departmentId: department.id, name: department.name, retired: department.retired })),
    ...(rowsByDepartment.has(null) ? [{ departmentId: null, name: NO_DEPARTMENT_LABEL, retired: false }] : []),
  ];
  const rows: StaffingMatrixRow[] = rowOrder.map(({ departmentId, name, retired }) => {
    const accumulators = rowsByDepartment.get(departmentId) ?? Array.from({ length: phaseColumns.length + 1 }, accumulator);
    const cells = columns.map((column, index) => toCell(accumulators[index]!, column));
    const totalHours = accumulators.reduce((sum, acc) => sum.plus(acc.hours), decimal("0"));
    let peak: { fte: Decimal; phaseId: string } | null = null;
    for (const cell of cells) {
      if (cell.fte === null || !decimal(cell.hours).gt(0)) continue;
      const fte = decimal(cell.fte);
      if (!peak || fte.gt(peak.fte)) peak = { fte, phaseId: cell.columnId };
    }
    return { departmentId, name, retired, cells, totalHours: totalHours.toString(), peakFte: peak ? { fte: peak.fte.toString(), phaseId: peak.phaseId } : null };
  });

  const columnTotals = columns.map((column, index) => {
    const total = accumulator();
    for (const accumulators of rowsByDepartment.values()) {
      const acc = accumulators[index]!;
      total.hours = total.hours.plus(acc.hours);
      for (const [id, entry] of acc.workPackages) total.workPackages.set(id, entry);
    }
    return toCell(total, column);
  });
  const grandTotalHours = [...rowsByDepartment.values()].flat().reduce((sum, acc) => sum.plus(acc.hours), decimal("0")).toString();

  const emptyReason: StaffingEmptyReason | null = phaseColumns.length === 0 ? "no-phases"
    : activeWithEffort === 0 ? "no-work-packages" : withDepartment === 0 ? "no-departments" : withAllocation === 0 ? "no-allocations" : null;

  return { productiveHoursPerDay: rate.toString(), columns, rows, columnTotals, grandTotalHours, emptyReason };
}
