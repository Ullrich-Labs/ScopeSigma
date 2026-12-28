CREATE TABLE "company_logo_revisions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"revision" bigint NOT NULL,
	"actor_user_id" uuid NOT NULL,
	"actor_name" text NOT NULL,
	"actor_assurance" "actor_assurance" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"mime_type" text,
	"width" integer,
	"height" integer,
	"bytes" "bytea",
	CONSTRAINT "company_logo_revisions_revision_unique" UNIQUE("revision"),
	CONSTRAINT "company_logo_revisions_revision_positive" CHECK ("company_logo_revisions"."revision" > 0),
	CONSTRAINT "company_logo_revisions_image_complete" CHECK (
    ("company_logo_revisions"."bytes" is null and "company_logo_revisions"."mime_type" is null and "company_logo_revisions"."width" is null and "company_logo_revisions"."height" is null)
    or ("company_logo_revisions"."bytes" is not null and "company_logo_revisions"."mime_type" is not null and "company_logo_revisions"."width" is not null and "company_logo_revisions"."height" is not null
      and octet_length("company_logo_revisions"."bytes") between 1 and 1048576
      and "company_logo_revisions"."mime_type" in ('image/png', 'image/jpeg')
      and "company_logo_revisions"."width" between 1 and 4096 and "company_logo_revisions"."height" between 1 and 4096)
  )
);
--> statement-breakpoint
ALTER TABLE "company_logo_revisions" ADD CONSTRAINT "company_logo_revisions_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
CREATE TRIGGER company_logo_revisions_immutable
  BEFORE UPDATE OR DELETE ON public.company_logo_revisions
  FOR EACH ROW EXECUTE FUNCTION public.reject_immutable_row_change();
