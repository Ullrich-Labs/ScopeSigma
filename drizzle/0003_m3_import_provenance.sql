CREATE TABLE "legacy_import_rows" (
	"id" uuid PRIMARY KEY NOT NULL,
	"project_id" uuid NOT NULL,
	"import_id" uuid NOT NULL,
	"source_row_key" text NOT NULL,
	"source_row_number" integer NOT NULL,
	"mapping_id" uuid NOT NULL,
	"scope_item_id" uuid NOT NULL,
	"scope_item_revision_id" uuid NOT NULL,
	"estimate_id" uuid,
	"estimate_revision_id" uuid,
	"source_expected_effort_hours" numeric(18, 6),
	"source_quoted_effort_hours" numeric(18, 6),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "legacy_import_rows_project_id_id_unique" UNIQUE("project_id","id"),
	CONSTRAINT "legacy_import_rows_import_row_unique" UNIQUE("project_id","import_id","source_row_key"),
	CONSTRAINT "legacy_import_rows_number_valid" CHECK ("legacy_import_rows"."source_row_number" > 0),
	CONSTRAINT "legacy_import_rows_estimate_pair_consistent" CHECK (("legacy_import_rows"."estimate_id" is null and "legacy_import_rows"."estimate_revision_id" is null)
        or ("legacy_import_rows"."estimate_id" is not null and "legacy_import_rows"."estimate_revision_id" is not null))
);
--> statement-breakpoint
CREATE TABLE "legacy_imports" (
	"id" uuid PRIMARY KEY NOT NULL,
	"project_id" uuid NOT NULL,
	"change_set_id" uuid NOT NULL,
	"committed_sequence" bigint NOT NULL,
	"source_filename" text NOT NULL,
	"source_version" text NOT NULL,
	"source_sheet" text NOT NULL,
	"source_table" text NOT NULL,
	"package_sha256" text NOT NULL,
	"authoritative_content_sha256" text NOT NULL,
	"adapter_version" text NOT NULL,
	"mapping_version" text NOT NULL,
	"format_profile_json" jsonb NOT NULL,
	"format_profile_sha256" text NOT NULL,
	"preview_sha256" text NOT NULL,
	"observed_project_sequence" bigint NOT NULL,
	"imported_by" uuid NOT NULL,
	"actor_assurance" "actor_assurance" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "legacy_imports_project_id_id_unique" UNIQUE("project_id","id"),
	CONSTRAINT "legacy_imports_project_preview_unique" UNIQUE("project_id","preview_sha256"),
	CONSTRAINT "legacy_imports_sequence_positive" CHECK ("legacy_imports"."committed_sequence" > 0),
	CONSTRAINT "legacy_imports_observed_sequence_nonnegative" CHECK ("legacy_imports"."observed_project_sequence" >= 0),
	CONSTRAINT "legacy_imports_checksums_valid" CHECK ("legacy_imports"."package_sha256" ~ '^[0-9A-F]{64}$'
        and "legacy_imports"."authoritative_content_sha256" ~ '^[0-9A-F]{64}$'
        and "legacy_imports"."format_profile_sha256" ~ '^[0-9A-F]{64}$'
        and "legacy_imports"."preview_sha256" ~ '^[0-9A-F]{64}$')
);
--> statement-breakpoint
CREATE TABLE "legacy_source_mappings" (
	"id" uuid PRIMARY KEY NOT NULL,
	"project_id" uuid NOT NULL,
	"source_version" text NOT NULL,
	"source_sheet" text NOT NULL,
	"source_table" text NOT NULL,
	"source_row_key" text NOT NULL,
	"mapping_version" text NOT NULL,
	"scope_item_id" uuid NOT NULL,
	"created_import_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "legacy_source_mappings_project_id_id_unique" UNIQUE("project_id","id"),
	CONSTRAINT "legacy_source_mappings_source_key_unique" UNIQUE("project_id","source_version","source_sheet","source_table","source_row_key"),
	CONSTRAINT "legacy_source_mappings_project_scope_unique" UNIQUE("project_id","scope_item_id"),
	CONSTRAINT "legacy_source_mappings_row_key_nonblank" CHECK (btrim("legacy_source_mappings"."source_row_key") <> '')
);
--> statement-breakpoint
ALTER TABLE "legacy_import_rows" ADD CONSTRAINT "legacy_import_rows_import_fk" FOREIGN KEY ("project_id","import_id") REFERENCES "public"."legacy_imports"("project_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "legacy_import_rows" ADD CONSTRAINT "legacy_import_rows_mapping_fk" FOREIGN KEY ("project_id","mapping_id") REFERENCES "public"."legacy_source_mappings"("project_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "legacy_import_rows" ADD CONSTRAINT "legacy_import_rows_scope_revision_fk" FOREIGN KEY ("project_id","scope_item_id","scope_item_revision_id") REFERENCES "public"."scope_item_revisions"("project_id","scope_item_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "legacy_import_rows" ADD CONSTRAINT "legacy_import_rows_estimate_revision_fk" FOREIGN KEY ("project_id","estimate_id","estimate_revision_id") REFERENCES "public"."estimate_revisions"("project_id","estimate_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "legacy_imports" ADD CONSTRAINT "legacy_imports_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "legacy_imports" ADD CONSTRAINT "legacy_imports_imported_by_users_id_fk" FOREIGN KEY ("imported_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "legacy_imports" ADD CONSTRAINT "legacy_imports_change_set_fk" FOREIGN KEY ("project_id","change_set_id") REFERENCES "public"."change_sets"("project_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "legacy_source_mappings" ADD CONSTRAINT "legacy_source_mappings_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "legacy_source_mappings" ADD CONSTRAINT "legacy_source_mappings_scope_fk" FOREIGN KEY ("project_id","scope_item_id") REFERENCES "public"."scope_items"("project_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "legacy_source_mappings" ADD CONSTRAINT "legacy_source_mappings_import_fk" FOREIGN KEY ("project_id","created_import_id") REFERENCES "public"."legacy_imports"("project_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "legacy_imports_project_sequence_index" ON "legacy_imports" USING btree ("project_id","committed_sequence");--> statement-breakpoint
CREATE OR REPLACE FUNCTION validate_legacy_import_pending_sequence()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE current_sequence bigint;
BEGIN
  SELECT change_sequence INTO current_sequence FROM projects WHERE id = NEW.project_id;
  IF current_sequence IS NULL OR NEW.observed_project_sequence <> current_sequence
    OR NEW.committed_sequence <> current_sequence + 1 THEN
    RAISE EXCEPTION 'legacy import sequence is stale or invalid' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION validate_legacy_import_committed_sequence()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE current_sequence bigint;
BEGIN
  SELECT change_sequence INTO current_sequence FROM projects WHERE id = NEW.project_id;
  IF current_sequence IS NULL OR NEW.committed_sequence <> current_sequence THEN
    RAISE EXCEPTION 'legacy import sequence did not commit atomically' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER "legacy_import_pending_sequence_valid" BEFORE INSERT ON "legacy_imports"
  FOR EACH ROW EXECUTE FUNCTION "validate_legacy_import_pending_sequence"();--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "legacy_import_committed_sequence_valid" AFTER INSERT ON "legacy_imports"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "validate_legacy_import_committed_sequence"();--> statement-breakpoint
CREATE TRIGGER "legacy_imports_immutable" BEFORE UPDATE OR DELETE ON "legacy_imports"
  FOR EACH ROW EXECUTE FUNCTION "reject_immutable_row_change"();--> statement-breakpoint
CREATE TRIGGER "legacy_source_mappings_immutable" BEFORE UPDATE OR DELETE ON "legacy_source_mappings"
  FOR EACH ROW EXECUTE FUNCTION "reject_immutable_row_change"();--> statement-breakpoint
CREATE TRIGGER "legacy_import_rows_immutable" BEFORE UPDATE OR DELETE ON "legacy_import_rows"
  FOR EACH ROW EXECUTE FUNCTION "reject_immutable_row_change"();
