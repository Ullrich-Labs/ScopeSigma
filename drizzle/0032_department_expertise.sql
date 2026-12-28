CREATE TABLE "departments" (
	"id" uuid PRIMARY KEY NOT NULL,
	"project_id" uuid NOT NULL,
	"name" text NOT NULL,
	"original_name" text NOT NULL,
	"converted_from" text,
	"lifecycle_state" "lifecycle_state" DEFAULT 'ACTIVE' NOT NULL,
	"current_revision_id" uuid,
	"sort_order" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "departments_project_id_id_unique" UNIQUE("project_id","id"),
	CONSTRAINT "departments_project_converted_from_unique" UNIQUE("project_id","converted_from"),
	CONSTRAINT "departments_name_nonblank" CHECK (btrim("departments"."name") <> ''),
	CONSTRAINT "departments_converted_from_trimmed" CHECK ("departments"."converted_from" is null or ("departments"."converted_from" = btrim("departments"."converted_from") and "departments"."converted_from" <> '')),
	CONSTRAINT "departments_sort_nonnegative" CHECK ("departments"."sort_order" >= 0)
);
--> statement-breakpoint
CREATE TABLE "department_revisions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"project_id" uuid NOT NULL,
	"department_id" uuid NOT NULL,
	"change_sequence" bigint NOT NULL,
	"change_set_id" uuid NOT NULL,
	"name" text NOT NULL,
	"lifecycle_state" "lifecycle_state" NOT NULL,
	"created_by" uuid NOT NULL,
	"actor_assurance" "actor_assurance" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "department_revisions_entry_revision_unique" UNIQUE("project_id","department_id","id"),
	CONSTRAINT "department_revisions_sequence_unique" UNIQUE("project_id","department_id","change_sequence"),
	CONSTRAINT "department_revisions_sequence_positive" CHECK ("department_revisions"."change_sequence" > 0),
	CONSTRAINT "department_revisions_value_nonblank" CHECK (btrim("department_revisions"."name") <> '')
);
--> statement-breakpoint
ALTER TABLE "scope_item_revisions" ADD COLUMN "department_id" uuid;--> statement-breakpoint
ALTER TABLE "departments" ADD CONSTRAINT "departments_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "department_revisions" ADD CONSTRAINT "department_revisions_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "department_revisions" ADD CONSTRAINT "department_revisions_entry_fk" FOREIGN KEY ("project_id","department_id") REFERENCES "public"."departments"("project_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "department_revisions" ADD CONSTRAINT "department_revisions_change_set_fk" FOREIGN KEY ("project_id","change_set_id") REFERENCES "public"."change_sets"("project_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "department_revisions_sequence_index" ON "department_revisions" USING btree ("project_id","change_sequence");--> statement-breakpoint
ALTER TABLE "scope_item_revisions" ADD CONSTRAINT "scope_item_revisions_department_fk" FOREIGN KEY ("project_id","department_id") REFERENCES "public"."departments"("project_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "scope_item_revisions_department_index" ON "scope_item_revisions" USING btree ("project_id","department_id");--> statement-breakpoint
ALTER TABLE "scope_item_revisions" ADD CONSTRAINT "scope_item_revisions_department_work_package_only" CHECK ("scope_item_revisions"."department_id" is null or "scope_item_revisions"."node_type" = 'WORK_PACKAGE');
--> statement-breakpoint
ALTER TABLE departments ADD CONSTRAINT departments_current_revision_fk
  FOREIGN KEY (project_id, id, current_revision_id) REFERENCES department_revisions(project_id, department_id, id)
  ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED;
--> statement-breakpoint
-- D-208 / ADR-109 conversion: one department per distinct trimmed free-text discipline of a
-- work-package revision, per project. converted_from keeps the btrim(discipline) key that older
-- revisions resolve through. The visible name follows the application's name rules (no leading or
-- trailing whitespace of any kind, at most 200 characters); values whose names would then be equal
-- get a " (2)", " (3)" suffix, and values with no visible characters are not converted. Exact values
-- stay separate: entries that differ only in case, spacing or edge whitespace are reported below
-- and shown in Project Setup, never merged.
-- The name is cleaned like the application cleans names: JavaScript-trim whitespace removed at both
-- ends and at most 200 UTF-16 code units (the transfer and editor limit). Supplementary-plane
-- characters count as two units, so astral characters are matched by their code point range.
CREATE FUNCTION pg_temp.department_fit(input text, max_units integer) RETURNS text LANGUAGE plpgsql IMMUTABLE AS $fit$
DECLARE result text := left(input, max_units);
BEGIN
  WHILE length(result) + length(regexp_replace(result, '[^\U00010000-\U0010FFFF]', '', 'g')) > max_units LOOP
    result := left(result, -1);
  END LOOP;
  RETURN regexp_replace(result, '[ \t\n\v\f\r\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]+$', '');
END;
$fit$;
--> statement-breakpoint
CREATE TEMPORARY TABLE department_conversion AS
WITH source AS (
  SELECT DISTINCT project_id, btrim(discipline) AS value FROM scope_item_revisions
  WHERE node_type = 'WORK_PACKAGE' AND discipline IS NOT NULL AND btrim(discipline) <> ''
)
SELECT project_id, value,
  pg_temp.department_fit(regexp_replace(value, '^[ \t\n\v\f\r\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]+|[ \t\n\v\f\r\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]+$', '', 'g'), 200) AS base,
  NULL::text AS name
FROM source;
--> statement-breakpoint
DELETE FROM department_conversion WHERE base = '';
--> statement-breakpoint
-- Per project and cleaned name, the value already equal to its cleaned name keeps it; the others,
-- in C order, take the next " (n)" that no cleaned name and no earlier assigned name uses.
DO $$
DECLARE entry record; suffix_number integer; candidate text;
BEGIN
  FOR entry IN SELECT project_id, value, base,
      row_number() OVER (PARTITION BY project_id, base ORDER BY (value = base) DESC, value COLLATE "C") AS position
    FROM department_conversion ORDER BY project_id, base COLLATE "C", position
  LOOP
    candidate := entry.base;
    suffix_number := 2;
    WHILE entry.position > 1 AND (candidate = entry.base OR EXISTS (
      SELECT 1 FROM department_conversion other WHERE other.project_id = entry.project_id AND (other.base = candidate OR other.name = candidate)
    )) LOOP
      candidate := pg_temp.department_fit(entry.base, 200 - length(' (' || suffix_number || ')')) || ' (' || suffix_number || ')';
      suffix_number := suffix_number + 1;
    END LOOP;
    UPDATE department_conversion SET name = candidate WHERE project_id = entry.project_id AND value = entry.value;
  END LOOP;
  IF EXISTS (SELECT 1 FROM department_conversion GROUP BY project_id, name HAVING count(*) > 1) THEN
    RAISE EXCEPTION 'Department/Expertise conversion produced a duplicate name; migration 0032 stopped.';
  END IF;
END;
$$;
--> statement-breakpoint
INSERT INTO departments (id, project_id, name, original_name, converted_from, lifecycle_state, current_revision_id, sort_order)
SELECT uuidv7(), project_id, name, name, value, 'ACTIVE', NULL,
  (row_number() OVER (PARTITION BY project_id ORDER BY lower(name), name COLLATE "C") - 1)::integer
FROM department_conversion;
--> statement-breakpoint
DO $$
DECLARE collision record;
BEGIN
  FOR collision IN SELECT project_id, string_agg(name || ' <- ' || to_json(value)::text, ' | ' ORDER BY name COLLATE "C") AS names FROM department_conversion
    GROUP BY project_id, lower(regexp_replace(normalize(base, NFKC), '\s+', ' ', 'g')) HAVING count(*) > 1
  LOOP
    RAISE NOTICE 'Department/Expertise conversion kept separate entries that differ only in case, spacing or edge whitespace (project %): %', collision.project_id, collision.names;
  END LOOP;
END;
$$;
--> statement-breakpoint
DROP TABLE department_conversion;
--> statement-breakpoint
DROP FUNCTION pg_temp.department_fit(text, integer);
--> statement-breakpoint
-- Current work-package revisions only. Older revisions keep only their discipline text and
-- resolve to the converted entry through converted_from; baselines are not changed.
ALTER TABLE scope_item_revisions DISABLE TRIGGER scope_item_revisions_immutable;
--> statement-breakpoint
UPDATE scope_item_revisions AS revision SET department_id = department.id
FROM scope_items AS item, departments AS department
WHERE item.project_id = revision.project_id AND item.current_revision_id = revision.id
  AND revision.node_type = 'WORK_PACKAGE' AND department.project_id = revision.project_id
  AND department.converted_from = btrim(revision.discipline);
--> statement-breakpoint
ALTER TABLE scope_item_revisions ENABLE TRIGGER scope_item_revisions_immutable;
--> statement-breakpoint
CREATE FUNCTION initialize_departments_original() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.lifecycle_state <> 'ACTIVE' OR NEW.current_revision_id IS NOT NULL THEN
    RAISE EXCEPTION 'vocabulary must be inserted active and unrevised' USING ERRCODE = '23514';
  END IF;
  IF NEW.converted_from IS NOT NULL THEN
    RAISE EXCEPTION 'only migration 0032 records converted disciplines' USING ERRCODE = '23514';
  END IF;
  NEW.original_name := NEW.name;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER departments_original BEFORE INSERT ON departments
  FOR EACH ROW EXECUTE FUNCTION initialize_departments_original();
--> statement-breakpoint
CREATE FUNCTION protect_departments_row() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE revision public.department_revisions%ROWTYPE; pending_sequence bigint;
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
  SELECT * INTO revision FROM public.department_revisions WHERE project_id = NEW.project_id AND department_id = NEW.id AND id = NEW.current_revision_id;
  IF NOT FOUND OR revision.change_sequence <> pending_sequence
    OR revision.name IS DISTINCT FROM NEW.name
    OR revision.lifecycle_state IS DISTINCT FROM NEW.lifecycle_state THEN
    RAISE EXCEPTION 'vocabulary mirror must match a new pending revision' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER departments_guard BEFORE UPDATE OR DELETE ON departments
  FOR EACH ROW EXECUTE FUNCTION protect_departments_row();
--> statement-breakpoint
CREATE TRIGGER department_revisions_immutable BEFORE UPDATE OR DELETE ON department_revisions
  FOR EACH ROW EXECUTE FUNCTION reject_immutable_row_change();
--> statement-breakpoint
CREATE FUNCTION validate_department_revisions_commit() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE committed_sequence bigint; current_id uuid;
BEGIN
  SELECT change_sequence INTO committed_sequence FROM public.projects WHERE id = NEW.project_id;
  SELECT current_revision_id INTO current_id FROM public.departments WHERE project_id = NEW.project_id AND id = NEW.department_id;
  IF NEW.change_sequence IS DISTINCT FROM committed_sequence OR current_id IS DISTINCT FROM NEW.id THEN
    RAISE EXCEPTION 'vocabulary revision must be current at its committed sequence' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER department_revisions_committed AFTER INSERT ON department_revisions
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION validate_department_revisions_commit();
--> statement-breakpoint
CREATE TRIGGER department_revisions_pending BEFORE INSERT ON department_revisions
  FOR EACH ROW EXECUTE FUNCTION validate_vocabulary_pending_sequence();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.admin_purge_project(p_purge_id uuid, p_project_id uuid, p_confirm_code text,
  p_expected_sequence bigint, p_expected_counts jsonb,
  p_backup_filename text, p_backup_bytes bigint, p_backup_sha256 text,
  p_actor_user_id uuid, p_source_revision text) RETURNS jsonb
LANGUAGE plpgsql STRICT SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  target public.projects%ROWTYPE;
  table_names constant text[] := ARRAY['audit_events','baseline_estimate_revisions','baseline_membership_seals','baseline_phase_revisions','baseline_scope_item_revisions','baselines','change_sets','department_revisions','departments','estimate_components','estimate_revision_lookup_versions','estimate_revisions','estimates','legacy_import_rows','legacy_imports','legacy_source_mappings','phase_allocations','phase_revisions','phases','project_access_grants','project_dimension_value_revisions','project_dimension_values','project_dimensions','project_mutation_requests','project_template_revisions','resource_type_revisions','resource_types','scope_item_copy_provenance','scope_item_revision_dimension_values','scope_item_revision_resource_assignments','scope_item_revision_tags','scope_item_revisions','scope_items','tag_revisions','tags'];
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

