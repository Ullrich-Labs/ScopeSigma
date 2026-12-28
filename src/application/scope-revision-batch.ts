import { and, eq, inArray } from "drizzle-orm";
import { scopeItemRevisions, scopeItemRevisionDimensionValues, scopeItemRevisionResourceAssignments, scopeItemRevisionTags } from "@/db/schema";
import type { ScopeSigmaTransaction } from "@/db/client";
import type { LifecycleState } from "@/shared/enumerations";
import { newUuidV7 } from "@/shared/uuid";
import { refreshPointers } from "./project-refresh-batch";
import { insertBatched, selectBatched } from "./revision-batches";

export interface ScopeRevisionReplacement {
  scopeItemId: string;
  baseRevisionId: string;
  revision: typeof scopeItemRevisions.$inferInsert & { id: string; lifecycleState: LifecycleState };
}

/** Insert immutable scope revisions, carry their stored associations forward and advance their pointers. */
export async function replaceScopeRevisions(tx: ScopeSigmaTransaction, projectId: string, scope: readonly ScopeRevisionReplacement[]) {
  const scopeRevisionIds = new Map(scope.map(item => [item.baseRevisionId, item.revision.id]));
  const baseScopeRevisionIds = [...scopeRevisionIds.keys()];
  const newScopeRevisionId = (baseId: string) => scopeRevisionIds.get(baseId)!;
  const tags = await selectBatched(baseScopeRevisionIds, batch => tx.select().from(scopeItemRevisionTags)
    .where(and(eq(scopeItemRevisionTags.projectId, projectId), inArray(scopeItemRevisionTags.scopeItemRevisionId, batch))));
  const dimensionValues = await selectBatched(baseScopeRevisionIds, batch => tx.select().from(scopeItemRevisionDimensionValues)
    .where(and(eq(scopeItemRevisionDimensionValues.projectId, projectId), inArray(scopeItemRevisionDimensionValues.scopeItemRevisionId, batch))));
  const assignments = await selectBatched(baseScopeRevisionIds, batch => tx.select().from(scopeItemRevisionResourceAssignments)
    .where(and(eq(scopeItemRevisionResourceAssignments.projectId, projectId), inArray(scopeItemRevisionResourceAssignments.scopeItemRevisionId, batch))));

  await insertBatched(scope.map(item => item.revision), rows => tx.insert(scopeItemRevisions).values(rows));
  await insertBatched(tags.map(tag => ({ ...tag, scopeItemRevisionId: newScopeRevisionId(tag.scopeItemRevisionId) })),
    rows => tx.insert(scopeItemRevisionTags).values(rows));
  await insertBatched(dimensionValues.map(value => ({ ...value, scopeItemRevisionId: newScopeRevisionId(value.scopeItemRevisionId) })),
    rows => tx.insert(scopeItemRevisionDimensionValues).values(rows));
  await insertBatched(assignments.map(assignment => ({
    ...assignment, id: newUuidV7(), scopeItemRevisionId: newScopeRevisionId(assignment.scopeItemRevisionId),
  })), rows => tx.insert(scopeItemRevisionResourceAssignments).values(rows));
  await refreshPointers(tx, projectId, "scope_items", scope.map(item => ({
    id: item.scopeItemId, base: item.baseRevisionId, revision: item.revision.id, lifecycleState: item.revision.lifecycleState,
  })));
}
