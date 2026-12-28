-- ADR-027: bound baseline ownership validation without changing membership rules.
-- Historical migrations, exact membership checks, hierarchy checks, and seals remain intact.
CREATE OR REPLACE FUNCTION "assert_complete_baseline_membership"(target_project uuid, target_baseline uuid, target_sequence bigint)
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
  -- Capture each side once. A correlated anti-join can repeatedly scan every
  -- estimate when a newly inserted baseline is underestimated by the planner.
  -- A full join retains both directions: no missing estimate, and no estimate
  -- whose captured owner is missing or is a group. Active-estimate uniqueness
  -- remains enforced independently by estimates_one_active_per_scope_item.
  IF EXISTS (
    WITH work_packages AS MATERIALIZED (
      SELECT member.scope_item_id
      FROM baseline_scope_item_revisions member JOIN scope_item_revisions revision
        ON revision.project_id = member.project_id AND revision.id = member.scope_item_revision_id
      WHERE member.project_id = target_project AND member.baseline_id = target_baseline
        AND revision.node_type = 'WORK_PACKAGE'
    ), estimate_owners AS MATERIALIZED (
      SELECT revision.scope_item_id
      FROM baseline_estimate_revisions member JOIN estimate_revisions revision
        ON revision.project_id = member.project_id AND revision.id = member.estimate_revision_id
      WHERE member.project_id = target_project AND member.baseline_id = target_baseline
    )
    SELECT 1 FROM work_packages FULL JOIN estimate_owners USING (scope_item_id)
      WHERE work_packages.scope_item_id IS NULL OR estimate_owners.scope_item_id IS NULL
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
