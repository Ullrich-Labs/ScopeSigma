/**
 * Group ticks of the export dialogs (Jira, MS Project; #1040, D-224 / ADR-103). Export includes a group and everything
 * below it; a group inside an exported group is "included with the group above" and only the outermost Export ticks are
 * sent. Epic (Jira only) makes a group an epic: each outermost exported group starts as an Epic group, which gives the
 * package of the export before the Epic tick, and the person's own Epic choices win over that default.
 */
export interface ExportGroupNode { id: string; parentId: string | null; title: string }

export interface ExportGroupIndex<T extends ExportGroupNode = ExportGroupNode> {
  groups: T[];
  /** Children per group id; top-level groups under `null` (their parent is the project root, which is not listed). */
  childrenOf: Map<string | null, T[]>;
  /** The nearest ticked group above `id`, or null. */
  includedBy: (id: string, ticked: ReadonlySet<string>) => string | null;
}

export function exportGroupIndex<T extends ExportGroupNode>(groups: T[]): ExportGroupIndex<T> {
  const ids = new Set(groups.map(group => group.id));
  const parentOf = new Map(groups.map(group => [group.id, group.parentId && ids.has(group.parentId) ? group.parentId : null]));
  const childrenOf = new Map<string | null, T[]>();
  for (const group of groups) { const parent = parentOf.get(group.id) ?? null; childrenOf.set(parent, [...(childrenOf.get(parent) ?? []), group]); }
  const includedBy = (id: string, ticked: ReadonlySet<string>) => {
    for (let parent = parentOf.get(id) ?? null; parent; parent = parentOf.get(parent) ?? null) if (ticked.has(parent)) return parent;
    return null;
  };
  return { groups, childrenOf, includedBy };
}

/** The Export ticks to send, in tree order: a ticked group inside another ticked group is already included. */
export function outermostExportGroups(index: ExportGroupIndex, ticked: ReadonlySet<string>): string[] {
  return index.groups.filter(group => ticked.has(group.id) && !index.includedBy(group.id, ticked)).map(group => group.id);
}

/** The Epic groups to send, in tree order: the person's choice per group, else whether it is an outermost exported group. */
export function effectiveEpicGroups(index: ExportGroupIndex, ticked: ReadonlySet<string>, choices: ReadonlyMap<string, boolean>): string[] {
  const outermost = new Set(outermostExportGroups(index, ticked));
  return index.groups.filter(group => choices.get(group.id) ?? outermost.has(group.id)).map(group => group.id);
}

/** How many groups below `id` carry an Export or Epic tick of their own; a collapsed group shows it. */
export function tickedInside(index: ExportGroupIndex, id: string, ticked: ReadonlySet<string>, epics: ReadonlySet<string>): number {
  return (index.childrenOf.get(id) ?? []).reduce((sum, child) =>
    sum + (ticked.has(child.id) || epics.has(child.id) ? 1 : 0) + tickedInside(index, child.id, ticked, epics), 0);
}
