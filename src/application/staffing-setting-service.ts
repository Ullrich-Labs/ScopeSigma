import { and, desc, eq, lte } from "drizzle-orm";
import { z } from "zod";
import type { ScopeSigmaDatabase, ScopeSigmaTransaction } from "@/db/client";
import { projectStaffingSettingRevisions } from "@/db/schema";
import { decimal } from "@/domain/decimal";
import { DEFAULT_PRODUCTIVE_HOURS_PER_DAY } from "@/domain/staffing/staffing-matrix";

/** Productive hours per FTE day: greater than 0, at most 24, at most 2 decimal places (ADR-110 decision 8). */
const HOURS_FORMAT = /^\d{1,2}(?:\.\d{1,2})?$/;
export const productiveHoursPerDay = z.string().trim()
  .regex(HOURS_FORMAT, "Enter hours with at most 2 decimal places, for example 7.1.")
  // Zod runs every check: only a well-formed value reaches the decimal range test.
  .refine(value => !HOURS_FORMAT.test(value) || (decimal(value).gt(0) && decimal(value).lte(24)), "Enter more than 0 and at most 24 hours.");

export const staffingSettingCommandSchema = z.strictObject({
  action: z.literal("staffingSetting.set"), requestId: z.uuid(), changeSetId: z.uuid(),
  baseRevisionId: z.uuid().nullable(), productiveHoursPerDay,
});

/** The project's productive hours per FTE day at `sequence` (default: current); the default while no revision exists. */
export async function readProductiveHoursSetting(tx: ScopeSigmaTransaction | ScopeSigmaDatabase, projectId: string, sequence?: number): Promise<{ value: string; revisionId: string | null }> {
  const [current] = await tx.select({ id: projectStaffingSettingRevisions.id, value: projectStaffingSettingRevisions.productiveHoursPerDay })
    .from(projectStaffingSettingRevisions).where(and(eq(projectStaffingSettingRevisions.projectId, projectId),
      sequence === undefined ? undefined : lte(projectStaffingSettingRevisions.projectSequence, sequence)))
    .orderBy(desc(projectStaffingSettingRevisions.projectSequence)).limit(1);
  return current ? { value: decimal(current.value).toString(), revisionId: current.id } : { value: DEFAULT_PRODUCTIVE_HOURS_PER_DAY, revisionId: null };
}

/** The validated setting command; `ProjectService.setProductiveHours` writes it under the project write protocol. */
export type StaffingSettingCommand = Omit<z.output<typeof staffingSettingCommandSchema>, "action">;
