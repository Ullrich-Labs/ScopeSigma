import { sql } from "drizzle-orm";
import { bigint, check, foreignKey, numeric, pgTable, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import { actorAssuranceEnum, changeSets, projects, users } from "./core";

/**
 * Productive hours per FTE day of the calculated Staffing view (D-209 / ADR-110 decision 8). Owned by the project:
 * the latest sequence is the current value, like project template settings. Without a row the default 7.1 applies.
 */
export const projectStaffingSettingRevisions = pgTable("project_staffing_setting_revisions", {
  id: uuid("id").primaryKey(),
  projectId: uuid("project_id").notNull().references(() => projects.id, { onDelete: "restrict" }),
  projectSequence: bigint("project_sequence", { mode: "number" }).notNull(),
  productiveHoursPerDay: numeric("productive_hours_per_day", { precision: 4, scale: 2 }).notNull(),
  changeSetId: uuid("change_set_id").notNull(),
  createdBy: uuid("created_by").notNull().references(() => users.id, { onDelete: "restrict" }),
  actorAssurance: actorAssuranceEnum("actor_assurance").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, table => [
  unique("project_staffing_setting_revisions_sequence_unique").on(table.projectId, table.projectSequence),
  foreignKey({
    name: "project_staffing_setting_revisions_change_set_fk",
    columns: [table.projectId, table.changeSetId],
    foreignColumns: [changeSets.projectId, changeSets.id],
  }).onDelete("restrict"),
  check("project_staffing_setting_revisions_sequence_positive", sql`${table.projectSequence} > 0`),
  check("project_staffing_setting_revisions_hours_range", sql`${table.productiveHoursPerDay} > 0 and ${table.productiveHoursPerDay} <= 24`),
]);
