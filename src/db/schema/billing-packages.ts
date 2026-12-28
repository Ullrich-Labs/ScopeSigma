import { sql } from "drizzle-orm";
import { bigint, check, foreignKey, index, pgTable, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import { actorAssuranceEnum, billingPackages, changeSets, lifecycleStateEnum, projects, users } from "./core";

/**
 * One immutable row per change of a billing package (D-222 / ADR-118 decision 2), stamped with its project sequence and
 * Change Set. Triggers reject updates and deletes (only the whole-project purge removes them) and require the stable
 * row to point at the revision with matching mirrors at commit.
 */
export const billingPackageRevisions = pgTable("billing_package_revisions", {
  id: uuid("id").primaryKey(),
  projectId: uuid("project_id").notNull().references(() => projects.id, { onDelete: "restrict" }),
  billingPackageId: uuid("billing_package_id").notNull(),
  projectSequence: bigint("project_sequence", { mode: "number" }).notNull(),
  changeSetId: uuid("change_set_id").notNull(),
  code: text("code").notNull(),
  name: text("name").notNull(),
  modul: text("modul"),
  lifecycleState: lifecycleStateEnum("lifecycle_state").notNull(),
  createdBy: uuid("created_by").notNull().references(() => users.id, { onDelete: "restrict" }),
  actorAssurance: actorAssuranceEnum("actor_assurance").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, table => [
  unique("billing_package_revisions_entry_revision_unique").on(table.projectId, table.billingPackageId, table.id),
  unique("billing_package_revisions_sequence_unique").on(table.projectId, table.billingPackageId, table.projectSequence),
  index("billing_package_revisions_sequence_index").on(table.projectId, table.projectSequence),
  foreignKey({ name: "billing_package_revisions_entry_fk", columns: [table.projectId, table.billingPackageId], foreignColumns: [billingPackages.projectId, billingPackages.id] }).onDelete("restrict"),
  foreignKey({ name: "billing_package_revisions_change_set_fk", columns: [table.projectId, table.changeSetId], foreignColumns: [changeSets.projectId, changeSets.id] }).onDelete("restrict"),
  check("billing_package_revisions_sequence_positive", sql`${table.projectSequence} > 0`),
  check("billing_package_revisions_code_valid", sql`${table.code} = btrim(${table.code}) and ${table.code} <> '' and char_length(${table.code}) <= 40`),
  check("billing_package_revisions_name_valid", sql`${table.name} = btrim(${table.name}) and ${table.name} <> '' and char_length(${table.name}) <= 200`),
  check("billing_package_revisions_modul_valid", sql`${table.modul} is null or (${table.modul} = btrim(${table.modul}) and ${table.modul} <> '' and char_length(${table.modul}) <= 100)`),
]);
