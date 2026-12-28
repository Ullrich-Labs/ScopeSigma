import type { HistoryKind, SharingChange } from "@/shared/project-history-events";

/** Project history (#760, ADR-066 decision 1): read-only, newest first, keyset paged by (time, key). */
export const PROJECT_HISTORY_LIMITS = { entries: 50, events: 200, statementTimeoutMs: 5000 } as const;

export interface HistoryPerson { id: string; name: string }

interface EntryBase {
  /** Unique, stable within the project: the keyset tie-breaker. */
  key: string;
  /** ISO instant of the entry (Change Set creation, baseline creation, grant start or end). */
  at: string;
  actor: HistoryPerson;
}

export interface ChangeSetHistoryEntry extends EntryBase {
  type: "CHANGE_SET";
  changeSetId: string;
  code: string | null;
  reasonCode: string;
  internalReason: string;
  customerExplanation: string | null;
  sourceType: string;
  closed: boolean;
  /** Latest event in the set; later than `at` when later edits reused this open set. */
  lastActivityAt: string;
  eventCount: number;
  /** Counts per stored audit event type (bookkeeping included). */
  eventCounts: Record<string, number>;
  /** Other people with events in this set (a reused open set can carry several). */
  otherActors: HistoryPerson[];
}

export interface BaselineHistoryEntry extends EntryBase {
  type: "BASELINE";
  baselineId: string;
  name: string;
  versionLabel: string | null;
  snapshotSequence: number;
}

export interface SharingHistoryEntry extends EntryBase {
  type: "SHARING";
  grantId: string;
  change: SharingChange;
  role: string;
  /** Null for a pending invitation: invited addresses are not shown in Project history. */
  recipient: string | null;
}

export type ProjectHistoryEntry = ChangeSetHistoryEntry | BaselineHistoryEntry | SharingHistoryEntry;

export interface ProjectHistoryPage {
  entries: ProjectHistoryEntry[];
  /** Opaque keyset cursor for the next (older) page; null at the end. */
  nextCursor: string | null;
  /** People with recorded changes in this project, for the person filter. First page only. */
  people?: HistoryPerson[];
  /** Whether sharing changes are part of this timeline (signed-in mode). */
  sharingIncluded: boolean;
}

export interface ProjectHistoryFilters { personId?: string; from?: string; to?: string; kinds?: HistoryKind[] }

/** How the shown code and title relate to the event. */
export type HistoryIdentity = "AS_OF_EVENT" | "CURRENT" | "RECORDED" | "NONE";

export interface PhaseHistoryChange {
  field: string;
  before: string | number | boolean | null;
  after: string | number | boolean | null;
}

export interface ProjectHistoryEvent {
  id: string;
  sequence: number;
  at: string;
  type: string;
  actor: HistoryPerson;
  subjectType: string;
  /** The scope item to open in item history, when the event concerns one. Stable ID, never display text. */
  itemId: string | null;
  code: string | null;
  title: string | null;
  identity: HistoryIdentity;
  changedFields: string[];
  /** Values from the immutable revisions on either side of a phase edit. */
  phaseChanges?: PhaseHistoryChange[];
  detail: string | null;
}

export interface ChangeSetEventsPage { events: ProjectHistoryEvent[]; nextCursor: string | null }
