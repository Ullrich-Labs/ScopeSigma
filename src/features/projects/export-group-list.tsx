"use client";
import { ChevronDown, ChevronRight } from "lucide-react";
import { useId, useState } from "react";
import { tickedInside, type ExportGroupIndex, type ExportGroupNode } from "./export-group-ticks";

const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

type Group = ExportGroupNode & { workPackages: number };

/** The Epic tick of the Jira export (#1040); the MS Project export has none. */
export interface ExportEpicTicks { epics: ReadonlySet<string>; toggle: (id: string, checked: boolean) => void }

/**
 * The group list of the export dialogs (Jira, MS Project; #1040, D-224 / ADR-103): a nested list, one Export tick per
 * group (a group inside a ticked group is shown ticked and disabled, "included with the group above") and, for Jira, an
 * Epic tick. Each group with sub-groups collapses and expands; Expand all and Collapse all act on the whole list. The list
 * opens with the top-level groups only, so a project with hundreds of groups stays usable, and a collapsed group says how
 * many groups inside it carry a tick. Collapsing never changes a tick.
 */
export function ExportGroupList<T extends Group>({ index, ticked, toggle, epic }: {
  index: ExportGroupIndex<T>; ticked: ReadonlySet<string>; toggle: (id: string, checked: boolean) => void; epic?: ExportEpicTicks;
}) {
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const parents = index.groups.filter(group => (index.childrenOf.get(group.id) ?? []).length > 0).map(group => group.id);
  const setOpen = (id: string, open: boolean) => setExpanded(current => { const next = new Set(current); if (open) next.add(id); else next.delete(id); return next; });
  return <>
    {parents.length ? <div className="export-group-tools">
      <button type="button" className="tool-button" onClick={() => setExpanded(new Set(parents))}>Expand all</button>
      <button type="button" className="tool-button" onClick={() => setExpanded(new Set())}>Collapse all</button>
    </div> : null}
    <Level groups={index.childrenOf.get(null) ?? []} index={index} ticked={ticked} toggle={toggle} epic={epic} expanded={expanded} setOpen={setOpen} />
  </>;
}

function Level<T extends Group>({ groups, index, ticked, toggle, epic, expanded, setOpen, parentTitle, id }: {
  groups: T[]; index: ExportGroupIndex<T>; ticked: ReadonlySet<string>; toggle: (id: string, checked: boolean) => void; epic?: ExportEpicTicks;
  expanded: ReadonlySet<string>; setOpen: (id: string, open: boolean) => void; parentTitle?: string; id?: string;
}) {
  return <ul id={id} aria-label={parentTitle ? `Inside ${parentTitle}` : undefined}>{groups.map(group =>
    <Row key={group.id} group={group} index={index} ticked={ticked} toggle={toggle} epic={epic} expanded={expanded} setOpen={setOpen} />)}</ul>;
}

function Row<T extends Group>({ group, index, ticked, toggle, epic, expanded, setOpen }: {
  group: T; index: ExportGroupIndex<T>; ticked: ReadonlySet<string>; toggle: (id: string, checked: boolean) => void; epic?: ExportEpicTicks;
  expanded: ReadonlySet<string>; setOpen: (id: string, open: boolean) => void;
}) {
  const listId = useId();
  const parent = index.includedBy(group.id, ticked);
  const checked = ticked.has(group.id) || !!parent;
  const children = index.childrenOf.get(group.id) ?? [];
  const open = children.length > 0 && expanded.has(group.id);
  const inside = children.length && !open ? tickedInside(index, group.id, ticked, epic?.epics ?? new Set()) : 0;
  const count = <span className="jira-export-group-count">{plural(group.workPackages, "work package")}{parent ? " · included with the group above" : ""}
    {inside ? ` · ${plural(inside, "ticked group")} inside` : ""}</span>;
  const exportTick = <input type="checkbox" checked={checked} disabled={!!parent} onChange={event => toggle(group.id, event.target.checked)} />;
  return <li>
    <div className="export-group-row">
      {children.length ? <button type="button" className="export-group-disclosure" aria-expanded={open} aria-controls={open ? listId : undefined}
        aria-label={`Groups inside ${group.title}`} onClick={() => setOpen(group.id, !open)}>
        {open ? <ChevronDown size={14} aria-hidden="true" /> : <ChevronRight size={14} aria-hidden="true" />}</button>
        : <span className="export-group-disclosure" aria-hidden="true" />}
      {epic ? <>
        <span className="export-group-text"><span className="jira-export-group-title">{group.title}</span>{count}</span>
        <label className="export-group-tick">{exportTick}Export<span className="sr-only"> {group.title}</span></label>
        <label className="export-group-tick"><input type="checkbox" checked={epic.epics.has(group.id)} onChange={event => epic.toggle(group.id, event.target.checked)} />
          Epic<span className="sr-only"> {group.title}</span></label>
      </> : <label>{exportTick}<span className="jira-export-group-title">{group.title}</span>{count}</label>}
    </div>
    {open ? <Level id={listId} groups={children} index={index} ticked={ticked} toggle={toggle} epic={epic} expanded={expanded} setOpen={setOpen} parentTitle={group.title} /> : null}
  </li>;
}
