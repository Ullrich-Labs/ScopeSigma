"use client";
import { SavedState } from "@/features/shell/saved-state";
import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronRight, History, RefreshCw } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import type {
  BaselineHistoryEntry, ChangeSetEventsPage, ChangeSetHistoryEntry, HistoryIdentity, PhaseHistoryChange, ProjectHistoryEntry, ProjectHistoryEvent,
  ProjectHistoryPage, SharingHistoryEntry,
} from "@/contracts/project-history";
import { readWorkspace } from "@/features/scope/api";
import { phaseDurationLabel } from "@/features/editing/phase-duration";
import { formatCalendarDate } from "@/shared/calendar-date";
import { formatHistoryTimestamp, historyFieldLabel } from "@/features/scope/history-format";
import { StatePanel } from "@/features/scope/state-panel";
import { MessageBar } from "@/features/shell/message-bar";
import { ViewMessages, ViewStatus } from "@/features/shell/shell-slots";
import { countLabel } from "@/shared/display-text";
import { plainFieldValue, reasonLabel } from "@/shared/plain-language";
import {
  auditDetailIsName, auditEventLabel, emptyChangeSetHistory, historyKindLabels, historyKinds, projectRoleLabels, sharingChangeLabels, summarizeEventCounts,
} from "@/shared/project-history-events";
import { emptyHistoryFilters, historyFiltersActive, historyRangeInvalid, historySearch, type HistoryFilterState } from "./history-filters";

const identityNotes: Record<HistoryIdentity, string | null> = {
  AS_OF_EVENT: "as of this change", CURRENT: "current name", RECORDED: "as recorded", NONE: null,
};

function Time({ at }: { at: string }) {
  return <time dateTime={at} title={at}>{formatHistoryTimestamp(at)}</time>;
}

function EventSubject({ event }: { event: ProjectHistoryEvent }) {
  const note = identityNotes[event.identity];
  const name = event.identity === "RECORDED" ? event.detail : [event.code, event.title].filter(Boolean).join(" · ");
  if (!name) return <span className="muted">Project</span>;
  return <>{name}{note ? <small className="project-history__identity">{note}</small> : null}</>;
}

const phaseFieldLabels: Record<string, string> = {
  startDate: "Start date", finishDate: "End date", durationDays: "Phase duration (days)",
  endsWithMilestone: "Ends with milestone", milestoneLabel: "Milestone label", name: "Phase name",
  phaseCode: "Phase code", parentPhaseId: "Parent phase", sortOrder: "Phase position",
  calendarName: "Calendar name", notes: "Phase notes", workingDurationMinutes: "Stored working duration",
};

function phaseHistoryFieldLabel(field: string): string {
  return (Object.hasOwn(phaseFieldLabels, field) ? phaseFieldLabels[field] : undefined) ?? historyFieldLabel(field);
}

function phaseHistoryValue(field: string, value: PhaseHistoryChange["before"]): string {
  if (value === null) return "—";
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (typeof value === "number" && field === "durationDays") return countLabel(value, "working day", "working days");
  if (typeof value === "string" && field === "workingDurationMinutes") return phaseDurationLabel(value);
  if (typeof value === "string" && (field === "startDate" || field === "finishDate") && Number.isFinite(Date.parse(value))) {
    return formatCalendarDate(value);
  }
  return String(value);
}

function eventDetails(event: ProjectHistoryEvent): string {
  const parts = (event.phaseChanges ?? []).map(({ field, before, after }) =>
    `${phaseHistoryFieldLabel(field)}: ${phaseHistoryValue(field, before)} → ${phaseHistoryValue(field, after)}`);
  const unspecifiedFields = event.changedFields.filter(field => !event.phaseChanges?.some(change => change.field === field));
  const label = event.type === "PHASE_REVISED" ? phaseHistoryFieldLabel : historyFieldLabel;
  if (unspecifiedFields.length) parts.push(`Changed: ${unspecifiedFields.map(label).join(", ")}`);
  // A detail that is the entry's name already shows in the subject column (#786): never repeat it.
  if (event.detail && event.identity !== "RECORDED" && !auditDetailIsName(event.type)) parts.push(event.detail);
  return parts.join(" · ");
}

/** One row of an expanded Change Set: change, subject, details, optional person, time and item link. */
export function HistoryEventRow({ event, showPerson, onOpenItem }: { event: ProjectHistoryEvent; showPerson: boolean; onOpenItem: (itemId: string) => void }) {
  const subject = [event.code, event.title].filter(Boolean).join(" · ") || "this item";
  return <tr>
    <th scope="row">{auditEventLabel(event.type)}</th>
    <td><EventSubject event={event} /></td>
    <td>{eventDetails(event) || <span className="muted">—</span>}</td>
    {showPerson ? <td>{event.actor.name}</td> : null}
    <td className="project-history__when"><Time at={event.at} /><details><summary>Technical details</summary><small>Sequence {event.sequence}</small></details></td>
    <td>{event.itemId ? <button type="button" className="tool-button" aria-label={`Open item history for ${subject}`}
      onClick={() => onOpenItem(event.itemId!)}><History size={14} aria-hidden="true" />Item history</button> : null}</td>
  </tr>;
}

