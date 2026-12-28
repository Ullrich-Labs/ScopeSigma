CREATE TABLE "baseline_membership_seals" (
	"project_id" uuid NOT NULL,
	"baseline_id" uuid PRIMARY KEY NOT NULL
);
--> statement-breakpoint
ALTER TABLE "baseline_membership_seals" ADD CONSTRAINT "baseline_membership_seals_baseline_fk" FOREIGN KEY ("project_id","baseline_id") REFERENCES "public"."baselines"("project_id","id") ON DELETE restrict ON UPDATE no action;

--> statement-breakpoint
-- Child collections are writable only while their owning revision/import is pending.
CREATE FUNCTION "guard_pending_owned_insert"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE pending boolean;
BEGIN
  IF TG_ARGV[0] = 'SCOPE' THEN
    SELECT revision.project_sequence = project.change_sequence + 1 INTO pending
    FROM scope_item_revisions revision JOIN projects project ON project.id = revision.project_id
    WHERE revision.project_id = NEW.project_id AND revision.id = NEW.scope_item_revision_id;
  ELSIF TG_ARGV[0] = 'ESTIMATE' THEN
    SELECT revision.project_sequence = project.change_sequence + 1 INTO pending
    FROM estimate_revisions revision JOIN projects project ON project.id = revision.project_id
    WHERE revision.project_id = NEW.project_id AND revision.id = NEW.estimate_revision_id;
  ELSIF TG_ARGV[0] = 'IMPORT_ROW' THEN
    SELECT import.committed_sequence = project.change_sequence + 1 INTO pending
    FROM legacy_imports import JOIN projects project ON project.id = import.project_id
    WHERE import.project_id = NEW.project_id AND import.id = NEW.import_id;
  ELSIF TG_ARGV[0] = 'IMPORT_MAPPING' THEN
    SELECT import.committed_sequence = project.change_sequence + 1 INTO pending
    FROM legacy_imports import JOIN projects project ON project.id = import.project_id
    WHERE import.project_id = NEW.project_id AND import.id = NEW.created_import_id;
  END IF;
  IF pending IS DISTINCT FROM true THEN
    RAISE EXCEPTION '% cannot acquire associations after its owning revision/import commits', TG_TABLE_NAME
      USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "scope_tags_pending_owner" BEFORE INSERT ON "scope_item_revision_tags"
  FOR EACH ROW EXECUTE FUNCTION "guard_pending_owned_insert"('SCOPE');
--> statement-breakpoint
CREATE TRIGGER "scope_dimensions_pending_owner" BEFORE INSERT ON "scope_item_revision_dimension_values"
  FOR EACH ROW EXECUTE FUNCTION "guard_pending_owned_insert"('SCOPE');
--> statement-breakpoint
CREATE TRIGGER "scope_resources_pending_owner" BEFORE INSERT ON "scope_item_revision_resource_assignments"
  FOR EACH ROW EXECUTE FUNCTION "guard_pending_owned_insert"('SCOPE');
--> statement-breakpoint
CREATE TRIGGER "estimate_components_pending_owner" BEFORE INSERT ON "estimate_components"
  FOR EACH ROW EXECUTE FUNCTION "guard_pending_owned_insert"('ESTIMATE');
--> statement-breakpoint
CREATE TRIGGER "estimate_lookups_pending_owner" BEFORE INSERT ON "estimate_revision_lookup_versions"
  FOR EACH ROW EXECUTE FUNCTION "guard_pending_owned_insert"('ESTIMATE');
--> statement-breakpoint
CREATE TRIGGER "estimate_allocations_pending_owner" BEFORE INSERT ON "phase_allocations"
  FOR EACH ROW EXECUTE FUNCTION "guard_pending_owned_insert"('ESTIMATE');
--> statement-breakpoint
CREATE TRIGGER "legacy_rows_pending_owner" BEFORE INSERT ON "legacy_import_rows"
  FOR EACH ROW EXECUTE FUNCTION "guard_pending_owned_insert"('IMPORT_ROW');
