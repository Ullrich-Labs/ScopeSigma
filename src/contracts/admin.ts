import { z } from "zod";
import { projectPurgeTables, type ProjectRowCounts } from "@/shared/project-purge-tables";
export const purgeRequestSchema = z.strictObject({
  confirmCode: z.string().min(1).max(100), expected: z.strictObject({ changeSequence: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
    rowCounts: z.strictObject(Object.fromEntries(projectPurgeTables.map(table => [table, z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER)])) as Record<(typeof projectPurgeTables)[number], z.ZodNumber>) }),
});
export type PurgeRequest = z.infer<typeof purgeRequestSchema>;
export interface AdminProject { id: string; code: string; name: string; createdAt: string; changeSequence: number; hidden: boolean; rowCounts: ProjectRowCounts; baselines: { name: string; sequence: number }[] }
interface AdminPurgeLog { id: string; projectId: string; projectCode: string; projectName: string; purgedAt: string; actorName: string; backupFilename: string; backupSha256: string; backupBytes: number; rowCounts: ProjectRowCounts }
export interface AdminDirectory { projects: AdminProject[]; purges: AdminPurgeLog[] }
export interface PurgeResult { purgeId: string; deletedCounts: ProjectRowCounts; backup: { filename: string; bytes: number; sha256: string } }
