CREATE TABLE "billing_packages" (
	"id" uuid PRIMARY KEY NOT NULL,
	"project_id" uuid NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"modul" text,
	"lifecycle_state" "lifecycle_state" DEFAULT 'ACTIVE' NOT NULL,
	"current_revision_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "billing_packages_project_id_id_unique" UNIQUE("project_id","id"),
	CONSTRAINT "billing_packages_project_current_revision_unique" UNIQUE("project_id","current_revision_id"),
	CONSTRAINT "billing_packages_code_valid" CHECK ("billing_packages"."code" = btrim("billing_packages"."code") and "billing_packages"."code" <> '' and char_length("billing_packages"."code") <= 40),
	CONSTRAINT "billing_packages_name_valid" CHECK ("billing_packages"."name" = btrim("billing_packages"."name") and "billing_packages"."name" <> '' and char_length("billing_packages"."name") <= 200),
	CONSTRAINT "billing_packages_modul_valid" CHECK ("billing_packages"."modul" is null or ("billing_packages"."modul" = btrim("billing_packages"."modul") and "billing_packages"."modul" <> '' and char_length("billing_packages"."modul") <= 100))
);
--> statement-breakpoint
CREATE TABLE "billing_package_revisions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"project_id" uuid NOT NULL,
	"billing_package_id" uuid NOT NULL,
	"project_sequence" bigint NOT NULL,
	"change_set_id" uuid NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"modul" text,
	"lifecycle_state" "lifecycle_state" NOT NULL,
	"created_by" uuid NOT NULL,
	"actor_assurance" "actor_assurance" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "billing_package_revisions_entry_revision_unique" UNIQUE("project_id","billing_package_id","id"),
	CONSTRAINT "billing_package_revisions_sequence_unique" UNIQUE("project_id","billing_package_id","project_sequence"),
	CONSTRAINT "billing_package_revisions_sequence_positive" CHECK ("billing_package_revisions"."project_sequence" > 0),
	CONSTRAINT "billing_package_revisions_code_valid" CHECK ("billing_package_revisions"."code" = btrim("billing_package_revisions"."code") and "billing_package_revisions"."code" <> '' and char_length("billing_package_revisions"."code") <= 40),
	CONSTRAINT "billing_package_revisions_name_valid" CHECK ("billing_package_revisions"."name" = btrim("billing_package_revisions"."name") and "billing_package_revisions"."name" <> '' and char_length("billing_package_revisions"."name") <= 200),
	CONSTRAINT "billing_package_revisions_modul_valid" CHECK ("billing_package_revisions"."modul" is null or ("billing_package_revisions"."modul" = btrim("billing_package_revisions"."modul") and "billing_package_revisions"."modul" <> '' and char_length("billing_package_revisions"."modul") <= 100))
);
--> statement-breakpoint
ALTER TABLE "scope_item_revisions" ADD COLUMN "billing_package_id" uuid;--> statement-breakpoint
ALTER TABLE "billing_packages" ADD CONSTRAINT "billing_packages_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "billing_package_revisions" ADD CONSTRAINT "billing_package_revisions_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "billing_package_revisions" ADD CONSTRAINT "billing_package_revisions_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "billing_package_revisions" ADD CONSTRAINT "billing_package_revisions_entry_fk" FOREIGN KEY ("project_id","billing_package_id") REFERENCES "public"."billing_packages"("project_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "billing_package_revisions" ADD CONSTRAINT "billing_package_revisions_change_set_fk" FOREIGN KEY ("project_id","change_set_id") REFERENCES "public"."change_sets"("project_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "billing_packages_project_code_unique" ON "billing_packages" USING btree ("project_id",lower("code"));--> statement-breakpoint
CREATE INDEX "billing_package_revisions_sequence_index" ON "billing_package_revisions" USING btree ("project_id","project_sequence");--> statement-breakpoint
ALTER TABLE "scope_item_revisions" ADD CONSTRAINT "scope_item_revisions_billing_package_fk" FOREIGN KEY ("project_id","billing_package_id") REFERENCES "public"."billing_packages"("project_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "scope_item_revisions_billing_package_index" ON "scope_item_revisions" USING btree ("project_id","billing_package_id");
--> statement-breakpoint
-- D-222 / ADR-118 decision 2: the stable row always points at one of its own revisions (checked at commit).
ALTER TABLE billing_packages ADD CONSTRAINT billing_packages_current_revision_fk
  FOREIGN KEY (project_id, id, current_revision_id) REFERENCES billing_package_revisions(project_id, billing_package_id, id)
  ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED;
--> statement-breakpoint
-- The stable row changes only together with a new pending revision whose values it mirrors; retirement is terminal and
-- rows are deleted only by the whole-project purge (ADR-049).
CREATE FUNCTION public.protect_billing_packages_row() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE revision public.billing_package_revisions%ROWTYPE; pending_sequence bigint;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF public.project_purge_authorized(OLD.project_id) THEN RETURN OLD; END IF;
    RAISE EXCEPTION 'billing packages cannot be deleted' USING ERRCODE = '55000';
  END IF;
  IF OLD.lifecycle_state = 'RETIRED' THEN
    RAISE EXCEPTION 'billing package retirement is terminal' USING ERRCODE = '55000';
  END IF;
  IF (to_jsonb(NEW) - ARRAY['code','name','modul','lifecycle_state','current_revision_id'])
    IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['code','name','modul','lifecycle_state','current_revision_id']) THEN
    RAISE EXCEPTION 'billing package identity is immutable' USING ERRCODE = '55000';
  END IF;
  IF NEW.current_revision_id IS NOT DISTINCT FROM OLD.current_revision_id THEN
    RAISE EXCEPTION 'billing package updates need a new revision' USING ERRCODE = '55000';
  END IF;
  SELECT change_sequence + 1 INTO pending_sequence FROM public.projects WHERE id = NEW.project_id;
  SELECT * INTO revision FROM public.billing_package_revisions
    WHERE project_id = NEW.project_id AND billing_package_id = NEW.id AND id = NEW.current_revision_id;
  IF NOT FOUND OR revision.project_sequence <> pending_sequence THEN
    RAISE EXCEPTION 'billing package mirror must match a new pending revision' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER billing_packages_guard BEFORE UPDATE OR DELETE ON public.billing_packages
  FOR EACH ROW EXECUTE FUNCTION public.protect_billing_packages_row();
--> statement-breakpoint
CREATE TRIGGER billing_package_revisions_immutable BEFORE UPDATE OR DELETE ON public.billing_package_revisions
  FOR EACH ROW EXECUTE FUNCTION public.reject_immutable_row_change();
--> statement-breakpoint
CREATE TRIGGER billing_package_revision_pending_sequence_valid BEFORE INSERT ON public.billing_package_revisions
  FOR EACH ROW EXECUTE FUNCTION public.validate_project_revision_pending_sequence();
--> statement-breakpoint
-- At commit a revision carries the committed sequence, is its package's current revision and equals the mirror.
CREATE FUNCTION public.validate_billing_package_revision_commit() RETURNS trigger LANGUAGE plpgsql
SET plan_cache_mode = force_generic_plan AS $$
DECLARE committed_sequence bigint; stable public.billing_packages%ROWTYPE;
BEGIN
  SELECT change_sequence INTO committed_sequence FROM public.projects WHERE id = NEW.project_id;
  SELECT * INTO stable FROM public.billing_packages WHERE project_id = NEW.project_id AND id = NEW.billing_package_id;
  IF NEW.project_sequence IS DISTINCT FROM committed_sequence OR stable.current_revision_id IS DISTINCT FROM NEW.id
    OR stable.code IS DISTINCT FROM NEW.code OR stable.name IS DISTINCT FROM NEW.name
    OR stable.modul IS DISTINCT FROM NEW.modul OR stable.lifecycle_state IS DISTINCT FROM NEW.lifecycle_state THEN
    RAISE EXCEPTION 'billing package revision must be current at its committed sequence' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER billing_package_revision_committed_sequence_valid AFTER INSERT ON public.billing_package_revisions
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.validate_billing_package_revision_commit();

--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.admin_purge_project(p_purge_id uuid, p_project_id uuid, p_confirm_code text,
  p_expected_sequence bigint, p_expected_counts jsonb,
  p_backup_filename text, p_backup_bytes bigint, p_backup_sha256 text,
  p_actor_user_id uuid, p_source_revision text) RETURNS jsonb
LANGUAGE plpgsql STRICT SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  target public.projects%ROWTYPE;
  table_names constant text[] := ARRAY['audit_events','baseline_estimate_revisions','baseline_membership_seals','baseline_phase_revisions','baseline_scope_item_revisions','baselines','billing_package_revisions','billing_packages','change_sets','department_revisions','departments','estimate_components','estimate_revision_lookup_versions','estimate_revisions','estimates','legacy_import_rows','legacy_imports','legacy_source_mappings','phase_allocations','phase_revisions','phases','project_access_grants','project_dimension_value_revisions','project_dimension_values','project_dimensions','project_mutation_requests','project_staffing_setting_revisions','project_template_revisions','project_weekly_hours_setting_revisions','resource_type_revisions','resource_types','scope_item_copy_provenance','scope_item_revision_dimension_values','scope_item_revision_resource_assignments','scope_item_revision_tags','scope_item_revisions','scope_items','tag_revisions','tags','weekly_hours_snapshots'];
  actual_counts jsonb := '{}'::jsonb;
  deleted_counts jsonb := '{}'::jsonb;
  relation record;
  actual_count bigint;
  stable_count bigint;
  revision_count bigint;
  actor_name text;
  actor_assurance public.actor_assurance;
BEGIN
  SELECT * INTO target FROM public.projects WHERE id = p_project_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'PURGE_NOT_FOUND' USING ERRCODE = 'P1003'; END IF;
  SELECT name, CASE WHEN identity_source = 'ENTRA' THEN 'ENTRA_VERIFIED'::public.actor_assurance
      ELSE 'LOCAL_UNVERIFIED'::public.actor_assurance END
    INTO STRICT actor_name, actor_assurance FROM public.users WHERE id = p_actor_user_id;
  IF actor_assurance = 'ENTRA_VERIFIED' THEN
    -- Recheck after the project lock. FOR SHARE serializes deletion with grant revocation.
    PERFORM 1 FROM public.system_admin_grants
      WHERE user_id = p_actor_user_id AND ended_at IS NULL FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'ADMIN_REQUIRED' USING ERRCODE = 'P1009'; END IF;
  END IF;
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
  IF p_backup_filename !~ '^scopesigma-[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}-[0-9]{2}-[0-9]{2}-[0-9]{3}Z-[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.dump$'
    OR p_backup_bytes <= 0 OR p_backup_sha256 !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'PURGE_INVALID_BACKUP' USING ERRCODE = 'P1007';
  END IF;
  INSERT INTO public.admin_project_purges(id, project_id, project_code, project_name, project_created_at,
    final_change_sequence, row_counts, backup_filename, backup_bytes, backup_sha256, actor_user_id,
    actor_name, actor_assurance, source_revision, transaction_id, purged_at)
  VALUES (p_purge_id, target.id, target.code, target.name, target.created_at, target.change_sequence,
    actual_counts, p_backup_filename, p_backup_bytes, p_backup_sha256, p_actor_user_id,
    actor_name, actor_assurance, p_source_revision, pg_current_xact_id(), transaction_timestamp());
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
  WITH deleted AS (DELETE FROM public.scope_item_copy_provenance WHERE project_id = p_project_id RETURNING 1)
    SELECT count(*) INTO actual_count FROM deleted;
  deleted_counts := deleted_counts || jsonb_build_object('scope_item_copy_provenance', actual_count);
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
  WITH stable_rows AS (DELETE FROM public.billing_packages WHERE project_id = p_project_id RETURNING 1),
       revision_rows AS (DELETE FROM public.billing_package_revisions WHERE project_id = p_project_id RETURNING 1)
    SELECT (SELECT count(*) FROM stable_rows), (SELECT count(*) FROM revision_rows) INTO stable_count, revision_count;
  deleted_counts := deleted_counts || jsonb_build_object('billing_packages', stable_count, 'billing_package_revisions', revision_count);
  WITH stable_rows AS (DELETE FROM public.departments WHERE project_id = p_project_id RETURNING 1),
       revision_rows AS (DELETE FROM public.department_revisions WHERE project_id = p_project_id RETURNING 1)
    SELECT (SELECT count(*) FROM stable_rows), (SELECT count(*) FROM revision_rows) INTO stable_count, revision_count;
  deleted_counts := deleted_counts || jsonb_build_object('departments', stable_count, 'department_revisions', revision_count);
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
  WITH deleted AS (DELETE FROM public.project_template_revisions WHERE project_id = p_project_id RETURNING 1)
    SELECT count(*) INTO actual_count FROM deleted;
  deleted_counts := deleted_counts || jsonb_build_object('project_template_revisions', actual_count);
  WITH deleted AS (DELETE FROM public.project_staffing_setting_revisions WHERE project_id = p_project_id RETURNING 1)
    SELECT count(*) INTO actual_count FROM deleted;
  deleted_counts := deleted_counts || jsonb_build_object('project_staffing_setting_revisions', actual_count);
  WITH deleted AS (DELETE FROM public.weekly_hours_snapshots WHERE project_id = p_project_id RETURNING 1)
    SELECT count(*) INTO actual_count FROM deleted;
  deleted_counts := deleted_counts || jsonb_build_object('weekly_hours_snapshots', actual_count);
  WITH deleted AS (DELETE FROM public.project_weekly_hours_setting_revisions WHERE project_id = p_project_id RETURNING 1)
    SELECT count(*) INTO actual_count FROM deleted;
  deleted_counts := deleted_counts || jsonb_build_object('project_weekly_hours_setting_revisions', actual_count);
  WITH deleted AS (DELETE FROM public.change_sets WHERE project_id = p_project_id RETURNING 1)
    SELECT count(*) INTO actual_count FROM deleted;
  deleted_counts := deleted_counts || jsonb_build_object('change_sets', actual_count);
  WITH deleted AS (DELETE FROM public.project_access_grants WHERE project_id = p_project_id RETURNING 1)
    SELECT count(*) INTO actual_count FROM deleted;
  deleted_counts := deleted_counts || jsonb_build_object('project_access_grants', actual_count);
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