--> statement-breakpoint
CREATE TRIGGER "legacy_mappings_pending_owner" BEFORE INSERT ON "legacy_source_mappings"
  FOR EACH ROW EXECUTE FUNCTION "guard_pending_owned_insert"('IMPORT_MAPPING');
--> statement-breakpoint
CREATE FUNCTION "reject_sealed_baseline_insert"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM baseline_membership_seals
    WHERE project_id = NEW.project_id AND baseline_id = NEW.baseline_id) THEN
    RAISE EXCEPTION 'baseline membership is sealed' USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "baseline_scope_membership_sealed" BEFORE INSERT ON "baseline_scope_item_revisions"
  FOR EACH ROW EXECUTE FUNCTION "reject_sealed_baseline_insert"();
--> statement-breakpoint
CREATE TRIGGER "baseline_estimate_membership_sealed" BEFORE INSERT ON "baseline_estimate_revisions"
  FOR EACH ROW EXECUTE FUNCTION "reject_sealed_baseline_insert"();
--> statement-breakpoint
CREATE TRIGGER "baseline_phase_membership_sealed" BEFORE INSERT ON "baseline_phase_revisions"
  FOR EACH ROW EXECUTE FUNCTION "reject_sealed_baseline_insert"();
--> statement-breakpoint
CREATE TRIGGER "baseline_membership_seals_immutable" BEFORE UPDATE OR DELETE ON "baseline_membership_seals"
  FOR EACH ROW EXECUTE FUNCTION "reject_immutable_row_change"();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "validate_baseline_scope_member"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM baselines baseline JOIN scope_item_revisions revision
      ON revision.project_id = baseline.project_id AND revision.scope_item_id = NEW.scope_item_id
      AND revision.id = NEW.scope_item_revision_id
    WHERE baseline.project_id = NEW.project_id AND baseline.id = NEW.baseline_id
      AND revision.lifecycle_state = 'ACTIVE' AND revision.project_sequence <= baseline.snapshot_sequence
      AND NOT EXISTS (SELECT 1 FROM scope_item_revisions later
        WHERE later.project_id = revision.project_id AND later.scope_item_id = revision.scope_item_id
          AND later.project_sequence > revision.project_sequence
          AND later.project_sequence <= baseline.snapshot_sequence)
  ) THEN
    RAISE EXCEPTION 'baseline scope membership must be the latest active revision at the snapshot'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "validate_baseline_estimate_member"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM baselines baseline JOIN estimate_revisions revision
      ON revision.project_id = baseline.project_id AND revision.estimate_id = NEW.estimate_id
      AND revision.id = NEW.estimate_revision_id
    WHERE baseline.project_id = NEW.project_id AND baseline.id = NEW.baseline_id
      AND revision.lifecycle_state = 'ACTIVE' AND revision.project_sequence <= baseline.snapshot_sequence
      AND NOT EXISTS (SELECT 1 FROM estimate_revisions later
        WHERE later.project_id = revision.project_id AND later.estimate_id = revision.estimate_id
          AND later.project_sequence > revision.project_sequence
          AND later.project_sequence <= baseline.snapshot_sequence)
  ) THEN
    RAISE EXCEPTION 'baseline estimate membership must be the latest active revision at the snapshot'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "validate_baseline_phase_member"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM baselines baseline JOIN phase_revisions revision
      ON revision.project_id = baseline.project_id AND revision.phase_id = NEW.phase_id
      AND revision.id = NEW.phase_revision_id
    WHERE baseline.project_id = NEW.project_id AND baseline.id = NEW.baseline_id
      AND revision.project_sequence <= baseline.snapshot_sequence
      AND NOT EXISTS (SELECT 1 FROM phase_revisions later
        WHERE later.project_id = revision.project_id AND later.phase_id = revision.phase_id
          AND later.project_sequence > revision.project_sequence
          AND later.project_sequence <= baseline.snapshot_sequence)
  ) THEN
    RAISE EXCEPTION 'baseline phase membership must be the latest revision at the snapshot'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE FUNCTION "assert_complete_baseline_membership"(target_project uuid, target_baseline uuid, target_sequence bigint)
RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (
    WITH latest AS (
      SELECT DISTINCT ON (scope_item_id) scope_item_id, id, lifecycle_state
      FROM scope_item_revisions WHERE project_id = target_project AND project_sequence <= target_sequence
      ORDER BY scope_item_id, project_sequence DESC
    ), expected AS (SELECT scope_item_id, id FROM latest WHERE lifecycle_state = 'ACTIVE'),
    actual AS (SELECT scope_item_id, scope_item_revision_id AS id FROM baseline_scope_item_revisions
      WHERE project_id = target_project AND baseline_id = target_baseline)
    SELECT 1 FROM expected FULL JOIN actual USING (scope_item_id) WHERE expected.id IS DISTINCT FROM actual.id
  ) THEN
    RAISE EXCEPTION 'baseline scope membership must exactly equal whole-project state at its snapshot'
      USING ERRCODE = '23514';
  END IF;
  IF EXISTS (
    WITH latest AS (
      SELECT DISTINCT ON (estimate_id) estimate_id, id, lifecycle_state
      FROM estimate_revisions WHERE project_id = target_project AND project_sequence <= target_sequence
      ORDER BY estimate_id, project_sequence DESC
    ), expected AS (SELECT estimate_id, id FROM latest WHERE lifecycle_state = 'ACTIVE'),
    actual AS (SELECT estimate_id, estimate_revision_id AS id FROM baseline_estimate_revisions
      WHERE project_id = target_project AND baseline_id = target_baseline)
    SELECT 1 FROM expected FULL JOIN actual USING (estimate_id) WHERE expected.id IS DISTINCT FROM actual.id
  ) THEN
    RAISE EXCEPTION 'baseline estimate membership must exactly equal whole-project state at its snapshot'
      USING ERRCODE = '23514';
  END IF;
  IF EXISTS (
    WITH expected AS (
      SELECT DISTINCT ON (phase_id) phase_id, id
      FROM phase_revisions WHERE project_id = target_project AND project_sequence <= target_sequence
      ORDER BY phase_id, project_sequence DESC
    ), actual AS (SELECT phase_id, phase_revision_id AS id FROM baseline_phase_revisions
      WHERE project_id = target_project AND baseline_id = target_baseline)
    SELECT 1 FROM expected FULL JOIN actual USING (phase_id) WHERE expected.id IS DISTINCT FROM actual.id
  ) THEN
    RAISE EXCEPTION 'baseline phase membership must exactly equal whole-project state at its snapshot'
      USING ERRCODE = '23514';
  END IF;
  IF (SELECT count(*) FROM baseline_scope_item_revisions member JOIN scope_item_revisions revision
    ON revision.project_id = member.project_id AND revision.id = member.scope_item_revision_id
    WHERE member.project_id = target_project AND member.baseline_id = target_baseline
      AND revision.parent_scope_item_id IS NULL AND revision.node_type = 'GROUP') <> 1 THEN
    RAISE EXCEPTION 'baseline requires exactly one active group root' USING ERRCODE = '23514';
  END IF;
  IF EXISTS (
    SELECT 1 FROM baseline_scope_item_revisions member JOIN scope_item_revisions revision
      ON revision.project_id = member.project_id AND revision.id = member.scope_item_revision_id
    LEFT JOIN baseline_scope_item_revisions parent_member
      ON parent_member.project_id = member.project_id AND parent_member.baseline_id = member.baseline_id
      AND parent_member.scope_item_id = revision.parent_scope_item_id
    LEFT JOIN scope_item_revisions parent_revision ON parent_revision.project_id = parent_member.project_id
      AND parent_revision.id = parent_member.scope_item_revision_id
    WHERE member.project_id = target_project AND member.baseline_id = target_baseline
      AND revision.parent_scope_item_id IS NOT NULL
      AND (parent_member.scope_item_id IS NULL OR parent_revision.node_type <> 'GROUP')
  ) THEN
    RAISE EXCEPTION 'baseline scope hierarchy is not closed through groups' USING ERRCODE = '23514';
  END IF;
  IF EXISTS (
    SELECT 1 FROM baseline_scope_item_revisions member JOIN scope_item_revisions revision
      ON revision.project_id = member.project_id AND revision.id = member.scope_item_revision_id
    WHERE member.project_id = target_project AND member.baseline_id = target_baseline
      AND revision.node_type = 'WORK_PACKAGE' AND NOT EXISTS (
        SELECT 1 FROM baseline_estimate_revisions estimate_member JOIN estimate_revisions estimate_revision
          ON estimate_revision.project_id = estimate_member.project_id AND estimate_revision.id = estimate_member.estimate_revision_id
        WHERE estimate_member.project_id = member.project_id AND estimate_member.baseline_id = member.baseline_id
          AND estimate_revision.scope_item_id = member.scope_item_id)
  ) OR EXISTS (
    SELECT 1 FROM baseline_estimate_revisions member JOIN estimate_revisions revision
      ON revision.project_id = member.project_id AND revision.id = member.estimate_revision_id
    LEFT JOIN baseline_scope_item_revisions owner_member
      ON owner_member.project_id = member.project_id AND owner_member.baseline_id = member.baseline_id
      AND owner_member.scope_item_id = revision.scope_item_id
    LEFT JOIN scope_item_revisions owner_revision ON owner_revision.project_id = owner_member.project_id
      AND owner_revision.id = owner_member.scope_item_revision_id
    WHERE member.project_id = target_project AND member.baseline_id = target_baseline
      AND (owner_member.scope_item_id IS NULL OR owner_revision.node_type <> 'WORK_PACKAGE')
  ) THEN
    RAISE EXCEPTION 'baseline work packages and estimates are not complete' USING ERRCODE = '23514';
  END IF;
  IF EXISTS (
    SELECT 1 FROM baseline_phase_revisions member JOIN phase_revisions revision
      ON revision.project_id = member.project_id AND revision.id = member.phase_revision_id
    WHERE member.project_id = target_project AND member.baseline_id = target_baseline
      AND revision.parent_phase_id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM baseline_phase_revisions parent
          WHERE parent.project_id = member.project_id AND parent.baseline_id = member.baseline_id
            AND parent.phase_id = revision.parent_phase_id)
  ) THEN
    RAISE EXCEPTION 'baseline phase hierarchy is not closed' USING ERRCODE = '23514';
  END IF;
END;
$$;
--> statement-breakpoint
-- Definer privileges are limited to the internal seal write; app credentials cannot
-- insert/update/delete seals directly. Pin schemas including pg_temp last.
CREATE FUNCTION "seal_complete_baseline"() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  PERFORM public.assert_complete_baseline_membership(NEW.project_id, NEW.id, NEW.snapshot_sequence);
  INSERT INTO public.baseline_membership_seals(project_id, baseline_id) VALUES (NEW.project_id, NEW.id);
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "baseline_membership_complete_and_sealed" AFTER INSERT ON "baselines"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "seal_complete_baseline"();
--> statement-breakpoint
-- Verify existing history before freezing it; never silently repair a damaged snapshot.
DO $$
DECLARE baseline_record record;
BEGIN
  FOR baseline_record IN SELECT project_id, id, snapshot_sequence FROM baselines LOOP
    PERFORM assert_complete_baseline_membership(baseline_record.project_id, baseline_record.id, baseline_record.snapshot_sequence);
    INSERT INTO baseline_membership_seals(project_id, baseline_id) VALUES (baseline_record.project_id, baseline_record.id);
  END LOOP;
END;
$$;
