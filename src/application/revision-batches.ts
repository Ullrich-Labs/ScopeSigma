import { refreshBatches } from "./project-refresh-batch";

// Keep parameter counts well below PostgreSQL's bind-parameter limit.
const PARAMETER_BUDGET = 30_000;
const READ_BATCH = 1_000;

export async function insertBatched<T extends object>(rows: readonly T[], write: (batch: T[]) => PromiseLike<unknown>) {
  const [first] = rows;
  if (!first) return;
  const columns = Math.max(1, Object.keys(first).length);
  await refreshBatches(rows, write, Math.max(1, Math.floor(PARAMETER_BUDGET / columns)));
}

export async function selectBatched<T>(ids: readonly string[], select: (batch: string[]) => PromiseLike<T[]>): Promise<T[]> {
  const rows: T[] = [];
  await refreshBatches(ids, async batch => { rows.push(...await select(batch)); }, READ_BATCH);
  return rows;
}
