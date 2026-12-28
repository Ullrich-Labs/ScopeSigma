/**
 * Weekly hours from confirmed weekly imports (D-219 / ADR-116). Pure: no clock, database or React; `today` is a
 * parameter and all arithmetic is decimal. A week's hours per work package are its recorded actual effort at that
 * week's import minus its recorded actual effort at the previous imported week's import.
 */
import type Decimal from "decimal.js";
import { progressContractLabels, progressContractTypes, type ProgressByContract, type ProgressContractType } from "@/contracts/progress";
import {
  weeklyHourDecimalPlaces, weeklyHoursMaxWeeks, type WeeklyHoursCell, type WeeklyHoursColumn, type WeeklyHoursExportRow, type WeeklyHoursInput,
  type WeeklyHoursItemInput, type WeeklyHoursRevisionInput, type WeeklyHoursRow, type WeeklyHoursSnapshotInput, type WeeklyHoursView,
  type WeeklyHoursWeek, type WeeklyHoursWorkbookWork,
} from "@/contracts/weekly-hours";
import { effectiveBillingPackages } from "@/domain/billing-packages";
import { decimal } from "@/domain/decimal";
import { csvCell } from "@/domain/workspace/calculation-review";
import { dateOfDay, dayOf } from "./calendar";

export const NO_DEPARTMENT = "No Department/Expertise";
const ZERO = decimal("0");

// ---------------------------------------------------------------------------------------------------------------
// ISO weeks
// ---------------------------------------------------------------------------------------------------------------

