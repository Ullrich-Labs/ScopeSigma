import type { Access } from "./project-access";
import { sql } from "drizzle-orm";

export type ProjectLockOptions = { lockTimeoutMs?: number };
export type ProjectMutationOptions = ProjectLockOptions & { access?: Access };

export function projectLockTimeoutSql(lockTimeoutMs = 2_000) {
  return lockTimeoutMs === 2_000
    ? sql`set local lock_timeout = '2s'`
    : sql`select set_config('lock_timeout', ${`${lockTimeoutMs}ms`}, true)`;
}
