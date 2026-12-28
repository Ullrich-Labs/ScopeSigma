CREATE TABLE "admin_project_purges" (
	"id" uuid PRIMARY KEY NOT NULL,
	"project_id" uuid NOT NULL,
	"project_code" text NOT NULL,
	"project_name" text NOT NULL,
	"project_created_at" timestamp with time zone NOT NULL,
	"final_change_sequence" bigint NOT NULL,
	"row_counts" jsonb NOT NULL,
	"backup_filename" text NOT NULL,
	"backup_bytes" bigint NOT NULL,
	"backup_sha256" text NOT NULL,
	"actor_user_id" uuid NOT NULL,
	"actor_name" text NOT NULL,
	"actor_assurance" "actor_assurance" NOT NULL,
	"source_revision" text NOT NULL,
	"transaction_id" "xid8" NOT NULL,
	"purged_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "admin_settings" (
	"id" boolean PRIMARY KEY DEFAULT true NOT NULL,
	"purge_token_sha256" "bytea" NOT NULL,
	"configured_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "admin_settings_singleton" CHECK ("admin_settings"."id"),
	CONSTRAINT "admin_settings_hash_length" CHECK (octet_length("admin_settings"."purge_token_sha256") = 32)
);
--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "hidden" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "admin_project_purges" ADD CONSTRAINT "admin_project_purges_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
CREATE FUNCTION public.project_purge_authorized(target_project uuid) RETURNS boolean
LANGUAGE sql VOLATILE SET search_path = pg_catalog, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM public.admin_project_purges
    WHERE project_id = target_project AND transaction_id = pg_current_xact_id()
      AND purged_at = transaction_timestamp());
$$;
--> statement-breakpoint
CREATE FUNCTION public.reject_admin_purge_log_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'admin_project_purges rows are immutable' USING ERRCODE = '55000';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER admin_project_purges_immutable BEFORE UPDATE OR DELETE ON public.admin_project_purges
  FOR EACH ROW EXECUTE FUNCTION public.reject_admin_purge_log_change();

--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.protect_project_row() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF public.project_purge_authorized(OLD.id) THEN
      RETURN OLD;
    END IF;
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
$$;

--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.protect_scope_item_row() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF public.project_purge_authorized(OLD.project_id) THEN
      RETURN OLD;
    END IF;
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
$$;

--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.protect_change_set_row() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF public.project_purge_authorized(OLD.project_id) THEN
      RETURN OLD;
    END IF;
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
$$;

--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.reject_immutable_row_change() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF to_jsonb(OLD) ? 'project_id' THEN
      IF public.project_purge_authorized((to_jsonb(OLD)->>'project_id')::uuid) THEN
        RETURN OLD;
      END IF;
    END IF;
  END IF;
  RAISE EXCEPTION '% rows are immutable', TG_TABLE_NAME USING ERRCODE = '55000';
END;
$$;

--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.protect_estimate_row() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF public.project_purge_authorized(OLD.project_id) THEN
      RETURN OLD;
    END IF;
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
$$;

--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.protect_phase_row() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF public.project_purge_authorized(OLD.project_id) THEN
      RETURN OLD;
    END IF;
    RAISE EXCEPTION 'phases cannot be deleted' USING ERRCODE = '55000';
  END IF;
  IF NEW.id <> OLD.id OR NEW.project_id <> OLD.project_id OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'phase identity is immutable' USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END;
$$;

--> statement-breakpoint
CREATE FUNCTION public.admin_purge_project(p_purge_id uuid, p_project_id uuid, p_confirm_code text,
  p_admin_token text, p_expected_sequence bigint, p_expected_counts jsonb,
  p_backup_filename text, p_backup_bytes bigint, p_backup_sha256 text,
  p_actor_user_id uuid, p_source_revision text) RETURNS jsonb
LANGUAGE plpgsql STRICT SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  token_hash bytea;
  target public.projects%ROWTYPE;
  table_names constant text[] := ARRAY['audit_events','baseline_estimate_revisions','baseline_membership_seals','baseline_phase_revisions','baseline_scope_item_revisions','baselines','change_sets','estimate_components','estimate_revision_lookup_versions','estimate_revisions','estimates','legacy_import_rows','legacy_imports','legacy_source_mappings','phase_allocations','phase_revisions','phases','project_dimension_values','project_dimensions','project_mutation_requests','resource_types','scope_item_revision_dimension_values','scope_item_revision_resource_assignments','scope_item_revision_tags','scope_item_revisions','scope_items','tags'];
  actual_counts jsonb := '{}'::jsonb;
  deleted_counts jsonb := '{}'::jsonb;
  relation record;
  actual_count bigint;
  stable_count bigint;
  revision_count bigint;
  actor_name text;
BEGIN
  SELECT purge_token_sha256 INTO token_hash FROM public.admin_settings WHERE id = true;
  IF token_hash IS NULL THEN
    RAISE EXCEPTION 'ADMIN_NOT_CONFIGURED' USING ERRCODE = 'P1001';
  END IF;
  IF sha256(convert_to(p_admin_token, 'UTF8')) IS DISTINCT FROM token_hash THEN
    RAISE EXCEPTION 'ADMIN_NOT_AUTHORIZED' USING ERRCODE = 'P1002';
  END IF;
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
  WITH deleted AS (DELETE FROM public.project_dimension_values WHERE project_id = p_project_id RETURNING 1)
    SELECT count(*) INTO actual_count FROM deleted;
  deleted_counts := deleted_counts || jsonb_build_object('project_dimension_values', actual_count);
  WITH deleted AS (DELETE FROM public.project_dimensions WHERE project_id = p_project_id RETURNING 1)
    SELECT count(*) INTO actual_count FROM deleted;
  deleted_counts := deleted_counts || jsonb_build_object('project_dimensions', actual_count);
  WITH deleted AS (DELETE FROM public.tags WHERE project_id = p_project_id RETURNING 1)
    SELECT count(*) INTO actual_count FROM deleted;
  deleted_counts := deleted_counts || jsonb_build_object('tags', actual_count);
  WITH deleted AS (DELETE FROM public.resource_types WHERE project_id = p_project_id RETURNING 1)
    SELECT count(*) INTO actual_count FROM deleted;
  deleted_counts := deleted_counts || jsonb_build_object('resource_types', actual_count);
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
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.admin_purge_project(uuid,uuid,text,text,bigint,jsonb,text,bigint,text,uuid,text) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.project_purge_authorized(uuid) FROM PUBLIC;
