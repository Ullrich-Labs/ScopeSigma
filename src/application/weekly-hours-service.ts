import { and, desc, eq, inArray, isNotNull, lte } from "drizzle-orm";
import { z } from "zod";
import type { ProgressContractType } from "@/contracts/progress";
import type { WeeklyHoursLevel, WeeklyHoursResponse, WeeklyImportWeeks } from "@/contracts/weekly-hours";
import type { ScopeSigmaDatabase, ScopeSigmaTransaction } from "@/db/client";
import { departments, projects, projectWeeklyHoursSettingRevisions, scopeItemRevisions, scopeItems, weeklyHoursSnapshots } from "@/db/schema";
import { resolveDepartmentId } from "@/domain/department";
import { importWeekChoices, lastWeekStart, weeklyHours } from "@/domain/progress/weekly-hours";
import { readBillingPackages } from "./billing-package-queries";
import { NotFoundError } from "./errors";

type Reader = ScopeSigmaTransaction | ScopeSigmaDatabase;

export const weeklyHoursSettingCommandSchema = z.strictObject({
  action: z.literal("weeklyHoursSetting.set"), requestId: z.uuid(), changeSetId: z.uuid(),
  baseRevisionId: z.uuid().nullable(), enabled: z.boolean(),
});
/** The validated setting command; `ProjectService.setWeeklyHoursSetting` writes it under the project write protocol. */
export type WeeklyHoursSettingCommand = Omit<z.output<typeof weeklyHoursSettingCommandSchema>, "action">;


/** The Weekly hours import setting at `sequence` (default: current); off while no revision exists (ADR-116 decision 1). */
export async function readWeeklyHoursSetting(tx: Reader, projectId: string, sequence?: number): Promise<{ enabled: boolean; revisionId: string | null }> {
  const [current] = await tx.select({ id: projectWeeklyHoursSettingRevisions.id, enabled: projectWeeklyHoursSettingRevisions.enabled })
    .from(projectWeeklyHoursSettingRevisions).where(and(eq(projectWeeklyHoursSettingRevisions.projectId, projectId),
      sequence === undefined ? undefined : lte(projectWeeklyHoursSettingRevisions.projectSequence, sequence)))
    .orderBy(desc(projectWeeklyHoursSettingRevisions.projectSequence)).limit(1);
  return current ? { enabled: current.enabled, revisionId: current.id } : { enabled: false, revisionId: null };
}

export async function latestImportedWeek(tx: Reader, projectId: string): Promise<string | null> {
  const [latest] = await tx.select({ weekStart: weeklyHoursSnapshots.weekStart }).from(weeklyHoursSnapshots)
    .where(eq(weeklyHoursSnapshots.projectId, projectId)).orderBy(desc(weeklyHoursSnapshots.weekStart)).limit(1);
  return latest?.weekStart ?? null;
}

/**
 * The server's calendar date in the user's time zone. The week an import covers is checked against this date, never
 * against a date the client sends.
 */
export function serverToday(timeZone: string, now: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(now);
  const part = (type: string) => parts.find(entry => entry.type === type)!.value;
  return `${part("year")}-${part("month")}-${part("day")}`;
}

export const weeklyTimeZone = z.string().min(1).max(100).refine(zone => {
  if (/^[+-]/.test(zone)) return false;
  try { new Intl.DateTimeFormat("en", { timeZone: zone }); return true; } catch { return false; }
}, "Use an IANA time zone.");

/** Close a week with the hours entered by hand (D-223, #1042); the week is checked against the server's date in `timeZone`. */
export const weeklyHoursCloseCommandSchema = z.strictObject({
  action: z.literal("weeklyHours.closeWeek"), requestId: z.uuid(),
  weekStart: z.iso.date(), timeZone: weeklyTimeZone.optional(),
  /** The latest recorded week the dialog showed; a different one at commit means another week was recorded meanwhile (409). */
  expectedLatestImportedWeek: z.iso.date().nullable(),
});
export type WeeklyHoursCloseCommand = Omit<z.output<typeof weeklyHoursCloseCommandSchema>, "action">;

