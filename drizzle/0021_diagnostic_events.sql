CREATE TABLE "diagnostic_events" (
	"id" uuid PRIMARY KEY NOT NULL,
	"time" timestamp with time zone NOT NULL,
	"client_time" timestamp with time zone,
	"level" text NOT NULL,
	"source" text NOT NULL,
	"action" text NOT NULL,
	"subject_project_id" uuid,
	"actor_key" uuid,
	"actor_name" text,
	"outcome" text,
	"http_method" text,
	"http_route" text,
	"http_status" integer,
	"duration_ms" integer,
	"request_id" uuid,
	"error_name" text,
	"error_code" text,
	"error_stack" text,
	"detail_time" timestamp with time zone,
	"detail_count" integer,
	"detail_label" text,
	"message" text NOT NULL,
	"client_session" uuid,
	"browser" text,
	"server_instance" uuid NOT NULL
);
--> statement-breakpoint
CREATE INDEX "diagnostic_events_started_idx" ON "diagnostic_events" USING btree ("time" DESC NULLS LAST,"id" DESC NULLS LAST) WHERE "diagnostic_events"."action" = 'database.started_observed';--> statement-breakpoint
CREATE INDEX "diagnostic_events_time_idx" ON "diagnostic_events" USING btree ("time" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "diagnostic_events_level_time_idx" ON "diagnostic_events" USING btree ("level","time" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "diagnostic_events_project_time_idx" ON "diagnostic_events" USING btree ("subject_project_id","time" DESC NULLS LAST);
--> statement-breakpoint
CREATE FUNCTION public.diagnostic_events_prune() RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE protected_id uuid;
BEGIN
  -- Serialize across server processes too; inserts never acquire this lock.
  PERFORM pg_advisory_xact_lock(18407, 111);
  SELECT id INTO protected_id FROM public.diagnostic_events
    WHERE action = 'database.started_observed' ORDER BY time DESC, id DESC LIMIT 1;
  DELETE FROM public.diagnostic_events WHERE time < now() - interval '7 days'
    AND id IS DISTINCT FROM protected_id;
  -- Materialize once even when stale statistics estimate a nearly empty table.
  WITH surplus AS MATERIALIZED (
    SELECT id FROM public.diagnostic_events ORDER BY time DESC, id DESC OFFSET 100000
  )
  DELETE FROM public.diagnostic_events AS events USING surplus
    WHERE events.id = surplus.id AND events.id IS DISTINCT FROM protected_id;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.diagnostic_events_prune() FROM PUBLIC;
