import { sql } from "drizzle-orm";
import { bigint, boolean, check, date, foreignKey, index, pgTable, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import { actorAssuranceEnum, changeSets, projects, users } from "./core";

/**
 * The project setting "Weekly hours import" (D-219 / ADR-116 decision 1). Owned by the project: the latest sequence is
 * the current value, like the Staffing setting. Without a row the setting is off.
 */
export const projectWeeklyHoursSettingRevisions = pgTable("project_weekly_hours_setting_revisions", {
  id: uuid("id").primaryKey(),
  projectId: uuid("project_id").notNull().references(() => projects.id, { onDelete: "restrict" }),
  projectSequence: bigint("project_sequence", { mode: "number" }).notNull(),
  enabled: boolean("enabled").notNull(),
  changeSetId: uuid("change_set_id").notNull(),
  createdBy: uuid("created_by").notNull().references(() => users.id, { onDelete: "restrict" }),
  actorAssurance: actorAssuranceEnum("actor_assurance").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, table => [
  unique("project_weekly_hours_setting_revisions_sequence_unique").on(table.projectId, table.projectSequence),
  foreignKey({
    name: "project_weekly_hours_setting_revisions_change_set_fk",
    columns: [table.projectId, table.changeSetId],
    foreignColumns: [changeSets.projectId, changeSets.id],
  }).onDelete("restrict"),
  check("project_weekly_hours_setting_revisions_sequence_positive", sql`${table.projectSequence} > 0`),
]);

/**
 * One confirmed weekly Jira import (D-219 / ADR-116 decision 3): the ISO week it covers (its Monday) and the project
 * sequence whose recorded totals it fixes. It stores no hours; they are read from the immutable scope-item revisions.
 * Immutable; only the whole-project purge removes it.
 */
export const weeklyHoursSnapshots = pgTable("weekly_hours_snapshots", {
  id: uuid("id").primaryKey(),
  projectId: uuid("project_id").notNull().references(() => projects.id, { onDelete: "restrict" }),
  projectSequence: bigint("project_sequence", { mode: "number" }).notNull(),
  weekStart: date("week_start", { mode: "string" }).notNull(),
  changeSetId: uuid("change_set_id").notNull(),
  createdBy: uuid("created_by").notNull().references(() => users.id, { onDelete: "restrict" }),
  actorAssurance: actorAssuranceEnum("actor_assurance").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, table => [
  unique("weekly_hours_snapshots_sequence_unique").on(table.projectId, table.projectSequence),
  index("weekly_hours_snapshots_week_index").on(table.projectId, table.weekStart),
  foreignKey({
    name: "weekly_hours_snapshots_change_set_fk",
    columns: [table.projectId, table.changeSetId],
    foreignColumns: [changeSets.projectId, changeSets.id],
  }).onDelete("restrict"),
  check("weekly_hours_snapshots_sequence_positive", sql`${table.projectSequence} > 0`),
  check("weekly_hours_snapshots_week_monday", sql`extract(isodow from ${table.weekStart}) = 1`),
]);
