import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  customType,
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
import { actorAssurances, changeReasonCodes, changeSourceTypes, lifecycleStates, retiredReasons, scopeNodeTypes, contractTypes } from "../../shared/enumerations";

export const identitySourceEnum = pgEnum("identity_source", ["LOCAL", "ENTRA"]);
export const actorAssuranceEnum = pgEnum("actor_assurance", actorAssurances);
export const projectStatusEnum = pgEnum("project_status", ["ACTIVE", "ARCHIVED"]);
export const mutationStatusEnum = pgEnum("mutation_status", ["COMMITTED"]);
export const changeSourceTypeEnum = pgEnum("change_source_type", changeSourceTypes);
export const lifecycleStateEnum = pgEnum("lifecycle_state", lifecycleStates);
export const contractTypeEnum = pgEnum("contract_type", contractTypes);
export const scopeNodeTypeEnum = pgEnum("scope_node_type", scopeNodeTypes);
export const retiredReasonEnum = pgEnum("retired_reason", retiredReasons);
export const dimensionValueTypeEnum = pgEnum("dimension_value_type", ["CONTROLLED"]);

export { changeReasonCodes };

export const changeReasonCodeEnum = pgEnum("change_reason_code", changeReasonCodes);

export const users = pgTable("users", {
  id: uuid("id").primaryKey(),
  externalKey: text("external_key").notNull().unique(),
  name: text("name").notNull(),
  identitySource: identitySourceEnum("identity_source").notNull().default("LOCAL"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  entraTenantId: uuid("entra_tenant_id"),
  entraObjectId: uuid("entra_object_id"),
  email: text("email"),
  upn: text("upn"),
  emailSource: text("email_source", { enum: ["email", "upn"] }),
  lastSignedInAt: timestamp("last_signed_in_at", { withTimezone: true }),
}, table => [
  // Drizzle can apply both migrations in one transaction. Compare the enum's
  // text representation so a clean install need not use an uncommitted enum value.
  check("users_entra_identity", sql`(${table.identitySource}::text = 'ENTRA') = (${table.entraTenantId} is not null and ${table.entraObjectId} is not null)
    and (${table.entraTenantId} is null) = (${table.entraObjectId} is null)`),
  check("users_email_normalized", sql`${table.email} is null or (${table.email} = lower(btrim(${table.email})) and ${table.email} <> '')`),
  check("users_upn_normalized", sql`${table.upn} is null or (${table.upn} = lower(btrim(${table.upn})) and ${table.upn} <> '')`),
  index("users_email_idx").on(table.email),
  index("users_upn_idx").on(table.upn),
  check("users_email_source", sql`${table.emailSource} in ('email', 'upn')`),
  unique("users_entra_identity_unique").on(table.entraTenantId, table.entraObjectId),
]);

const bytea = customType<{ data: Buffer }>({ dataType: () => "bytea" });

export const userSessions = pgTable("user_sessions", {
  id: uuid("id").primaryKey(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "restrict" }),
  tokenHash: bytea("token_hash").notNull().unique(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull(),
  absoluteExpiresAt: timestamp("absolute_expires_at", { withTimezone: true }).notNull(),
  endedAt: timestamp("ended_at", { withTimezone: true }),
  endReason: text("end_reason", { enum: ["SIGNED_OUT", "FRONT_CHANNEL"] }),
  entraSid: text("entra_sid"),
}, table => [
  check("user_sessions_hash_length", sql`octet_length(${table.tokenHash}) = 32`),
  check("user_sessions_end_reason", sql`${table.endReason} in ('SIGNED_OUT', 'FRONT_CHANNEL')`),
  check("user_sessions_end_state", sql`(${table.endedAt} is null) = (${table.endReason} is null)`),
  index("user_sessions_entra_sid_idx").on(table.entraSid),
]);

export const projects = pgTable(
  "projects",
  {
    id: uuid("id").primaryKey(),
    code: text("code").notNull().unique(),
    name: text("name").notNull(),
    status: projectStatusEnum("status").notNull().default("ACTIVE"),
    hidden: boolean("hidden").notNull().default(false),
    changeSequence: bigint("change_sequence", { mode: "number" }).notNull().default(0),
    createdBy: uuid("created_by")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check("projects_change_sequence_nonnegative", sql`${table.changeSequence} >= 0`),
    check("projects_code_nonblank", sql`btrim(${table.code}) <> ''`),
    check("projects_name_nonblank", sql`btrim(${table.name}) <> ''`),
  ],
);

export const changeSets = pgTable(
  "change_sets",
  {
    id: uuid("id").primaryKey(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "restrict" }),
    createdSequence: bigint("created_sequence", { mode: "number" }).notNull(),
    code: text("code"),
    reasonCode: changeReasonCodeEnum("reason_code").notNull(),
    internalReason: text("internal_reason").notNull(),
    customerExplanation: text("customer_explanation"),
    sourceType: changeSourceTypeEnum("source_type").notNull(),
    sourceReference: text("source_reference"),
    createdBy: uuid("created_by")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    actorAssurance: actorAssuranceEnum("actor_assurance").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    closedAt: timestamp("closed_at", { withTimezone: true }),
  },
  (table) => [
    unique("change_sets_project_id_id_unique").on(table.projectId, table.id),
    index("change_sets_project_sequence_index").on(table.projectId, table.createdSequence),
    check("change_sets_internal_reason_nonblank", sql`btrim(${table.internalReason}) <> ''`),
    check(
      "change_sets_closed_after_creation",
      sql`${table.closedAt} is null or ${table.closedAt} >= ${table.createdAt}`,
    ),
  ],
);

