-- ADR-045 coordinated cutover: stop application readers/writers before applying.
-- Constant fast default supplies interpretation metadata only; no historical tuple rewrite.
LOCK TABLE projects, scope_items, scope_item_revisions, estimates, estimate_revisions,
  phases, phase_revisions, phase_allocations, scope_item_revision_resource_assignments,
  baselines, baseline_scope_item_revisions, baseline_estimate_revisions,
  baseline_phase_revisions, baseline_membership_seals IN SHARE ROW EXCLUSIVE MODE;
--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM scope_items entity LEFT JOIN LATERAL (
      SELECT id FROM scope_item_revisions WHERE project_id=entity.project_id AND scope_item_id=entity.id
      ORDER BY project_sequence DESC LIMIT 1
    ) latest ON true
    WHERE latest.id IS NULL OR entity.current_revision_id IS DISTINCT FROM latest.id
  ) THEN
    RAISE EXCEPTION 'D-089 migration refused: scope_items current pointer is not its latest revision; investigate without rewriting history' USING ERRCODE='23514';
  END IF;
  IF EXISTS (
    SELECT 1 FROM estimates entity LEFT JOIN LATERAL (
      SELECT id FROM estimate_revisions WHERE project_id=entity.project_id AND estimate_id=entity.id
      ORDER BY project_sequence DESC LIMIT 1
    ) latest ON true
    WHERE latest.id IS NULL OR entity.current_revision_id IS DISTINCT FROM latest.id
  ) THEN
    RAISE EXCEPTION 'D-089 migration refused: estimates current pointer is not its latest revision; investigate without rewriting history' USING ERRCODE='23514';
  END IF;
  IF EXISTS (
    SELECT 1 FROM phases entity LEFT JOIN LATERAL (
      SELECT id FROM phase_revisions WHERE project_id=entity.project_id AND phase_id=entity.id
      ORDER BY project_sequence DESC LIMIT 1
    ) latest ON true
    WHERE latest.id IS NULL OR entity.current_revision_id IS DISTINCT FROM latest.id
  ) THEN
    RAISE EXCEPTION 'D-089 migration refused: phases current pointer is not its latest revision; investigate without rewriting history' USING ERRCODE='23514';
  END IF;
END;
$$;

--> statement-breakpoint
DO $$
DECLARE b record;
BEGIN
  FOR b IN SELECT * FROM baselines LOOP
    PERFORM assert_complete_baseline_membership(b.project_id, b.id, b.snapshot_sequence);
    IF NOT EXISTS (SELECT 1 FROM baseline_membership_seals s WHERE s.project_id=b.project_id AND s.baseline_id=b.id) THEN
      RAISE EXCEPTION 'D-089 migration refused: baseline is not sealed' USING ERRCODE='23514';
    END IF;
  END LOOP;
END;
$$;
--> statement-breakpoint
ALTER TABLE baselines ADD COLUMN phase_resolution_mode text NOT NULL DEFAULT 'LEGACY_PINNED';
--> statement-breakpoint
ALTER TABLE baselines ADD CONSTRAINT baselines_phase_resolution_mode_valid
  CHECK (phase_resolution_mode IN ('LEGACY_PINNED', 'CAPTURED_PHASE'));
--> statement-breakpoint
ALTER TABLE baselines ALTER COLUMN phase_resolution_mode DROP DEFAULT;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION validate_baseline_snapshot() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE current_sequence bigint;
BEGIN
  SELECT change_sequence INTO current_sequence FROM projects WHERE id = NEW.project_id;
  IF NEW.snapshot_sequence <> current_sequence THEN
    RAISE EXCEPTION 'baseline snapshot sequence must equal the locked current sequence' USING ERRCODE='23514';
  END IF;
  IF NEW.phase_resolution_mode IS DISTINCT FROM 'CAPTURED_PHASE' THEN
    RAISE EXCEPTION 'new baselines require CAPTURED_PHASE resolution' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END;
$$;