function ChangeSetEvents({ projectId, entry, onOpenItem }: { projectId: string; entry: ChangeSetHistoryEntry; onOpenItem: (itemId: string) => void }) {
  const query = useInfiniteQuery({
    queryKey: ["project-history-events", projectId, entry.changeSetId],
    initialPageParam: null as string | null,
    queryFn: ({ pageParam, signal }) => readWorkspace<ChangeSetEventsPage>(
      `/api/projects/${projectId}/history/change-sets/${entry.changeSetId}${pageParam ? `?cursor=${encodeURIComponent(pageParam)}` : ""}`, signal),
    getNextPageParam: page => page.nextCursor,
  });
  if (query.isPending) return <p role="status" className="project-history__note">Loading changes…</p>;
  if (query.isError) return <div role="alert" className="project-history__note project-history__error"><span>The changes could not be loaded. {query.error.message}</span>
    <button type="button" className="tool-button" onClick={() => void query.refetch()}><RefreshCw size={14} aria-hidden="true" />Retry</button></div>;
  const events = query.data.pages.flatMap(page => page.events);
  const visible = events.filter(event => event.type !== "CHANGE_SET_CREATED");
  const showPerson = visible.some(event => event.actor.id !== entry.actor.id);
  if (!visible.length) return <p className="project-history__note">{emptyChangeSetHistory}</p>;
  return <div className="project-history__events">
    <div className="detail-table-wrap" role="region" aria-label={`Changes in ${entry.code ?? "this Change Set"}`} tabIndex={0}>
      <table className="detail-table project-history__table">
        <caption className="sr-only">Changes in Change Set {entry.code ?? "without a code"}, in recorded order</caption>
        <thead><tr><th scope="col">Change</th><th scope="col">Item or entry</th><th scope="col">Details</th>
          {showPerson ? <th scope="col">Person</th> : null}<th scope="col">Time</th><th scope="col"><span className="sr-only">Actions</span></th></tr></thead>
        <tbody>{visible.map(event => <HistoryEventRow key={event.id} event={event} showPerson={showPerson} onOpenItem={onOpenItem} />)}</tbody>
      </table>
    </div>
    {query.hasNextPage ? <button type="button" className="tool-button project-history__more" aria-disabled={query.isFetchingNextPage}
      onClick={() => { if (!query.isFetchingNextPage) void query.fetchNextPage(); }}>{query.isFetchingNextPage ? "Loading more changes…" : "Show more changes"}</button> : null}
  </div>;
}

function ChangeSetEntry({ projectId, entry, onOpenItem, expanded, onToggle }: {
  projectId: string; entry: ChangeSetHistoryEntry; onOpenItem: (itemId: string) => void; expanded: boolean; onToggle: () => void;
}) {
  const id = useId();
  const changes = entry.eventCount - (entry.eventCounts.CHANGE_SET_CREATED ?? 0);
  const laterActivity = Date.parse(entry.lastActivityAt) - Date.parse(entry.at) >= 1000;
  return <>
    <div className="project-history__head">
      <button type="button" className="project-history__toggle" aria-expanded={expanded} aria-controls={`${id}-detail`}
        aria-describedby={`${id}-summary`} onClick={onToggle}>
        <ChevronRight size={16} aria-hidden="true" className="project-history__chevron" />
        <span className="project-history__kind">Change Set</span>
        <span className="project-history__title">{entry.code ?? "No code"} · {reasonLabel(entry.reasonCode)}</span>
      </button>
      <span className="project-history__time"><Time at={entry.at} /></span>
    </div>
    <p className="project-history__summary" id={`${id}-summary`}>{summarizeEventCounts(entry.eventCounts)}</p>
    <p className="project-history__meta">
      <span>{entry.actor.name}</span>
      {entry.otherActors.length ? <span>also {entry.otherActors.map(person => person.name).join(", ")}</span> : null}
      <span>{plainFieldValue("sourceType", entry.sourceType)}</span>
      <span>{entry.closed ? "Closed" : "Open"}</span>
      {laterActivity ? <span>Last change <Time at={entry.lastActivityAt} /></span> : null}
    </p>
    <div id={`${id}-detail`} hidden={!expanded} className="project-history__detail">
      {expanded ? <>
        <dl className="detail-list project-history__reasons">
          <div><dt>Internal reason</dt><dd>{entry.internalReason}</dd></div>
          {entry.customerExplanation ? <div><dt>Customer explanation</dt><dd>{entry.customerExplanation}</dd></div> : null}
          <div><dt>Changes</dt><dd>{countLabel(changes, "recorded change", "recorded changes")}</dd></div>
        </dl>
        <ChangeSetEvents projectId={projectId} entry={entry} onOpenItem={onOpenItem} />
      </> : null}
    </div>
  </>;
}