export const projectMutationRequests = pgTable(
  "project_mutation_requests",
  {
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "restrict" }),
    requestId: uuid("request_id").notNull(),
    commandType: text("command_type").notNull(),
    requestPayloadJson: jsonb("request_payload_json").$type<Record<string, unknown>>().notNull(),
    status: mutationStatusEnum("status").notNull().default("COMMITTED"),
    resultEntityType: text("result_entity_type"),
    resultEntityId: uuid("result_entity_id"),
    committedSequence: bigint("committed_sequence", { mode: "number" }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ name: "project_mutation_requests_pk", columns: [table.projectId, table.requestId] }),
    uniqueIndex("project_mutation_requests_request_id_unique").on(table.requestId),
    index("project_mutation_requests_sequence_index").on(
      table.projectId,
      table.committedSequence,
    ),
    check("project_mutation_requests_command_nonblank", sql`btrim(${table.commandType}) <> ''`),
  ],
);

export const scopeItems = pgTable(
  "scope_items",
  {
    id: uuid("id").primaryKey(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "restrict" }),
    currentRevisionId: uuid("current_revision_id").notNull(),
    lifecycleState: lifecycleStateEnum("lifecycle_state").notNull().default("ACTIVE"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("scope_items_exact_identity_index").on(table.projectId, table.id),
    unique("scope_items_project_id_id_unique").on(table.projectId, table.id),
    unique("scope_items_project_current_revision_unique").on(
      table.projectId,
      table.currentRevisionId,
    ),
    index("scope_items_project_lifecycle_index").on(table.projectId, table.lifecycleState),
  ],
);

/** D-208 / ADR-109: one Department/Expertise list per project (resource-type pattern, ADR-059). */
export const departments = pgTable(
  "departments",
  {
    id: uuid("id").primaryKey(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "restrict" }),
    name: text("name").notNull(),
    // The insert trigger always fixes the original from the submitted display value.
    originalName: text("original_name").notNull().$defaultFn(() => ""),
    // Migration 0032 only: the exact trimmed free-text discipline this entry was converted from.
    convertedFrom: text("converted_from"),
    lifecycleState: lifecycleStateEnum("lifecycle_state").notNull().default("ACTIVE"),
    currentRevisionId: uuid("current_revision_id"),
    sortOrder: integer("sort_order").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique("departments_project_id_id_unique").on(table.projectId, table.id),
    unique("departments_project_converted_from_unique").on(table.projectId, table.convertedFrom),
    check("departments_name_nonblank", sql`btrim(${table.name}) <> ''`),
    check("departments_converted_from_trimmed", sql`${table.convertedFrom} is null or (${table.convertedFrom} = btrim(${table.convertedFrom}) and ${table.convertedFrom} <> '')`),
    check("departments_sort_nonnegative", sql`${table.sortOrder} >= 0`),
  ],
);

