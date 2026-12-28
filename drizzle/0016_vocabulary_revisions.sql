-- ADR-059. The migrator applies the backfill and guards atomically.
CREATE TABLE "project_dimension_value_revisions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"project_id" uuid NOT NULL,
	"dimension_value_id" uuid NOT NULL,
	"change_sequence" bigint NOT NULL,
	"change_set_id" uuid NOT NULL,
	"label" text NOT NULL,
	"lifecycle_state" "lifecycle_state" NOT NULL,
	"created_by" uuid NOT NULL,
	"actor_assurance" "actor_assurance" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "project_dimension_value_revisions_entry_revision_unique" UNIQUE("project_id","dimension_value_id","id"),
	CONSTRAINT "project_dimension_value_revisions_sequence_unique" UNIQUE("project_id","dimension_value_id","change_sequence"),
	CONSTRAINT "project_dimension_value_revisions_sequence_positive" CHECK ("project_dimension_value_revisions"."change_sequence" > 0),
	CONSTRAINT "project_dimension_value_revisions_value_nonblank" CHECK (btrim("project_dimension_value_revisions"."label") <> '')
);
--> statement-breakpoint
CREATE TABLE "resource_type_revisions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"project_id" uuid NOT NULL,
	"resource_type_id" uuid NOT NULL,
	"change_sequence" bigint NOT NULL,
	"change_set_id" uuid NOT NULL,
	"name" text NOT NULL,
	"lifecycle_state" "lifecycle_state" NOT NULL,
	"created_by" uuid NOT NULL,
	"actor_assurance" "actor_assurance" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "resource_type_revisions_entry_revision_unique" UNIQUE("project_id","resource_type_id","id"),
	CONSTRAINT "resource_type_revisions_sequence_unique" UNIQUE("project_id","resource_type_id","change_sequence"),
	CONSTRAINT "resource_type_revisions_sequence_positive" CHECK ("resource_type_revisions"."change_sequence" > 0),
	CONSTRAINT "resource_type_revisions_value_nonblank" CHECK (btrim("resource_type_revisions"."name") <> '')
);
--> statement-breakpoint
CREATE TABLE "tag_revisions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"project_id" uuid NOT NULL,
	"tag_id" uuid NOT NULL,
	"change_sequence" bigint NOT NULL,
	"change_set_id" uuid NOT NULL,
	"name" text NOT NULL,
	"normalized_name" text NOT NULL,
	"lifecycle_state" "lifecycle_state" NOT NULL,
	"created_by" uuid NOT NULL,
	"actor_assurance" "actor_assurance" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tag_revisions_entry_revision_unique" UNIQUE("project_id","tag_id","id"),
	CONSTRAINT "tag_revisions_sequence_unique" UNIQUE("project_id","tag_id","change_sequence"),
	CONSTRAINT "tag_revisions_sequence_positive" CHECK ("tag_revisions"."change_sequence" > 0),
	CONSTRAINT "tag_revisions_value_nonblank" CHECK (btrim("tag_revisions"."name") <> '')
);
--> statement-breakpoint
ALTER TABLE "project_dimension_values" ADD COLUMN "original_label" text;--> statement-breakpoint
ALTER TABLE "project_dimension_values" ADD COLUMN "lifecycle_state" "lifecycle_state" DEFAULT 'ACTIVE' NOT NULL;--> statement-breakpoint
ALTER TABLE "project_dimension_values" ADD COLUMN "current_revision_id" uuid;--> statement-breakpoint
ALTER TABLE "tags" ADD COLUMN "original_name" text;--> statement-breakpoint
ALTER TABLE "tags" ADD COLUMN "lifecycle_state" "lifecycle_state" DEFAULT 'ACTIVE' NOT NULL;--> statement-breakpoint
ALTER TABLE "tags" ADD COLUMN "current_revision_id" uuid;--> statement-breakpoint
ALTER TABLE "resource_types" ADD COLUMN "original_name" text;--> statement-breakpoint
ALTER TABLE "resource_types" ADD COLUMN "lifecycle_state" "lifecycle_state" DEFAULT 'ACTIVE' NOT NULL;--> statement-breakpoint
ALTER TABLE "resource_types" ADD COLUMN "current_revision_id" uuid;--> statement-breakpoint
ALTER TABLE "project_dimension_value_revisions" ADD CONSTRAINT "project_dimension_value_revisions_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_dimension_value_revisions" ADD CONSTRAINT "project_dimension_value_revisions_entry_fk" FOREIGN KEY ("project_id","dimension_value_id") REFERENCES "public"."project_dimension_values"("project_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_dimension_value_revisions" ADD CONSTRAINT "project_dimension_value_revisions_change_set_fk" FOREIGN KEY ("project_id","change_set_id") REFERENCES "public"."change_sets"("project_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "resource_type_revisions" ADD CONSTRAINT "resource_type_revisions_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "resource_type_revisions" ADD CONSTRAINT "resource_type_revisions_entry_fk" FOREIGN KEY ("project_id","resource_type_id") REFERENCES "public"."resource_types"("project_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "resource_type_revisions" ADD CONSTRAINT "resource_type_revisions_change_set_fk" FOREIGN KEY ("project_id","change_set_id") REFERENCES "public"."change_sets"("project_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tag_revisions" ADD CONSTRAINT "tag_revisions_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tag_revisions" ADD CONSTRAINT "tag_revisions_entry_fk" FOREIGN KEY ("project_id","tag_id") REFERENCES "public"."tags"("project_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tag_revisions" ADD CONSTRAINT "tag_revisions_change_set_fk" FOREIGN KEY ("project_id","change_set_id") REFERENCES "public"."change_sets"("project_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "project_dimension_value_revisions_sequence_index" ON "project_dimension_value_revisions" USING btree ("project_id","change_sequence");--> statement-breakpoint
CREATE INDEX "resource_type_revisions_sequence_index" ON "resource_type_revisions" USING btree ("project_id","change_sequence");--> statement-breakpoint
CREATE INDEX "tag_revisions_sequence_index" ON "tag_revisions" USING btree ("project_id","change_sequence");
--> statement-breakpoint
CREATE FUNCTION validate_vocabulary_pending_sequence() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE current_sequence bigint;
BEGIN
  SELECT change_sequence INTO current_sequence FROM public.projects WHERE id = NEW.project_id;
  IF NEW.change_sequence IS DISTINCT FROM current_sequence + 1 THEN
    RAISE EXCEPTION 'vocabulary revision must use the pending sequence' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

--> statement-breakpoint
ALTER TABLE tags DISABLE TRIGGER tags_immutable;
--> statement-breakpoint
UPDATE tags SET original_name = name;
--> statement-breakpoint
ALTER TABLE tags ENABLE TRIGGER tags_immutable;
--> statement-breakpoint
ALTER TABLE tags ALTER COLUMN original_name SET NOT NULL;
--> statement-breakpoint
ALTER TABLE tags ADD CONSTRAINT tags_current_revision_fk
  FOREIGN KEY (project_id, id, current_revision_id) REFERENCES tag_revisions(project_id, tag_id, id)
  ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED;
--> statement-breakpoint
CREATE FUNCTION initialize_tags_original() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.lifecycle_state <> 'ACTIVE' OR NEW.current_revision_id IS NOT NULL THEN
    RAISE EXCEPTION 'vocabulary must be inserted active and unrevised' USING ERRCODE = '23514';
  END IF;
  NEW.original_name := NEW.name;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER tags_original BEFORE INSERT ON tags
  FOR EACH ROW EXECUTE FUNCTION initialize_tags_original();
--> statement-breakpoint
CREATE FUNCTION protect_tags_row() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE revision public.tag_revisions%ROWTYPE; pending_sequence bigint;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF public.project_purge_authorized(OLD.project_id) THEN RETURN OLD; END IF;
    RAISE EXCEPTION 'vocabulary cannot be deleted' USING ERRCODE = '55000';
  END IF;
  IF OLD.lifecycle_state = 'RETIRED' THEN
    RAISE EXCEPTION 'vocabulary retirement is terminal' USING ERRCODE = '55000';
  END IF;
  IF (to_jsonb(NEW) - ARRAY['name','normalized_name','lifecycle_state','current_revision_id'])
    IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['name','normalized_name','lifecycle_state','current_revision_id']) THEN
    RAISE EXCEPTION 'vocabulary identity and originals are immutable' USING ERRCODE = '55000';
  END IF;
  IF NEW.current_revision_id IS NOT DISTINCT FROM OLD.current_revision_id THEN
    RAISE EXCEPTION 'vocabulary updates need a new revision' USING ERRCODE = '55000';
  END IF;
  SELECT change_sequence + 1 INTO pending_sequence FROM public.projects WHERE id = NEW.project_id;
  SELECT * INTO revision FROM public.tag_revisions WHERE project_id = NEW.project_id AND tag_id = NEW.id AND id = NEW.current_revision_id;
  IF NOT FOUND OR NEW.current_revision_id IS NOT DISTINCT FROM OLD.current_revision_id
    OR revision.change_sequence <> pending_sequence
    OR revision.name IS DISTINCT FROM NEW.name
    OR revision.normalized_name IS DISTINCT FROM NEW.normalized_name
    OR revision.lifecycle_state IS DISTINCT FROM NEW.lifecycle_state THEN
    RAISE EXCEPTION 'vocabulary mirror must match a new pending revision' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
DROP TRIGGER tags_immutable ON tags;
--> statement-breakpoint
CREATE TRIGGER tags_guard BEFORE UPDATE OR DELETE ON tags
  FOR EACH ROW EXECUTE FUNCTION protect_tags_row();
--> statement-breakpoint
CREATE TRIGGER tag_revisions_immutable BEFORE UPDATE OR DELETE ON tag_revisions
  FOR EACH ROW EXECUTE FUNCTION reject_immutable_row_change();
--> statement-breakpoint
CREATE FUNCTION validate_tag_revisions_commit() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE committed_sequence bigint; current_id uuid;
BEGIN
  SELECT change_sequence INTO committed_sequence FROM public.projects WHERE id = NEW.project_id;
  SELECT current_revision_id INTO current_id FROM public.tags WHERE project_id = NEW.project_id AND id = NEW.tag_id;
  IF NEW.change_sequence IS DISTINCT FROM committed_sequence OR current_id IS DISTINCT FROM NEW.id THEN
    RAISE EXCEPTION 'vocabulary revision must be current at its committed sequence' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER tag_revisions_committed AFTER INSERT ON tag_revisions
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION validate_tag_revisions_commit();
--> statement-breakpoint
CREATE TRIGGER tag_revisions_pending BEFORE INSERT ON tag_revisions
  FOR EACH ROW EXECUTE FUNCTION validate_vocabulary_pending_sequence();

--> statement-breakpoint
ALTER TABLE project_dimension_values DISABLE TRIGGER project_dimension_values_immutable;
--> statement-breakpoint
UPDATE project_dimension_values SET original_label = label;
--> statement-breakpoint
ALTER TABLE project_dimension_values ENABLE TRIGGER project_dimension_values_immutable;
--> statement-breakpoint
ALTER TABLE project_dimension_values ALTER COLUMN original_label SET NOT NULL;
--> statement-breakpoint
ALTER TABLE project_dimension_values ADD CONSTRAINT project_dimension_values_current_revision_fk
  FOREIGN KEY (project_id, id, current_revision_id) REFERENCES project_dimension_value_revisions(project_id, dimension_value_id, id)
  ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED;
--> statement-breakpoint
CREATE FUNCTION initialize_project_dimension_values_original() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.lifecycle_state <> 'ACTIVE' OR NEW.current_revision_id IS NOT NULL THEN
    RAISE EXCEPTION 'vocabulary must be inserted active and unrevised' USING ERRCODE = '23514';
  END IF;
  NEW.original_label := NEW.label;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER project_dimension_values_original BEFORE INSERT ON project_dimension_values
  FOR EACH ROW EXECUTE FUNCTION initialize_project_dimension_values_original();
--> statement-breakpoint
CREATE FUNCTION protect_project_dimension_values_row() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE revision public.project_dimension_value_revisions%ROWTYPE; pending_sequence bigint;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF public.project_purge_authorized(OLD.project_id) THEN RETURN OLD; END IF;
    RAISE EXCEPTION 'vocabulary cannot be deleted' USING ERRCODE = '55000';
  END IF;
  IF OLD.lifecycle_state = 'RETIRED' THEN
    RAISE EXCEPTION 'vocabulary retirement is terminal' USING ERRCODE = '55000';
  END IF;
  IF (to_jsonb(NEW) - ARRAY['label','lifecycle_state','current_revision_id'])
    IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['label','lifecycle_state','current_revision_id']) THEN
    RAISE EXCEPTION 'vocabulary identity and originals are immutable' USING ERRCODE = '55000';
  END IF;
  IF NEW.current_revision_id IS NOT DISTINCT FROM OLD.current_revision_id THEN
    RAISE EXCEPTION 'vocabulary updates need a new revision' USING ERRCODE = '55000';
  END IF;
  SELECT change_sequence + 1 INTO pending_sequence FROM public.projects WHERE id = NEW.project_id;
  SELECT * INTO revision FROM public.project_dimension_value_revisions WHERE project_id = NEW.project_id AND dimension_value_id = NEW.id AND id = NEW.current_revision_id;
  IF NOT FOUND OR NEW.current_revision_id IS NOT DISTINCT FROM OLD.current_revision_id
    OR revision.change_sequence <> pending_sequence
    OR revision.label IS DISTINCT FROM NEW.label
    
    OR revision.lifecycle_state IS DISTINCT FROM NEW.lifecycle_state THEN
    RAISE EXCEPTION 'vocabulary mirror must match a new pending revision' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
DROP TRIGGER project_dimension_values_immutable ON project_dimension_values;
--> statement-breakpoint
CREATE TRIGGER project_dimension_values_guard BEFORE UPDATE OR DELETE ON project_dimension_values
  FOR EACH ROW EXECUTE FUNCTION protect_project_dimension_values_row();
--> statement-breakpoint
CREATE TRIGGER project_dimension_value_revisions_immutable BEFORE UPDATE OR DELETE ON project_dimension_value_revisions
  FOR EACH ROW EXECUTE FUNCTION reject_immutable_row_change();
--> statement-breakpoint
CREATE FUNCTION validate_project_dimension_value_revisions_commit() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE committed_sequence bigint; current_id uuid;
BEGIN
  SELECT change_sequence INTO committed_sequence FROM public.projects WHERE id = NEW.project_id;
  SELECT current_revision_id INTO current_id FROM public.project_dimension_values WHERE project_id = NEW.project_id AND id = NEW.dimension_value_id;
  IF NEW.change_sequence IS DISTINCT FROM committed_sequence OR current_id IS DISTINCT FROM NEW.id THEN
    RAISE EXCEPTION 'vocabulary revision must be current at its committed sequence' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER project_dimension_value_revisions_committed AFTER INSERT ON project_dimension_value_revisions
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION validate_project_dimension_value_revisions_commit();
--> statement-breakpoint
CREATE TRIGGER project_dimension_value_revisions_pending BEFORE INSERT ON project_dimension_value_revisions
  FOR EACH ROW EXECUTE FUNCTION validate_vocabulary_pending_sequence();

--> statement-breakpoint
ALTER TABLE resource_types DISABLE TRIGGER resource_types_immutable;
--> statement-breakpoint
UPDATE resource_types SET original_name = name;
--> statement-breakpoint
ALTER TABLE resource_types ENABLE TRIGGER resource_types_immutable;
--> statement-breakpoint
ALTER TABLE resource_types ALTER COLUMN original_name SET NOT NULL;
--> statement-breakpoint
ALTER TABLE resource_types ADD CONSTRAINT resource_types_current_revision_fk
  FOREIGN KEY (project_id, id, current_revision_id) REFERENCES resource_type_revisions(project_id, resource_type_id, id)
  ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED;
--> statement-breakpoint
CREATE FUNCTION initialize_resource_types_original() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.lifecycle_state <> 'ACTIVE' OR NEW.current_revision_id IS NOT NULL THEN
    RAISE EXCEPTION 'vocabulary must be inserted active and unrevised' USING ERRCODE = '23514';
  END IF;
  NEW.original_name := NEW.name;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER resource_types_original BEFORE INSERT ON resource_types
  FOR EACH ROW EXECUTE FUNCTION initialize_resource_types_original();
--> statement-breakpoint
CREATE FUNCTION protect_resource_types_row() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE revision public.resource_type_revisions%ROWTYPE; pending_sequence bigint;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF public.project_purge_authorized(OLD.project_id) THEN RETURN OLD; END IF;
    RAISE EXCEPTION 'vocabulary cannot be deleted' USING ERRCODE = '55000';
  END IF;
  IF OLD.lifecycle_state = 'RETIRED' THEN
    RAISE EXCEPTION 'vocabulary retirement is terminal' USING ERRCODE = '55000';
  END IF;
  IF (to_jsonb(NEW) - ARRAY['name','lifecycle_state','current_revision_id'])
    IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['name','lifecycle_state','current_revision_id']) THEN
    RAISE EXCEPTION 'vocabulary identity and originals are immutable' USING ERRCODE = '55000';
  END IF;
  IF NEW.current_revision_id IS NOT DISTINCT FROM OLD.current_revision_id THEN
    RAISE EXCEPTION 'vocabulary updates need a new revision' USING ERRCODE = '55000';
  END IF;
  SELECT change_sequence + 1 INTO pending_sequence FROM public.projects WHERE id = NEW.project_id;
  SELECT * INTO revision FROM public.resource_type_revisions WHERE project_id = NEW.project_id AND resource_type_id = NEW.id AND id = NEW.current_revision_id;
  IF NOT FOUND OR NEW.current_revision_id IS NOT DISTINCT FROM OLD.current_revision_id
    OR revision.change_sequence <> pending_sequence
    OR revision.name IS DISTINCT FROM NEW.name
    
    OR revision.lifecycle_state IS DISTINCT FROM NEW.lifecycle_state THEN
    RAISE EXCEPTION 'vocabulary mirror must match a new pending revision' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