/** Day 0 (1970-01-01) was a Thursday: (day + 3) mod 7 is 0 on Mondays. */
function mondayDay(day: number): number {
  return day - (((day + 3) % 7) + 7) % 7;
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
function validDate(date: string): boolean {
  return ISO_DATE.test(date) && !Number.isNaN(dayOf(date)) && dateOfDay(dayOf(date)) === date;
}

/** The ISO week containing `date`: its Monday and labels ("2026-W49", "W49"). */
export function isoWeek(date: string): WeeklyHoursWeek {
  const monday = mondayDay(dayOf(date));
  const thursday = dateOfDay(monday + 3);
  const year = thursday.slice(0, 4);
  const week = Math.floor((monday + 3 - dayOf(`${year}-01-01`)) / 7) + 1;
  const label = `W${String(week).padStart(2, "0")}`;
  return { weekStart: dateOfDay(monday), isoLabel: `${year}-${label}`, label };
}

/** The Monday of the ISO week before the one containing `today`. */
export function lastWeekStart(today: string): string {
  return dateOfDay(mondayDay(dayOf(today)) - 7);
}

function addWeeks(weekStart: string, weeks: number): string {
  return dateOfDay(dayOf(weekStart) + 7 * weeks);
}

function weeksBetween(from: string, to: string): string[] {
  const weeks: string[] = [];
  for (let week = from; week <= to; week = addWeeks(week, 1)) weeks.push(week);
  return weeks;
}

/** Why `weekStart` cannot be confirmed for an import, or null (ADR-116 decision 2). */
export function coveredWeekProblem({ weekStart, latestImportedWeek, today }: { weekStart: string; latestImportedWeek: string | null; today: string }): string | null {
  if (!validDate(weekStart) || isoWeek(weekStart).weekStart !== weekStart) return "Choose a week by its Monday.";
  const last = lastWeekStart(today);
  if (weekStart > last) return `Week ${isoWeek(weekStart).label} has not ended yet. Choose week ${isoWeek(last).label} or earlier.`;
  if (latestImportedWeek !== null && weekStart < latestImportedWeek) {
    return `Week ${isoWeek(weekStart).label} is earlier than the latest imported week (${isoWeek(latestImportedWeek).label}). Choose week ${isoWeek(latestImportedWeek).label} or later.`;
  }
  return null;
}

/** The weeks an import may cover, newest first; the first (last week) is the default. */
export function importWeekChoices({ latestImportedWeek, today }: { latestImportedWeek: string | null; today: string }): WeeklyHoursWeek[] {
  const last = lastWeekStart(today);
  const first = latestImportedWeek ?? addWeeks(last, -7);
  return weeksBetween(first, last).reverse().map(isoWeek);
}

// ---------------------------------------------------------------------------------------------------------------
// Ledger: hours per work package and imported week
// ---------------------------------------------------------------------------------------------------------------

export interface WeeklyHoursLedger {
  /** Imported weeks, oldest first, each with the sequence of its latest import. The first is the opening balance. */
  weeks: { weekStart: string; projectSequence: number; opening: boolean }[];
  hours: Map<string, Map<string, Decimal>>;
  sinceLatestImport: Map<string, Decimal>;
}

/** A work package's recorded total as of `sequence`, from its revisions sorted by sequence (blank = 0). */
function totalAsOf(revisions: WeeklyHoursRevisionInput[], sequence: number): Decimal {
  let value: string | null = null;
  for (const revision of revisions) {
    if (revision.projectSequence > sequence) break;
    value = revision.actualEffortHours;
  }
  return value === null ? ZERO : decimal(value);
}

export function weeklyHoursLedger({ snapshots, revisions }: { snapshots: WeeklyHoursSnapshotInput[]; revisions: WeeklyHoursRevisionInput[] }): WeeklyHoursLedger {
  // A re-import for the same week replaces the first: the latest sequence of each week counts.
  const latestPerWeek = new Map<string, number>();
  for (const { weekStart, projectSequence } of snapshots) {
    latestPerWeek.set(weekStart, Math.max(latestPerWeek.get(weekStart) ?? 0, projectSequence));
  }
  const weeks = [...latestPerWeek].sort(([a], [b]) => a.localeCompare(b))
    .map(([weekStart, projectSequence], index) => ({ weekStart, projectSequence, opening: index === 0 }));
  const byItem = new Map<string, WeeklyHoursRevisionInput[]>();
  for (const revision of revisions) {
    const list = byItem.get(revision.scopeItemId);
    if (list) list.push(revision);
    else byItem.set(revision.scopeItemId, [revision]);
  }
  const hours = new Map<string, Map<string, Decimal>>();
  const sinceLatestImport = new Map<string, Decimal>();
  for (const [id, list] of byItem) {
    list.sort((a, b) => a.projectSequence - b.projectSequence);
    const perWeek = new Map<string, Decimal>();
    let previous = ZERO;
    for (const week of weeks) {
      const total = totalAsOf(list, week.projectSequence);
      perWeek.set(week.weekStart, total.minus(previous));
      previous = total;
    }
    hours.set(id, perWeek);
    sinceLatestImport.set(id, totalAsOf(list, Number.MAX_SAFE_INTEGER).minus(previous));
  }
  return { weeks, hours, sinceLatestImport };
}

// ---------------------------------------------------------------------------------------------------------------
// Hours by week view
// ---------------------------------------------------------------------------------------------------------------

interface Bucket { cells: (Decimal | null)[]; corrections: boolean[] }

function emptyBucket(columns: WeeklyHoursColumn[]): Bucket {
  return { cells: columns.map(column => column.status === "NO_IMPORT" ? null : ZERO), corrections: columns.map(() => false) };
}

function addInto(bucket: Bucket, values: (Decimal | null)[]) {
  values.forEach((value, index) => {
    if (value === null || bucket.cells[index] === null) return;
    bucket.cells[index] = bucket.cells[index]!.plus(value);
    if (value.isNegative()) bucket.corrections[index] = true;
  });
}

const hoursText = (value: Decimal) => value.toFixed();
function cellsOf(bucket: Bucket): WeeklyHoursCell[] {
  return bucket.cells.map((value, index) => value === null ? null : { hours: hoursText(value), correction: bucket.corrections[index]! });
}
function periodOf(bucket: Bucket): Decimal {
  return bucket.cells.reduce<Decimal>((sum, value) => value === null ? sum : sum.plus(value), ZERO);
}
const hasHours = (values: (Decimal | null)[]) => values.some(value => value !== null && !value.isZero());

/** Each item's ancestor chain from the root (level 1 first), in current tree order. */
function treeOrder(items: WeeklyHoursItemInput[]) {
  const children = new Map<string | null, WeeklyHoursItemInput[]>();
  const known = new Set(items.map(item => item.scopeItemId));
  for (const item of items) {
    const parent = item.parentId !== null && known.has(item.parentId) ? item.parentId : null;
    const list = children.get(parent);
    if (list) list.push(item);
    else children.set(parent, [item]);
  }
  for (const list of children.values()) list.sort((a, b) => a.sortOrder - b.sortOrder || (a.code ?? "").localeCompare(b.code ?? "") || a.scopeItemId.localeCompare(b.scopeItemId));
  const chains = new Map<string, WeeklyHoursItemInput[]>();
  const order = new Map<string, number>();
  // Iterative depth-first walk; deep trees never overflow the stack.
  const pending: { item: WeeklyHoursItemInput; chain: WeeklyHoursItemInput[] }[] = (children.get(null) ?? []).map(item => ({ item, chain: [] })).reverse();
  while (pending.length) {
    const { item, chain } = pending.pop()!;
    if (chains.has(item.scopeItemId)) continue;
    const own = [...chain, item];
    chains.set(item.scopeItemId, own);
    order.set(item.scopeItemId, order.size);
    for (const child of [...(children.get(item.scopeItemId) ?? [])].reverse()) pending.push({ item: child, chain: own });
  }
  return { chains, order };
}

function chooseRange(input: WeeklyHoursInput, choices: string[]): { fromWeek: string; toWeek: string } {
  const first = choices[0]!, last = choices.at(-1)!;
  const clamp = (week: string) => week < first ? first : week > last ? last : week;
  const toWeek = clamp(input.toWeek ? isoWeek(input.toWeek).weekStart : last);
  let fromWeek = clamp(input.fromWeek ? isoWeek(input.fromWeek).weekStart : addWeeks(toWeek, -3));
  if (fromWeek > toWeek) fromWeek = toWeek;
  if (weeksBetween(fromWeek, toWeek).length > weeklyHoursMaxWeeks) fromWeek = addWeeks(toWeek, 1 - weeklyHoursMaxWeeks);
  return { fromWeek, toWeek };
}

export function weeklyHours(input: WeeklyHoursInput): WeeklyHoursView {
  const ledger = weeklyHoursLedger(input);
  const last = lastWeekStart(input.today);
  const imported = new Map(ledger.weeks.map(week => [week.weekStart, week]));
  const latestImportedWeek = ledger.weeks.at(-1)?.weekStart ?? null;
  const firstChoice = ledger.weeks[0]?.weekStart ?? last;
  const choiceWeeks = weeksBetween(firstChoice < last ? firstChoice : last, last);
  const { fromWeek, toWeek } = chooseRange(input, choiceWeeks);
  const missingLastWeek = input.settingEnabled && !imported.has(last);
  const blocked = missingLastWeek && toWeek >= last;
  const columns: WeeklyHoursColumn[] = weeksBetween(fromWeek, toWeek).map(weekStart => {
    const week = imported.get(weekStart);
    return { ...isoWeek(weekStart), status: !week ? "NO_IMPORT" : week.opening ? "OPENING" : "IMPORTED" };
  });
  const sinceLatestImport = [...ledger.sinceLatestImport.values()].reduce((sum, value) => sum.plus(value), ZERO);
  const contractTotals = Object.fromEntries(progressContractTypes.map(type => [type, ZERO])) as ProgressByContract<Decimal>;
  const base = {
    settingEnabled: input.settingEnabled, lastWeek: { ...isoWeek(last), dueDate: dateOfDay(dayOf(last) + 8) }, latestImportedWeek,
    weekChoices: choiceWeeks.map(isoWeek), fromWeek, toWeek, level: input.level, missingLastWeek, blocked,
    sinceLatestImport: hoursText(sinceLatestImport), hasImports: ledger.weeks.length > 0,
  };
  if (blocked) {
    return { ...base, columns, contractTotals: mapContract(contractTotals, hoursText), notSetCount: 0, rows: [], exportRows: [], workbookWork: [] };
  }

  const { chains, order } = treeOrder(input.items);
  const itemsById = new Map(input.items.map(item => [item.scopeItemId, item]));
  // Per work package: its cells in the chosen columns.
  const perItem: { item: WeeklyHoursItemInput; values: (Decimal | null)[] }[] = [];
  let notSetCount = 0;
  for (const [id, weeks] of ledger.hours) {
    const item = itemsById.get(id);
    if (!item) continue;
    const values = columns.map(column => column.status === "NO_IMPORT" ? null : weeks.get(column.weekStart) ?? ZERO);
    if (!hasHours(values)) continue;
    const period = values.reduce<Decimal>((sum, value) => value === null ? sum : sum.plus(value), ZERO);
    contractTotals[item.contractType] = contractTotals[item.contractType].plus(period);
    if (item.contractType === "NOT_SET") notSetCount += 1;
    if (input.contractType && item.contractType !== input.contractType) continue;
    perItem.push({ item, values });
  }

  // Department/Expertise → scope item at the chosen level (deeper work packages roll up) → contract type.
  const assignments = effectiveBillingPackages(input.items.map(item => ({
    id: item.scopeItemId, parentId: item.parentId, billingPackageId: item.billingPackageId ?? null,
  })));
  const workbookWork: WeeklyHoursWorkbookWork[] = [];
  const total = emptyBucket(columns);
  const departments = new Map<string, { bucket: Bucket; items: Map<string, { scope: WeeklyHoursItemInput; bucket: Bucket; byContract: Map<ProgressContractType, Bucket> }> }>();
  for (const { item, values } of perItem) {
    const chain = chains.get(item.scopeItemId) ?? [item];
    const scope = chain[Math.min(input.level, chain.length) - 1]!;
    const name = item.departmentName ?? NO_DEPARTMENT;
    const reportedWeeks = columns.flatMap((column, index) => {
      const value = values[index];
      return column.status === "IMPORTED" && value && !value.isZero() ? [[column.weekStart, hoursText(value)] as const] : [];
    });
    if (reportedWeeks.length) workbookWork.push({
      id: item.scopeItemId, code: item.code, title: item.title, scopeId: scope.scopeItemId, scopeTitle: scope.title,
      department: name, billingPackageId: assignments.get(item.scopeItemId)?.billingPackageId ?? null,
      hoursByWeek: Object.fromEntries(reportedWeeks),
    });
    let department = departments.get(name);
    if (!department) departments.set(name, department = { bucket: emptyBucket(columns), items: new Map() });
    let row = department.items.get(scope.scopeItemId);
    if (!row) department.items.set(scope.scopeItemId, row = { scope, bucket: emptyBucket(columns), byContract: new Map() });
    let contract = row.byContract.get(item.contractType);
    if (!contract) row.byContract.set(item.contractType, contract = emptyBucket(columns));
    for (const bucket of [total, department.bucket, row.bucket, contract]) addInto(bucket, values);
  }

  const departmentNames = [...departments.keys()].sort((a, b) => a === NO_DEPARTMENT ? 1 : b === NO_DEPARTMENT ? -1 : a.localeCompare(b));
  const row = (key: string, kind: WeeklyHoursRow["kind"], code: string | null, label: string, bucket: Bucket): WeeklyHoursRow =>
    ({ key, kind, code, label, cells: cellsOf(bucket), periodHours: hoursText(periodOf(bucket)), correction: bucket.corrections.some(Boolean) });
  const rows: WeeklyHoursRow[] = [];
  const exportRows: WeeklyHoursExportRow[] = [];
  if (perItem.length) {
    rows.push(row("total", "TOTAL", null, input.contractType ? `Total, ${progressContractLabels[input.contractType].toLowerCase()}` : "Total, all work", total));
  }
  for (const name of departmentNames) {
    const department = departments.get(name)!;
    rows.push(row(`department:${name}`, "DEPARTMENT", null, name, department.bucket));
    const scoped = [...department.items.values()].sort((a, b) => (order.get(a.scope.scopeItemId) ?? 0) - (order.get(b.scope.scopeItemId) ?? 0));
    for (const { scope, bucket, byContract } of scoped) {
      rows.push(row(`item:${name}:${scope.scopeItemId}`, "ITEM", scope.code, scope.title, bucket));
      for (const type of progressContractTypes) {
        const contract = byContract.get(type);
        if (contract) exportRows.push({ department: name, code: scope.code, title: scope.title, contractType: type, cells: cellsOf(contract), periodHours: hoursText(periodOf(contract)) });
      }
    }
  }
  workbookWork.sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));
  return { ...base, columns, contractTotals: mapContract(contractTotals, hoursText), notSetCount, rows, exportRows, workbookWork };
}

