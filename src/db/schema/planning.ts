import type { ConfiguredDefinition } from "@/domain/calculators/configured-definition";
import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  date,
  foreignKey,
  index,
  integer,
  jsonb,
  numeric,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { componentSourceKinds, metricCategories, type MetricCategory } from "../../shared/enumerations";

import {
  actorAssuranceEnum,
  changeSets,
  lifecycleStateEnum,
  projects,
  retiredReasonEnum,
  scopeItemRevisions,
  scopeItems,
  users,
} from "./core";

export interface ComponentManifestJson {
  components: Array<{
    key: string;
    label: string;
    metricCategory: MetricCategory;
  }>;
  allocationTargets: Array<{
    key: string;
    label: string;
    metricCategory: MetricCategory;
    policy: "NONE" | "OPTIONAL" | "REQUIRED";
  }>;
}

export const definitionStatusEnum = pgEnum("definition_status", [
  "DRAFT",
  "PUBLISHED",
  "RETIRED",
]);
export const metricCategoryEnum = pgEnum("metric_category", metricCategories);
export const componentSourceKindEnum = pgEnum("component_source_kind", componentSourceKinds);
export const allocationBasisTypeEnum = pgEnum("allocation_basis_type", ["HOURS"]);

export const calculationModelFamilies = pgTable(
  "calculation_model_families",
  {
    id: uuid("id").primaryKey(),
    key: text("key").notNull().unique(),
    name: text("name").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check("calculation_model_families_key_nonblank", sql`btrim(${table.key}) <> ''`),
    check("calculation_model_families_name_nonblank", sql`btrim(${table.name}) <> ''`),
  ],
);

