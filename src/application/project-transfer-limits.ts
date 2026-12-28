import { PROJECT_TRANSFER_LIMITS, type ProjectTransferDocument, type TransferPhase, type TransferScopeItem } from "@/contracts/project-transfer";

import { transferJsonBudgetExceeded } from "@/domain/project-transfer/json-budget";

export type ProjectExportWarning = "SIZE_LIMIT_EXCEEDED";
type TransferLimits = { [Key in keyof typeof PROJECT_TRANSFER_LIMITS]: number };

/** Check the same file bytes, item counts and nesting bounds used by import E13. */
export function projectTransferExportWarnings(document: ProjectTransferDocument, limits: Pick<TransferLimits, "maxBytes" | "maxScopeItems" | "maxPhases" | "maxDepth"> & Partial<TransferLimits> = PROJECT_TRANSFER_LIMITS): ProjectExportWarning[] {
  if (transferJsonBudgetExceeded(document, { ...PROJECT_TRANSFER_LIMITS, ...limits })) return ["SIZE_LIMIT_EXCEEDED"];
  const measure = (roots: Array<TransferPhase | TransferScopeItem>) => {
    const pending = roots.map(node => ({ node, depth: 1 }));
    let count = 0, depth = 0;
    while (pending.length) {
      const current = pending.pop()!;
      count++; depth = Math.max(depth, current.depth);
      if ("children" in current.node) for (const node of current.node.children ?? []) pending.push({ node, depth: current.depth + 1 });
    }
    return { count, depth };
  };
  const scope = measure(document.scope ? [document.scope] : []), phases = measure(document.phases ?? []);
  const bytes = new TextEncoder().encode(JSON.stringify(document, null, 2) + "\n").byteLength;
  return bytes > limits.maxBytes || scope.count > limits.maxScopeItems || phases.count > limits.maxPhases
    || Math.max(scope.depth, phases.depth) > limits.maxDepth ? ["SIZE_LIMIT_EXCEEDED"] : [];
}
