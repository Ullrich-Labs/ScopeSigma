CREATE TABLE "calculator_definition_events" (
	"id" uuid PRIMARY KEY NOT NULL,
	"model_version_id" uuid NOT NULL,
	"request_id" uuid NOT NULL,
	"action" text NOT NULL,
	"command_json" jsonb NOT NULL,
	"result_json" jsonb NOT NULL,
	"actor_id" uuid NOT NULL,
	"actor_assurance" "actor_assurance" NOT NULL,
	"actor_name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "calculator_definition_events_request_id_unique" UNIQUE("request_id"),
	CONSTRAINT "calculator_definition_events_action" CHECK ("calculator_definition_events"."action" in ('create','save','validate','publish')),
	CONSTRAINT "calculator_definition_events_actor" CHECK (btrim("calculator_definition_events"."actor_name") <> '')
);
--> statement-breakpoint
ALTER TABLE "calculation_model_versions" ADD COLUMN "configured_definition_json" jsonb;--> statement-breakpoint
ALTER TABLE "calculation_model_versions" ADD COLUMN "draft_revision" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "calculator_definition_events" ADD CONSTRAINT "calculator_definition_events_model_version_id_calculation_model_versions_id_fk" FOREIGN KEY ("model_version_id") REFERENCES "public"."calculation_model_versions"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "calculator_definition_events" ADD CONSTRAINT "calculator_definition_events_actor_id_users_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "calculator_definition_events_model_idx" ON "calculator_definition_events" USING btree ("model_version_id");--> statement-breakpoint
ALTER TABLE "calculation_model_versions" ADD CONSTRAINT "calculation_model_versions_configured_revision" CHECK (("calculation_model_versions"."configured_definition_json" is null and "calculation_model_versions"."draft_revision" = 0) or ("calculation_model_versions"."configured_definition_json" is not null and "calculation_model_versions"."draft_revision" > 0 and "calculation_model_versions"."configured_definition_json"->>'engine' = 'component-build-up-v1'));
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "protect_model_version"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'calculation model versions cannot be deleted' USING ERRCODE = '55000';
  END IF;
  IF NEW.id <> OLD.id OR NEW.family_id <> OLD.family_id OR NEW.version <> OLD.version
    OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'calculation model version identity is immutable' USING ERRCODE = '55000';
  END IF;
  IF OLD.configured_definition_json IS NULL AND
    (NEW.configured_definition_json IS DISTINCT FROM OLD.configured_definition_json OR NEW.draft_revision <> OLD.draft_revision) THEN
    RAISE EXCEPTION 'built-in model identity cannot become a configured calculator' USING ERRCODE = '55000';
  END IF;
  IF OLD.status <> 'DRAFT' THEN
    IF NOT (
      OLD.status = 'PUBLISHED' AND NEW.status = 'RETIRED'
      AND NEW.input_schema_json = OLD.input_schema_json
      AND NEW.component_manifest_json = OLD.component_manifest_json
      AND NEW.rounding_manifest_json = OLD.rounding_manifest_json
      AND NEW.implementation_reference = OLD.implementation_reference
      AND NEW.configured_definition_json IS NOT DISTINCT FROM OLD.configured_definition_json
      AND NEW.draft_revision = OLD.draft_revision
      AND NEW.published_by = OLD.published_by
      AND NEW.published_at = OLD.published_at
    ) THEN
      RAISE EXCEPTION 'published calculation model content is immutable'
        USING ERRCODE = '55000';
    END IF;
  ELSIF NEW.status NOT IN ('DRAFT', 'PUBLISHED') THEN
    RAISE EXCEPTION 'a draft model can only remain draft or be published'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "calculator_definition_events_immutable" BEFORE UPDATE OR DELETE ON "calculator_definition_events"
  FOR EACH ROW EXECUTE FUNCTION "reject_immutable_row_change"();
