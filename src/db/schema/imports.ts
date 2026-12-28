import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";

import {
  actorAssuranceEnum,
  changeSets,
  projects,
  scopeItemRevisions,
  scopeItems,
  users,
} from "./core";
import { estimateRevisions } from "./planning";

export const legacyImports = pgTable(
  "legacy_imports",
  {
    id: uuid("id").primaryKey(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "restrict" }),
    changeSetId: uuid("change_set_id").notNull(),
    committedSequence: bigint("committed_sequence", { mode: "number" }).notNull(),
    sourceFilename: text("source_filename").notNull(),
    sourceVersion: text("source_version").notNull(),
    sourceSheet: text("source_sheet").notNull(),
    sourceTable: text("source_table").notNull(),
    packageSha256: text("package_sha256").notNull(),
    authoritativeContentSha256: text("authoritative_content_sha256").notNull(),
    adapterVersion: text("adapter_version").notNull(),
    mappingVersion: text("mapping_version").notNull(),
    formatProfileJson: jsonb("format_profile_json").$type<Record<string, unknown>>().notNull(),
    formatProfileSha256: text("format_profile_sha256").notNull(),
    previewSha256: text("preview_sha256").notNull(),
    hierarchyMappingJson: jsonb("hierarchy_mapping_json").$type<Record<string, unknown>>(),
    hierarchyMappingSha256: text("hierarchy_mapping_sha256"),
    observedProjectSequence: bigint("observed_project_sequence", { mode: "number" }).notNull(),
    importedBy: uuid("imported_by")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    actorAssurance: actorAssuranceEnum("actor_assurance").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique("legacy_imports_project_id_id_unique").on(table.projectId, table.id),
    unique("legacy_imports_project_preview_unique").on(table.projectId, table.previewSha256),
    index("legacy_imports_project_sequence_index").on(table.projectId, table.committedSequence),
    foreignKey({
      name: "legacy_imports_change_set_fk",
      columns: [table.projectId, table.changeSetId],
      foreignColumns: [changeSets.projectId, changeSets.id],
    }).onDelete("restrict"),
    check("legacy_imports_sequence_positive", sql`${table.committedSequence} > 0`),
    check("legacy_imports_observed_sequence_nonnegative", sql`${table.observedProjectSequence} >= 0`),
    check(
      "legacy_imports_checksums_valid",
      sql`${table.packageSha256} ~ '^[0-9A-F]{64}$'
        and ${table.authoritativeContentSha256} ~ '^[0-9A-F]{64}$'
        and ${table.formatProfileSha256} ~ '^[0-9A-F]{64}$'
        and ${table.previewSha256} ~ '^[0-9A-F]{64}$'`,
    ),
  ],
);

export const legacySourceMappings = pgTable(
  "legacy_source_mappings",
  {
    id: uuid("id").primaryKey(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "restrict" }),
    sourceVersion: text("source_version").notNull(),
    sourceSheet: text("source_sheet").notNull(),
    sourceTable: text("source_table").notNull(),
    sourceRowKey: text("source_row_key").notNull(),
    mappingVersion: text("mapping_version").notNull(),
    scopeItemId: uuid("scope_item_id").notNull(),
    createdImportId: uuid("created_import_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique("legacy_source_mappings_project_id_id_unique").on(table.projectId, table.id),
    unique("legacy_source_mappings_source_key_unique").on(
      table.projectId,
      table.sourceVersion,
      table.sourceSheet,
      table.sourceTable,
      table.sourceRowKey,
    ),
    unique("legacy_source_mappings_project_scope_unique").on(table.projectId, table.scopeItemId),
    foreignKey({
      name: "legacy_source_mappings_scope_fk",
      columns: [table.projectId, table.scopeItemId],
      foreignColumns: [scopeItems.projectId, scopeItems.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "legacy_source_mappings_import_fk",
      columns: [table.projectId, table.createdImportId],
      foreignColumns: [legacyImports.projectId, legacyImports.id],
    }).onDelete("restrict"),
    check("legacy_source_mappings_row_key_nonblank", sql`btrim(${table.sourceRowKey}) <> ''`),
  ],
);

export const legacyImportRows = pgTable(
  "legacy_import_rows",
  {
    id: uuid("id").primaryKey(),
    projectId: uuid("project_id").notNull(),
    importId: uuid("import_id").notNull(),
    sourceRowKey: text("source_row_key").notNull(),
    sourceRowNumber: integer("source_row_number").notNull(),
    mappingId: uuid("mapping_id").notNull(),
    scopeItemId: uuid("scope_item_id").notNull(),
    scopeItemRevisionId: uuid("scope_item_revision_id").notNull(),
    estimateId: uuid("estimate_id"),
    estimateRevisionId: uuid("estimate_revision_id"),
    sourceExpectedEffortHours: numeric("source_expected_effort_hours", { precision: 18, scale: 6 }),
    sourceQuotedEffortHours: numeric("source_quoted_effort_hours", { precision: 18, scale: 6 }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique("legacy_import_rows_project_id_id_unique").on(table.projectId, table.id),
    unique("legacy_import_rows_import_row_unique").on(table.projectId, table.importId, table.sourceRowKey),
    foreignKey({
      name: "legacy_import_rows_import_fk",
      columns: [table.projectId, table.importId],
      foreignColumns: [legacyImports.projectId, legacyImports.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "legacy_import_rows_mapping_fk",
      columns: [table.projectId, table.mappingId],
      foreignColumns: [legacySourceMappings.projectId, legacySourceMappings.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "legacy_import_rows_scope_revision_fk",
      columns: [table.projectId, table.scopeItemId, table.scopeItemRevisionId],
      foreignColumns: [
        scopeItemRevisions.projectId,
        scopeItemRevisions.scopeItemId,
        scopeItemRevisions.id,
      ],
    }).onDelete("restrict"),
    foreignKey({
      name: "legacy_import_rows_estimate_revision_fk",
      columns: [table.projectId, table.estimateId, table.estimateRevisionId],
      foreignColumns: [estimateRevisions.projectId, estimateRevisions.estimateId, estimateRevisions.id],
    }).onDelete("restrict"),
    check("legacy_import_rows_number_valid", sql`${table.sourceRowNumber} > 0`),
    check(
      "legacy_import_rows_estimate_pair_consistent",
      sql`(${table.estimateId} is null and ${table.estimateRevisionId} is null)
        or (${table.estimateId} is not null and ${table.estimateRevisionId} is not null)`,
    ),
  ],
);
