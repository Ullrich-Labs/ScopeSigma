CREATE TABLE "scope_item_copy_provenance" (
	"project_id" uuid NOT NULL,
	"scope_item_id" uuid NOT NULL,
	"change_set_id" uuid NOT NULL,
	"source_project_id" uuid NOT NULL,
	"source_scope_item_id" uuid NOT NULL,
	"source_revision_id" uuid NOT NULL,
	"source_sequence" bigint NOT NULL,
	"source_project_code" text NOT NULL,
	"source_project_name" text NOT NULL,
	CONSTRAINT "scope_item_copy_provenance_pk" PRIMARY KEY("project_id","scope_item_id"),
	CONSTRAINT "scope_item_copy_provenance_other_project" CHECK ("scope_item_copy_provenance"."project_id" <> "scope_item_copy_provenance"."source_project_id"),
	CONSTRAINT "scope_item_copy_provenance_sequence_positive" CHECK ("scope_item_copy_provenance"."source_sequence" > 0)
);
--> statement-breakpoint
ALTER TABLE "scope_item_copy_provenance" ADD CONSTRAINT "scope_item_copy_provenance_item_fk" FOREIGN KEY ("project_id","scope_item_id") REFERENCES "public"."scope_items"("project_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scope_item_copy_provenance" ADD CONSTRAINT "scope_item_copy_provenance_change_set_fk" FOREIGN KEY ("project_id","change_set_id") REFERENCES "public"."change_sets"("project_id","id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.admin_purge_project(p_purge_id uuid, p_project_id uuid, p_confirm_code text,
  p_expected_sequence bigint, p_expected_counts jsonb,
  p_backup_filename text, p_backup_bytes bigint, p_backup_sha256 text,
  p_actor_user_id uuid, p_source_revision text) RETURNS jsonb
LANGUAGE plpgsql STRICT SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  target public.projects%ROWTYPE;
  table_names constant text[] := ARRAY['audit_events','baseline_estimate_revisions','baseline_membership_seals','baseline_phase_revisions','baseline_scope_item_revisions','baselines','change_sets','estimate_components','estimate_revision_lookup_versions','estimate_revisions','estimates','legacy_import_rows','legacy_imports','legacy_source_mappings','phase_allocations','phase_revisions','phases','project_access_grants','project_dimension_value_revisions','project_dimension_values','project_dimensions','project_mutation_requests','resource_type_revisions','resource_types','scope_item_copy_provenance','scope_item_revision_dimension_values','scope_item_revision_resource_assignments','scope_item_revision_tags','scope_item_revisions','scope_items','tag_revisions','tags'];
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
--> statement-breakpoint
CREATE TRIGGER scope_item_copy_provenance_immutable
  BEFORE UPDATE OR DELETE ON public.scope_item_copy_provenance
  FOR EACH ROW EXECUTE FUNCTION public.reject_immutable_row_change();
--> statement-breakpoint
-- This lookup authorizes the first target estimate revision to carry forward immutable
-- historical model/lookup evidence. Source identities are values, never foreign keys.
CREATE FUNCTION public.copy_source_estimate(p_project_id uuid, p_scope_item_id uuid, p_change_set_id uuid, p_sequence bigint)
RETURNS SETOF public.estimate_revisions
LANGUAGE sql STABLE SET search_path = pg_catalog, public AS $$
  SELECT source_estimate.*
  FROM public.scope_item_copy_provenance copy
  JOIN public.change_sets change ON change.project_id = copy.project_id
    AND change.id = copy.change_set_id AND change.created_sequence = p_sequence
    AND change.code = 'COPY' AND change.closed_at IS NOT NULL
  JOIN public.scope_item_revisions source_scope ON source_scope.project_id = copy.source_project_id
    AND source_scope.scope_item_id = copy.source_scope_item_id AND source_scope.id = copy.source_revision_id
    AND source_scope.project_sequence <= copy.source_sequence AND source_scope.lifecycle_state = 'ACTIVE'
  JOIN public.estimates source_item ON source_item.project_id = copy.source_project_id
    AND source_item.scope_item_id = copy.source_scope_item_id
  JOIN LATERAL (
    SELECT rev.* FROM public.estimate_revisions rev
    WHERE rev.project_id = source_item.project_id AND rev.estimate_id = source_item.id
      AND rev.project_sequence <= copy.source_sequence
    ORDER BY rev.project_sequence DESC LIMIT 1
  ) source_estimate ON source_estimate.lifecycle_state = 'ACTIVE'
  WHERE copy.project_id = p_project_id AND copy.scope_item_id = p_scope_item_id
    AND copy.change_set_id = p_change_set_id
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.validate_published_model_reference() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  model_status definition_status;
BEGIN
  SELECT status INTO model_status FROM calculation_model_versions WHERE id = NEW.model_version_id;
  IF model_status = 'PUBLISHED' OR (model_status = 'RETIRED' AND NEW.lifecycle_state = 'RETIRED') THEN
    RETURN NEW;
  END IF;
  IF model_status = 'RETIRED' AND NEW.revision_number = 1 AND EXISTS (
    SELECT 1 FROM public.copy_source_estimate(NEW.project_id, NEW.scope_item_id, NEW.change_set_id, NEW.project_sequence) source
    WHERE source.model_version_id = NEW.model_version_id
      AND (source.inputs_json, source.expected_effort_hours, source.contingency_hours,
        source.commercial_buffer_hours, source.quoted_effort_hours, source.calculation_trace_json,
        source.warnings_json, source.override_summary)
      IS NOT DISTINCT FROM (NEW.inputs_json, NEW.expected_effort_hours, NEW.contingency_hours,
        NEW.commercial_buffer_hours, NEW.quoted_effort_hours, NEW.calculation_trace_json,
        NEW.warnings_json, NEW.override_summary)
  ) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'active estimate revisions require a published model version'
    USING ERRCODE = '23514';
END;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.validate_published_lookup_reference() RETURNS trigger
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
        OR (lookup_version.status = 'RETIRED' AND (
          estimate_revision.lifecycle_state = 'RETIRED'
          OR (estimate_revision.revision_number = 1 AND EXISTS (
            SELECT 1 FROM public.copy_source_estimate(estimate_revision.project_id, estimate_revision.scope_item_id,
              estimate_revision.change_set_id, estimate_revision.project_sequence) source
            JOIN public.estimate_revision_lookup_versions evidence
              ON evidence.project_id = source.project_id AND evidence.estimate_revision_id = source.id
            WHERE evidence.lookup_set_version_id = NEW.lookup_set_version_id
              AND source.model_version_id = estimate_revision.model_version_id
              AND (source.inputs_json, source.expected_effort_hours, source.contingency_hours,
                source.commercial_buffer_hours, source.quoted_effort_hours, source.calculation_trace_json,
                source.warnings_json, source.override_summary)
              IS NOT DISTINCT FROM (estimate_revision.inputs_json, estimate_revision.expected_effort_hours,
                estimate_revision.contingency_hours, estimate_revision.commercial_buffer_hours,
                estimate_revision.quoted_effort_hours, estimate_revision.calculation_trace_json,
                estimate_revision.warnings_json, estimate_revision.override_summary)
          ))
        ))
      )
  ) THEN
    RAISE EXCEPTION 'new estimate lookup references require a published lookup version'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
