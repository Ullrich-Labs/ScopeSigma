import type { RetireScopeSubtreeInput, ReviseScopeItemInput } from "./project-command-schemas";
import { HierarchyQueries } from "./hierarchy-queries";
import type { ProjectService } from "./project-service";
import type { ScopeSigmaDatabase } from "@/db/client";

export async function readSyntheticRoot(database: ScopeSigmaDatabase, projectId: string) {
  const snapshot = await new HierarchyQueries(database).current(projectId);
  const root = snapshot.items.find(item => item.parentScopeItemId === null);
  if (!root) throw new Error("Synthetic project is missing its root group.");
  return root;
}

/** Keep synthetic fixture names and fields while using the normal bootstrap and write protocol. */
export async function reviseSyntheticRoot(
  service: ProjectService,
  input: Omit<ReviseScopeItemInput, "scopeItemId" | "baseRevisionId">,
) {
  const { scopeItemId, revisionId } = await readSyntheticRoot(service.database, input.projectId);
  return service.reviseScopeItem({ ...input, scopeItemId, baseRevisionId: revisionId });
}

/** Exercise the supported empty-scope state using ordinary retirement. */
export async function retireSyntheticRoot(
  service: ProjectService,
  input: Pick<RetireScopeSubtreeInput, "projectId" | "requestId" | "changeSetId" | "actor">,
) {
  const { scopeItemId, revisionId } = await readSyntheticRoot(service.database, input.projectId);
  return service.retireScopeSubtree({
    ...input, rootScopeItemId: scopeItemId, baseRevisionIds: { [scopeItemId]: revisionId }, retiredReason: "SCOPE_REMOVED",
  });
}