function mapContract<T, U>(values: ProgressByContract<T>, map: (value: T) => U): ProgressByContract<U> {
  return Object.fromEntries(progressContractTypes.map(type => [type, map(values[type])])) as ProgressByContract<U>;
}

// ---------------------------------------------------------------------------------------------------------------
// Display and CSV
// ---------------------------------------------------------------------------------------------------------------

/** Hours as shown and exported: two decimals, "*" marks a correction. */
export function weeklyCellText(cell: WeeklyHoursCell): string {
  if (cell === null) return "no import";
  return `${decimal(cell.hours).toFixed(weeklyHourDecimalPlaces)}${cell.correction ? "*" : ""}`;
}
export function weeklyHoursText(hours: string): string {
  return decimal(hours).toFixed(weeklyHourDecimalPlaces);
}

/** The CSV of the view (ADR-116 decision 7): the same figures as the screen, one row per department, item and contract type.
 * Week and total cells are plain numbers (no "*", empty for a week without import) so spreadsheets can add them. */
export function weeklyHoursCsv(view: WeeklyHoursView): string {
  const headers = ["Department/Expertise", "Scope item code", "Scope item", "Contract type",
    ...view.columns.map(column => column.status === "OPENING" ? `${column.isoLabel} (opening balance)` : column.isoLabel), "Total hours"];
  const records = view.exportRows.map(row => [row.department, row.code ?? "", row.title, progressContractLabels[row.contractType],
    ...row.cells.map(cell => cell === null ? "" : weeklyHoursText(cell.hours)), weeklyHoursText(row.periodHours)]);
  return "﻿" + [headers, ...records].map(record => record.map(csvCell).join(",")).join("\r\n") + "\r\n";
}

export function weeklyHoursCsvFilename(view: WeeklyHoursView, projectCode: string): string {
  const safe = projectCode.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "") || "project";
  return `${safe}-hours-${isoWeek(view.fromWeek).isoLabel}-to-${isoWeek(view.toWeek).isoLabel}.csv`;
}