DROP TRIGGER resource_types_immutable ON resource_types;
--> statement-breakpoint
CREATE TRIGGER resource_types_guard BEFORE UPDATE OR DELETE ON resource_types
  FOR EACH ROW EXECUTE FUNCTION protect_resource_types_row();
--> statement-breakpoint
CREATE TRIGGER resource_type_revisions_immutable BEFORE UPDATE OR DELETE ON resource_type_revisions
  FOR EACH ROW EXECUTE FUNCTION reject_immutable_row_change();
--> statement-breakpoint
CREATE FUNCTION validate_resource_type_revisions_commit() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE committed_sequence bigint; current_id uuid;
BEGIN
  SELECT change_sequence INTO committed_sequence FROM public.projects WHERE id = NEW.project_id;
  SELECT current_revision_id INTO current_id FROM public.resource_types WHERE project_id = NEW.project_id AND id = NEW.resource_type_id;
  IF NEW.change_sequence IS DISTINCT FROM committed_sequence OR current_id IS DISTINCT FROM NEW.id THEN
    RAISE EXCEPTION 'vocabulary revision must be current at its committed sequence' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER resource_type_revisions_committed AFTER INSERT ON resource_type_revisions
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION validate_resource_type_revisions_commit();
--> statement-breakpoint
CREATE TRIGGER resource_type_revisions_pending BEFORE INSERT ON resource_type_revisions
  FOR EACH ROW EXECUTE FUNCTION validate_vocabulary_pending_sequence();