export const calculationModelVersions = pgTable(
  "calculation_model_versions",
  {
    id: uuid("id").primaryKey(),
    familyId: uuid("family_id")
      .notNull()
      .references(() => calculationModelFamilies.id, { onDelete: "restrict" }),
    version: text("version").notNull(),
    configuredDefinitionJson: jsonb("configured_definition_json").$type<ConfiguredDefinition>(),
    draftRevision: integer("draft_revision").notNull().default(0),
    status: definitionStatusEnum("status").notNull().default("DRAFT"),
    inputSchemaJson: jsonb("input_schema_json").$type<Record<string, unknown>>().notNull(),
    componentManifestJson: jsonb("component_manifest_json")
      .$type<ComponentManifestJson>()
      .notNull(),
    roundingManifestJson: jsonb("rounding_manifest_json")
      .$type<Record<string, unknown>>()
      .notNull(),
    implementationReference: text("implementation_reference").notNull(),
    publishedBy: uuid("published_by").references(() => users.id, { onDelete: "restrict" }),
    publishedAt: timestamp("published_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check("calculation_model_versions_configured_revision", sql`(${table.configuredDefinitionJson} is null and ${table.draftRevision} = 0) or (${table.configuredDefinitionJson} is not null and ${table.draftRevision} > 0 and jsonb_typeof(${table.configuredDefinitionJson}) = 'object' and coalesce(${table.configuredDefinitionJson}->>'engine' = 'component-build-up-v1', false))`),
    unique("calculation_model_versions_family_version_unique").on(
      table.familyId,
      table.version,
    ),
    check("calculation_model_versions_version_nonblank", sql`btrim(${table.version}) <> ''`),
    check(
      "calculation_model_versions_reference_nonblank",
      sql`btrim(${table.implementationReference}) <> ''`,
    ),
    check(
      "calculation_model_versions_publication_consistent",
      sql`(${table.status} = 'DRAFT' and ${table.publishedBy} is null and ${table.publishedAt} is null)
        or (${table.status} in ('PUBLISHED', 'RETIRED') and ${table.publishedBy} is not null and ${table.publishedAt} is not null)`,
    ),
  ],
);

export const lookupSets = pgTable(
  "lookup_sets",
  {
    id: uuid("id").primaryKey(),
    key: text("key").notNull().unique(),
    name: text("name").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check("lookup_sets_key_nonblank", sql`btrim(${table.key}) <> ''`),
    check("lookup_sets_name_nonblank", sql`btrim(${table.name}) <> ''`),
  ],
);

export const lookupSetVersions = pgTable(
  "lookup_set_versions",
  {
    id: uuid("id").primaryKey(),
    lookupSetId: uuid("lookup_set_id")
      .notNull()
      .references(() => lookupSets.id, { onDelete: "restrict" }),
    version: text("version").notNull(),
    status: definitionStatusEnum("status").notNull().default("DRAFT"),
    publishedBy: uuid("published_by").references(() => users.id, { onDelete: "restrict" }),
    publishedAt: timestamp("published_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique("lookup_set_versions_set_version_unique").on(
      table.lookupSetId,
      table.version,
    ),
    check("lookup_set_versions_version_nonblank", sql`btrim(${table.version}) <> ''`),
    check(
      "lookup_set_versions_publication_consistent",
      sql`(${table.status} = 'DRAFT' and ${table.publishedBy} is null and ${table.publishedAt} is null)
        or (${table.status} in ('PUBLISHED', 'RETIRED') and ${table.publishedBy} is not null and ${table.publishedAt} is not null)`,
    ),
  ],
);

export const lookupEntries = pgTable(
  "lookup_entries",
  {
    id: uuid("id").primaryKey(),
    lookupSetVersionId: uuid("lookup_set_version_id")
      .notNull()
      .references(() => lookupSetVersions.id, { onDelete: "restrict" }),
    key: text("key").notNull(),
    inputJson: jsonb("input_json").$type<Record<string, unknown>>().notNull(),
    outputJson: jsonb("output_json").$type<Record<string, unknown>>().notNull(),
    sortOrder: integer("sort_order").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique("lookup_entries_version_key_unique").on(table.lookupSetVersionId, table.key),
    check("lookup_entries_key_nonblank", sql`btrim(${table.key}) <> ''`),
    check("lookup_entries_sort_nonnegative", sql`${table.sortOrder} >= 0`),
  ],
);

export const estimates = pgTable(
  "estimates",
  {
    id: uuid("id").primaryKey(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "restrict" }),
    scopeItemId: uuid("scope_item_id").notNull(),
    currentRevisionId: uuid("current_revision_id").notNull(),
    lifecycleState: lifecycleStateEnum("lifecycle_state").notNull().default("ACTIVE"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("estimates_exact_identity_index").on(table.projectId, table.id),
    index("estimates_scope_item_index").on(table.projectId, table.scopeItemId),
    index("estimates_scope_identity_index").on(table.scopeItemId),
    unique("estimates_project_id_id_unique").on(table.projectId, table.id),
    unique("estimates_project_id_id_scope_item_unique").on(
      table.projectId,
      table.id,
      table.scopeItemId,
    ),
    unique("estimates_project_current_revision_unique").on(
      table.projectId,
      table.currentRevisionId,
    ),
    uniqueIndex("estimates_one_active_per_scope_item")
      .on(table.projectId, table.scopeItemId)
      .where(sql`${table.lifecycleState} = 'ACTIVE'`),
    foreignKey({
      name: "estimates_scope_item_fk",
      columns: [table.projectId, table.scopeItemId],
      foreignColumns: [scopeItems.projectId, scopeItems.id],
    }).onDelete("restrict"),
  ],
);

export const estimateRevisions = pgTable(
  "estimate_revisions",
  {
    id: uuid("id").primaryKey(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "restrict" }),
    estimateId: uuid("estimate_id").notNull(),
    scopeItemId: uuid("scope_item_id").notNull(),
    revisionNumber: integer("revision_number").notNull(),
    projectSequence: bigint("project_sequence", { mode: "number" }).notNull(),
    modelVersionId: uuid("model_version_id")
      .notNull()
      .references(() => calculationModelVersions.id, { onDelete: "restrict" }),
    inputsJson: jsonb("inputs_json").$type<Record<string, unknown>>().notNull(),
    expectedEffortHours: numeric("expected_effort_hours", { precision: 18, scale: 6 })
      .notNull(),
    contingencyHours: numeric("contingency_hours", { precision: 18, scale: 6 }).notNull(),
    commercialBufferHours: numeric("commercial_buffer_hours", {
      precision: 18,
      scale: 6,
    }).notNull(),
    quotedEffortHours: numeric("quoted_effort_hours", { precision: 18, scale: 6 }).notNull(),
    calculationTraceJson: jsonb("calculation_trace_json")
      .$type<Record<string, unknown>>()
      .notNull(),
    warningsJson: jsonb("warnings_json").$type<unknown[]>().notNull(),
    overrideSummary: text("override_summary"),
    lifecycleState: lifecycleStateEnum("lifecycle_state").notNull(),
    retiredReason: retiredReasonEnum("retired_reason"),
    changeSetId: uuid("change_set_id").notNull(),
    createdBy: uuid("created_by")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    actorAssurance: actorAssuranceEnum("actor_assurance").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("estimate_revisions_exact_identity_index").on(table.projectId, table.id),
    unique("estimate_revisions_project_id_id_unique").on(table.projectId, table.id),
    unique("estimate_revisions_project_estimate_id_id_unique").on(
      table.projectId,
      table.estimateId,
      table.id,
    ),
    unique("estimate_revisions_number_unique").on(
      table.projectId,
      table.estimateId,
      table.revisionNumber,
    ),
    unique("estimate_revisions_sequence_unique").on(
      table.projectId,
      table.estimateId,
      table.projectSequence,
    ),
    index("estimate_revisions_as_of_index").on(
      table.projectId,
      table.projectSequence,
      table.estimateId,
    ),
    foreignKey({
      name: "estimate_revisions_estimate_scope_fk",
      columns: [table.projectId, table.estimateId, table.scopeItemId],
      foreignColumns: [estimates.projectId, estimates.id, estimates.scopeItemId],
    }).onDelete("restrict"),
    foreignKey({
      name: "estimate_revisions_change_set_fk",
      columns: [table.projectId, table.changeSetId],
      foreignColumns: [changeSets.projectId, changeSets.id],
    }).onDelete("restrict"),
    check("estimate_revisions_revision_positive", sql`${table.revisionNumber} > 0`),
    check("estimate_revisions_sequence_positive", sql`${table.projectSequence} > 0`),
    check(
      "estimate_revisions_totals_nonnegative",
      sql`${table.expectedEffortHours} >= 0 and ${table.contingencyHours} >= 0
        and ${table.commercialBufferHours} >= 0 and ${table.quotedEffortHours} >= 0`,
    ),
    check(
      "estimate_revisions_retirement_consistent",
      sql`(${table.lifecycleState} = 'ACTIVE' and ${table.retiredReason} is null)
        or (${table.lifecycleState} = 'RETIRED' and ${table.retiredReason} is not null)`,
    ),
  ],
);

