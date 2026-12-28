ALTER TABLE "project_access_grants" DROP CONSTRAINT "project_grants_end_reason";--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "upn" text;--> statement-breakpoint
CREATE INDEX "users_email_idx" ON "users" USING btree ("email");--> statement-breakpoint
CREATE INDEX "users_upn_idx" ON "users" USING btree ("upn");--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_upn_normalized" CHECK ("users"."upn" is null or ("users"."upn" = lower(btrim("users"."upn")) and "users"."upn" <> ''));--> statement-breakpoint
ALTER TABLE "project_access_grants" ADD CONSTRAINT "project_grants_end_reason" CHECK ("project_access_grants"."end_reason" in ('REVOKED', 'ROLE_CHANGED', 'ACTIVATED', 'OWNER_REASSIGNED', 'SUPERSEDED'));
--> statement-breakpoint
-- The verified UPN is refreshable profile data. Stable identity stays immutable.
CREATE OR REPLACE FUNCTION public.guard_user_identity() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND OLD.identity_source::text = 'ENTRA' THEN
    IF (to_jsonb(OLD) - ARRAY['email', 'email_source', 'upn', 'last_signed_in_at']) =
       (to_jsonb(NEW) - ARRAY['email', 'email_source', 'upn', 'last_signed_in_at']) THEN
      RETURN NEW;
    END IF;
  END IF;
  RAISE EXCEPTION 'users identity is immutable' USING ERRCODE = '55000';
END;
$$;
