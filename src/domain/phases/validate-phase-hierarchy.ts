export interface PhaseHierarchyNode {
  id: string;
  parentPhaseId: string | null;
}

export class PhaseHierarchyError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "PhaseHierarchyError";
    this.code = code;
  }
}

export function validatePhaseHierarchy(nodes: readonly PhaseHierarchyNode[]): void {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  if (byId.size !== nodes.length) {
    throw new PhaseHierarchyError("DUPLICATE_PHASE", "A phase occurs more than once.");
  }

  for (const node of nodes) {
    if (node.parentPhaseId !== null && !byId.has(node.parentPhaseId)) {
      throw new PhaseHierarchyError(
        "PHASE_PARENT_NOT_FOUND",
        `Parent phase ${node.parentPhaseId} is not in the same project state.`,
      );
    }
    const path = new Set<string>();
    let cursor: PhaseHierarchyNode | undefined = node;
    while (cursor) {
      if (path.has(cursor.id)) {
        throw new PhaseHierarchyError("PHASE_CYCLE", `Phase cycle detected at ${cursor.id}.`);
      }
      path.add(cursor.id);
      cursor = cursor.parentPhaseId ? byId.get(cursor.parentPhaseId) : undefined;
    }
  }
}
