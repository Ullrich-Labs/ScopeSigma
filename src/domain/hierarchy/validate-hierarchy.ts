import type { LifecycleState, ScopeNodeType } from "@/shared/enumerations";
type ScopeLifecycle = LifecycleState;

export interface HierarchyNodeState {
  id: string;
  nodeType: ScopeNodeType;
  parentId: string | null;
  lifecycleState: ScopeLifecycle;
}

export class HierarchyValidationError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "HierarchyValidationError";
    this.code = code;
  }
}

export function validateHierarchy(nodes: readonly HierarchyNodeState[]): void {
  const byId = new Map<string, HierarchyNodeState>();

  for (const node of nodes) {
    if (byId.has(node.id)) {
      throw new HierarchyValidationError("DUPLICATE_ID", `Duplicate scope item ${node.id}.`);
    }
    byId.set(node.id, node);
  }

  const activeRoots = nodes.filter(
    (node) => node.lifecycleState === "ACTIVE" && node.parentId === null,
  );
  if (activeRoots.length > 1) {
    throw new HierarchyValidationError(
      "MULTIPLE_ROOTS",
      "A project may have at most one active scope root.",
    );
  }

  for (const node of nodes) {
    if (node.parentId === null) {
      if (node.nodeType !== "GROUP") {
        throw new HierarchyValidationError("ROOT_NOT_GROUP", "A root must be a GROUP.");
      }
      continue;
    }

    const parent = byId.get(node.parentId);
    if (!parent) {
      throw new HierarchyValidationError(
        "PARENT_NOT_FOUND",
        `Parent ${node.parentId} is not in the same project state.`,
      );
    }

    if (parent.nodeType === "WORK_PACKAGE") {
      throw new HierarchyValidationError(
        "WORK_PACKAGE_NOT_LEAF",
        `WORK_PACKAGE ${parent.id} cannot have children.`,
      );
    }

    if (node.lifecycleState === "ACTIVE" && parent.lifecycleState !== "ACTIVE") {
      throw new HierarchyValidationError(
        "ACTIVE_UNDER_RETIRED",
        `Active item ${node.id} cannot be below retired item ${parent.id}.`,
      );
    }
  }

  const fullyVisited = new Set<string>();

  for (const node of nodes) {
    if (fullyVisited.has(node.id)) {
      continue;
    }

    const path = new Set<string>();
    let current: HierarchyNodeState | undefined = node;

    while (current) {
      if (path.has(current.id)) {
        throw new HierarchyValidationError(
          "CYCLE",
          `Scope hierarchy cycle detected at ${current.id}.`,
        );
      }
      if (fullyVisited.has(current.id)) {
        break;
      }

      path.add(current.id);
      current = current.parentId === null ? undefined : byId.get(current.parentId);
    }

    for (const id of path) {
      fullyVisited.add(id);
    }
  }
}