function BaselineEntry({ entry }: { entry: BaselineHistoryEntry }) {
  return <>
    <div className="project-history__head">
      <span className="project-history__static"><span className="project-history__kind">Baseline</span>
        <span className="project-history__title">Baseline created: {entry.name}</span></span>
      <span className="project-history__time"><Time at={entry.at} /></span>
    </div>
    <p className="project-history__summary">{entry.versionLabel ?? "Unlabelled"} · <SavedState sequence={entry.snapshotSequence} /></p>
    <p className="project-history__meta"><span>{entry.actor.name}</span></p>
  </>;
}

function SharingEntry({ entry }: { entry: SharingHistoryEntry }) {
  const role = projectRoleLabels[entry.role] ?? entry.role;
  return <>
    <div className="project-history__head">
      <span className="project-history__static"><span className="project-history__kind">Sharing</span>
        <span className="project-history__title">{sharingChangeLabels[entry.change] ?? entry.change}: {entry.recipient ?? "pending invitation"}</span></span>
      <span className="project-history__time"><Time at={entry.at} /></span>
    </div>
    <p className="project-history__summary">Role: {role}</p>
    <p className="project-history__meta"><span>{entry.actor.name}</span></p>
  </>;
}

/** The entry's accessible name: kind, title and time, read first when focus lands on a newly loaded entry. */
function entryLabel(entry: ProjectHistoryEntry): string {
  const title = entry.type === "CHANGE_SET" ? `Change Set ${entry.code ?? "No code"} · ${reasonLabel(entry.reasonCode)}`
    : entry.type === "BASELINE" ? `Baseline created: ${entry.name}`
    : `${sharingChangeLabels[entry.change] ?? entry.change}: ${entry.recipient ?? "pending invitation"}`;
  return `${title}, ${formatHistoryTimestamp(entry.at)}`;
}

/**
 * Project history (#760, D-199 / ADR-066 decision 1): a read-only timeline in the shared workspace frame
 * (ADR-075 §2): sr-only h1, an info note in the message stack, one card with the filter toolbar and the
 * timeline list. Change Sets expand in place; an item opens the existing item history in Scope.
 */