/** What the Jira import dialog needs to ask "This import covers week N" (ADR-116 decision 2). */
export async function readWeeklyImportWeeks(tx: Reader, projectId: string, today: string): Promise<WeeklyImportWeeks> {
  const [setting, latest] = await Promise.all([readWeeklyHoursSetting(tx, projectId), latestImportedWeek(tx, projectId)]);
  return { enabled: setting.enabled, lastWeek: lastWeekStart(today), latestImportedWeek: latest, choices: setting.enabled ? importWeekChoices({ latestImportedWeek: latest, today }) : [] };
}

export interface WeeklyHoursQuery {
  today: string; fromWeek?: string; toWeek?: string; level: WeeklyHoursLevel; contractType?: ProgressContractType;
}

/** The Hours by week view (ADR-116 decisions 4–6): read-only, one consistent snapshot of the project. */
export async function readWeeklyHours(db: ScopeSigmaDatabase, projectId: string, query: WeeklyHoursQuery): Promise<WeeklyHoursResponse> {
  const input = await db.transaction(async tx => {
    const [project] = await tx.select({ id: projects.id }).from(projects).where(eq(projects.id, projectId));
    if (!project) throw new NotFoundError("Project was not found.", { projectId });
    const setting = await readWeeklyHoursSetting(tx, projectId);
    const snapshots = await tx.select({ weekStart: weeklyHoursSnapshots.weekStart, projectSequence: weeklyHoursSnapshots.projectSequence })
      .from(weeklyHoursSnapshots).where(eq(weeklyHoursSnapshots.projectId, projectId));
    // Only items that ever recorded actual effort contribute hours; all their revisions are needed for "as of".
    const recorded = tx.selectDistinct({ id: scopeItemRevisions.scopeItemId }).from(scopeItemRevisions)
      .where(and(eq(scopeItemRevisions.projectId, projectId), isNotNull(scopeItemRevisions.actualEffortHours)));
    const revisions = await tx.select({
      scopeItemId: scopeItemRevisions.scopeItemId, projectSequence: scopeItemRevisions.projectSequence, actualEffortHours: scopeItemRevisions.actualEffortHours,
    }).from(scopeItemRevisions).where(and(eq(scopeItemRevisions.projectId, projectId), inArray(scopeItemRevisions.scopeItemId, recorded)));
    const current = await tx.select({
      scopeItemId: scopeItems.id, parentId: scopeItemRevisions.parentScopeItemId, sortOrder: scopeItemRevisions.sortOrder,
      code: scopeItemRevisions.outlineCode, title: scopeItemRevisions.title, nodeType: scopeItemRevisions.nodeType,
      billingPackageId: scopeItemRevisions.billingPackageId, departmentId: scopeItemRevisions.departmentId, discipline: scopeItemRevisions.discipline, contractType: scopeItemRevisions.contractType,
    }).from(scopeItems).innerJoin(scopeItemRevisions, and(eq(scopeItemRevisions.projectId, scopeItems.projectId),
      eq(scopeItemRevisions.id, scopeItems.currentRevisionId))).where(eq(scopeItems.projectId, projectId));
    const entries = await tx.select({ id: departments.id, name: departments.name, convertedFrom: departments.convertedFrom })
      .from(departments).where(eq(departments.projectId, projectId));
    const names = new Map(entries.map(entry => [entry.id, entry.name]));
    const convertedFrom = new Map(entries.flatMap(entry => entry.convertedFrom ? [[entry.convertedFrom, entry.id] as const] : []));
    const items = current.map(({ nodeType, departmentId, discipline, contractType, ...item }) => {
      const department = resolveDepartmentId({ nodeType, departmentId, discipline }, convertedFrom);
      return { ...item, departmentName: department ? names.get(department) ?? null : null, contractType: contractType ?? "NOT_SET" as const };
    });
    const packages = await readBillingPackages(tx, projectId);
    const workbookPackages = packages.map(({ id, code, modul, lifecycleState }) => ({ id, code, modul, lifecycleState }));
    return { snapshots, revisions, items, settingEnabled: setting.enabled, workbookPackages };
  }, { isolationLevel: "repeatable read", accessMode: "read only" });
  const { workbookPackages, ...weeklyInput } = input;
  const view = weeklyHours({ ...weeklyInput, today: query.today, level: query.level,
    ...(query.fromWeek ? { fromWeek: query.fromWeek } : {}), ...(query.toWeek ? { toWeek: query.toWeek } : {}),
    ...(query.contractType ? { contractType: query.contractType } : {}) });
  return { ...view, workbookPackages };
}