/**
 * D-222 / ADR-118: the customer's billing packages of one project. The stable row mirrors the current revision
 * (ID, name, Modul, lifecycle); a guard trigger lets it change only together with a new pending revision.
 */
export const billingPackages = pgTable(
  "billing_packages",
  {
    id: uuid("id").primaryKey(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "restrict" }),
    code: text("code").notNull(),
    name: text("name").notNull(),
    modul: text("modul"),
    lifecycleState: lifecycleStateEnum("lifecycle_state").notNull().default("ACTIVE"),
    currentRevisionId: uuid("current_revision_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique("billing_packages_project_id_id_unique").on(table.projectId, table.id),
    unique("billing_packages_project_current_revision_unique").on(table.projectId, table.currentRevisionId),
    uniqueIndex("billing_packages_project_code_unique").on(table.projectId, sql`lower(${table.code})`),
    check("billing_packages_code_valid", sql`${table.code} = btrim(${table.code}) and ${table.code} <> '' and char_length(${table.code}) <= 40`),
    check("billing_packages_name_valid", sql`${table.name} = btrim(${table.name}) and ${table.name} <> '' and char_length(${table.name}) <= 200`),
    check("billing_packages_modul_valid", sql`${table.modul} is null or (${table.modul} = btrim(${table.modul}) and ${table.modul} <> '' and char_length(${table.modul}) <= 100)`),
  ],
);

