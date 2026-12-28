ALTER TABLE "phase_revisions" ADD COLUMN "lifecycle_state" "lifecycle_state" DEFAULT 'ACTIVE' NOT NULL;--> statement-breakpoint
ALTER TABLE "phase_revisions" ADD COLUMN "ends_with_milestone" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "phase_revisions" ADD COLUMN "milestone_label" text;--> statement-breakpoint
ALTER TABLE "phase_revisions" ADD CONSTRAINT "phase_revisions_milestone_label_valid" CHECK ("phase_revisions"."milestone_label" is null or (
        "phase_revisions"."milestone_label" = btrim("phase_revisions"."milestone_label", U&'\0009\000A\000B\000C\000D\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF')
        and char_length("phase_revisions"."milestone_label") between 1 and 12
      ));
--> statement-breakpoint
CREATE FUNCTION prevent_revision_of_retired_phase() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM phase_revisions revision
    WHERE revision.project_id = NEW.project_id AND revision.phase_id = NEW.phase_id
      AND revision.lifecycle_state = 'RETIRED'
  ) THEN
    RAISE EXCEPTION 'phase retirement is terminal' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER phase_revision_retirement_terminal BEFORE INSERT ON phase_revisions
  FOR EACH ROW EXECUTE FUNCTION prevent_revision_of_retired_phase();
