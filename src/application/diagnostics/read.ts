import { verbose } from "./index";
import { z } from "zod";
import { getDatabasePool } from "@/db/client";
import { probe, serverStartedAt } from "./runtime";
export const eventQuerySchema = z.object({
  level: z.array(z.enum(["error", "warning", "info", "debug"])).max(16).optional(), source: z.enum(["server", "client"]).optional(),
  from: z.iso.datetime({ offset: true }).optional(), to: z.iso.datetime({ offset: true }).optional(),
  action: z.string().max(100).regex(/^[a-z][a-z0-9_.]*$/).optional(), projectId: z.uuid().optional(),
  cursor: z.string().max(150).regex(/^[0-9T:Z.+-]+,[a-f0-9-]{36}$/i).refine(value => {
    const [time, id] = value.split(","); return z.iso.datetime({ offset: true }).safeParse(time).success && z.uuid().safeParse(id).success;
  }).optional(),
}).strict();
export const exportQuerySchema = eventQuerySchema.omit({ cursor: true }).strict();
export type EventQuery = z.infer<typeof eventQuerySchema>;
export type ExportQuery = z.infer<typeof exportQuerySchema>;
/** Search parameters as schema input; `level` may repeat or hold a comma list. */
export function diagnosticsQueryInput(params: URLSearchParams) {
  return { ...Object.fromEntries(params), ...(params.has("level") ? { level: params.getAll("level").flatMap(value => value.split(",")) } : {}) };
}
export function eventWhere(input: EventQuery) {
  const clauses = ["time >= now() - interval '7 days'"]; const values: unknown[] = [];
  const add = (clause: string, value: unknown) => { values.push(value); clauses.push(clause.replace("?", `$${values.length}`)); };
  if (input.level) add("level = any(?::text[])", input.level);
  if (input.source) add("source = ?", input.source);
  if (input.from) add("time >= ?::timestamptz", input.from);
  if (input.to) add("time <= ?::timestamptz", input.to);
  if (input.projectId) add("subject_project_id = ?::uuid", input.projectId);
  if (input.action) add("starts_with(action, ?)", input.action);
  if (input.cursor) {
    const [time, id] = input.cursor.split(",");
    values.push(time, id); clauses.push(`(time,id) < ($${values.length - 1}::timestamptz,$${values.length}::uuid)`);
  }
  return { clauses, values };
}
export async function readEvents(input: EventQuery) {
  const { clauses, values } = eventWhere(input);
  const rows = (await getDatabasePool().query(`select *, to_char(time at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as cursor_time from public.diagnostic_events where ${clauses.join(" and ")} order by time desc,id desc limit 201`, values)).rows;
  const events = rows.slice(0, 200).map(({ subject_project_id, cursor_time, ...row }) => { void cursor_time; return { ...row, projectId: subject_project_id }; }); const last = events.at(-1);
  return { events, cursor: rows.length > 200 && last ? `${rows[199].cursor_time},${last.id}` : null };
}
let lastDatabaseRestart: { at: Date; detectedAt: Date } | null = null;
export async function readStatus() {
  try {
    const result = await getDatabasePool().query(`select detail_time as at,time as "detectedAt" from public.diagnostic_events
    where action='database.restarted' and time >= now() - interval '7 days' order by time desc,id desc limit 1`);
    lastDatabaseRestart = result.rows[0] ?? null;
    return { serverStartedAt, databaseStartedAt: probe.databaseStartedAt, lastDatabaseRestart, verbose: verbose.state() };
  } catch { return { serverStartedAt, databaseStartedAt: null, lastDatabaseRestart, verbose: verbose.state() }; }
}

export async function readCounts() {
  const since = new Date(Date.now()-86_400_000).toISOString();
  const result = await getDatabasePool().query(`select count(*) filter (where level='error')::int as error, count(*) filter (where level='warning')::int as warning from public.diagnostic_events where time >= $1::timestamptz and time >= now() - interval '7 days'`, [since]);
  return {...result.rows[0], since};
}

/** Explicit allowlist, in ADR-087 decision-2 order. Null and empty fields are omitted. */
export const DIAGNOSTIC_FIELDS = ["id", "time", "client_time", "level", "source", "action", "subject_project_id", "actor_key", "actor_name", "outcome", "http_method", "http_route", "http_status", "duration_ms", "request_id", "error_name", "error_code", "error_stack", "detail_time", "detail_count", "detail_label", "message", "client_session", "browser", "server_instance"] as const;
export type DiagnosticRow = Record<string, unknown>;
export function toDiagnosticLine(row: DiagnosticRow): DiagnosticRow {
  return Object.fromEntries(DIAGNOSTIC_FIELDS.flatMap(key => {
    const value = row[key];
    if (value === null || value === undefined || value === "") return [];
    return [[key, ["time", "client_time", "detail_time"].includes(key) ? new Date(value as string | Date).toISOString() : value]];
  }));
}
export const EXPORT_LIMIT = 50_000;
const UTC_MICROS = `to_char(time at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
type Keyset = { time: string; id: string };
/**
 * The newest `limit` matching rows, oldest first, as decision-2 lines. Count and cut are read up
 * front; the rows are read lazily in keyset batches of at most `batchSize` between the oldest and
 * newest kept row, so a request holds one batch and no pooled connection between batches.
 * Rows committed into that range later are never emitted beyond `count`.
 */
export async function exportEvents(input: ExportQuery, { limit = EXPORT_LIMIT, batchSize = 1_000 } = {}) {
  const pool = getDatabasePool();
  const { clauses, values } = eventWhere(input); const where = clauses.join(" and ");
  // One statement, so the count and both edges come from one snapshot (at most limit + 1 keys, two rows returned).
  const edges = (await pool.query(`select n, total, keyset_time, id from (
      select row_number() over (order by time desc,id desc) as n, count(*) over ()::int as total, ${UTC_MICROS} as keyset_time, id
      from (select time, id from public.diagnostic_events where ${where} order by time desc,id desc limit $${values.length + 1}) matched
    ) numbered where n = 1 or n = least(total, $${values.length + 2})`, [...values, limit + 1, limit])).rows as { n: string; total: number; keyset_time: string; id: string }[];
  const total = edges[0]?.total ?? 0, count = Math.min(total, limit);
  const keyset = (n: number): Keyset | undefined => edges.filter(row => Number(row.n) === n).map(row => ({ time: row.keyset_time, id: row.id }))[0];
  const newest = keyset(1), oldest = keyset(count);
  async function* rows(): AsyncGenerator<DiagnosticRow> {
    if (!newest || !oldest) return;
    let after: Keyset | undefined, sent = 0;
    while (sent < count) {
      const params = [...values]; const add = (value: unknown) => { params.push(value); return `$${params.length}`; };
      const lower = after ? `(time,id) > (${add(after.time)}::timestamptz,${add(after.id)}::uuid)` : `(time,id) >= (${add(oldest.time)}::timestamptz,${add(oldest.id)}::uuid)`;
      const batch = (await pool.query(`select ${DIAGNOSTIC_FIELDS.join(",")}, ${UTC_MICROS} as keyset_time from public.diagnostic_events
        where ${where} and ${lower} and (time,id) <= (${add(newest.time)}::timestamptz,${add(newest.id)}::uuid)
        order by time asc,id asc limit ${add(Math.min(batchSize, count - sent))}`, params)).rows;
      if (batch.length === 0) return;
      for (const row of batch) yield toDiagnosticLine(row);
      sent += batch.length; const end = batch[batch.length - 1]; after = { time: end.keyset_time, id: end.id };
    }
  }
  return { count, cut: total > limit, rows: rows() };
}