export function ProjectHistoryScreen({ projectId, filters, onFilters, onOpenItem }: {
  projectId: string; filters: HistoryFilterState; onFilters: (filters: HistoryFilterState) => void; onOpenItem: (itemId: string) => void;
}) {
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());
  const rangeInvalid = historyRangeInvalid(filters);
  const query = useInfiniteQuery({
    queryKey: ["project-history", projectId, filters],
    initialPageParam: null as string | null,
    queryFn: ({ pageParam, signal }) => readWorkspace<ProjectHistoryPage>(`/api/projects/${projectId}/history${historySearch(filters, pageParam)}`, signal),
    getNextPageParam: page => page.nextCursor,
    enabled: !rangeInvalid,
  });
  // People and the sharing option come with the first page; keep the last known list while filters reload.
  const firstPage = query.data?.pages[0];
  const [known, setKnown] = useState<{ source: ProjectHistoryPage; people: { id: string; name: string }[]; sharingIncluded: boolean } | null>(null);
  // Adjust state while rendering (no effect): remember the latest first page's lists.
  if (firstPage?.people && known?.source !== firstPage) setKnown({ source: firstPage, people: firstPage.people, sharingIncluded: firstPage.sharingIncluded });
  const people = known?.people ?? [];
  const sharingIncluded = known?.sharingIncluded ?? false;
  const entries = query.data?.pages.flatMap(page => page.entries) ?? [];
  // After "Show older changes", focus the first newly loaded entry so keyboard users continue from there.
  const listRef = useRef<HTMLOListElement>(null);
  const focusFrom = useRef<number | null>(null);
  useEffect(() => {
    if (focusFrom.current === null || query.isFetchingNextPage) return;
    const index = focusFrom.current; focusFrom.current = null;
    listRef.current?.querySelector<HTMLElement>(`[data-entry-index="${index}"]`)?.focus();
  }, [entries.length, query.isFetchingNextPage]);
  const update = (patch: Partial<HistoryFilterState>) => { setExpanded(new Set()); onFilters({ ...filters, ...patch }); };
  const active = historyFiltersActive(filters);
  const refreshing = query.isFetching && !query.isFetchingNextPage;
  // Refresh also reloads every expanded Change Set's events: a reused open set can gain events meanwhile.
  const client = useQueryClient();
  const refresh = () => {
    void query.refetch();
    void client.invalidateQueries({ queryKey: ["project-history-events", projectId] });
  };
  const toggle = (key: string) => setExpanded(current => {
    const next = new Set(current); if (next.has(key)) next.delete(key); else next.add(key); return next;
  });

  const body = rangeInvalid ? <StatePanel title="Check the dates" message="Start date is after end date. Pick an earlier start date or a later end date." />
    : query.isPending ? <div role="status"><StatePanel title="Loading project history…" message="Loading saved changes, baselines and sharing." /></div>
    : query.isError && !entries.length ? <div role="alert"><StatePanel title="Project history could not be loaded" message={query.error.message} retry={() => void query.refetch()} /></div>
    : !entries.length ? <StatePanel title={active ? "No changes match these filters" : "No changes recorded yet"}
      message={active ? "Change or clear the filters to see more of the project history." : "Saved changes, baselines and sharing changes will appear here."}
      action={active ? <button type="button" className="tool-button" onClick={() => update(emptyHistoryFilters)}>Clear filters</button> : undefined} />
    : <>
      <ol className="project-history__list" ref={listRef} aria-label="Project history, newest first">
        {entries.map((entry: ProjectHistoryEntry, index) => <li key={entry.key} className="project-history__entry" data-type={entry.type}>
          <article data-entry-index={index} tabIndex={-1} aria-label={entryLabel(entry)}>
            {entry.type === "CHANGE_SET" ? <ChangeSetEntry projectId={projectId} entry={entry} onOpenItem={onOpenItem}
              expanded={expanded.has(entry.key)} onToggle={() => toggle(entry.key)} />
              : entry.type === "BASELINE" ? <BaselineEntry entry={entry} /> : <SharingEntry entry={entry} />}
          </article>
        </li>)}
      </ol>
      <div className="project-history__footer">
        {query.isError ? <p role="alert" className="project-history__error">Older changes could not be loaded. {query.error.message}</p> : null}
        {query.hasNextPage ? <button type="button" className="tool-button" aria-disabled={query.isFetchingNextPage}
          onClick={() => { if (query.isFetchingNextPage) return; focusFrom.current = entries.length; void query.fetchNextPage(); }}>
          {query.isFetchingNextPage ? "Loading older changes…" : "Show older changes"}</button>
          : <p className="project-history__end">Start of the project history{active ? " for these filters" : ""}.</p>}
      </div>
    </>;

  return <div className="plan-workspace project-history">
    <h1 className="sr-only">Project history</h1>
    <ViewMessages><MessageBar tone="info" role="note">Read-only log of saved changes, newest first. Times use your local time zone.</MessageBar></ViewMessages>
    <ViewStatus>{query.isSuccess ? `${countLabel(entries.length, "entry", "entries")} shown${query.hasNextPage ? " · older entries available" : ""}` : "Project history"}</ViewStatus>
    <div className="plan-card">
      <div className="grid-toolbar project-history__filters" data-region="toolbar" role="group" aria-label="Filter project history">
        <label className="project-history__field"><span>Person</span>
          <select value={filters.personId} onChange={event => update({ personId: event.target.value })}>
            <option value="">Everyone</option>
            {people.map(person => <option key={person.id} value={person.id}>{person.name}</option>)}
          </select></label>
        <label className="project-history__field"><span>From</span>
          <input type="date" value={filters.from} max={filters.to || undefined} onChange={event => update({ from: event.target.value })} /></label>
        <label className="project-history__field"><span>To</span>
          <input type="date" value={filters.to} min={filters.from || undefined} onChange={event => update({ to: event.target.value })} /></label>
        <label className="project-history__field"><span>Kind</span>
          <select value={filters.kind} onChange={event => update({ kind: event.target.value as HistoryFilterState["kind"] })}>
            <option value="">All kinds</option>
            {historyKinds.filter(kind => kind !== "sharing" || sharingIncluded).map(kind => <option key={kind} value={kind}>{historyKindLabels[kind]}</option>)}
          </select></label>
        {active ? <button type="button" className="tool-button" onClick={() => update(emptyHistoryFilters)}>Clear filters</button> : null}
        <div className="grid-toolbar__end">
          <button type="button" className="tool-button icon-button" aria-label="Refresh project history" title="Refresh project history" aria-disabled={refreshing}
            onClick={() => { if (!refreshing) refresh(); }}><RefreshCw size={15} className={refreshing ? "spin" : ""} aria-hidden="true" /></button>
        </div>
      </div>
      <p className="sr-only" role="status" aria-live="polite">{query.isFetchingNextPage ? "Loading older changes" : refreshing && !query.isPending ? "Refreshing project history" : ""}</p>
      <div className="plan-card__body project-history__body" data-region="grid">{body}</div>
    </div>
  </div>;
}