export const estimateRevisionLookupVersions = pgTable(
  "estimate_revision_lookup_versions",
  {
    projectId: uuid("project_id").notNull(),
    estimateRevisionId: uuid("estimate_revision_id").notNull(),
    lookupSetVersionId: uuid("lookup_set_version_id")
      .notNull()
      .references(() => lookupSetVersions.id, { onDelete: "restrict" }),
  },
  (table) => [
    primaryKey({
      name: "estimate_revision_lookup_versions_pk",
      columns: [table.projectId, table.estimateRevisionId, table.lookupSetVersionId],
    }),
    foreignKey({
      name: "estimate_revision_lookup_versions_revision_fk",
      columns: [table.projectId, table.estimateRevisionId],
      foreignColumns: [estimateRevisions.projectId, estimateRevisions.id],
    }).onDelete("restrict"),
  ],
);

export const estimateComponents = pgTable(
  "estimate_components",
  {
    id: uuid("id").primaryKey(),
    projectId: uuid("project_id").notNull(),
    estimateRevisionId: uuid("estimate_revision_id").notNull(),
    componentKey: text("component_key").notNull(),
    label: text("label").notNull(),
    metricCategory: metricCategoryEnum("metric_category").notNull(),
    hours: numeric("hours", { precision: 18, scale: 6 }).notNull(),
    sourceKind: componentSourceKindEnum("source_kind").notNull(),
    isOverridden: boolean("is_overridden").notNull().default(false),
    overrideReason: text("override_reason"),
    traceJson: jsonb("trace_json").$type<Record<string, unknown>>(),
    sortOrder: integer("sort_order").notNull(),
  },
  (table) => [
    unique("estimate_components_project_id_id_unique").on(table.projectId, table.id),
    unique("estimate_components_revision_key_unique").on(
      table.projectId,
      table.estimateRevisionId,
      table.componentKey,
    ),
    foreignKey({
      name: "estimate_components_revision_fk",
      columns: [table.projectId, table.estimateRevisionId],
      foreignColumns: [estimateRevisions.projectId, estimateRevisions.id],
    }).onDelete("restrict"),
    check(
      "estimate_components_key_qualified",
      sql`${table.componentKey} ~ '^[a-z0-9_]+/[a-z0-9_]+$'`,
    ),
    check("estimate_components_label_nonblank", sql`btrim(${table.label}) <> ''`),
    check("estimate_components_sort_nonnegative", sql`${table.sortOrder} >= 0`),
    check(
      "estimate_components_override_consistent",
      sql`(${table.isOverridden} and ${table.sourceKind} = 'MANUAL_OVERRIDE' and btrim(coalesce(${table.overrideReason}, '')) <> '')
        or (not ${table.isOverridden} and ${table.sourceKind} <> 'MANUAL_OVERRIDE' and ${table.overrideReason} is null)`,
    ),
  ],
);