--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.admin_purge_project(p_purge_id uuid, p_project_id uuid, p_confirm_code text,
  p_expected_sequence bigint, p_expected_counts jsonb,
  p_backup_filename text, p_backup_bytes bigint, p_backup_sha256 text,
  p_actor_user_id uuid, p_source_revision text) RETURNS jsonb
LANGUAGE plpgsql STRICT SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  target public.projects%ROWTYPE;
  table_names constant text[] := ARRAY['audit_events','baseline_estimate_revisions','baseline_membership_seals','baseline_phase_revisions','baseline_scope_item_revisions','baselines','change_sets','estimate_components','estimate_revision_lookup_versions','estimate_revisions','estimates','legacy_import_rows','legacy_imports','legacy_source_mappings','phase_allocations','phase_revisions','phases','project_dimension_value_revisions','project_dimension_values','project_dimensions','project_mutation_requests','resource_type_revisions','resource_types','scope_item_revision_dimension_values','scope_item_revision_resource_assignments','scope_item_revision_tags','scope_item_revisions','scope_items','tag_revisions','tags'];
  actual_counts jsonb := '{}'::jsonb;
  deleted_counts jsonb := '{}'::jsonb;
  relation record;
  actual_count bigint;
  stable_count bigint;
  revision_count bigint;
  actor_name text;
