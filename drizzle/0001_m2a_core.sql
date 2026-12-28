CREATE TYPE "public"."actor_assurance" AS ENUM('LOCAL_UNVERIFIED', 'ENTRA_VERIFIED');--> statement-breakpoint
CREATE TYPE "public"."change_reason_code" AS ENUM('NEW_CUSTOMER_REQUIREMENT', 'CLARIFIED_SCOPE', 'MISSING_SCOPE_ADDED', 'SCOPE_REMOVED', 'ARCHITECTURE_CHANGE', 'ADDITIONAL_INTERFACE', 'SAFETY_REQUIREMENT', 'REUSE_ASSUMPTION_CHANGED', 'TESTING_STRATEGY_CHANGED', 'DOCUMENTATION_REQUIREMENT', 'ESTIMATION_CORRECTION', 'MODEL_OR_LOOKUP_CHANGE', 'PHASE_ALLOCATION_CHANGED', 'STRUCTURAL_REORGANISATION', 'LEGACY_IMPORT', 'OTHER');--> statement-breakpoint
CREATE TYPE "public"."change_source_type" AS ENUM('MANUAL', 'LEGACY_IMPORT', 'SYSTEM');--> statement-breakpoint
CREATE TYPE "public"."dimension_value_type" AS ENUM('CONTROLLED');--> statement-breakpoint
CREATE TYPE "public"."identity_source" AS ENUM('LOCAL');--> statement-breakpoint
CREATE TYPE "public"."lifecycle_state" AS ENUM('ACTIVE', 'RETIRED');--> statement-breakpoint
CREATE TYPE "public"."mutation_status" AS ENUM('COMMITTED');--> statement-breakpoint
CREATE TYPE "public"."project_status" AS ENUM('ACTIVE', 'ARCHIVED');--> statement-breakpoint
CREATE TYPE "public"."retired_reason" AS ENUM('CREATED_IN_ERROR', 'SCOPE_REMOVED', 'REPLACED');--> statement-breakpoint
CREATE TYPE "public"."scope_node_type" AS ENUM('GROUP', 'WORK_PACKAGE');--> statement-breakpoint
CREATE TABLE "audit_events" (
	"id" uuid PRIMARY KEY NOT NULL,
	"project_id" uuid NOT NULL,
	"project_sequence" bigint NOT NULL,
	"change_set_id" uuid NOT NULL,
	"event_type" text NOT NULL,
	"subject_type" text NOT NULL,
	"subject_id" uuid NOT NULL,
	"subject_revision_id" uuid,
	"summary_json" jsonb NOT NULL,
	"created_by" uuid NOT NULL,
	"actor_assurance" "actor_assurance" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "audit_events_project_id_id_unique" UNIQUE("project_id","id"),
	CONSTRAINT "audit_events_sequence_positive" CHECK ("audit_events"."project_sequence" > 0),
	CONSTRAINT "audit_events_event_type_nonblank" CHECK (btrim("audit_events"."event_type") <> ''),
	CONSTRAINT "audit_events_subject_type_nonblank" CHECK (btrim("audit_events"."subject_type") <> '')
);
--> statement-breakpoint
CREATE TABLE "change_sets" (
	"id" uuid PRIMARY KEY NOT NULL,
	"project_id" uuid NOT NULL,
	"created_sequence" bigint NOT NULL,
	"code" text,
	"reason_code" "change_reason_code" NOT NULL,
	"internal_reason" text NOT NULL,
	"customer_explanation" text,
	"source_type" "change_source_type" NOT NULL,
	"source_reference" text,
	"created_by" uuid NOT NULL,
	"actor_assurance" "actor_assurance" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"closed_at" timestamp with time zone,
	CONSTRAINT "change_sets_project_id_id_unique" UNIQUE("project_id","id"),
	CONSTRAINT "change_sets_internal_reason_nonblank" CHECK (btrim("change_sets"."internal_reason") <> ''),
	CONSTRAINT "change_sets_closed_after_creation" CHECK ("change_sets"."closed_at" is null or "change_sets"."closed_at" >= "change_sets"."created_at")
);
--> statement-breakpoint
CREATE TABLE "project_dimension_values" (
	"id" uuid PRIMARY KEY NOT NULL,
	"project_id" uuid NOT NULL,
	"dimension_id" uuid NOT NULL,
	"key" text NOT NULL,
	"label" text NOT NULL,
	"sort_order" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "project_dimension_values_project_id_id_unique" UNIQUE("project_id","id"),
	CONSTRAINT "project_dimension_values_project_dimension_id_id_unique" UNIQUE("project_id","dimension_id","id"),
	CONSTRAINT "project_dimension_values_project_dimension_key_unique" UNIQUE("project_id","dimension_id","key"),
	CONSTRAINT "project_dimension_values_key_nonblank" CHECK (btrim("project_dimension_values"."key") <> ''),
	CONSTRAINT "project_dimension_values_label_nonblank" CHECK (btrim("project_dimension_values"."label") <> ''),
	CONSTRAINT "project_dimension_values_sort_nonnegative" CHECK ("project_dimension_values"."sort_order" >= 0)
);
--> statement-breakpoint
CREATE TABLE "project_dimensions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"project_id" uuid NOT NULL,
	"key" text NOT NULL,
	"name" text NOT NULL,
	"value_type" "dimension_value_type" DEFAULT 'CONTROLLED' NOT NULL,
	"is_multi_value" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "project_dimensions_project_id_id_unique" UNIQUE("project_id","id"),
	CONSTRAINT "project_dimensions_project_key_unique" UNIQUE("project_id","key"),
	CONSTRAINT "project_dimensions_key_nonblank" CHECK (btrim("project_dimensions"."key") <> ''),
	CONSTRAINT "project_dimensions_name_nonblank" CHECK (btrim("project_dimensions"."name") <> '')
);
--> statement-breakpoint
CREATE TABLE "project_mutation_requests" (
	"project_id" uuid NOT NULL,
	"request_id" uuid NOT NULL,
	"command_type" text NOT NULL,
	"request_payload_json" jsonb NOT NULL,
	"status" "mutation_status" DEFAULT 'COMMITTED' NOT NULL,
	"result_entity_type" text,
	"result_entity_id" uuid,
	"committed_sequence" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "project_mutation_requests_pk" PRIMARY KEY("project_id","request_id"),
	CONSTRAINT "project_mutation_requests_command_nonblank" CHECK (btrim("project_mutation_requests"."command_type") <> '')
);
--> statement-breakpoint
CREATE TABLE "projects" (
	"id" uuid PRIMARY KEY NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"status" "project_status" DEFAULT 'ACTIVE' NOT NULL,
	"change_sequence" bigint DEFAULT 0 NOT NULL,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "projects_code_unique" UNIQUE("code"),
	CONSTRAINT "projects_change_sequence_nonnegative" CHECK ("projects"."change_sequence" >= 0),
	CONSTRAINT "projects_code_nonblank" CHECK (btrim("projects"."code") <> ''),
	CONSTRAINT "projects_name_nonblank" CHECK (btrim("projects"."name") <> '')
);
--> statement-breakpoint
CREATE TABLE "scope_item_revision_dimension_values" (
	"project_id" uuid NOT NULL,
	"scope_item_revision_id" uuid NOT NULL,
	"dimension_id" uuid NOT NULL,
	"value_id" uuid NOT NULL,
	CONSTRAINT "scope_item_revision_dimension_values_pk" PRIMARY KEY("project_id","scope_item_revision_id","dimension_id","value_id")
);
--> statement-breakpoint
CREATE TABLE "scope_item_revision_tags" (
	"project_id" uuid NOT NULL,
	"scope_item_revision_id" uuid NOT NULL,
	"tag_id" uuid NOT NULL,
	CONSTRAINT "scope_item_revision_tags_pk" PRIMARY KEY("project_id","scope_item_revision_id","tag_id")
);
--> statement-breakpoint
CREATE TABLE "scope_item_revisions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"project_id" uuid NOT NULL,
	"scope_item_id" uuid NOT NULL,
	"revision_number" integer NOT NULL,
	"project_sequence" bigint NOT NULL,
	"node_type" "scope_node_type" NOT NULL,
	"parent_scope_item_id" uuid,
	"sort_order" integer NOT NULL,
	"outline_code" text,
	"title" text NOT NULL,
	"description" text,
	"discipline" text,
	"status_code" text,
	"lifecycle_state" "lifecycle_state" NOT NULL,
	"retired_reason" "retired_reason",
	"change_set_id" uuid NOT NULL,
	"created_by" uuid NOT NULL,
	"actor_assurance" "actor_assurance" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "scope_item_revisions_project_id_id_unique" UNIQUE("project_id","id"),
	CONSTRAINT "scope_item_revisions_number_unique" UNIQUE("project_id","scope_item_id","revision_number"),
	CONSTRAINT "scope_item_revisions_sequence_unique" UNIQUE("project_id","scope_item_id","project_sequence"),
	CONSTRAINT "scope_item_revisions_revision_positive" CHECK ("scope_item_revisions"."revision_number" > 0),
	CONSTRAINT "scope_item_revisions_sequence_positive" CHECK ("scope_item_revisions"."project_sequence" > 0),
	CONSTRAINT "scope_item_revisions_sort_nonnegative" CHECK ("scope_item_revisions"."sort_order" >= 0),
	CONSTRAINT "scope_item_revisions_title_nonblank" CHECK (btrim("scope_item_revisions"."title") <> ''),
	CONSTRAINT "scope_item_revisions_retirement_consistent" CHECK (("scope_item_revisions"."lifecycle_state" = 'ACTIVE' and "scope_item_revisions"."retired_reason" is null)
        or ("scope_item_revisions"."lifecycle_state" = 'RETIRED' and "scope_item_revisions"."retired_reason" is not null)),
	CONSTRAINT "scope_item_revisions_root_is_group" CHECK ("scope_item_revisions"."parent_scope_item_id" is not null or "scope_item_revisions"."node_type" = 'GROUP')
);
--> statement-breakpoint
CREATE TABLE "scope_items" (
	"id" uuid PRIMARY KEY NOT NULL,
	"project_id" uuid NOT NULL,
	"current_revision_id" uuid NOT NULL,
	"lifecycle_state" "lifecycle_state" DEFAULT 'ACTIVE' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "scope_items_project_id_id_unique" UNIQUE("project_id","id"),
	CONSTRAINT "scope_items_project_current_revision_unique" UNIQUE("project_id","current_revision_id")
);
--> statement-breakpoint
CREATE TABLE "tags" (
	"id" uuid PRIMARY KEY NOT NULL,
	"project_id" uuid NOT NULL,
	"category" text NOT NULL,
	"name" text NOT NULL,
	"normalized_name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tags_project_id_id_unique" UNIQUE("project_id","id"),
	CONSTRAINT "tags_project_category_name_unique" UNIQUE("project_id","category","normalized_name"),
	CONSTRAINT "tags_category_nonblank" CHECK (btrim("tags"."category") <> ''),
	CONSTRAINT "tags_name_nonblank" CHECK (btrim("tags"."name") <> ''),
	CONSTRAINT "tags_normalized_name_nonblank" CHECK (btrim("tags"."normalized_name") <> '')
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" uuid PRIMARY KEY NOT NULL,
	"external_key" text NOT NULL,
	"name" text NOT NULL,
	"identity_source" "identity_source" DEFAULT 'LOCAL' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "users_external_key_unique" UNIQUE("external_key")
);
--> statement-breakpoint
ALTER TABLE "audit_events" ADD CONSTRAINT "audit_events_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_events" ADD CONSTRAINT "audit_events_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_events" ADD CONSTRAINT "audit_events_change_set_fk" FOREIGN KEY ("project_id","change_set_id") REFERENCES "public"."change_sets"("project_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "change_sets" ADD CONSTRAINT "change_sets_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "change_sets" ADD CONSTRAINT "change_sets_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_dimension_values" ADD CONSTRAINT "project_dimension_values_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_dimension_values" ADD CONSTRAINT "project_dimension_values_dimension_fk" FOREIGN KEY ("project_id","dimension_id") REFERENCES "public"."project_dimensions"("project_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_dimensions" ADD CONSTRAINT "project_dimensions_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_mutation_requests" ADD CONSTRAINT "project_mutation_requests_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scope_item_revision_dimension_values" ADD CONSTRAINT "scope_item_revision_dimension_values_revision_fk" FOREIGN KEY ("project_id","scope_item_revision_id") REFERENCES "public"."scope_item_revisions"("project_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scope_item_revision_dimension_values" ADD CONSTRAINT "scope_item_revision_dimension_values_value_fk" FOREIGN KEY ("project_id","dimension_id","value_id") REFERENCES "public"."project_dimension_values"("project_id","dimension_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scope_item_revision_tags" ADD CONSTRAINT "scope_item_revision_tags_revision_fk" FOREIGN KEY ("project_id","scope_item_revision_id") REFERENCES "public"."scope_item_revisions"("project_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scope_item_revision_tags" ADD CONSTRAINT "scope_item_revision_tags_tag_fk" FOREIGN KEY ("project_id","tag_id") REFERENCES "public"."tags"("project_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scope_item_revisions" ADD CONSTRAINT "scope_item_revisions_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scope_item_revisions" ADD CONSTRAINT "scope_item_revisions_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scope_item_revisions" ADD CONSTRAINT "scope_item_revisions_scope_item_fk" FOREIGN KEY ("project_id","scope_item_id") REFERENCES "public"."scope_items"("project_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scope_item_revisions" ADD CONSTRAINT "scope_item_revisions_parent_fk" FOREIGN KEY ("project_id","parent_scope_item_id") REFERENCES "public"."scope_items"("project_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scope_item_revisions" ADD CONSTRAINT "scope_item_revisions_change_set_fk" FOREIGN KEY ("project_id","change_set_id") REFERENCES "public"."change_sets"("project_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scope_items" ADD CONSTRAINT "scope_items_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tags" ADD CONSTRAINT "tags_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "audit_events_project_sequence_index" ON "audit_events" USING btree ("project_id","project_sequence");--> statement-breakpoint
CREATE INDEX "change_sets_project_sequence_index" ON "change_sets" USING btree ("project_id","created_sequence");--> statement-breakpoint
CREATE UNIQUE INDEX "project_mutation_requests_request_id_unique" ON "project_mutation_requests" USING btree ("request_id");--> statement-breakpoint
CREATE INDEX "project_mutation_requests_sequence_index" ON "project_mutation_requests" USING btree ("project_id","committed_sequence");--> statement-breakpoint
CREATE INDEX "scope_item_revisions_as_of_index" ON "scope_item_revisions" USING btree ("project_id","project_sequence","scope_item_id");--> statement-breakpoint
CREATE INDEX "scope_items_project_lifecycle_index" ON "scope_items" USING btree ("project_id","lifecycle_state");--> statement-breakpoint
ALTER TABLE "scope_items" ADD CONSTRAINT "scope_items_current_revision_fk"
  FOREIGN KEY ("project_id", "current_revision_id")
  REFERENCES "scope_item_revisions" ("project_id", "id")
  ON DELETE RESTRICT
  DEFERRABLE INITIALLY DEFERRED;--> statement-breakpoint
CREATE FUNCTION "reject_immutable_row_change"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% rows are immutable', TG_TABLE_NAME USING ERRCODE = '55000';
END;
$$;--> statement-breakpoint
CREATE FUNCTION "protect_project_row"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'projects cannot be deleted' USING ERRCODE = '55000';
  END IF;

  IF NEW.id <> OLD.id OR NEW.created_by <> OLD.created_by OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'project identity and creation fields are immutable' USING ERRCODE = '55000';
  END IF;

  IF NEW.change_sequence <> OLD.change_sequence + 1 THEN
    RAISE EXCEPTION 'project change_sequence must increment by exactly one' USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE FUNCTION "protect_scope_item_row"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'scope_items cannot be deleted' USING ERRCODE = '55000';
  END IF;

  IF NEW.id <> OLD.id OR NEW.project_id <> OLD.project_id OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'scope item identity is immutable' USING ERRCODE = '55000';
  END IF;

  IF OLD.lifecycle_state = 'RETIRED' AND NEW.lifecycle_state <> 'RETIRED' THEN
    RAISE EXCEPTION 'scope item retirement is terminal' USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE FUNCTION "protect_change_set_row"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'change_sets cannot be deleted' USING ERRCODE = '55000';
  END IF;

  IF NEW.id <> OLD.id
    OR NEW.project_id <> OLD.project_id
    OR NEW.created_sequence <> OLD.created_sequence
    OR NEW.code IS DISTINCT FROM OLD.code
    OR NEW.reason_code <> OLD.reason_code
    OR NEW.internal_reason <> OLD.internal_reason
    OR NEW.customer_explanation IS DISTINCT FROM OLD.customer_explanation
    OR NEW.source_type <> OLD.source_type
    OR NEW.source_reference IS DISTINCT FROM OLD.source_reference
    OR NEW.created_by <> OLD.created_by
    OR NEW.actor_assurance <> OLD.actor_assurance
    OR NEW.created_at <> OLD.created_at
    OR OLD.closed_at IS NOT NULL
    OR NEW.closed_at IS NULL THEN
    RAISE EXCEPTION 'change set content is immutable; only one-way close is allowed'
      USING ERRCODE = '55000';
  END IF;

  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE FUNCTION "validate_scope_revision_sequence"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  current_sequence bigint;
BEGIN
  SELECT change_sequence INTO current_sequence FROM projects WHERE id = NEW.project_id;
  IF NEW.project_sequence <> current_sequence THEN
    RAISE EXCEPTION 'scope revision sequence % does not match committed project sequence %',
      NEW.project_sequence, current_sequence USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END;
$$;--> statement-breakpoint
CREATE FUNCTION "validate_scope_revision_pending_sequence"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  current_sequence bigint;
BEGIN
  SELECT change_sequence INTO current_sequence FROM projects WHERE id = NEW.project_id;
  IF NEW.project_sequence <> current_sequence + 1 THEN
    RAISE EXCEPTION 'new scope revision sequence % must be the pending project sequence %',
      NEW.project_sequence, current_sequence + 1 USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE FUNCTION "validate_mutation_receipt_sequence"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  current_sequence bigint;
BEGIN
  SELECT change_sequence INTO current_sequence FROM projects WHERE id = NEW.project_id;
  IF NEW.committed_sequence <> current_sequence THEN
    RAISE EXCEPTION 'mutation receipt sequence % does not match committed project sequence %',
      NEW.committed_sequence, current_sequence USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END;
$$;--> statement-breakpoint
CREATE FUNCTION "validate_mutation_receipt_pending_sequence"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  current_sequence bigint;
BEGIN
  SELECT change_sequence INTO current_sequence FROM projects WHERE id = NEW.project_id;
  IF NEW.committed_sequence = current_sequence + 1 THEN
    RETURN NEW;
  END IF;
  IF NEW.committed_sequence = 1 AND current_sequence = 1 AND NOT EXISTS (
    SELECT 1 FROM project_mutation_requests WHERE project_id = NEW.project_id
  ) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'mutation receipt sequence % is not the pending project sequence',
    NEW.committed_sequence USING ERRCODE = '23514';
END;
$$;--> statement-breakpoint
CREATE FUNCTION "validate_change_set_sequence"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  current_sequence bigint;
BEGIN
  SELECT change_sequence INTO current_sequence FROM projects WHERE id = NEW.project_id;
  IF NEW.created_sequence = current_sequence + 1 THEN
    RETURN NEW;
  END IF;
  IF NEW.created_sequence = 1 AND current_sequence = 1 AND NOT EXISTS (
    SELECT 1 FROM change_sets WHERE project_id = NEW.project_id
  ) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'change set sequence % is not the pending project sequence',
    NEW.created_sequence USING ERRCODE = '23514';
END;
$$;--> statement-breakpoint
CREATE FUNCTION "validate_change_set_committed_sequence"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  current_sequence bigint;
BEGIN
  SELECT change_sequence INTO current_sequence FROM projects WHERE id = NEW.project_id;
  IF NEW.created_sequence <> current_sequence THEN
    RAISE EXCEPTION 'change set sequence % does not match committed project sequence %',
      NEW.created_sequence, current_sequence USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END;
$$;--> statement-breakpoint
CREATE FUNCTION "validate_audit_event_sequence"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  current_sequence bigint;
BEGIN
  SELECT change_sequence INTO current_sequence FROM projects WHERE id = NEW.project_id;
  IF NEW.project_sequence = current_sequence + 1 THEN
    RETURN NEW;
  END IF;
  IF NEW.project_sequence = 1 AND current_sequence = 1 AND NOT EXISTS (
    SELECT 1 FROM audit_events WHERE project_id = NEW.project_id
  ) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'audit event sequence % is not the pending project sequence',
    NEW.project_sequence USING ERRCODE = '23514';
END;
$$;--> statement-breakpoint
CREATE FUNCTION "validate_audit_event_committed_sequence"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  current_sequence bigint;
BEGIN
  SELECT change_sequence INTO current_sequence FROM projects WHERE id = NEW.project_id;
  IF NEW.project_sequence <> current_sequence THEN
    RAISE EXCEPTION 'audit event sequence % does not match committed project sequence %',
      NEW.project_sequence, current_sequence USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END;
$$;--> statement-breakpoint
CREATE FUNCTION "validate_current_scope_state"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  affected_project_id uuid;
BEGIN
  affected_project_id := COALESCE(NEW.project_id, OLD.project_id);

  IF EXISTS (
    SELECT 1
    FROM scope_items item
    LEFT JOIN scope_item_revisions revision
      ON revision.project_id = item.project_id
      AND revision.id = item.current_revision_id
      AND revision.scope_item_id = item.id
    WHERE item.project_id = affected_project_id
      AND (
        revision.id IS NULL
        OR revision.lifecycle_state <> item.lifecycle_state
        OR revision.project_sequence > (
          SELECT change_sequence FROM projects WHERE id = affected_project_id
        )
      )
  ) THEN
    RAISE EXCEPTION 'scope current pointer, lifecycle mirror, or sequence is inconsistent'
      USING ERRCODE = '23514';
  END IF;

  IF (
    SELECT count(*)
    FROM scope_items item
    JOIN scope_item_revisions revision
      ON revision.project_id = item.project_id
      AND revision.id = item.current_revision_id
    WHERE item.project_id = affected_project_id
      AND item.lifecycle_state = 'ACTIVE'
      AND revision.parent_scope_item_id IS NULL
  ) > 1 THEN
    RAISE EXCEPTION 'a project may have at most one active scope root' USING ERRCODE = '23514';
  END IF;

  IF EXISTS (
    WITH RECURSIVE current_nodes AS (
      SELECT item.id AS scope_item_id, revision.parent_scope_item_id
      FROM scope_items item
      JOIN scope_item_revisions revision
        ON revision.project_id = item.project_id
        AND revision.id = item.current_revision_id
      WHERE item.project_id = affected_project_id
    ), walk AS (
      SELECT
        scope_item_id AS origin_id,
        parent_scope_item_id AS next_id,
        ARRAY[scope_item_id]::uuid[] AS path,
        false AS is_cycle
      FROM current_nodes
      UNION ALL
      SELECT
        walk.origin_id,
        parent.parent_scope_item_id,
        walk.path || walk.next_id,
        walk.next_id = ANY(walk.path)
      FROM walk
      JOIN current_nodes parent ON parent.scope_item_id = walk.next_id
      WHERE walk.next_id IS NOT NULL AND NOT walk.is_cycle
    )
    SELECT 1 FROM walk WHERE is_cycle
  ) THEN
    RAISE EXCEPTION 'scope hierarchy cycle detected' USING ERRCODE = '23514';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM scope_items child
    JOIN scope_item_revisions child_revision
      ON child_revision.project_id = child.project_id
      AND child_revision.id = child.current_revision_id
    JOIN scope_items parent
      ON parent.project_id = child.project_id
      AND parent.id = child_revision.parent_scope_item_id
    JOIN scope_item_revisions parent_revision
      ON parent_revision.project_id = parent.project_id
      AND parent_revision.id = parent.current_revision_id
    WHERE child.project_id = affected_project_id
      AND child.lifecycle_state = 'ACTIVE'
      AND (
        parent.lifecycle_state = 'RETIRED'
        OR parent_revision.node_type <> 'GROUP'
      )
  ) THEN
    RAISE EXCEPTION 'an active item must have an active GROUP parent' USING ERRCODE = '23514';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM scope_items parent
    JOIN scope_item_revisions parent_revision
      ON parent_revision.project_id = parent.project_id
      AND parent_revision.id = parent.current_revision_id
    JOIN scope_items child ON child.project_id = parent.project_id
    JOIN scope_item_revisions child_revision
      ON child_revision.project_id = child.project_id
      AND child_revision.id = child.current_revision_id
      AND child_revision.parent_scope_item_id = parent.id
    WHERE parent.project_id = affected_project_id
      AND parent_revision.node_type = 'WORK_PACKAGE'
  ) THEN
    RAISE EXCEPTION 'a WORK_PACKAGE must remain a leaf' USING ERRCODE = '23514';
  END IF;

  RETURN NULL;
END;
$$;--> statement-breakpoint
CREATE FUNCTION "validate_single_value_dimension"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM project_dimensions dimension
    WHERE dimension.project_id = NEW.project_id
      AND dimension.id = NEW.dimension_id
      AND NOT dimension.is_multi_value
  ) AND EXISTS (
    SELECT 1
    FROM scope_item_revision_dimension_values existing
    WHERE existing.project_id = NEW.project_id
      AND existing.scope_item_revision_id = NEW.scope_item_revision_id
      AND existing.dimension_id = NEW.dimension_id
      AND existing.value_id <> NEW.value_id
  ) THEN
    RAISE EXCEPTION 'single-value dimension has more than one selected value'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "projects_protect" BEFORE UPDATE OR DELETE ON "projects"
  FOR EACH ROW EXECUTE FUNCTION "protect_project_row"();--> statement-breakpoint
CREATE TRIGGER "scope_items_protect" BEFORE UPDATE OR DELETE ON "scope_items"
  FOR EACH ROW EXECUTE FUNCTION "protect_scope_item_row"();--> statement-breakpoint
CREATE TRIGGER "change_sets_protect" BEFORE UPDATE OR DELETE ON "change_sets"
  FOR EACH ROW EXECUTE FUNCTION "protect_change_set_row"();--> statement-breakpoint
CREATE TRIGGER "users_immutable" BEFORE UPDATE OR DELETE ON "users"
  FOR EACH ROW EXECUTE FUNCTION "reject_immutable_row_change"();--> statement-breakpoint
CREATE TRIGGER "scope_item_revisions_immutable" BEFORE UPDATE OR DELETE ON "scope_item_revisions"
  FOR EACH ROW EXECUTE FUNCTION "reject_immutable_row_change"();--> statement-breakpoint
CREATE TRIGGER "scope_item_revision_tags_immutable" BEFORE UPDATE OR DELETE ON "scope_item_revision_tags"
  FOR EACH ROW EXECUTE FUNCTION "reject_immutable_row_change"();--> statement-breakpoint
CREATE TRIGGER "scope_item_revision_dimension_values_immutable" BEFORE UPDATE OR DELETE ON "scope_item_revision_dimension_values"
  FOR EACH ROW EXECUTE FUNCTION "reject_immutable_row_change"();--> statement-breakpoint
CREATE TRIGGER "tags_immutable" BEFORE UPDATE OR DELETE ON "tags"
  FOR EACH ROW EXECUTE FUNCTION "reject_immutable_row_change"();--> statement-breakpoint
CREATE TRIGGER "project_dimensions_immutable" BEFORE UPDATE OR DELETE ON "project_dimensions"
  FOR EACH ROW EXECUTE FUNCTION "reject_immutable_row_change"();--> statement-breakpoint
CREATE TRIGGER "project_dimension_values_immutable" BEFORE UPDATE OR DELETE ON "project_dimension_values"
  FOR EACH ROW EXECUTE FUNCTION "reject_immutable_row_change"();--> statement-breakpoint
CREATE TRIGGER "audit_events_immutable" BEFORE UPDATE OR DELETE ON "audit_events"
  FOR EACH ROW EXECUTE FUNCTION "reject_immutable_row_change"();--> statement-breakpoint
CREATE TRIGGER "project_mutation_requests_immutable" BEFORE UPDATE OR DELETE ON "project_mutation_requests"
  FOR EACH ROW EXECUTE FUNCTION "reject_immutable_row_change"();--> statement-breakpoint
CREATE TRIGGER "scope_revision_pending_sequence_valid"
  BEFORE INSERT ON "scope_item_revisions"
  FOR EACH ROW EXECUTE FUNCTION "validate_scope_revision_pending_sequence"();--> statement-breakpoint
CREATE TRIGGER "mutation_receipt_pending_sequence_valid"
  BEFORE INSERT ON "project_mutation_requests"
  FOR EACH ROW EXECUTE FUNCTION "validate_mutation_receipt_pending_sequence"();--> statement-breakpoint
CREATE TRIGGER "change_set_pending_sequence_valid"
  BEFORE INSERT ON "change_sets"
  FOR EACH ROW EXECUTE FUNCTION "validate_change_set_sequence"();--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "change_set_committed_sequence_valid"
  AFTER INSERT ON "change_sets"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION "validate_change_set_committed_sequence"();--> statement-breakpoint
CREATE TRIGGER "audit_event_pending_sequence_valid"
  BEFORE INSERT ON "audit_events"
  FOR EACH ROW EXECUTE FUNCTION "validate_audit_event_sequence"();--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "audit_event_committed_sequence_valid"
  AFTER INSERT ON "audit_events"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION "validate_audit_event_committed_sequence"();--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "scope_revision_sequence_valid"
  AFTER INSERT ON "scope_item_revisions"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION "validate_scope_revision_sequence"();--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "mutation_receipt_sequence_valid"
  AFTER INSERT ON "project_mutation_requests"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION "validate_mutation_receipt_sequence"();--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "scope_current_state_valid"
  AFTER INSERT OR UPDATE ON "scope_items"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION "validate_current_scope_state"();--> statement-breakpoint
CREATE TRIGGER "single_value_dimension_valid"
  BEFORE INSERT ON "scope_item_revision_dimension_values"
  FOR EACH ROW EXECUTE FUNCTION "validate_single_value_dimension"();
