import { sql } from "drizzle-orm";
import { bigint, check, foreignKey, pgTable, primaryKey, text, uuid } from "drizzle-orm/pg-core";
import { changeSets, scopeItems } from "./core";

export const scopeItemCopyProvenance = pgTable("scope_item_copy_provenance", {
  projectId: uuid("project_id").notNull(),
  scopeItemId: uuid("scope_item_id").notNull(),
  changeSetId: uuid("change_set_id").notNull(),
  sourceProjectId: uuid("source_project_id").notNull(),
  sourceScopeItemId: uuid("source_scope_item_id").notNull(),
  sourceRevisionId: uuid("source_revision_id").notNull(),
  sourceSequence: bigint("source_sequence", { mode: "number" }).notNull(),
  sourceProjectCode: text("source_project_code").notNull(),
  sourceProjectName: text("source_project_name").notNull(),
}, table => [
  primaryKey({ name: "scope_item_copy_provenance_pk", columns: [table.projectId, table.scopeItemId] }),
  foreignKey({
    name: "scope_item_copy_provenance_item_fk",
    columns: [table.projectId, table.scopeItemId],
    foreignColumns: [scopeItems.projectId, scopeItems.id],
  }).onDelete("restrict"),
  foreignKey({
    name: "scope_item_copy_provenance_change_set_fk",
    columns: [table.projectId, table.changeSetId],
    foreignColumns: [changeSets.projectId, changeSets.id],
  }).onDelete("restrict"),
  check("scope_item_copy_provenance_other_project", sql`${table.projectId} <> ${table.sourceProjectId}`),
  check("scope_item_copy_provenance_sequence_positive", sql`${table.sourceSequence} > 0`),
]);
