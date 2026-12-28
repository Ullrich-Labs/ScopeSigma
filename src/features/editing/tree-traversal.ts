/** Build once per immutable editing snapshot; preserve the supplied row order. */
export function indexChildren<T extends { id: string }>(rows: readonly T[], parentId: (row: T) => string | null): ReadonlyMap<string, readonly string[]> {
  const children = new Map<string, string[]>();
  for (const row of rows) {
    const parent = parentId(row);
    if (!parent) continue;
    const siblings = children.get(parent);
    if (siblings) siblings.push(row.id);
    else children.set(parent, [row.id]);
  }
  return children;
}

/** Include the edited identity and visit each reachable identity at most once.
 * Iteration bounds deep trees and malformed cycles without a recursion limit.
 */
export function subtreeIds(children: ReadonlyMap<string, readonly string[]>, rootId?: string): ReadonlySet<string> {
  const visited = new Set<string>();
  if (!rootId) return visited;
  const pending = [rootId];
  visited.add(rootId);
  while (pending.length) {
    const id = pending.pop()!;
    for (const child of children.get(id) ?? []) {
      if (visited.has(child)) continue;
      visited.add(child);
      pending.push(child);
    }
  }
  return visited;
}