export const scopeItemRevisions = pgTable(
  "scope_item_revisions",
  {
    id: uuid("id").primaryKey(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "restrict" }),
    scopeItemId: uuid("scope_item_id").notNull(),
    revisionNumber: integer("revision_number").notNull(),
    projectSequence: bigint("project_sequence", { mode: "number" }).notNull(),
    nodeType: scopeNodeTypeEnum("node_type").notNull(),
    parentScopeItemId: uuid("parent_scope_item_id"),
    sortOrder: integer("sort_order").notNull(),
    outlineCode: text("outline_code"),
    title: text("title").notNull(),
    description: text("description"),
    actualEffortHours: numeric("actual_effort_hours", { precision: 18, scale: 6 }),
    contractType: contractTypeEnum("contract_type"),
    completionPercent: numeric("completion_percent", { precision: 5, scale: 2 }),
    discipline: text("discipline"),
    departmentId: uuid("department_id"),
    billingPackageId: uuid("billing_package_id"),
    statusCode: text("status_code"),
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
    index("scope_item_revisions_exact_identity_index").on(table.projectId, table.id),
    unique("scope_item_revisions_project_id_id_unique").on(table.projectId, table.id),
    unique("scope_item_revisions_project_scope_item_id_id_unique").on(
      table.projectId,
      table.scopeItemId,
      table.id,
    ),
    unique("scope_item_revisions_number_unique").on(
      table.projectId,
      table.scopeItemId,
      table.revisionNumber,
    ),
    unique("scope_item_revisions_sequence_unique").on(
      table.projectId,
      table.scopeItemId,
      table.projectSequence,
    ),
    index("scope_item_revisions_as_of_index").on(
      table.projectId,
      table.projectSequence,
      table.scopeItemId,
    ),
    index("scope_item_revisions_parent_index").on(table.projectId, table.parentScopeItemId),
    index("scope_item_revisions_parent_identity_index").on(table.parentScopeItemId),
    foreignKey({
      name: "scope_item_revisions_scope_item_fk",
      columns: [table.projectId, table.scopeItemId],
      foreignColumns: [scopeItems.projectId, scopeItems.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "scope_item_revisions_parent_fk",
      columns: [table.projectId, table.parentScopeItemId],
      foreignColumns: [scopeItems.projectId, scopeItems.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "scope_item_revisions_change_set_fk",
      columns: [table.projectId, table.changeSetId],
      foreignColumns: [changeSets.projectId, changeSets.id],
    }).onDelete("restrict"),
    index("scope_item_revisions_department_index").on(table.projectId, table.departmentId),
    foreignKey({
      name: "scope_item_revisions_department_fk",
      columns: [table.projectId, table.departmentId],
      foreignColumns: [departments.projectId, departments.id],
    }).onDelete("restrict"),
    index("scope_item_revisions_billing_package_index").on(table.projectId, table.billingPackageId),
    foreignKey({
      name: "scope_item_revisions_billing_package_fk",
      columns: [table.projectId, table.billingPackageId],
      foreignColumns: [billingPackages.projectId, billingPackages.id],
    }).onDelete("restrict"),
    check("scope_item_revisions_department_work_package_only", sql`${table.departmentId} is null or ${table.nodeType} = 'WORK_PACKAGE'`),
    check("scope_item_revisions_actual_effort_nonnegative", sql`${table.actualEffortHours} is null or ${table.actualEffortHours} >= 0`),
    check("scope_item_revisions_actual_effort_work_package_only", sql`${table.actualEffortHours} is null or ${table.nodeType} = 'WORK_PACKAGE'`),
    check("scope_item_revisions_contract_type_work_package_only", sql`${table.contractType} is null or ${table.nodeType} = 'WORK_PACKAGE'`),
    check("scope_item_revisions_completion_percent_range", sql`${table.completionPercent} is null or (${table.completionPercent} >= 0 and ${table.completionPercent} <= 100)`),
    check("scope_item_revisions_completion_percent_work_package_only", sql`${table.completionPercent} is null or ${table.nodeType} = 'WORK_PACKAGE'`),
    check("scope_item_revisions_revision_positive", sql`${table.revisionNumber} > 0`),
    check("scope_item_revisions_sequence_positive", sql`${table.projectSequence} > 0`),
    check("scope_item_revisions_sort_nonnegative", sql`${table.sortOrder} >= 0`),
    check("scope_item_revisions_title_nonblank", sql`btrim(${table.title}) <> ''`),
    check(
      "scope_item_revisions_retirement_consistent",
      sql`(${table.lifecycleState} = 'ACTIVE' and ${table.retiredReason} is null)
        or (${table.lifecycleState} = 'RETIRED' and ${table.retiredReason} is not null)`,
    ),
    check(
      "scope_item_revisions_root_is_group",
      sql`${table.parentScopeItemId} is not null or ${table.nodeType} = 'GROUP'`,
    ),
  ],
);

export const tags = pgTable(
  "tags",
  {
    id: uuid("id").primaryKey(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "restrict" }),
    category: text("category").notNull(),
    name: text("name").notNull(),
    // The insert trigger always fixes the original from the submitted display value.
    originalName: text("original_name").notNull().$defaultFn(() => ""),
    lifecycleState: lifecycleStateEnum("lifecycle_state").notNull().default("ACTIVE"),
    currentRevisionId: uuid("current_revision_id"),
    normalizedName: text("normalized_name").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique("tags_project_id_id_unique").on(table.projectId, table.id),
    unique("tags_project_category_name_unique").on(
      table.projectId,
      table.category,
      table.normalizedName,
    ),
    check("tags_category_nonblank", sql`btrim(${table.category}) <> ''`),
    check("tags_name_nonblank", sql`btrim(${table.name}) <> ''`),
    check("tags_normalized_name_nonblank", sql`btrim(${table.normalizedName}) <> ''`),
  ],
);

export const scopeItemRevisionTags = pgTable(
  "scope_item_revision_tags",
  {
    projectId: uuid("project_id").notNull(),
    scopeItemRevisionId: uuid("scope_item_revision_id").notNull(),
    tagId: uuid("tag_id").notNull(),
  },
  (table) => [
    primaryKey({
      name: "scope_item_revision_tags_pk",
      columns: [table.projectId, table.scopeItemRevisionId, table.tagId],
    }),
    foreignKey({
      name: "scope_item_revision_tags_revision_fk",
      columns: [table.projectId, table.scopeItemRevisionId],
      foreignColumns: [scopeItemRevisions.projectId, scopeItemRevisions.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "scope_item_revision_tags_tag_fk",
      columns: [table.projectId, table.tagId],
      foreignColumns: [tags.projectId, tags.id],
    }).onDelete("restrict"),
  ],
);

export const projectDimensions = pgTable(
  "project_dimensions",
  {
    id: uuid("id").primaryKey(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "restrict" }),
    key: text("key").notNull(),
    name: text("name").notNull(),
    valueType: dimensionValueTypeEnum("value_type").notNull().default("CONTROLLED"),
    isMultiValue: boolean("is_multi_value").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique("project_dimensions_project_id_id_unique").on(table.projectId, table.id),
    unique("project_dimensions_project_key_unique").on(table.projectId, table.key),
    check("project_dimensions_key_nonblank", sql`btrim(${table.key}) <> ''`),
    check("project_dimensions_name_nonblank", sql`btrim(${table.name}) <> ''`),
  ],
);

