import type Decimal from "decimal.js";
import { weeklyHourDecimalPlaces, type WeeklyHoursView, type WorkbookBillingPackage } from "@/contracts/weekly-hours";
import type { BillingPackageRow } from "@/domain/billing-packages";
import { decimal } from "@/domain/decimal";

interface WorkbookRows {
  text: string;
  rowCount: number;
}

export interface WorkbookUnassignedItem {
  id: string;
  code: string | null;
  title: string;
  hours: string;
}

interface TimeSheetRows extends WorkbookRows {
  unassigned: WorkbookUnassignedItem[];
  openingExcluded: boolean;
}

interface DepartmentHours {
  scopeTitles: Map<string, string>;
  hours: Decimal;
}

const zero = decimal("0");
const hourStep = decimal("10").pow(-weeklyHourDecimalPlaces);
const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function textCell(value: string): string {
  const singleLine = value.replace(/[\t\v\f\r\n\u0085\u2028\u2029]+/g, " ");
  // A formula marker may follow whitespace. A leading quote could be read as a TSV field delimiter.
  return /^[\s\u0000-\u001f]*["=+@＝＋＠－-]/u.test(singleLine) ? `'${singleLine}` : singleLine;
}

function workbookRows(rows: string[][]): WorkbookRows {
  return { text: rows.map(row => row.join("\t")).join("\r\n"), rowCount: rows.length };
}

/** Round each row, then reconcile the weekly total using the rows with the largest rounding differences. */
function roundedHourCells(hours: Decimal[]): string[] {
  const rounded = hours.map(value => value.toDecimalPlaces(weeklyHourDecimalPlaces));
  const exactTotal = hours.reduce((sum, value) => sum.plus(value), zero);
  const roundedTotal = rounded.reduce((sum, value) => sum.plus(value), zero);
  const steps = exactTotal.toDecimalPlaces(weeklyHourDecimalPlaces).minus(roundedTotal).div(hourStep).toNumber();
  if (steps !== 0) {
    const direction = Math.sign(steps);
    const candidates = hours.map((value, index) => ({ index, difference: value.minus(rounded[index]!) }));
    candidates.sort((a, b) => direction * b.difference.comparedTo(a.difference));
    for (const { index } of candidates.slice(0, Math.abs(steps))) {
      rounded[index] = rounded[index]!.plus(hourStep.times(direction));
    }
  }
  return rounded.map(value => value.toFixed());
}

export function timeSheetRows(view: WeeklyHoursView, packages: readonly WorkbookBillingPackage[]): TimeSheetRows {
  const openingExcluded = view.columns.some(column => column.status === "OPENING");
  const known = new Set(packages.map(entry => entry.id));
  const unassigned = view.workbookWork
    .filter(item => item.billingPackageId === null || !known.has(item.billingPackageId))
    .map(({ id, code, title, hoursByWeek }) => ({
      id, code, title, hours: Object.values(hoursByWeek).reduce((total, hours) => total.plus(hours), zero).toFixed(),
    }));
  if (view.blocked || unassigned.length) return { ...workbookRows([]), unassigned, openingExcluded };

  const rows: string[][] = [];
  const departmentOrder = new Map(view.rows.filter(row => row.kind === "DEPARTMENT").map((row, index) => [row.label, index]));
  for (const column of view.columns) {
    if (column.status !== "IMPORTED") continue;
    const byPackage = new Map<string, Map<string, DepartmentHours>>();
    for (const item of view.workbookWork) {
      const hours = item.hoursByWeek[column.weekStart];
      if (hours === undefined || item.billingPackageId === null) continue;
      let byDepartment = byPackage.get(item.billingPackageId);
      if (!byDepartment) byPackage.set(item.billingPackageId, byDepartment = new Map());
      let dept = byDepartment.get(item.department);
      if (!dept) byDepartment.set(item.department, dept = { scopeTitles: new Map(), hours: zero });
      dept.scopeTitles.set(item.scopeId, item.scopeTitle);
      dept.hours = dept.hours.plus(hours);
    }

    const [year, month, day] = column.weekStart.split("-");
    const period = `${months[Number(month) - 1]}-${year!.slice(-2)}`;
    const date = `${day}.${month}.${year}`;
    const weekRows: { cells: string[]; hours: Decimal }[] = [];
    for (const entry of packages) {
      const prefix = [period, "", "", date, textCell(entry.modul ?? ""), textCell(entry.code), ""];
      const byDepartment = byPackage.get(entry.id);
      if (!byDepartment) {
        if (entry.lifecycleState === "ACTIVE") weekRows.push({ cells: [...prefix, "n/a", "n/a", "", ""], hours: zero });
        continue;
      }
      const departments = [...byDepartment].sort(([a], [b]) => departmentOrder.get(a)! - departmentOrder.get(b)!);
      for (const [department, row] of departments) {
        const titles = [...row.scopeTitles.values()].join(", ");
        weekRows.push({ cells: [...prefix, textCell(department), textCell(titles), "", ""], hours: row.hours });
      }
    }
    const hourCells = roundedHourCells(weekRows.map(row => row.hours));
    weekRows.forEach((row, index) => rows.push([...row.cells, hourCells[index]!]));
  }
  return { ...workbookRows(rows), unassigned, openingExcluded };
}

export function remainingEffortRows(packages: readonly Pick<BillingPackageRow, "code" | "remainingHours">[]): WorkbookRows {
  return workbookRows(packages.map(row => [
    textCell(row.code), decimal(row.remainingHours).toDecimalPlaces(weeklyHourDecimalPlaces).toFixed(),
  ]));
}