export const phases = pgTable(
  "phases",
  {
    id: uuid("id").primaryKey(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "restrict" }),
    currentRevisionId: uuid("current_revision_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique("phases_project_id_id_unique").on(table.projectId, table.id),
    unique("phases_project_current_revision_unique").on(
      table.projectId,
      table.currentRevisionId,
    ),
  ],
);

export const phaseRevisions = pgTable(
  "phase_revisions",
  {
    id: uuid("id").primaryKey(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "restrict" }),
    phaseId: uuid("phase_id").notNull(),
    revisionNumber: integer("revision_number").notNull(),
    projectSequence: bigint("project_sequence", { mode: "number" }).notNull(),
    parentPhaseId: uuid("parent_phase_id"),
    externalSource: text("external_source"),
    externalId: text("external_id"),
    phaseCode: text("phase_code"),
    name: text("name").notNull(),
    sortOrder: integer("sort_order").notNull(),
    startDate: date("start_date"),
    finishDate: date("finish_date"),
    workingDurationMinutes: numeric("working_duration_minutes", {
      precision: 18,
      scale: 6,
    }),
    calendarName: text("calendar_name"),
    lifecycleState: lifecycleStateEnum("lifecycle_state").notNull().default("ACTIVE"),
    endsWithMilestone: boolean("ends_with_milestone").notNull().default(false),
    milestoneLabel: text("milestone_label"),
    notes: text("notes"),
    changeSetId: uuid("change_set_id").notNull(),
    createdBy: uuid("created_by")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    actorAssurance: actorAssuranceEnum("actor_assurance").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique("phase_revisions_project_id_id_unique").on(table.projectId, table.id),
    unique("phase_revisions_project_phase_id_id_unique").on(
      table.projectId,
      table.phaseId,
      table.id,
    ),
    unique("phase_revisions_number_unique").on(
      table.projectId,
      table.phaseId,
      table.revisionNumber,
    ),
    unique("phase_revisions_sequence_unique").on(
      table.projectId,
      table.phaseId,
      table.projectSequence,
    ),
    index("phase_revisions_as_of_index").on(
      table.projectId,
      table.projectSequence,
      table.phaseId,
    ),
    foreignKey({
      name: "phase_revisions_phase_fk",
      columns: [table.projectId, table.phaseId],
      foreignColumns: [phases.projectId, phases.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "phase_revisions_parent_fk",
      columns: [table.projectId, table.parentPhaseId],
      foreignColumns: [phases.projectId, phases.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "phase_revisions_change_set_fk",
      columns: [table.projectId, table.changeSetId],
      foreignColumns: [changeSets.projectId, changeSets.id],
    }).onDelete("restrict"),
    check("phase_revisions_revision_positive", sql`${table.revisionNumber} > 0`),
    check("phase_revisions_sequence_positive", sql`${table.projectSequence} > 0`),
    check("phase_revisions_name_nonblank", sql`btrim(${table.name}) <> ''`),
    // Trim the same boundary whitespace as JavaScript String.trim().
    check(
      "phase_revisions_milestone_label_valid",
      sql`${table.milestoneLabel} is null or (
        ${table.milestoneLabel} = btrim(${table.milestoneLabel}, U&'\\0009\\000A\\000B\\000C\\000D\\0020\\00A0\\1680\\2000\\2001\\2002\\2003\\2004\\2005\\2006\\2007\\2008\\2009\\200A\\2028\\2029\\202F\\205F\\3000\\FEFF')
        and char_length(${table.milestoneLabel}) between 1 and 12
      )`,
    ),
    check("phase_revisions_sort_nonnegative", sql`${table.sortOrder} >= 0`),
    check(
      "phase_revisions_duration_nonnegative",
      sql`${table.workingDurationMinutes} is null or ${table.workingDurationMinutes} >= 0`,
    ),
    check(
      "phase_revisions_dates_ordered",
      sql`${table.startDate} is null or ${table.finishDate} is null or ${table.finishDate} >= ${table.startDate}`,
    ),
    check(
      "phase_revisions_external_pair",
      sql`(${table.externalSource} is null) = (${table.externalId} is null)`,
    ),
  ],
);

export const phaseAllocations = pgTable(
  "phase_allocations",
  {
    id: uuid("id").primaryKey(),
    projectId: uuid("project_id").notNull(),
    estimateRevisionId: uuid("estimate_revision_id").notNull(),
    allocationTargetKey: text("allocation_target_key").notNull(),
    phaseId: uuid("phase_id").notNull(),
    phaseRevisionId: uuid("phase_revision_id").notNull(),
    basisType: allocationBasisTypeEnum("basis_type").notNull(),
    basisValue: numeric("basis_value", { precision: 18, scale: 6 }).notNull(),
    resolvedHours: numeric("resolved_hours", { precision: 18, scale: 6 }).notNull(),
    sortOrder: integer("sort_order").notNull(),
  },
  (table) => [
    unique("phase_allocations_project_id_id_unique").on(table.projectId, table.id),
    unique("phase_allocations_revision_target_phase_unique").on(
      table.projectId,
      table.estimateRevisionId,
      table.allocationTargetKey,
      table.phaseId,
    ),
    foreignKey({
      name: "phase_allocations_estimate_revision_fk",
      columns: [table.projectId, table.estimateRevisionId],
      foreignColumns: [estimateRevisions.projectId, estimateRevisions.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "phase_allocations_phase_revision_fk",
      columns: [table.projectId, table.phaseId, table.phaseRevisionId],
      foreignColumns: [
        phaseRevisions.projectId,
        phaseRevisions.phaseId,
        phaseRevisions.id,
      ],
    }).onDelete("restrict"),
    check(
      "phase_allocations_target_nonblank",
      sql`btrim(${table.allocationTargetKey}) <> ''`,
    ),
    check(
      "phase_allocations_values_nonnegative",
      sql`${table.basisValue} >= 0 and ${table.resolvedHours} >= 0`,
    ),
    check(
      "phase_allocations_hours_resolve_directly",
      sql`${table.basisType} <> 'HOURS' or ${table.basisValue} = ${table.resolvedHours}`,
    ),
    check("phase_allocations_sort_nonnegative", sql`${table.sortOrder} >= 0`),
  ],
);

export const resourceTypes = pgTable(
  "resource_types",
  {
    id: uuid("id").primaryKey(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "restrict" }),
    key: text("key").notNull(),
    name: text("name").notNull(),
    // The insert trigger always fixes the original from the submitted display value.
    originalName: text("original_name").notNull().$defaultFn(() => ""),
    lifecycleState: lifecycleStateEnum("lifecycle_state").notNull().default("ACTIVE"),
    currentRevisionId: uuid("current_revision_id"),
    sortOrder: integer("sort_order").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique("resource_types_project_id_id_unique").on(table.projectId, table.id),
    unique("resource_types_project_key_unique").on(table.projectId, table.key),
    check("resource_types_key_nonblank", sql`btrim(${table.key}) <> ''`),
    check("resource_types_name_nonblank", sql`btrim(${table.name}) <> ''`),
    check("resource_types_sort_nonnegative", sql`${table.sortOrder} >= 0`),
  ],
);

export const scopeItemRevisionResourceAssignments = pgTable(
  "scope_item_revision_resource_assignments",
  {
    id: uuid("id").primaryKey(),
    projectId: uuid("project_id").notNull(),
    scopeItemRevisionId: uuid("scope_item_revision_id").notNull(),
    resourceTypeId: uuid("resource_type_id").notNull(),
    phaseId: uuid("phase_id"),
    phaseRevisionId: uuid("phase_revision_id"),
    assignmentUnits: numeric("assignment_units", { precision: 9, scale: 4 }),
    sortOrder: integer("sort_order").notNull(),
  },
  (table) => [
    unique("scope_resource_assignments_project_id_id_unique").on(table.projectId, table.id),
    unique("scope_resource_assignments_revision_resource_phase_unique")
      .on(
        table.projectId,
        table.scopeItemRevisionId,
        table.resourceTypeId,
        table.phaseId,
      )
      .nullsNotDistinct(),
    foreignKey({
      name: "scope_resource_assignments_scope_revision_fk",
      columns: [table.projectId, table.scopeItemRevisionId],
      foreignColumns: [scopeItemRevisions.projectId, scopeItemRevisions.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "scope_resource_assignments_resource_type_fk",
      columns: [table.projectId, table.resourceTypeId],
      foreignColumns: [resourceTypes.projectId, resourceTypes.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "scope_resource_assignments_phase_revision_fk",
      columns: [table.projectId, table.phaseId, table.phaseRevisionId],
      foreignColumns: [
        phaseRevisions.projectId,
        phaseRevisions.phaseId,
        phaseRevisions.id,
      ],
    }).onDelete("restrict"),
    check(
      "scope_resource_assignments_phase_pair",
      sql`(${table.phaseId} is null) = (${table.phaseRevisionId} is null)`,
    ),
    check(
      "scope_resource_assignments_quantitative_phase",
      sql`${table.assignmentUnits} is null or (${table.assignmentUnits} > 0 and ${table.phaseRevisionId} is not null)`,
    ),
    check("scope_resource_assignments_sort_nonnegative", sql`${table.sortOrder} >= 0`),
  ],
);

export const baselines = pgTable(
  "baselines",
  {
    id: uuid("id").primaryKey(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "restrict" }),
    name: text("name").notNull(),
    versionLabel: text("version_label"),
    snapshotSequence: bigint("snapshot_sequence", { mode: "number" }).notNull(),
    phaseResolutionMode: text("phase_resolution_mode").$type<"LEGACY_PINNED" | "CAPTURED_PHASE">().notNull(),
    createdBy: uuid("created_by")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    actorAssurance: actorAssuranceEnum("actor_assurance").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique("baselines_project_id_id_unique").on(table.projectId, table.id),
    unique("baselines_project_sequence_unique").on(table.projectId, table.snapshotSequence),
    check("baselines_name_nonblank", sql`btrim(${table.name}) <> ''`),
    check("baselines_sequence_positive", sql`${table.snapshotSequence} > 0`),
    check("baselines_phase_resolution_mode_valid", sql`${table.phaseResolutionMode} in ('LEGACY_PINNED', 'CAPTURED_PHASE')`),
  ],
);

// Internal completion marker. A deferred database check inserts it atomically with
// the baseline; membership guards reject every later addition.
export const baselineMembershipSeals = pgTable(
  "baseline_membership_seals",
  {
    projectId: uuid("project_id").notNull(),
    baselineId: uuid("baseline_id").primaryKey(),
  },
  (table) => [
    foreignKey({
      name: "baseline_membership_seals_baseline_fk",
      columns: [table.projectId, table.baselineId],
      foreignColumns: [baselines.projectId, baselines.id],
    }).onDelete("restrict"),
  ],
);

export const baselineScopeItemRevisions = pgTable(
  "baseline_scope_item_revisions",
  {
    projectId: uuid("project_id").notNull(),
    baselineId: uuid("baseline_id").notNull(),
    scopeItemId: uuid("scope_item_id").notNull(),
    scopeItemRevisionId: uuid("scope_item_revision_id").notNull(),
  },
  (table) => [
    primaryKey({
      name: "baseline_scope_item_revisions_pk",
      columns: [table.projectId, table.baselineId, table.scopeItemId],
    }),
    foreignKey({
      name: "baseline_scope_item_revisions_baseline_fk",
      columns: [table.projectId, table.baselineId],
      foreignColumns: [baselines.projectId, baselines.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "baseline_scope_item_revisions_revision_fk",
      columns: [table.projectId, table.scopeItemId, table.scopeItemRevisionId],
      foreignColumns: [
        scopeItemRevisions.projectId,
        scopeItemRevisions.scopeItemId,
        scopeItemRevisions.id,
      ],
    }).onDelete("restrict"),
  ],
);

export const baselineEstimateRevisions = pgTable(
  "baseline_estimate_revisions",
  {
    projectId: uuid("project_id").notNull(),
    baselineId: uuid("baseline_id").notNull(),
    estimateId: uuid("estimate_id").notNull(),
    estimateRevisionId: uuid("estimate_revision_id").notNull(),
  },
  (table) => [
    primaryKey({
      name: "baseline_estimate_revisions_pk",
      columns: [table.projectId, table.baselineId, table.estimateId],
    }),
    foreignKey({
      name: "baseline_estimate_revisions_baseline_fk",
      columns: [table.projectId, table.baselineId],
      foreignColumns: [baselines.projectId, baselines.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "baseline_estimate_revisions_revision_fk",
      columns: [table.projectId, table.estimateId, table.estimateRevisionId],
      foreignColumns: [
        estimateRevisions.projectId,
        estimateRevisions.estimateId,
        estimateRevisions.id,
      ],
    }).onDelete("restrict"),
  ],
);

export const baselinePhaseRevisions = pgTable(
  "baseline_phase_revisions",
  {
    projectId: uuid("project_id").notNull(),
    baselineId: uuid("baseline_id").notNull(),
    phaseId: uuid("phase_id").notNull(),
    phaseRevisionId: uuid("phase_revision_id").notNull(),
  },
  (table) => [
    primaryKey({
      name: "baseline_phase_revisions_pk",
      columns: [table.projectId, table.baselineId, table.phaseId],
    }),
    foreignKey({
      name: "baseline_phase_revisions_baseline_fk",
      columns: [table.projectId, table.baselineId],
      foreignColumns: [baselines.projectId, baselines.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "baseline_phase_revisions_revision_fk",
      columns: [table.projectId, table.phaseId, table.phaseRevisionId],
      foreignColumns: [
        phaseRevisions.projectId,
        phaseRevisions.phaseId,
        phaseRevisions.id,
      ],
    }).onDelete("restrict"),
  ],
);

/** Global authoring evidence; project revisions/Change Sets remain project-scoped. */
export const calculatorDefinitionEvents = pgTable("calculator_definition_events", {
  id: uuid("id").primaryKey(),
  modelVersionId: uuid("model_version_id").notNull().references(() => calculationModelVersions.id, { onDelete: "restrict" }),
  requestId: uuid("request_id").notNull().unique(),
  action: text("action").notNull(),
  commandJson: jsonb("command_json").$type<Record<string, unknown>>().notNull(),
  resultJson: jsonb("result_json").$type<Record<string, unknown>>().notNull(),
  actorId: uuid("actor_id").notNull().references(() => users.id, { onDelete: "restrict" }),
  actorAssurance: actorAssuranceEnum("actor_assurance").notNull(),
  actorName: text("actor_name").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, table => [check("calculator_definition_events_action", sql`${table.action} in ('create','save','validate','publish')`),
  check("calculator_definition_events_actor", sql`btrim(${table.actorName}) <> ''`), index("calculator_definition_events_model_idx").on(table.modelVersionId)]);