export const projectDimensionValues = pgTable(
  "project_dimension_values",
  {
    id: uuid("id").primaryKey(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "restrict" }),
    dimensionId: uuid("dimension_id").notNull(),
    key: text("key").notNull(),
    label: text("label").notNull(),
    // The insert trigger always fixes the original from the submitted display value.
    originalLabel: text("original_label").notNull().$defaultFn(() => ""),
    lifecycleState: lifecycleStateEnum("lifecycle_state").notNull().default("ACTIVE"),
    currentRevisionId: uuid("current_revision_id"),
    sortOrder: integer("sort_order").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique("project_dimension_values_project_id_id_unique").on(table.projectId, table.id),
    unique("project_dimension_values_project_dimension_id_id_unique").on(
      table.projectId,
      table.dimensionId,
      table.id,
    ),
    unique("project_dimension_values_project_dimension_key_unique").on(
      table.projectId,
      table.dimensionId,
      table.key,
    ),
    foreignKey({
      name: "project_dimension_values_dimension_fk",
      columns: [table.projectId, table.dimensionId],
      foreignColumns: [projectDimensions.projectId, projectDimensions.id],
    }).onDelete("restrict"),
    check("project_dimension_values_key_nonblank", sql`btrim(${table.key}) <> ''`),
    check("project_dimension_values_label_nonblank", sql`btrim(${table.label}) <> ''`),
    check("project_dimension_values_sort_nonnegative", sql`${table.sortOrder} >= 0`),
  ],
);

export const scopeItemRevisionDimensionValues = pgTable(
  "scope_item_revision_dimension_values",
  {
    projectId: uuid("project_id").notNull(),
    scopeItemRevisionId: uuid("scope_item_revision_id").notNull(),
    dimensionId: uuid("dimension_id").notNull(),
    valueId: uuid("value_id").notNull(),
  },
  (table) => [
    primaryKey({
      name: "scope_item_revision_dimension_values_pk",
      columns: [
        table.projectId,
        table.scopeItemRevisionId,
        table.dimensionId,
        table.valueId,
      ],
    }),
    foreignKey({
      name: "scope_item_revision_dimension_values_revision_fk",
      columns: [table.projectId, table.scopeItemRevisionId],
      foreignColumns: [scopeItemRevisions.projectId, scopeItemRevisions.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "scope_item_revision_dimension_values_value_fk",
      columns: [table.projectId, table.dimensionId, table.valueId],
      foreignColumns: [
        projectDimensionValues.projectId,
        projectDimensionValues.dimensionId,
        projectDimensionValues.id,
      ],
    }).onDelete("restrict"),
  ],
);

export const auditEvents = pgTable(
  "audit_events",
  {
    id: uuid("id").primaryKey(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "restrict" }),
    projectSequence: bigint("project_sequence", { mode: "number" }).notNull(),
    changeSetId: uuid("change_set_id").notNull(),
    eventType: text("event_type").notNull(),
    subjectType: text("subject_type").notNull(),
    subjectId: uuid("subject_id").notNull(),
    subjectRevisionId: uuid("subject_revision_id"),
    summaryJson: jsonb("summary_json").$type<Record<string, unknown>>().notNull(),
    createdBy: uuid("created_by")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    actorAssurance: actorAssuranceEnum("actor_assurance").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique("audit_events_project_id_id_unique").on(table.projectId, table.id),
    index("audit_events_project_sequence_index").on(table.projectId, table.projectSequence),
    foreignKey({
      name: "audit_events_change_set_fk",
      columns: [table.projectId, table.changeSetId],
      foreignColumns: [changeSets.projectId, changeSets.id],
    }).onDelete("restrict"),
    check("audit_events_sequence_positive", sql`${table.projectSequence} > 0`),
    check("audit_events_event_type_nonblank", sql`btrim(${table.eventType}) <> ''`),
    check("audit_events_subject_type_nonblank", sql`btrim(${table.subjectType}) <> ''`),
  ],
);
