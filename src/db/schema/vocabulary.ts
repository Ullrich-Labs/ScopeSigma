import { sql } from "drizzle-orm";

import { bigint, check, foreignKey, index, pgTable, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";

import { actorAssuranceEnum, changeSets, departments, lifecycleStateEnum, projectDimensionValues, tags, users } from "./core";

import { resourceTypes } from "./planning";

export const tagRevisions = pgTable("tag_revisions", {
  id: uuid("id").primaryKey(), projectId: uuid("project_id").notNull(),
  entryId: uuid("tag_id").notNull(), changeSequence: bigint("change_sequence", { mode: "number" }).notNull(),
  changeSetId: uuid("change_set_id").notNull(), name: text("name").notNull(),
  normalizedName: text("normalized_name").notNull(),
  lifecycleState: lifecycleStateEnum("lifecycle_state").notNull(),
  createdBy: uuid("created_by").notNull().references(() => users.id, { onDelete: "restrict" }),
  actorAssurance: actorAssuranceEnum("actor_assurance").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, table => [
  unique("tag_revisions_entry_revision_unique").on(table.projectId, table.entryId, table.id),
  unique("tag_revisions_sequence_unique").on(table.projectId, table.entryId, table.changeSequence),
  index("tag_revisions_sequence_index").on(table.projectId, table.changeSequence),
  foreignKey({ name: "tag_revisions_entry_fk", columns: [table.projectId, table.entryId], foreignColumns: [tags.projectId, tags.id] }).onDelete("restrict"),
  foreignKey({ name: "tag_revisions_change_set_fk", columns: [table.projectId, table.changeSetId], foreignColumns: [changeSets.projectId, changeSets.id] }).onDelete("restrict"),
  check("tag_revisions_sequence_positive", sql`${table.changeSequence} > 0`),
  check("tag_revisions_value_nonblank", sql`btrim(${table.name}) <> ''`),
]);

export const projectDimensionValueRevisions = pgTable("project_dimension_value_revisions", {
  id: uuid("id").primaryKey(), projectId: uuid("project_id").notNull(),
  entryId: uuid("dimension_value_id").notNull(), changeSequence: bigint("change_sequence", { mode: "number" }).notNull(),
  changeSetId: uuid("change_set_id").notNull(), label: text("label").notNull(),
  
  lifecycleState: lifecycleStateEnum("lifecycle_state").notNull(),
  createdBy: uuid("created_by").notNull().references(() => users.id, { onDelete: "restrict" }),
  actorAssurance: actorAssuranceEnum("actor_assurance").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, table => [
  unique("project_dimension_value_revisions_entry_revision_unique").on(table.projectId, table.entryId, table.id),
  unique("project_dimension_value_revisions_sequence_unique").on(table.projectId, table.entryId, table.changeSequence),
  index("project_dimension_value_revisions_sequence_index").on(table.projectId, table.changeSequence),
  foreignKey({ name: "project_dimension_value_revisions_entry_fk", columns: [table.projectId, table.entryId], foreignColumns: [projectDimensionValues.projectId, projectDimensionValues.id] }).onDelete("restrict"),
  foreignKey({ name: "project_dimension_value_revisions_change_set_fk", columns: [table.projectId, table.changeSetId], foreignColumns: [changeSets.projectId, changeSets.id] }).onDelete("restrict"),
  check("project_dimension_value_revisions_sequence_positive", sql`${table.changeSequence} > 0`),
  check("project_dimension_value_revisions_value_nonblank", sql`btrim(${table.label}) <> ''`),
]);

export const resourceTypeRevisions = pgTable("resource_type_revisions", {
  id: uuid("id").primaryKey(), projectId: uuid("project_id").notNull(),
  entryId: uuid("resource_type_id").notNull(), changeSequence: bigint("change_sequence", { mode: "number" }).notNull(),
  changeSetId: uuid("change_set_id").notNull(), name: text("name").notNull(),
  
  lifecycleState: lifecycleStateEnum("lifecycle_state").notNull(),
  createdBy: uuid("created_by").notNull().references(() => users.id, { onDelete: "restrict" }),
  actorAssurance: actorAssuranceEnum("actor_assurance").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, table => [
  unique("resource_type_revisions_entry_revision_unique").on(table.projectId, table.entryId, table.id),
  unique("resource_type_revisions_sequence_unique").on(table.projectId, table.entryId, table.changeSequence),
  index("resource_type_revisions_sequence_index").on(table.projectId, table.changeSequence),
  foreignKey({ name: "resource_type_revisions_entry_fk", columns: [table.projectId, table.entryId], foreignColumns: [resourceTypes.projectId, resourceTypes.id] }).onDelete("restrict"),
  foreignKey({ name: "resource_type_revisions_change_set_fk", columns: [table.projectId, table.changeSetId], foreignColumns: [changeSets.projectId, changeSets.id] }).onDelete("restrict"),
  check("resource_type_revisions_sequence_positive", sql`${table.changeSequence} > 0`),
  check("resource_type_revisions_value_nonblank", sql`btrim(${table.name}) <> ''`),
]);

export const departmentRevisions = pgTable("department_revisions", {
  id: uuid("id").primaryKey(), projectId: uuid("project_id").notNull(),
  entryId: uuid("department_id").notNull(), changeSequence: bigint("change_sequence", { mode: "number" }).notNull(),
  changeSetId: uuid("change_set_id").notNull(), name: text("name").notNull(),
  lifecycleState: lifecycleStateEnum("lifecycle_state").notNull(),
  createdBy: uuid("created_by").notNull().references(() => users.id, { onDelete: "restrict" }),
  actorAssurance: actorAssuranceEnum("actor_assurance").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, table => [
  unique("department_revisions_entry_revision_unique").on(table.projectId, table.entryId, table.id),
  unique("department_revisions_sequence_unique").on(table.projectId, table.entryId, table.changeSequence),
  index("department_revisions_sequence_index").on(table.projectId, table.changeSequence),
  foreignKey({ name: "department_revisions_entry_fk", columns: [table.projectId, table.entryId], foreignColumns: [departments.projectId, departments.id] }).onDelete("restrict"),
  foreignKey({ name: "department_revisions_change_set_fk", columns: [table.projectId, table.changeSetId], foreignColumns: [changeSets.projectId, changeSets.id] }).onDelete("restrict"),
  check("department_revisions_sequence_positive", sql`${table.changeSequence} > 0`),
  check("department_revisions_value_nonblank", sql`btrim(${table.name}) <> ''`),
]);
