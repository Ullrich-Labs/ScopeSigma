CREATE TYPE "public"."allocation_basis_type" AS ENUM('HOURS');--> statement-breakpoint
CREATE TYPE "public"."component_source_kind" AS ENUM('CALCULATED', 'DIRECT_INPUT', 'MANUAL_OVERRIDE');--> statement-breakpoint
CREATE TYPE "public"."definition_status" AS ENUM('DRAFT', 'PUBLISHED', 'RETIRED');--> statement-breakpoint
CREATE TYPE "public"."metric_category" AS ENUM('EXPECTED', 'CONTINGENCY', 'COMMERCIAL_BUFFER');--> statement-breakpoint
CREATE TABLE "baseline_estimate_revisions" (
	"project_id" uuid NOT NULL,
	"baseline_id" uuid NOT NULL,
	"estimate_id" uuid NOT NULL,
	"estimate_revision_id" uuid NOT NULL,
	CONSTRAINT "baseline_estimate_revisions_pk" PRIMARY KEY("project_id","baseline_id","estimate_id")
);
--> statement-breakpoint
CREATE TABLE "baseline_phase_revisions" (
	"project_id" uuid NOT NULL,
	"baseline_id" uuid NOT NULL,
	"phase_id" uuid NOT NULL,
	"phase_revision_id" uuid NOT NULL,
	CONSTRAINT "baseline_phase_revisions_pk" PRIMARY KEY("project_id","baseline_id","phase_id")
);
--> statement-breakpoint
CREATE TABLE "baseline_scope_item_revisions" (
	"project_id" uuid NOT NULL,
	"baseline_id" uuid NOT NULL,
	"scope_item_id" uuid NOT NULL,
	"scope_item_revision_id" uuid NOT NULL,
	CONSTRAINT "baseline_scope_item_revisions_pk" PRIMARY KEY("project_id","baseline_id","scope_item_id")
);
--> statement-breakpoint
CREATE TABLE "baselines" (
	"id" uuid PRIMARY KEY NOT NULL,
	"project_id" uuid NOT NULL,
	"name" text NOT NULL,
	"version_label" text,
	"snapshot_sequence" bigint NOT NULL,
	"created_by" uuid NOT NULL,
	"actor_assurance" "actor_assurance" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "baselines_project_id_id_unique" UNIQUE("project_id","id"),
	CONSTRAINT "baselines_project_sequence_unique" UNIQUE("project_id","snapshot_sequence"),
	CONSTRAINT "baselines_name_nonblank" CHECK (btrim("baselines"."name") <> ''),
	CONSTRAINT "baselines_sequence_positive" CHECK ("baselines"."snapshot_sequence" > 0)
);
--> statement-breakpoint
CREATE TABLE "calculation_model_families" (
	"id" uuid PRIMARY KEY NOT NULL,
	"key" text NOT NULL,
	"name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "calculation_model_families_key_unique" UNIQUE("key"),
	CONSTRAINT "calculation_model_families_key_nonblank" CHECK (btrim("calculation_model_families"."key") <> ''),
	CONSTRAINT "calculation_model_families_name_nonblank" CHECK (btrim("calculation_model_families"."name") <> '')
);
--> statement-breakpoint
CREATE TABLE "calculation_model_versions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"family_id" uuid NOT NULL,
	"version" text NOT NULL,
	"status" "definition_status" DEFAULT 'DRAFT' NOT NULL,
	"input_schema_json" jsonb NOT NULL,
	"component_manifest_json" jsonb NOT NULL,
	"rounding_manifest_json" jsonb NOT NULL,
	"implementation_reference" text NOT NULL,
	"published_by" uuid,
	"published_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "calculation_model_versions_family_version_unique" UNIQUE("family_id","version"),
	CONSTRAINT "calculation_model_versions_version_nonblank" CHECK (btrim("calculation_model_versions"."version") <> ''),
	CONSTRAINT "calculation_model_versions_reference_nonblank" CHECK (btrim("calculation_model_versions"."implementation_reference") <> ''),
	CONSTRAINT "calculation_model_versions_publication_consistent" CHECK (("calculation_model_versions"."status" = 'DRAFT' and "calculation_model_versions"."published_by" is null and "calculation_model_versions"."published_at" is null)
        or ("calculation_model_versions"."status" in ('PUBLISHED', 'RETIRED') and "calculation_model_versions"."published_by" is not null and "calculation_model_versions"."published_at" is not null))
);
--> statement-breakpoint
CREATE TABLE "estimate_components" (
	"id" uuid PRIMARY KEY NOT NULL,
	"project_id" uuid NOT NULL,
	"estimate_revision_id" uuid NOT NULL,
	"component_key" text NOT NULL,
	"label" text NOT NULL,
	"metric_category" "metric_category" NOT NULL,
	"hours" numeric(18, 6) NOT NULL,
	"source_kind" "component_source_kind" NOT NULL,
	"is_overridden" boolean DEFAULT false NOT NULL,
	"override_reason" text,
	"trace_json" jsonb,
	"sort_order" integer NOT NULL,
	CONSTRAINT "estimate_components_project_id_id_unique" UNIQUE("project_id","id"),
	CONSTRAINT "estimate_components_revision_key_unique" UNIQUE("project_id","estimate_revision_id","component_key"),
	CONSTRAINT "estimate_components_key_qualified" CHECK ("estimate_components"."component_key" ~ '^[a-z0-9_]+/[a-z0-9_]+$'),
	CONSTRAINT "estimate_components_label_nonblank" CHECK (btrim("estimate_components"."label") <> ''),
	CONSTRAINT "estimate_components_sort_nonnegative" CHECK ("estimate_components"."sort_order" >= 0),
	CONSTRAINT "estimate_components_override_consistent" CHECK (("estimate_components"."is_overridden" and "estimate_components"."source_kind" = 'MANUAL_OVERRIDE' and btrim(coalesce("estimate_components"."override_reason", '')) <> '')
        or (not "estimate_components"."is_overridden" and "estimate_components"."source_kind" <> 'MANUAL_OVERRIDE' and "estimate_components"."override_reason" is null))
);
--> statement-breakpoint
CREATE TABLE "estimate_revision_lookup_versions" (
	"project_id" uuid NOT NULL,
	"estimate_revision_id" uuid NOT NULL,
	"lookup_set_version_id" uuid NOT NULL,
	CONSTRAINT "estimate_revision_lookup_versions_pk" PRIMARY KEY("project_id","estimate_revision_id","lookup_set_version_id")
);
--> statement-breakpoint
CREATE TABLE "estimate_revisions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"project_id" uuid NOT NULL,
	"estimate_id" uuid NOT NULL,
	"scope_item_id" uuid NOT NULL,
	"revision_number" integer NOT NULL,
	"project_sequence" bigint NOT NULL,
	"model_version_id" uuid NOT NULL,
	"inputs_json" jsonb NOT NULL,
	"expected_effort_hours" numeric(18, 6) NOT NULL,
	"contingency_hours" numeric(18, 6) NOT NULL,
	"commercial_buffer_hours" numeric(18, 6) NOT NULL,
	"quoted_effort_hours" numeric(18, 6) NOT NULL,
	"calculation_trace_json" jsonb NOT NULL,
	"warnings_json" jsonb NOT NULL,
	"override_summary" text,
	"lifecycle_state" "lifecycle_state" NOT NULL,
	"retired_reason" "retired_reason",
	"change_set_id" uuid NOT NULL,
	"created_by" uuid NOT NULL,
	"actor_assurance" "actor_assurance" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "estimate_revisions_project_id_id_unique" UNIQUE("project_id","id"),
	CONSTRAINT "estimate_revisions_project_estimate_id_id_unique" UNIQUE("project_id","estimate_id","id"),
	CONSTRAINT "estimate_revisions_number_unique" UNIQUE("project_id","estimate_id","revision_number"),
	CONSTRAINT "estimate_revisions_sequence_unique" UNIQUE("project_id","estimate_id","project_sequence"),
	CONSTRAINT "estimate_revisions_revision_positive" CHECK ("estimate_revisions"."revision_number" > 0),
	CONSTRAINT "estimate_revisions_sequence_positive" CHECK ("estimate_revisions"."project_sequence" > 0),
	CONSTRAINT "estimate_revisions_totals_nonnegative" CHECK ("estimate_revisions"."expected_effort_hours" >= 0 and "estimate_revisions"."contingency_hours" >= 0
        and "estimate_revisions"."commercial_buffer_hours" >= 0 and "estimate_revisions"."quoted_effort_hours" >= 0),
	CONSTRAINT "estimate_revisions_retirement_consistent" CHECK (("estimate_revisions"."lifecycle_state" = 'ACTIVE' and "estimate_revisions"."retired_reason" is null)
        or ("estimate_revisions"."lifecycle_state" = 'RETIRED' and "estimate_revisions"."retired_reason" is not null))
);
--> statement-breakpoint
CREATE TABLE "estimates" (
	"id" uuid PRIMARY KEY NOT NULL,
	"project_id" uuid NOT NULL,
	"scope_item_id" uuid NOT NULL,
	"current_revision_id" uuid NOT NULL,
	"lifecycle_state" "lifecycle_state" DEFAULT 'ACTIVE' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "estimates_project_id_id_unique" UNIQUE("project_id","id"),
	CONSTRAINT "estimates_project_id_id_scope_item_unique" UNIQUE("project_id","id","scope_item_id"),
	CONSTRAINT "estimates_project_current_revision_unique" UNIQUE("project_id","current_revision_id")
);
--> statement-breakpoint
CREATE TABLE "lookup_entries" (
	"id" uuid PRIMARY KEY NOT NULL,
	"lookup_set_version_id" uuid NOT NULL,
	"key" text NOT NULL,
	"input_json" jsonb NOT NULL,
	"output_json" jsonb NOT NULL,
	"sort_order" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "lookup_entries_version_key_unique" UNIQUE("lookup_set_version_id","key"),
	CONSTRAINT "lookup_entries_key_nonblank" CHECK (btrim("lookup_entries"."key") <> ''),
	CONSTRAINT "lookup_entries_sort_nonnegative" CHECK ("lookup_entries"."sort_order" >= 0)
);
--> statement-breakpoint
CREATE TABLE "lookup_set_versions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"lookup_set_id" uuid NOT NULL,
	"version" text NOT NULL,
	"status" "definition_status" DEFAULT 'DRAFT' NOT NULL,
	"published_by" uuid,
	"published_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "lookup_set_versions_set_version_unique" UNIQUE("lookup_set_id","version"),
	CONSTRAINT "lookup_set_versions_version_nonblank" CHECK (btrim("lookup_set_versions"."version") <> ''),
	CONSTRAINT "lookup_set_versions_publication_consistent" CHECK (("lookup_set_versions"."status" = 'DRAFT' and "lookup_set_versions"."published_by" is null and "lookup_set_versions"."published_at" is null)
        or ("lookup_set_versions"."status" in ('PUBLISHED', 'RETIRED') and "lookup_set_versions"."published_by" is not null and "lookup_set_versions"."published_at" is not null))
);
--> statement-breakpoint
CREATE TABLE "lookup_sets" (
	"id" uuid PRIMARY KEY NOT NULL,
	"key" text NOT NULL,
	"name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "lookup_sets_key_unique" UNIQUE("key"),
	CONSTRAINT "lookup_sets_key_nonblank" CHECK (btrim("lookup_sets"."key") <> ''),
	CONSTRAINT "lookup_sets_name_nonblank" CHECK (btrim("lookup_sets"."name") <> '')
);
--> statement-breakpoint
CREATE TABLE "phase_allocations" (
	"id" uuid PRIMARY KEY NOT NULL,
	"project_id" uuid NOT NULL,
	"estimate_revision_id" uuid NOT NULL,
	"allocation_target_key" text NOT NULL,
	"phase_id" uuid NOT NULL,
	"phase_revision_id" uuid NOT NULL,
	"basis_type" "allocation_basis_type" NOT NULL,
	"basis_value" numeric(18, 6) NOT NULL,
	"resolved_hours" numeric(18, 6) NOT NULL,
	"sort_order" integer NOT NULL,
	CONSTRAINT "phase_allocations_project_id_id_unique" UNIQUE("project_id","id"),
	CONSTRAINT "phase_allocations_revision_target_phase_unique" UNIQUE("project_id","estimate_revision_id","allocation_target_key","phase_id"),
	CONSTRAINT "phase_allocations_target_nonblank" CHECK (btrim("phase_allocations"."allocation_target_key") <> ''),
	CONSTRAINT "phase_allocations_values_nonnegative" CHECK ("phase_allocations"."basis_value" >= 0 and "phase_allocations"."resolved_hours" >= 0),
	CONSTRAINT "phase_allocations_hours_resolve_directly" CHECK ("phase_allocations"."basis_type" <> 'HOURS' or "phase_allocations"."basis_value" = "phase_allocations"."resolved_hours"),
	CONSTRAINT "phase_allocations_sort_nonnegative" CHECK ("phase_allocations"."sort_order" >= 0)
);
--> statement-breakpoint
CREATE TABLE "phase_revisions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"project_id" uuid NOT NULL,
	"phase_id" uuid NOT NULL,
	"revision_number" integer NOT NULL,
	"project_sequence" bigint NOT NULL,
	"parent_phase_id" uuid,
	"external_source" text,
	"external_id" text,
	"phase_code" text,
	"name" text NOT NULL,
	"sort_order" integer NOT NULL,
	"start_date" date,
	"finish_date" date,
	"working_duration_minutes" numeric(18, 6),
	"calendar_name" text,
	"notes" text,
	"change_set_id" uuid NOT NULL,
	"created_by" uuid NOT NULL,
	"actor_assurance" "actor_assurance" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "phase_revisions_project_id_id_unique" UNIQUE("project_id","id"),
	CONSTRAINT "phase_revisions_project_phase_id_id_unique" UNIQUE("project_id","phase_id","id"),
	CONSTRAINT "phase_revisions_number_unique" UNIQUE("project_id","phase_id","revision_number"),
	CONSTRAINT "phase_revisions_sequence_unique" UNIQUE("project_id","phase_id","project_sequence"),
	CONSTRAINT "phase_revisions_revision_positive" CHECK ("phase_revisions"."revision_number" > 0),
	CONSTRAINT "phase_revisions_sequence_positive" CHECK ("phase_revisions"."project_sequence" > 0),
	CONSTRAINT "phase_revisions_name_nonblank" CHECK (btrim("phase_revisions"."name") <> ''),
	CONSTRAINT "phase_revisions_sort_nonnegative" CHECK ("phase_revisions"."sort_order" >= 0),
	CONSTRAINT "phase_revisions_duration_nonnegative" CHECK ("phase_revisions"."working_duration_minutes" is null or "phase_revisions"."working_duration_minutes" >= 0),
	CONSTRAINT "phase_revisions_dates_ordered" CHECK ("phase_revisions"."start_date" is null or "phase_revisions"."finish_date" is null or "phase_revisions"."finish_date" >= "phase_revisions"."start_date"),
	CONSTRAINT "phase_revisions_external_pair" CHECK (("phase_revisions"."external_source" is null) = ("phase_revisions"."external_id" is null))
);
--> statement-breakpoint
CREATE TABLE "phases" (
	"id" uuid PRIMARY KEY NOT NULL,
	"project_id" uuid NOT NULL,
	"current_revision_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "phases_project_id_id_unique" UNIQUE("project_id","id"),
	CONSTRAINT "phases_project_current_revision_unique" UNIQUE("project_id","current_revision_id")
);
--> statement-breakpoint
CREATE TABLE "resource_types" (
	"id" uuid PRIMARY KEY NOT NULL,
	"project_id" uuid NOT NULL,
	"key" text NOT NULL,
	"name" text NOT NULL,
	"sort_order" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "resource_types_project_id_id_unique" UNIQUE("project_id","id"),
	CONSTRAINT "resource_types_project_key_unique" UNIQUE("project_id","key"),
	CONSTRAINT "resource_types_key_nonblank" CHECK (btrim("resource_types"."key") <> ''),
	CONSTRAINT "resource_types_name_nonblank" CHECK (btrim("resource_types"."name") <> ''),
	CONSTRAINT "resource_types_sort_nonnegative" CHECK ("resource_types"."sort_order" >= 0)
);
--> statement-breakpoint
CREATE TABLE "scope_item_revision_resource_assignments" (
	"id" uuid PRIMARY KEY NOT NULL,
	"project_id" uuid NOT NULL,
	"scope_item_revision_id" uuid NOT NULL,
	"resource_type_id" uuid NOT NULL,
	"phase_id" uuid,
	"phase_revision_id" uuid,
	"assignment_units" numeric(9, 4),
	"sort_order" integer NOT NULL,
	CONSTRAINT "scope_resource_assignments_project_id_id_unique" UNIQUE("project_id","id"),
	CONSTRAINT "scope_resource_assignments_revision_resource_phase_unique" UNIQUE NULLS NOT DISTINCT("project_id","scope_item_revision_id","resource_type_id","phase_id"),
	CONSTRAINT "scope_resource_assignments_phase_pair" CHECK (("scope_item_revision_resource_assignments"."phase_id" is null) = ("scope_item_revision_resource_assignments"."phase_revision_id" is null)),
	CONSTRAINT "scope_resource_assignments_quantitative_phase" CHECK ("scope_item_revision_resource_assignments"."assignment_units" is null or ("scope_item_revision_resource_assignments"."assignment_units" > 0 and "scope_item_revision_resource_assignments"."phase_revision_id" is not null)),
	CONSTRAINT "scope_resource_assignments_sort_nonnegative" CHECK ("scope_item_revision_resource_assignments"."sort_order" >= 0)
);
--> statement-breakpoint
ALTER TABLE "scope_item_revisions" ADD CONSTRAINT "scope_item_revisions_project_scope_item_id_id_unique" UNIQUE("project_id","scope_item_id","id");--> statement-breakpoint
ALTER TABLE "baseline_estimate_revisions" ADD CONSTRAINT "baseline_estimate_revisions_baseline_fk" FOREIGN KEY ("project_id","baseline_id") REFERENCES "public"."baselines"("project_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "baseline_estimate_revisions" ADD CONSTRAINT "baseline_estimate_revisions_revision_fk" FOREIGN KEY ("project_id","estimate_id","estimate_revision_id") REFERENCES "public"."estimate_revisions"("project_id","estimate_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "baseline_phase_revisions" ADD CONSTRAINT "baseline_phase_revisions_baseline_fk" FOREIGN KEY ("project_id","baseline_id") REFERENCES "public"."baselines"("project_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "baseline_phase_revisions" ADD CONSTRAINT "baseline_phase_revisions_revision_fk" FOREIGN KEY ("project_id","phase_id","phase_revision_id") REFERENCES "public"."phase_revisions"("project_id","phase_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "baseline_scope_item_revisions" ADD CONSTRAINT "baseline_scope_item_revisions_baseline_fk" FOREIGN KEY ("project_id","baseline_id") REFERENCES "public"."baselines"("project_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "baseline_scope_item_revisions" ADD CONSTRAINT "baseline_scope_item_revisions_revision_fk" FOREIGN KEY ("project_id","scope_item_id","scope_item_revision_id") REFERENCES "public"."scope_item_revisions"("project_id","scope_item_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "baselines" ADD CONSTRAINT "baselines_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "baselines" ADD CONSTRAINT "baselines_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "calculation_model_versions" ADD CONSTRAINT "calculation_model_versions_family_id_calculation_model_families_id_fk" FOREIGN KEY ("family_id") REFERENCES "public"."calculation_model_families"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "calculation_model_versions" ADD CONSTRAINT "calculation_model_versions_published_by_users_id_fk" FOREIGN KEY ("published_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "estimate_components" ADD CONSTRAINT "estimate_components_revision_fk" FOREIGN KEY ("project_id","estimate_revision_id") REFERENCES "public"."estimate_revisions"("project_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "estimate_revision_lookup_versions" ADD CONSTRAINT "estimate_revision_lookup_versions_lookup_set_version_id_lookup_set_versions_id_fk" FOREIGN KEY ("lookup_set_version_id") REFERENCES "public"."lookup_set_versions"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "estimate_revision_lookup_versions" ADD CONSTRAINT "estimate_revision_lookup_versions_revision_fk" FOREIGN KEY ("project_id","estimate_revision_id") REFERENCES "public"."estimate_revisions"("project_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "estimate_revisions" ADD CONSTRAINT "estimate_revisions_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "estimate_revisions" ADD CONSTRAINT "estimate_revisions_model_version_id_calculation_model_versions_id_fk" FOREIGN KEY ("model_version_id") REFERENCES "public"."calculation_model_versions"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "estimate_revisions" ADD CONSTRAINT "estimate_revisions_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "estimate_revisions" ADD CONSTRAINT "estimate_revisions_estimate_scope_fk" FOREIGN KEY ("project_id","estimate_id","scope_item_id") REFERENCES "public"."estimates"("project_id","id","scope_item_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "estimate_revisions" ADD CONSTRAINT "estimate_revisions_change_set_fk" FOREIGN KEY ("project_id","change_set_id") REFERENCES "public"."change_sets"("project_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "estimates" ADD CONSTRAINT "estimates_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "estimates" ADD CONSTRAINT "estimates_scope_item_fk" FOREIGN KEY ("project_id","scope_item_id") REFERENCES "public"."scope_items"("project_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lookup_entries" ADD CONSTRAINT "lookup_entries_lookup_set_version_id_lookup_set_versions_id_fk" FOREIGN KEY ("lookup_set_version_id") REFERENCES "public"."lookup_set_versions"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lookup_set_versions" ADD CONSTRAINT "lookup_set_versions_lookup_set_id_lookup_sets_id_fk" FOREIGN KEY ("lookup_set_id") REFERENCES "public"."lookup_sets"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lookup_set_versions" ADD CONSTRAINT "lookup_set_versions_published_by_users_id_fk" FOREIGN KEY ("published_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "phase_allocations" ADD CONSTRAINT "phase_allocations_estimate_revision_fk" FOREIGN KEY ("project_id","estimate_revision_id") REFERENCES "public"."estimate_revisions"("project_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "phase_allocations" ADD CONSTRAINT "phase_allocations_phase_revision_fk" FOREIGN KEY ("project_id","phase_id","phase_revision_id") REFERENCES "public"."phase_revisions"("project_id","phase_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "phase_revisions" ADD CONSTRAINT "phase_revisions_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "phase_revisions" ADD CONSTRAINT "phase_revisions_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "phase_revisions" ADD CONSTRAINT "phase_revisions_phase_fk" FOREIGN KEY ("project_id","phase_id") REFERENCES "public"."phases"("project_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "phase_revisions" ADD CONSTRAINT "phase_revisions_parent_fk" FOREIGN KEY ("project_id","parent_phase_id") REFERENCES "public"."phases"("project_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "phase_revisions" ADD CONSTRAINT "phase_revisions_change_set_fk" FOREIGN KEY ("project_id","change_set_id") REFERENCES "public"."change_sets"("project_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "phases" ADD CONSTRAINT "phases_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "resource_types" ADD CONSTRAINT "resource_types_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scope_item_revision_resource_assignments" ADD CONSTRAINT "scope_resource_assignments_scope_revision_fk" FOREIGN KEY ("project_id","scope_item_revision_id") REFERENCES "public"."scope_item_revisions"("project_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scope_item_revision_resource_assignments" ADD CONSTRAINT "scope_resource_assignments_resource_type_fk" FOREIGN KEY ("project_id","resource_type_id") REFERENCES "public"."resource_types"("project_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scope_item_revision_resource_assignments" ADD CONSTRAINT "scope_resource_assignments_phase_revision_fk" FOREIGN KEY ("project_id","phase_id","phase_revision_id") REFERENCES "public"."phase_revisions"("project_id","phase_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "estimate_revisions_as_of_index" ON "estimate_revisions" USING btree ("project_id","project_sequence","estimate_id");--> statement-breakpoint
CREATE UNIQUE INDEX "estimates_one_active_per_scope_item" ON "estimates" USING btree ("project_id","scope_item_id") WHERE "estimates"."lifecycle_state" = 'ACTIVE';--> statement-breakpoint
CREATE INDEX "phase_revisions_as_of_index" ON "phase_revisions" USING btree ("project_id","project_sequence","phase_id");
--> statement-breakpoint
ALTER TABLE "estimates" ADD CONSTRAINT "estimates_current_revision_fk"
  FOREIGN KEY ("project_id", "id", "current_revision_id")
  REFERENCES "estimate_revisions"("project_id", "estimate_id", "id")
  DEFERRABLE INITIALLY DEFERRED;--> statement-breakpoint
ALTER TABLE "phases" ADD CONSTRAINT "phases_current_revision_fk"
  FOREIGN KEY ("project_id", "id", "current_revision_id")
  REFERENCES "phase_revisions"("project_id", "phase_id", "id")
  DEFERRABLE INITIALLY DEFERRED;--> statement-breakpoint
CREATE FUNCTION "protect_estimate_row"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'estimates cannot be deleted' USING ERRCODE = '55000';
  END IF;
  IF NEW.id <> OLD.id OR NEW.project_id <> OLD.project_id
    OR NEW.scope_item_id <> OLD.scope_item_id OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'estimate identity is immutable' USING ERRCODE = '55000';
  END IF;
  IF OLD.lifecycle_state = 'RETIRED' AND NEW.lifecycle_state <> 'RETIRED' THEN
    RAISE EXCEPTION 'estimate retirement is terminal' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE FUNCTION "protect_phase_row"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'phases cannot be deleted' USING ERRCODE = '55000';
  END IF;
  IF NEW.id <> OLD.id OR NEW.project_id <> OLD.project_id OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'phase identity is immutable' USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE FUNCTION "protect_model_version"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'calculation model versions cannot be deleted' USING ERRCODE = '55000';
  END IF;
  IF NEW.id <> OLD.id OR NEW.family_id <> OLD.family_id OR NEW.version <> OLD.version
    OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'calculation model version identity is immutable' USING ERRCODE = '55000';
  END IF;
  IF OLD.status <> 'DRAFT' THEN
    IF NOT (
      OLD.status = 'PUBLISHED' AND NEW.status = 'RETIRED'
      AND NEW.input_schema_json = OLD.input_schema_json
      AND NEW.component_manifest_json = OLD.component_manifest_json
      AND NEW.rounding_manifest_json = OLD.rounding_manifest_json
      AND NEW.implementation_reference = OLD.implementation_reference
      AND NEW.published_by = OLD.published_by
      AND NEW.published_at = OLD.published_at
    ) THEN
      RAISE EXCEPTION 'published calculation model content is immutable'
        USING ERRCODE = '55000';
    END IF;
  ELSIF NEW.status NOT IN ('DRAFT', 'PUBLISHED') THEN
    RAISE EXCEPTION 'a draft model can only remain draft or be published'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE FUNCTION "protect_lookup_version"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'lookup versions cannot be deleted' USING ERRCODE = '55000';
  END IF;
  IF NEW.id <> OLD.id OR NEW.lookup_set_id <> OLD.lookup_set_id
    OR NEW.version <> OLD.version OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'lookup version identity is immutable' USING ERRCODE = '55000';
  END IF;
  IF OLD.status <> 'DRAFT' THEN
    IF NOT (
      OLD.status = 'PUBLISHED' AND NEW.status = 'RETIRED'
      AND NEW.published_by = OLD.published_by
      AND NEW.published_at = OLD.published_at
    ) THEN
      RAISE EXCEPTION 'published lookup version is immutable' USING ERRCODE = '55000';
    END IF;
  ELSIF NEW.status NOT IN ('DRAFT', 'PUBLISHED') THEN
    RAISE EXCEPTION 'a draft lookup can only remain draft or be published'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE FUNCTION "protect_lookup_entry"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  owning_version_id uuid;
  owning_status definition_status;
BEGIN
  owning_version_id := CASE WHEN TG_OP = 'DELETE' THEN OLD.lookup_set_version_id ELSE NEW.lookup_set_version_id END;
  SELECT status INTO owning_status FROM lookup_set_versions WHERE id = owning_version_id;
  IF owning_status <> 'DRAFT' THEN
    RAISE EXCEPTION 'entries of a published lookup version are immutable'
      USING ERRCODE = '55000';
  END IF;
  IF TG_OP = 'UPDATE' AND (
    NEW.id <> OLD.id OR NEW.lookup_set_version_id <> OLD.lookup_set_version_id
    OR NEW.created_at <> OLD.created_at
  ) THEN
    RAISE EXCEPTION 'lookup entry identity is immutable' USING ERRCODE = '55000';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END;
$$;--> statement-breakpoint
CREATE FUNCTION "validate_project_revision_pending_sequence"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  current_sequence bigint;
BEGIN
  SELECT change_sequence INTO current_sequence FROM projects WHERE id = NEW.project_id;
  IF NEW.project_sequence <> current_sequence + 1 THEN
    RAISE EXCEPTION 'new revision sequence % must be pending sequence %',
      NEW.project_sequence, current_sequence + 1 USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE FUNCTION "validate_project_revision_committed_sequence"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  current_sequence bigint;
BEGIN
  SELECT change_sequence INTO current_sequence FROM projects WHERE id = NEW.project_id;
  IF NEW.project_sequence <> current_sequence THEN
    RAISE EXCEPTION 'revision sequence % does not match committed sequence %',
      NEW.project_sequence, current_sequence USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END;
$$;--> statement-breakpoint
CREATE FUNCTION "validate_current_estimate_state"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  affected_project_id uuid;
BEGIN
  affected_project_id := COALESCE(NEW.project_id, OLD.project_id);
  IF EXISTS (
    SELECT 1
    FROM estimates estimate
    LEFT JOIN estimate_revisions revision
      ON revision.project_id = estimate.project_id
      AND revision.estimate_id = estimate.id
      AND revision.id = estimate.current_revision_id
      AND revision.scope_item_id = estimate.scope_item_id
    LEFT JOIN scope_items scope ON scope.project_id = estimate.project_id AND scope.id = estimate.scope_item_id
    LEFT JOIN scope_item_revisions scope_revision
      ON scope_revision.project_id = scope.project_id AND scope_revision.id = scope.current_revision_id
    WHERE estimate.project_id = affected_project_id
      AND (
        revision.id IS NULL
        OR revision.lifecycle_state <> estimate.lifecycle_state
        OR revision.project_sequence > (SELECT change_sequence FROM projects WHERE id = affected_project_id)
        OR (estimate.lifecycle_state = 'ACTIVE' AND (
          scope.lifecycle_state <> 'ACTIVE' OR scope_revision.node_type <> 'WORK_PACKAGE'
        ))
      )
  ) THEN
    RAISE EXCEPTION 'estimate current state or active work-package ownership is invalid'
      USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END;
$$;--> statement-breakpoint
CREATE FUNCTION "validate_current_phase_state"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  affected_project_id uuid;
BEGIN
  affected_project_id := COALESCE(NEW.project_id, OLD.project_id);
  IF EXISTS (
    SELECT 1 FROM phases phase
    LEFT JOIN phase_revisions revision
      ON revision.project_id = phase.project_id
      AND revision.phase_id = phase.id
      AND revision.id = phase.current_revision_id
    WHERE phase.project_id = affected_project_id
      AND (revision.id IS NULL OR revision.project_sequence > (
        SELECT change_sequence FROM projects WHERE id = affected_project_id
      ))
  ) THEN
    RAISE EXCEPTION 'phase current pointer or sequence is inconsistent' USING ERRCODE = '23514';
  END IF;
  IF EXISTS (
    WITH RECURSIVE current_nodes AS (
      SELECT phase.id AS phase_id, revision.parent_phase_id
      FROM phases phase
      JOIN phase_revisions revision
        ON revision.project_id = phase.project_id AND revision.id = phase.current_revision_id
      WHERE phase.project_id = affected_project_id
    ), walk AS (
      SELECT phase_id AS origin_id, parent_phase_id AS next_id,
        ARRAY[phase_id]::uuid[] AS path, false AS is_cycle
      FROM current_nodes
      UNION ALL
      SELECT walk.origin_id, parent.parent_phase_id, walk.path || walk.next_id,
        walk.next_id = ANY(walk.path)
      FROM walk JOIN current_nodes parent ON parent.phase_id = walk.next_id
      WHERE walk.next_id IS NOT NULL AND NOT walk.is_cycle
    )
    SELECT 1 FROM walk WHERE is_cycle
  ) THEN
    RAISE EXCEPTION 'phase hierarchy cycle detected' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END;
$$;--> statement-breakpoint
CREATE FUNCTION "validate_resource_assignment_owner"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  owner_type scope_node_type;
BEGIN
  SELECT node_type INTO owner_type
  FROM scope_item_revisions
  WHERE project_id = NEW.project_id AND id = NEW.scope_item_revision_id;
  IF owner_type <> 'WORK_PACKAGE' THEN
    RAISE EXCEPTION 'resource assignments may only belong to WORK_PACKAGE revisions'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE FUNCTION "validate_published_model_reference"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM calculation_model_versions
    WHERE id = NEW.model_version_id
      AND (
        status = 'PUBLISHED'
        OR (NEW.lifecycle_state = 'RETIRED' AND status = 'RETIRED')
      )
  ) THEN
    RAISE EXCEPTION 'active estimate revisions require a published model version'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE FUNCTION "validate_published_lookup_reference"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM lookup_set_versions lookup_version
    JOIN estimate_revisions estimate_revision
      ON estimate_revision.project_id = NEW.project_id
      AND estimate_revision.id = NEW.estimate_revision_id
    WHERE lookup_version.id = NEW.lookup_set_version_id
      AND (
        lookup_version.status = 'PUBLISHED'
        OR (estimate_revision.lifecycle_state = 'RETIRED' AND lookup_version.status = 'RETIRED')
      )
  ) THEN
    RAISE EXCEPTION 'new estimate lookup references require a published lookup version'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE FUNCTION "validate_baseline_snapshot"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  current_sequence bigint;
BEGIN
  SELECT change_sequence INTO current_sequence FROM projects WHERE id = NEW.project_id;
  IF NEW.snapshot_sequence <> current_sequence THEN
    RAISE EXCEPTION 'baseline snapshot sequence must equal the locked current sequence'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE FUNCTION "validate_baseline_scope_member"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM baselines baseline
    JOIN scope_item_revisions revision
      ON revision.project_id = baseline.project_id
      AND revision.scope_item_id = NEW.scope_item_id
      AND revision.id = NEW.scope_item_revision_id
    WHERE baseline.project_id = NEW.project_id AND baseline.id = NEW.baseline_id
      AND revision.lifecycle_state = 'ACTIVE'
      AND revision.project_sequence <= baseline.snapshot_sequence
  ) THEN
    RAISE EXCEPTION 'baseline scope membership is not active at the snapshot sequence'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE FUNCTION "validate_baseline_estimate_member"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM baselines baseline
    JOIN estimate_revisions revision
      ON revision.project_id = baseline.project_id
      AND revision.estimate_id = NEW.estimate_id
      AND revision.id = NEW.estimate_revision_id
    WHERE baseline.project_id = NEW.project_id AND baseline.id = NEW.baseline_id
      AND revision.lifecycle_state = 'ACTIVE'
      AND revision.project_sequence <= baseline.snapshot_sequence
  ) THEN
    RAISE EXCEPTION 'baseline estimate membership is not active at the snapshot sequence'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE FUNCTION "validate_baseline_phase_member"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM baselines baseline
    JOIN phase_revisions revision
      ON revision.project_id = baseline.project_id
      AND revision.phase_id = NEW.phase_id
      AND revision.id = NEW.phase_revision_id
    WHERE baseline.project_id = NEW.project_id AND baseline.id = NEW.baseline_id
      AND revision.project_sequence <= baseline.snapshot_sequence
  ) THEN
    RAISE EXCEPTION 'baseline phase membership is after the snapshot sequence'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "calculation_model_families_immutable" BEFORE UPDATE OR DELETE ON "calculation_model_families"
  FOR EACH ROW EXECUTE FUNCTION "reject_immutable_row_change"();--> statement-breakpoint
CREATE TRIGGER "calculation_model_versions_protect" BEFORE UPDATE OR DELETE ON "calculation_model_versions"
  FOR EACH ROW EXECUTE FUNCTION "protect_model_version"();--> statement-breakpoint
CREATE TRIGGER "lookup_sets_immutable" BEFORE UPDATE OR DELETE ON "lookup_sets"
  FOR EACH ROW EXECUTE FUNCTION "reject_immutable_row_change"();--> statement-breakpoint
CREATE TRIGGER "lookup_set_versions_protect" BEFORE UPDATE OR DELETE ON "lookup_set_versions"
  FOR EACH ROW EXECUTE FUNCTION "protect_lookup_version"();--> statement-breakpoint
CREATE TRIGGER "lookup_entries_protect" BEFORE INSERT OR UPDATE OR DELETE ON "lookup_entries"
  FOR EACH ROW EXECUTE FUNCTION "protect_lookup_entry"();--> statement-breakpoint
CREATE TRIGGER "estimates_protect" BEFORE UPDATE OR DELETE ON "estimates"
  FOR EACH ROW EXECUTE FUNCTION "protect_estimate_row"();--> statement-breakpoint
CREATE TRIGGER "estimate_revisions_immutable" BEFORE UPDATE OR DELETE ON "estimate_revisions"
  FOR EACH ROW EXECUTE FUNCTION "reject_immutable_row_change"();--> statement-breakpoint
CREATE TRIGGER "estimate_revision_lookup_versions_immutable" BEFORE UPDATE OR DELETE ON "estimate_revision_lookup_versions"
  FOR EACH ROW EXECUTE FUNCTION "reject_immutable_row_change"();--> statement-breakpoint
CREATE TRIGGER "estimate_components_immutable" BEFORE UPDATE OR DELETE ON "estimate_components"
  FOR EACH ROW EXECUTE FUNCTION "reject_immutable_row_change"();--> statement-breakpoint
CREATE TRIGGER "phases_protect" BEFORE UPDATE OR DELETE ON "phases"
  FOR EACH ROW EXECUTE FUNCTION "protect_phase_row"();--> statement-breakpoint
CREATE TRIGGER "phase_revisions_immutable" BEFORE UPDATE OR DELETE ON "phase_revisions"
  FOR EACH ROW EXECUTE FUNCTION "reject_immutable_row_change"();--> statement-breakpoint
CREATE TRIGGER "phase_allocations_immutable" BEFORE UPDATE OR DELETE ON "phase_allocations"
  FOR EACH ROW EXECUTE FUNCTION "reject_immutable_row_change"();--> statement-breakpoint
CREATE TRIGGER "resource_types_immutable" BEFORE UPDATE OR DELETE ON "resource_types"
  FOR EACH ROW EXECUTE FUNCTION "reject_immutable_row_change"();--> statement-breakpoint
CREATE TRIGGER "scope_resource_assignments_immutable" BEFORE UPDATE OR DELETE ON "scope_item_revision_resource_assignments"
  FOR EACH ROW EXECUTE FUNCTION "reject_immutable_row_change"();--> statement-breakpoint
CREATE TRIGGER "baselines_immutable" BEFORE UPDATE OR DELETE ON "baselines"
  FOR EACH ROW EXECUTE FUNCTION "reject_immutable_row_change"();--> statement-breakpoint
CREATE TRIGGER "baseline_scope_membership_immutable" BEFORE UPDATE OR DELETE ON "baseline_scope_item_revisions"
  FOR EACH ROW EXECUTE FUNCTION "reject_immutable_row_change"();--> statement-breakpoint
CREATE TRIGGER "baseline_estimate_membership_immutable" BEFORE UPDATE OR DELETE ON "baseline_estimate_revisions"
  FOR EACH ROW EXECUTE FUNCTION "reject_immutable_row_change"();--> statement-breakpoint
CREATE TRIGGER "baseline_phase_membership_immutable" BEFORE UPDATE OR DELETE ON "baseline_phase_revisions"
  FOR EACH ROW EXECUTE FUNCTION "reject_immutable_row_change"();--> statement-breakpoint
CREATE TRIGGER "estimate_revision_pending_sequence_valid" BEFORE INSERT ON "estimate_revisions"
  FOR EACH ROW EXECUTE FUNCTION "validate_project_revision_pending_sequence"();--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "estimate_revision_committed_sequence_valid" AFTER INSERT ON "estimate_revisions"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "validate_project_revision_committed_sequence"();--> statement-breakpoint
CREATE TRIGGER "phase_revision_pending_sequence_valid" BEFORE INSERT ON "phase_revisions"
  FOR EACH ROW EXECUTE FUNCTION "validate_project_revision_pending_sequence"();--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "phase_revision_committed_sequence_valid" AFTER INSERT ON "phase_revisions"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "validate_project_revision_committed_sequence"();--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "estimate_current_state_valid" AFTER INSERT OR UPDATE ON "estimates"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "validate_current_estimate_state"();--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "scope_estimate_ownership_valid" AFTER UPDATE ON "scope_items"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "validate_current_estimate_state"();--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "phase_current_state_valid" AFTER INSERT OR UPDATE ON "phases"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "validate_current_phase_state"();--> statement-breakpoint
CREATE TRIGGER "resource_assignment_owner_valid" BEFORE INSERT ON "scope_item_revision_resource_assignments"
  FOR EACH ROW EXECUTE FUNCTION "validate_resource_assignment_owner"();--> statement-breakpoint
CREATE TRIGGER "estimate_model_published" BEFORE INSERT ON "estimate_revisions"
  FOR EACH ROW EXECUTE FUNCTION "validate_published_model_reference"();--> statement-breakpoint
CREATE TRIGGER "estimate_lookup_published" BEFORE INSERT ON "estimate_revision_lookup_versions"
  FOR EACH ROW EXECUTE FUNCTION "validate_published_lookup_reference"();--> statement-breakpoint
CREATE TRIGGER "baseline_snapshot_current" BEFORE INSERT ON "baselines"
  FOR EACH ROW EXECUTE FUNCTION "validate_baseline_snapshot"();--> statement-breakpoint
CREATE TRIGGER "baseline_scope_member_valid" BEFORE INSERT ON "baseline_scope_item_revisions"
  FOR EACH ROW EXECUTE FUNCTION "validate_baseline_scope_member"();--> statement-breakpoint
CREATE TRIGGER "baseline_estimate_member_valid" BEFORE INSERT ON "baseline_estimate_revisions"
  FOR EACH ROW EXECUTE FUNCTION "validate_baseline_estimate_member"();--> statement-breakpoint
CREATE TRIGGER "baseline_phase_member_valid" BEFORE INSERT ON "baseline_phase_revisions"
  FOR EACH ROW EXECUTE FUNCTION "validate_baseline_phase_member"();
