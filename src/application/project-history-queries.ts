import { sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import type { ScopeSigmaDatabase } from "@/db/client";
import {
  PROJECT_HISTORY_LIMITS, type ChangeSetEventsPage, type HistoryIdentity, type HistoryPerson, type ProjectHistoryEntry,
  type PhaseHistoryChange, type ProjectHistoryFilters, type ProjectHistoryPage,
} from "@/contracts/project-history";
import { phaseWorkingDays } from "@/domain/phases/working-days";
import { auditChangedFields, auditDetailIsName, auditEventDetail, eventTypesForKinds, type SharingChange } from "@/shared/project-history-events";
import { ApplicationError, NotFoundError } from "./errors";
import { authorizeProject, projectGrantActors, projectGrantTimeline, type Access } from "./project-access";

// Read-only Project history (#760, D-199 accepting ADR-066 decision 1). One repeatable-read, read-only
// transaction per page: no writes, no project lock, no change to the write protocol. Every statement
// is project-scoped through (project_id, ...) predicates; nothing crosses projects.

const cursorSchema = z.object({ at: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/), key: z.string().min(3).max(80) }).strict();
const eventCursorSchema = z.object({ sequence: z.number().int().positive().max(Number.MAX_SAFE_INTEGER), id: z.uuid() }).strict();

function invalidCursor(): never {
  throw new ApplicationError({ code: "INVALID_REQUEST", message: "The history page cursor is not valid. Reload Project history.", httpStatus: 400 });
}

function encode(value: unknown): string {
  return Buffer.from(JSON.stringify(value), "utf8").toString("base64url");
}

