import { and, eq, inArray } from "drizzle-orm";
import type { ScopeSigmaTransaction } from "@/db/client";
import type { RetiredReason } from "@/shared/enumerations";
import {
  auditEvents,
  estimateComponents,
  estimateRevisionLookupVersions,
  estimateRevisions,
  phaseAllocations,
} from "@/db/schema";
import { newUuidV7 } from "@/shared/uuid";
import type { Actor } from "./project-command-schemas";
import { refreshPointers } from "./project-refresh-batch";

import { replaceScopeRevisions, type ScopeRevisionReplacement } from "./scope-revision-batch";
import { insertBatched, selectBatched } from "./revision-batches";

export interface SubtreeRetirementInput {
  projectId: string;
  sequence: number;
  changeSetId: string;
  actor: Actor;
  rootScopeItemId: string;
  retiredReason: RetiredReason;
  estimates: readonly (typeof estimateRevisions.$inferSelect)[];
  scope: readonly ScopeRevisionReplacement[];
}

/**
 * Writes one subtree retirement with set-based statements inside the caller's
 * project mutation: one new revision per estimate and scope item at `sequence`,
 * stored evidence and associations copied exactly, conditional pointer updates
 * and one audit event per retired entity. Estimates retire before their scope.
 */
export async function writeSubtreeRetirement(tx: ScopeSigmaTransaction, input: SubtreeRetirementInput): Promise<void> {
  const { projectId, sequence, changeSetId, actor, retiredReason } = input;
  const audit = (eventType: string, subjectType: string, subjectId: string, subjectRevisionId: string, summaryJson: Record<string, unknown>) => ({
    id: newUuidV7(), projectId, projectSequence: sequence, changeSetId, eventType, subjectType, subjectId,
    subjectRevisionId, summaryJson, createdBy: actor.userId, actorAssurance: actor.assurance,
  });

  // Estimates: copy stored evidence exactly; retirement never recalculates historical values.
  const estimateRevisionIds = new Map(input.estimates.map(revision => [revision.id, newUuidV7()]));
  const baseEstimateRevisionIds = [...estimateRevisionIds.keys()];
  const newEstimateRevisionId = (baseId: string) => estimateRevisionIds.get(baseId)!;
  const components = await selectBatched(baseEstimateRevisionIds, batch => tx.select().from(estimateComponents)
    .where(and(eq(estimateComponents.projectId, projectId), inArray(estimateComponents.estimateRevisionId, batch))));
  const allocations = await selectBatched(baseEstimateRevisionIds, batch => tx.select().from(phaseAllocations)
    .where(and(eq(phaseAllocations.projectId, projectId), inArray(phaseAllocations.estimateRevisionId, batch))));
  const lookups = await selectBatched(baseEstimateRevisionIds, batch => tx.select().from(estimateRevisionLookupVersions)
    .where(and(eq(estimateRevisionLookupVersions.projectId, projectId), inArray(estimateRevisionLookupVersions.estimateRevisionId, batch))));

  await insertBatched(input.estimates.map(revision => ({
    ...revision, id: newEstimateRevisionId(revision.id), revisionNumber: revision.revisionNumber + 1,
    projectSequence: sequence, lifecycleState: "RETIRED" as const, retiredReason,
    changeSetId, createdBy: actor.userId, actorAssurance: actor.assurance, createdAt: undefined,
  })), rows => tx.insert(estimateRevisions).values(rows));
  await insertBatched(components.map(component => ({
    ...component, id: newUuidV7(), estimateRevisionId: newEstimateRevisionId(component.estimateRevisionId),
  })), rows => tx.insert(estimateComponents).values(rows));
  await insertBatched(allocations.map(allocation => ({
    ...allocation, id: newUuidV7(), estimateRevisionId: newEstimateRevisionId(allocation.estimateRevisionId),
  })), rows => tx.insert(phaseAllocations).values(rows));
  await insertBatched(lookups.map(lookup => ({
    ...lookup, estimateRevisionId: newEstimateRevisionId(lookup.estimateRevisionId),
  })), rows => tx.insert(estimateRevisionLookupVersions).values(rows));
  // The pointer update is conditional on the base revision locked above; a miss rolls back.
  await refreshPointers(tx, projectId, "estimates", input.estimates.map(revision => ({
    id: revision.estimateId, base: revision.id, revision: newEstimateRevisionId(revision.id), lifecycleState: "RETIRED",
  })));
  await insertBatched(input.estimates.map(revision => audit("ESTIMATE_RETIRED", "ESTIMATE", revision.estimateId,
    newEstimateRevisionId(revision.id), { retiredReason, rootScopeItemId: input.rootScopeItemId })),
  rows => tx.insert(auditEvents).values(rows));

  await replaceScopeRevisions(tx, projectId, input.scope);
  await insertBatched(input.scope.map(item => audit("SCOPE_ITEM_RETIRED", "SCOPE_ITEM", item.scopeItemId,
    item.revision.id, { retiredReason })), rows => tx.insert(auditEvents).values(rows));
}
