import { sql } from "drizzle-orm";
import type { ScopeSigmaTransaction } from "@/db/client";
import { ConflictError } from "./errors";
import type { LifecycleState } from "@/shared/enumerations";

export async function refreshBatches<T>(rows: readonly T[], write: (batch: T[]) => PromiseLike<unknown>, size = 250) {
  for (let i = 0; i < rows.length; i += size) await write(rows.slice(i, i + size));
}
export async function refreshPointers(tx: ScopeSigmaTransaction, projectId: string, table: "phases" | "scope_items" | "estimates", rows: { id: string; base: string; revision: string; lifecycleState?: LifecycleState }[]) {
  await refreshBatches(rows, async batch => {
    const lifecycle = table !== "phases";
    const values = sql.join(batch.map(r => lifecycle ? sql`(${r.id}::uuid, ${r.base}::uuid, ${r.revision}::uuid, ${r.lifecycleState}::lifecycle_state)` : sql`(${r.id}::uuid, ${r.base}::uuid, ${r.revision}::uuid)`), sql`, `);
    const result = await tx.execute(sql`update ${sql.identifier(table)} as target set current_revision_id = v.revision ${lifecycle ? sql`, lifecycle_state = v.lifecycle` : sql``}
      from (values ${values}) as v(id, base, revision${lifecycle ? sql`, lifecycle` : sql``})
      where target.project_id = ${projectId}::uuid and target.id = v.id and target.current_revision_id = v.base returning target.id`);
    if (result.rowCount !== batch.length) throw new ConflictError("A refresh entity changed before its pointer was advanced.", { table });
  });
}
