import { sql } from "drizzle-orm";
import { bigint, boolean, check, foreignKey, pgTable, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import { actorAssuranceEnum, changeSets, projects, users } from "./core";

export const projectTemplateRevisions = pgTable("project_template_revisions", {
  id: uuid("id").primaryKey(),
  projectId: uuid("project_id").notNull().references(() => projects.id, { onDelete: "restrict" }),
  projectSequence: bigint("project_sequence", { mode: "number" }).notNull(),
  isTemplate: boolean("is_template").notNull(),
  changeSetId: uuid("change_set_id").notNull(),
  createdBy: uuid("created_by").notNull().references(() => users.id, { onDelete: "restrict" }),
  actorAssurance: actorAssuranceEnum("actor_assurance").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, table => [
  unique("project_template_revisions_sequence_unique").on(table.projectId, table.projectSequence),
  foreignKey({
    name: "project_template_revisions_change_set_fk",
    columns: [table.projectId, table.changeSetId],
    foreignColumns: [changeSets.projectId, changeSets.id],
  }).onDelete("restrict"),
  check("project_template_revisions_sequence_positive", sql`${table.projectSequence} > 0`),
]);