BEGIN
  SELECT * INTO target FROM public.projects WHERE id = p_project_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'PURGE_NOT_FOUND' USING ERRCODE = 'P1003'; END IF;
  IF target.hidden IS DISTINCT FROM true THEN RAISE EXCEPTION 'PURGE_NOT_HIDDEN' USING ERRCODE = 'P1004'; END IF;
  IF target.code IS DISTINCT FROM p_confirm_code THEN RAISE EXCEPTION 'PURGE_CODE_MISMATCH' USING ERRCODE = 'P1005'; END IF;
  IF target.change_sequence IS DISTINCT FROM p_expected_sequence THEN RAISE EXCEPTION 'PURGE_STATE_CHANGED' USING ERRCODE = 'P1006'; END IF;
  IF jsonb_typeof(p_expected_counts) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'PURGE_STATE_CHANGED' USING ERRCODE = 'P1006';
  END IF;
  IF (SELECT array_agg(key ORDER BY key COLLATE "C") FROM jsonb_object_keys(p_expected_counts) AS keys(key)) IS DISTINCT FROM table_names THEN
    RAISE EXCEPTION 'PURGE_STATE_CHANGED' USING ERRCODE = 'P1006';
  END IF;
  -- Identifiers come exclusively from the catalog. Caller JSON keys never become SQL.
  FOR relation IN SELECT n.nspname, c.relname FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind IN ('r','p') AND c.relname = ANY(table_names)
  LOOP
    EXECUTE format('SELECT count(*) FROM %I.%I WHERE project_id = $1', relation.nspname, relation.relname)
      INTO actual_count USING p_project_id;
    actual_counts := actual_counts || jsonb_build_object(relation.relname, actual_count);
  END LOOP;
  IF actual_counts IS DISTINCT FROM p_expected_counts THEN
    RAISE EXCEPTION 'PURGE_STATE_CHANGED' USING ERRCODE = 'P1006';
  END IF;
  IF p_backup_filename !~ '^scopedelta-[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}-[0-9]{2}-[0-9]{2}-[0-9]{3}Z-[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.dump$'
    OR p_backup_bytes <= 0 OR p_backup_sha256 !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'PURGE_INVALID_BACKUP' USING ERRCODE = 'P1007';
  END IF;
  SELECT name INTO STRICT actor_name FROM public.users WHERE id = p_actor_user_id;
  INSERT INTO public.admin_project_purges(id, project_id, project_code, project_name, project_created_at,
    final_change_sequence, row_counts, backup_filename, backup_bytes, backup_sha256, actor_user_id,
    actor_name, actor_assurance, source_revision, transaction_id, purged_at)
  VALUES (p_purge_id, target.id, target.code, target.name, target.created_at, target.change_sequence,
    actual_counts, p_backup_filename, p_backup_bytes, p_backup_sha256, p_actor_user_id,
    actor_name, 'LOCAL_UNVERIFIED', p_source_revision, pg_current_xact_id(), transaction_timestamp());
  WITH deleted AS (DELETE FROM public.baseline_scope_item_revisions WHERE project_id = p_project_id RETURNING 1)
    SELECT count(*) INTO actual_count FROM deleted;
  deleted_counts := deleted_counts || jsonb_build_object('baseline_scope_item_revisions', actual_count);
  WITH deleted AS (DELETE FROM public.baseline_estimate_revisions WHERE project_id = p_project_id RETURNING 1)
    SELECT count(*) INTO actual_count FROM deleted;
  deleted_counts := deleted_counts || jsonb_build_object('baseline_estimate_revisions', actual_count);
  WITH deleted AS (DELETE FROM public.baseline_phase_revisions WHERE project_id = p_project_id RETURNING 1)
    SELECT count(*) INTO actual_count FROM deleted;
  deleted_counts := deleted_counts || jsonb_build_object('baseline_phase_revisions', actual_count);
  WITH deleted AS (DELETE FROM public.baseline_membership_seals WHERE project_id = p_project_id RETURNING 1)
    SELECT count(*) INTO actual_count FROM deleted;
  deleted_counts := deleted_counts || jsonb_build_object('baseline_membership_seals', actual_count);
  WITH deleted AS (DELETE FROM public.baselines WHERE project_id = p_project_id RETURNING 1)
    SELECT count(*) INTO actual_count FROM deleted;
  deleted_counts := deleted_counts || jsonb_build_object('baselines', actual_count);
  WITH deleted AS (DELETE FROM public.legacy_import_rows WHERE project_id = p_project_id RETURNING 1)
    SELECT count(*) INTO actual_count FROM deleted;
  deleted_counts := deleted_counts || jsonb_build_object('legacy_import_rows', actual_count);
  WITH deleted AS (DELETE FROM public.legacy_source_mappings WHERE project_id = p_project_id RETURNING 1)
    SELECT count(*) INTO actual_count FROM deleted;
  deleted_counts := deleted_counts || jsonb_build_object('legacy_source_mappings', actual_count);
  WITH deleted AS (DELETE FROM public.legacy_imports WHERE project_id = p_project_id RETURNING 1)
    SELECT count(*) INTO actual_count FROM deleted;
  deleted_counts := deleted_counts || jsonb_build_object('legacy_imports', actual_count);
  WITH deleted AS (DELETE FROM public.scope_item_revision_tags WHERE project_id = p_project_id RETURNING 1)
    SELECT count(*) INTO actual_count FROM deleted;
  deleted_counts := deleted_counts || jsonb_build_object('scope_item_revision_tags', actual_count);
  WITH deleted AS (DELETE FROM public.scope_item_revision_dimension_values WHERE project_id = p_project_id RETURNING 1)
    SELECT count(*) INTO actual_count FROM deleted;
  deleted_counts := deleted_counts || jsonb_build_object('scope_item_revision_dimension_values', actual_count);
  WITH deleted AS (DELETE FROM public.scope_item_revision_resource_assignments WHERE project_id = p_project_id RETURNING 1)
    SELECT count(*) INTO actual_count FROM deleted;
  deleted_counts := deleted_counts || jsonb_build_object('scope_item_revision_resource_assignments', actual_count);
  WITH deleted AS (DELETE FROM public.estimate_components WHERE project_id = p_project_id RETURNING 1)
    SELECT count(*) INTO actual_count FROM deleted;
  deleted_counts := deleted_counts || jsonb_build_object('estimate_components', actual_count);
  WITH deleted AS (DELETE FROM public.estimate_revision_lookup_versions WHERE project_id = p_project_id RETURNING 1)
    SELECT count(*) INTO actual_count FROM deleted;
  deleted_counts := deleted_counts || jsonb_build_object('estimate_revision_lookup_versions', actual_count);
  WITH deleted AS (DELETE FROM public.phase_allocations WHERE project_id = p_project_id RETURNING 1)
    SELECT count(*) INTO actual_count FROM deleted;
  deleted_counts := deleted_counts || jsonb_build_object('phase_allocations', actual_count);
  -- Current-pointer cycles must disappear within one statement. RESTRICT stays on;
  -- its checks see both sides removed at statement end. Counts come from RETURNING.
  WITH stable_rows AS (DELETE FROM public.estimates WHERE project_id = p_project_id RETURNING 1),
       revision_rows AS (DELETE FROM public.estimate_revisions WHERE project_id = p_project_id RETURNING 1)
    SELECT (SELECT count(*) FROM stable_rows), (SELECT count(*) FROM revision_rows) INTO stable_count, revision_count;
  deleted_counts := deleted_counts || jsonb_build_object('estimates', stable_count, 'estimate_revisions', revision_count);
  WITH stable_rows AS (DELETE FROM public.scope_items WHERE project_id = p_project_id RETURNING 1),
       revision_rows AS (DELETE FROM public.scope_item_revisions WHERE project_id = p_project_id RETURNING 1)
    SELECT (SELECT count(*) FROM stable_rows), (SELECT count(*) FROM revision_rows) INTO stable_count, revision_count;
  deleted_counts := deleted_counts || jsonb_build_object('scope_items', stable_count, 'scope_item_revisions', revision_count);
  WITH stable_rows AS (DELETE FROM public.phases WHERE project_id = p_project_id RETURNING 1),
       revision_rows AS (DELETE FROM public.phase_revisions WHERE project_id = p_project_id RETURNING 1)
    SELECT (SELECT count(*) FROM stable_rows), (SELECT count(*) FROM revision_rows) INTO stable_count, revision_count;
  deleted_counts := deleted_counts || jsonb_build_object('phases', stable_count, 'phase_revisions', revision_count);
  WITH stable_rows AS (DELETE FROM public.project_dimension_values WHERE project_id = p_project_id RETURNING 1),
       revision_rows AS (DELETE FROM public.project_dimension_value_revisions WHERE project_id = p_project_id RETURNING 1)
    SELECT (SELECT count(*) FROM stable_rows), (SELECT count(*) FROM revision_rows) INTO stable_count, revision_count;
  deleted_counts := deleted_counts || jsonb_build_object('project_dimension_values', stable_count, 'project_dimension_value_revisions', revision_count);
  WITH deleted AS (DELETE FROM public.project_dimensions WHERE project_id = p_project_id RETURNING 1)
    SELECT count(*) INTO actual_count FROM deleted;
  deleted_counts := deleted_counts || jsonb_build_object('project_dimensions', actual_count);
  WITH stable_rows AS (DELETE FROM public.tags WHERE project_id = p_project_id RETURNING 1),
       revision_rows AS (DELETE FROM public.tag_revisions WHERE project_id = p_project_id RETURNING 1)
    SELECT (SELECT count(*) FROM stable_rows), (SELECT count(*) FROM revision_rows) INTO stable_count, revision_count;
  deleted_counts := deleted_counts || jsonb_build_object('tags', stable_count, 'tag_revisions', revision_count);
  WITH stable_rows AS (DELETE FROM public.resource_types WHERE project_id = p_project_id RETURNING 1),
       revision_rows AS (DELETE FROM public.resource_type_revisions WHERE project_id = p_project_id RETURNING 1)
    SELECT (SELECT count(*) FROM stable_rows), (SELECT count(*) FROM revision_rows) INTO stable_count, revision_count;
  deleted_counts := deleted_counts || jsonb_build_object('resource_types', stable_count, 'resource_type_revisions', revision_count);
  WITH deleted AS (DELETE FROM public.audit_events WHERE project_id = p_project_id RETURNING 1)
    SELECT count(*) INTO actual_count FROM deleted;
  deleted_counts := deleted_counts || jsonb_build_object('audit_events', actual_count);
  WITH deleted AS (DELETE FROM public.project_mutation_requests WHERE project_id = p_project_id RETURNING 1)
    SELECT count(*) INTO actual_count FROM deleted;
  deleted_counts := deleted_counts || jsonb_build_object('project_mutation_requests', actual_count);
  WITH deleted AS (DELETE FROM public.change_sets WHERE project_id = p_project_id RETURNING 1)
    SELECT count(*) INTO actual_count FROM deleted;
  deleted_counts := deleted_counts || jsonb_build_object('change_sets', actual_count);
  IF deleted_counts IS DISTINCT FROM p_expected_counts THEN
    RAISE EXCEPTION 'PURGE_STATE_CHANGED' USING ERRCODE = 'P1006';
  END IF;
  WITH deleted AS (DELETE FROM public.projects WHERE id = p_project_id RETURNING 1)
    SELECT count(*) INTO actual_count FROM deleted;
  IF actual_count IS DISTINCT FROM 1::bigint THEN
    RAISE EXCEPTION 'PURGE_STATE_CHANGED' USING ERRCODE = 'P1006';
  END IF;
  FOR relation IN SELECT n.nspname, c.relname FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    JOIN pg_catalog.pg_attribute a ON a.attrelid = c.oid AND a.attname = 'project_id' AND NOT a.attisdropped
    WHERE n.nspname = 'public' AND c.relkind IN ('r','p') AND c.relname <> 'admin_project_purges'
  LOOP
    EXECUTE format('SELECT count(*) FROM %I.%I WHERE project_id = $1', relation.nspname, relation.relname)
      INTO actual_count USING p_project_id;
    IF actual_count IS DISTINCT FROM 0::bigint THEN
      RAISE EXCEPTION 'PURGE_LEFTOVER_ROWS' USING ERRCODE = 'P1008';
    END IF;
  END LOOP;
  RETURN deleted_counts;
END;
$$;
