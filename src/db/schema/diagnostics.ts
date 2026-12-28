import { sql } from "drizzle-orm";
import { index, integer, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
/** Operational diagnostics only: no project foreign key, revisions or change sets. */
export const diagnosticEvents = pgTable("diagnostic_events", {
  id: uuid("id").primaryKey(), time: timestamp("time", { withTimezone: true }).notNull(),
  clientTime: timestamp("client_time", { withTimezone: true }), level: text("level").notNull(), source: text("source").notNull(),
  action: text("action").notNull(), projectId: uuid("subject_project_id"), actorKey: uuid("actor_key"), actorName: text("actor_name"),
  outcome: text("outcome"), httpMethod: text("http_method"), httpRoute: text("http_route"), httpStatus: integer("http_status"),
  durationMs: integer("duration_ms"), requestId: uuid("request_id"), errorName: text("error_name"), errorCode: text("error_code"), errorStack: text("error_stack"),
  detailTime: timestamp("detail_time", { withTimezone: true }), detailCount: integer("detail_count"), detailLabel: text("detail_label"),
  message: text("message").notNull(), clientSession: uuid("client_session"), browser: text("browser"), serverInstance: uuid("server_instance").notNull(),
}, table => [index("diagnostic_events_started_idx").on(table.time.desc(), table.id.desc()).where(sql`${table.action} = 'database.started_observed'`), index("diagnostic_events_time_idx").on(table.time.desc()), index("diagnostic_events_level_time_idx").on(table.level, table.time.desc()), index("diagnostic_events_project_time_idx").on(table.projectId, table.time.desc())]);