function decode<T>(cursor: string, schema: z.ZodType<T>): T {
  try {
    return schema.parse(JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")));
  } catch {
    return invalidCursor();
  }
}

/** Microsecond UTC text: the exact stored instant, so keyset comparisons never skip or repeat rows. */
const exactInstant = (column: SQL) => sql`to_char(${column} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

type Database = ScopeSigmaDatabase;
type Tx = Parameters<Parameters<Database["transaction"]>[0]>[0];

async function readTransaction<T>(database: Database, access: Access, projectId: string, read: (tx: Tx) => Promise<T>): Promise<T> {
  return database.transaction(async tx => {
    await tx.execute(sql`set local statement_timeout = ${sql.raw(String(PROJECT_HISTORY_LIMITS.statementTimeoutMs))}`);
    // Signed-in mode: Viewer and up (the existing read rule). Local mode follows the existing read rules.
    await authorizeProject(tx, access, projectId, "read");
    const { rows } = await tx.execute<{ id: string }>(sql`select id from projects where id = ${projectId}::uuid`);
    if (!rows.length) throw new ApplicationError({ code: "PROJECT_NOT_FOUND", message: "Project was not found.", httpStatus: 404 });
    return read(tx);
  }, { isolationLevel: "repeatable read", accessMode: "read only" });
}

interface EntryRow extends Record<string, unknown> {
  type: "CHANGE_SET" | "BASELINE" | "SHARING"; key: string; at_key: string; at: string; actor_id: string; actor_name: string; payload: Record<string, unknown>;
}

const iso = (value: unknown) => (value instanceof Date ? value : new Date(String(value))).toISOString();

function entry(row: EntryRow): ProjectHistoryEntry {
  const base = { key: row.key, at: iso(row.at), actor: { id: row.actor_id, name: row.actor_name } };
  const p = row.payload;
  if (row.type === "BASELINE") {
    return { ...base, type: "BASELINE", baselineId: String(p.id), name: String(p.name), versionLabel: (p.versionLabel as string | null) ?? null,
      snapshotSequence: Number(p.snapshotSequence) };
  }
  if (row.type === "SHARING") {
    return { ...base, type: "SHARING", grantId: String(p.id), change: p.change as SharingChange, role: String(p.role), recipient: (p.recipient as string | null) ?? null };
  }
  const counts = (p.counts as Record<string, number> | null) ?? {};
  return { ...base, type: "CHANGE_SET", changeSetId: String(p.id), code: (p.code as string | null) ?? null, reasonCode: String(p.reasonCode),
    internalReason: String(p.internalReason), customerExplanation: (p.customerExplanation as string | null) ?? null, sourceType: String(p.sourceType),
    closed: p.closed === true, lastActivityAt: iso(p.lastActivityAt ?? row.at),
    eventCount: Object.values(counts).reduce((sum, value) => sum + value, 0), eventCounts: counts,
    otherActors: ((p.otherActors as HistoryPerson[] | null) ?? []).filter(person => person.id !== row.actor_id) };
}

/**
 * One page of the merged project timeline, newest first: Change Sets (by creation time), baselines and,
 * in signed-in mode, sharing changes. Keyset (time, key) paging is stable while new changes arrive:
 * a new entry is always newer than an existing cursor, and an existing Change Set keeps its position
 * when a later edit reuses it (its summary and last activity grow instead).
 */
export async function projectHistory(database: Database, access: Access, projectId: string,
  filters: ProjectHistoryFilters = {}, cursor?: string | null): Promise<ProjectHistoryPage> {
  const after = cursor ? decode(cursor, cursorSchema) : null;
  const kinds = filters.kinds?.length ? filters.kinds : null;
  const sharingIncluded = access.mode === "entra";
  const includeSets = !kinds || eventTypesForKinds(kinds).length > 0;
  const includeBaselines = !kinds || kinds.includes("baselines");
  const includeSharing = sharingIncluded && (!kinds || kinds.includes("sharing"));
  const person = filters.personId ?? null;
  const from = filters.from ?? null, to = filters.to ?? null;
  const kindTypes = kinds ? eventTypesForKinds(kinds) : null;
  // Filters apply per event: a Change Set matches when at least one of its events satisfies every set filter
  // (person, kind and date together). A day between its creation and a later reuse with no activity never
  // matches. A set without any recorded event is listed only when no filter is set.
  const filtered = !!(person || from || to || kindTypes);
  const inRange = (column: SQL) => sql`${from ? sql`and ${column} >= ${from}::timestamptz` : sql``} ${to ? sql`and ${column} < ${to}::timestamptz` : sql``}`;

  return readTransaction(database, access, projectId, async tx => {
    const branches: SQL[] = [];
    if (includeSets) {
      // One pass over the project's events (audit_events_project_sequence_index), grouped by set.
      branches.push(sql`
        select 'CHANGE_SET'::text as type, 'c:' || c.id::text as key, c.created_at as at, c.created_by as actor_id,
          jsonb_build_object('id', c.id, 'code', c.code, 'reasonCode', c.reason_code, 'internalReason', c.internal_reason,
            'customerExplanation', c.customer_explanation, 'sourceType', c.source_type, 'closed', c.closed_at is not null,
            'lastActivityAt', greatest(c.created_at, s.last_at), 'counts', coalesce(s.counts, '{}'::jsonb),
            'otherActors', coalesce(s.actors, '[]'::jsonb)) as payload
        from change_sets c left join sets s on s.change_set_id = c.id
        where c.project_id = ${projectId}::uuid
          ${filtered ? sql`and coalesce(s.matched, false)` : sql``}`);
    }
    if (includeBaselines) {
      branches.push(sql`
        select 'BASELINE'::text, 'b:' || b.id::text, b.created_at, b.created_by,
          jsonb_build_object('id', b.id, 'name', b.name, 'versionLabel', b.version_label, 'snapshotSequence', b.snapshot_sequence)
        from baselines b where b.project_id = ${projectId}::uuid
          ${person ? sql`and b.created_by = ${person}::uuid` : sql``}
          ${from ? sql`and b.created_at >= ${from}::timestamptz` : sql``}
          ${to ? sql`and b.created_at < ${to}::timestamptz` : sql``}`);
    }
    if (includeSharing) branches.push(projectGrantTimeline(projectId, { person, from, to }));
    if (!branches.length) return { entries: [], nextCursor: null, sharingIncluded, ...(after ? {} : { people: await people(tx, projectId, sharingIncluded) }) };

    const { rows } = await tx.execute<EntryRow>(sql`
      with by_type as materialized (
        select e.change_set_id, e.event_type, count(*)::int as n, max(e.created_at) as last_at,
          bool_or(true ${person ? sql`and e.created_by = ${person}::uuid` : sql``}
            ${kindTypes ? (kindTypes.length ? sql`and e.event_type in (${sql.join(kindTypes.map(type => sql`${type}`), sql`, `)})` : sql`and false`) : sql``}
            ${inRange(sql`e.created_at`)}) as matched
        from audit_events e where e.project_id = ${projectId}::uuid
        group by e.change_set_id, e.event_type
      ), set_actors as materialized (
        select a.change_set_id, jsonb_agg(jsonb_build_object('id', u.id, 'name', u.name) order by u.name, u.id) as actors
        from (select distinct change_set_id, created_by from audit_events where project_id = ${projectId}::uuid) a
        join users u on u.id = a.created_by group by a.change_set_id
      ), sets as materialized (
        select t.change_set_id, jsonb_object_agg(t.event_type, t.n) as counts, max(t.last_at) as last_at,
          bool_or(t.matched) as matched,
          (select actors from set_actors sa where sa.change_set_id = t.change_set_id) as actors
        from by_type t group by t.change_set_id
      ), timeline (type, key, at, actor_id, payload) as (
        ${sql.join(branches, sql` union all `)}
      )
      select t.type, t.key, ${exactInstant(sql`t.at`)} as at_key, t.at, t.actor_id, u.name as actor_name, t.payload
      from timeline t join users u on u.id = t.actor_id
      ${after ? sql`where (t.at, t.key) < (${after.at}::timestamptz, ${after.key})` : sql``}
      order by t.at desc, t.key desc
      limit ${PROJECT_HISTORY_LIMITS.entries + 1}`);
    const page = rows.slice(0, PROJECT_HISTORY_LIMITS.entries);
    const last = page.at(-1);
    return {
      entries: page.map(entry),
      nextCursor: rows.length > PROJECT_HISTORY_LIMITS.entries && last ? encode({ at: last.at_key, key: last.key }) : null,
      sharingIncluded,
      ...(after ? {} : { people: await people(tx, projectId, sharingIncluded) }),
    };
  });
}

async function people(tx: Tx, projectId: string, sharing: boolean): Promise<HistoryPerson[]> {
  const { rows } = await tx.execute<{ id: string; name: string }>(sql`
    select u.id, u.name from users u where u.id in (
      select created_by from change_sets where project_id = ${projectId}::uuid
      union select created_by from audit_events where project_id = ${projectId}::uuid
      union select created_by from baselines where project_id = ${projectId}::uuid
      ${sharing ? sql`union ${projectGrantActors(projectId)}` : sql``}
    ) order by u.name, u.id`);
  return rows.map(row => ({ id: row.id, name: row.name }));
}

interface PhaseHistorySnapshot {
  startDate: string | null;
  finishDate: string | null;
  workingDurationMinutes: string | null;
  endsWithMilestone: boolean;
  milestoneLabel: string | null;
  name: string;
  phaseCode: string | null;
  parentPhaseId: string | null;
  sortOrder: number;
  calendarName: string | null;
  notes: string | null;
}

/** The parent field carries its name as of this revision. A parent rename alone is a separate event. */
function phaseHistorySnapshot(alias: "ph" | "prev"): SQL {
  const revision = sql.identifier(alias);
  return sql`jsonb_build_object(
    'startDate', ${revision}.start_date, 'finishDate', ${revision}.finish_date,
    'workingDurationMinutes', ${revision}.working_duration_minutes::text,
    'endsWithMilestone', ${revision}.ends_with_milestone, 'milestoneLabel', ${revision}.milestone_label,
    'name', ${revision}.name, 'phaseCode', ${revision}.phase_code, 'sortOrder', ${revision}.sort_order,
    'calendarName', ${revision}.calendar_name, 'notes', ${revision}.notes,
    'parentPhaseId', case when ph.parent_phase_id is distinct from prev.parent_phase_id then (
      select parent.name from phase_revisions parent
      where parent.project_id = ${revision}.project_id and parent.phase_id = ${revision}.parent_phase_id
        and parent.project_sequence <= ${revision}.project_sequence
      order by parent.project_sequence desc limit 1
    ) end
  )`;
}

function durationDays(phase: PhaseHistorySnapshot): number | null {
  try {
    return phaseWorkingDays(phase.startDate, phase.finishDate);
  } catch {
    return null; // Historical imports can predate the phase editor's date checks.
  }
}

function comparePhaseRevisions(before: PhaseHistorySnapshot, after: PhaseHistorySnapshot): PhaseHistoryChange[] {
  const previous = { ...before, durationDays: durationDays(before) };
  const current = { ...after, durationDays: durationDays(after) };
  const fields = [
    "startDate", "finishDate", "durationDays", "endsWithMilestone", "milestoneLabel", "name",
    "phaseCode", "parentPhaseId", "sortOrder", "calendarName", "notes", "workingDurationMinutes",
  ] as const satisfies readonly (keyof typeof previous)[];
  return fields.filter(field => previous[field] !== current[field])
    .map(field => ({ field, before: previous[field], after: current[field] }));
}

interface EventRow extends Record<string, unknown> {
  id: string; project_sequence: string; created_at: string; event_type: string; subject_type: string; summary_json: Record<string, unknown>;
  actor_id: string; actor_name: string; item_id: string | null; code: string | null; title: string | null; identity: HistoryIdentity;
  phase_before: PhaseHistorySnapshot | null; phase_after: PhaseHistorySnapshot | null;
}

/**
 * The events of one Change Set in recorded order, with display identity as of the event's revision
 * where the event names one (scope items and phases directly; estimates through their item's revision
 * at that sequence), otherwise the current or recorded name, labelled so. Bounded and keyset paged.
 */
export async function changeSetEvents(database: Database, access: Access, projectId: string, changeSetId: string,
  cursor?: string | null): Promise<ChangeSetEventsPage> {
  const after = cursor ? decode(cursor, eventCursorSchema) : null;
  return readTransaction(database, access, projectId, async tx => {
    const set = await tx.execute(sql`select 1 from change_sets where project_id = ${projectId}::uuid and id = ${changeSetId}::uuid`);
    if (!set.rows.length) throw new NotFoundError("Change Set was not found in this project.", { projectId, changeSetId });
    const { rows } = await tx.execute<EventRow>(sql`
      select e.id, e.project_sequence, e.created_at, e.event_type, e.subject_type, e.summary_json, e.created_by as actor_id, u.name as actor_name,
        coalesce(si.scope_item_id, sc.scope_item_id, es.scope_item_id) as item_id,
        case when si.id is not null then si.outline_code when sc.id is not null then sc.outline_code
          when es.id is not null then es.outline_code when ph.id is not null then ph.phase_code end as code,
        case when si.id is not null then si.title when sc.id is not null then sc.title
          when es.id is not null then es.title when ph.id is not null then ph.name end as title,
        case when si.id is not null or es.id is not null or ph.id is not null then 'AS_OF_EVENT'
          when sc.id is not null then 'CURRENT' else 'NONE' end as identity,
        case when prev.id is not null then ${phaseHistorySnapshot("prev")} end as phase_before,
        case when prev.id is not null then ${phaseHistorySnapshot("ph")} end as phase_after
      from audit_events e
      join users u on u.id = e.created_by
      left join scope_item_revisions si on e.subject_type = 'SCOPE_ITEM' and si.project_id = e.project_id and si.id = e.subject_revision_id
      left join lateral (
        select r.* from scope_items s join scope_item_revisions r on r.project_id = s.project_id and r.id = s.current_revision_id
        where e.subject_type = 'SCOPE_ITEM' and e.subject_revision_id is null and s.project_id = e.project_id and s.id = e.subject_id
      ) sc on true
      left join estimate_revisions er on e.subject_type = 'ESTIMATE' and er.project_id = e.project_id and er.id = e.subject_revision_id
      left join lateral (
        select r.* from scope_item_revisions r
        where er.id is not null and r.project_id = er.project_id and r.scope_item_id = er.scope_item_id and r.project_sequence <= er.project_sequence
        order by r.project_sequence desc limit 1
      ) es on true
      left join phase_revisions ph on e.subject_type = 'PHASE' and ph.project_id = e.project_id and ph.id = e.subject_revision_id
        and ph.phase_id = e.subject_id
      left join phase_revisions prev on e.event_type = 'PHASE_REVISED' and prev.project_id = ph.project_id
        and prev.phase_id = ph.phase_id and prev.revision_number = ph.revision_number - 1
      where e.project_id = ${projectId}::uuid and e.change_set_id = ${changeSetId}::uuid
        ${after ? sql`and (e.project_sequence, e.id) > (${after.sequence}, ${after.id}::uuid)` : sql``}
      order by e.project_sequence, e.id
      limit ${PROJECT_HISTORY_LIMITS.events + 1}`);
    const page = rows.slice(0, PROJECT_HISTORY_LIMITS.events);
    const last = page.at(-1);
    return {
      events: page.map(row => {
        const detail = auditEventDetail(row.event_type, row.summary_json);
        // Vocabulary, phase and project-creation events carry their recorded name in the audit summary;
        // other details (hidden, template, import source) describe the change and stay in Details (#786).
        const recorded = row.identity === "NONE" && detail !== null && auditDetailIsName(row.event_type);
        return { id: row.id, sequence: Number(row.project_sequence), at: iso(row.created_at), type: row.event_type,
          actor: { id: row.actor_id, name: row.actor_name }, subjectType: row.subject_type, itemId: row.item_id,
          code: row.code, title: row.title, identity: recorded ? "RECORDED" : row.identity,
          changedFields: auditChangedFields(row.summary_json), detail,
          ...row.phase_before && row.phase_after ? { phaseChanges: comparePhaseRevisions(row.phase_before, row.phase_after) } : {} };
      }),
      nextCursor: rows.length > PROJECT_HISTORY_LIMITS.events && last ? encode({ sequence: Number(last.project_sequence), id: last.id }) : null,
    };
  });
}
