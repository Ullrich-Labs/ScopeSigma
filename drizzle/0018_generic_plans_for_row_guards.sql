-- F-19: per-row integrity guards keep cached generic plans in every session.
-- Under plan_cache_mode=force_custom_plan every guard statement was replanned
-- for every queued row event (about 59,000 plans in the dense F-19 refresh
-- COMMIT: about 4.7 s planning against about 1.0 s execution, partial
-- statement statistics). The statements are identity or project-row lookups
-- (fenced by OFFSET 0 where 0011/0017 require it) plus index range reads bounded
-- by one entity (root count, children of one parent, estimates of one owner,
-- ancestor walks). On the F-19 fixtures generic plans kept the same buffer costs
-- and removed the replanning overhead; cost still grows with one entity's
-- history or depth. Any statement later added to these functions inherits
-- generic planning. Function bodies, trigger timing, deferral, predicates and
-- errors are unchanged.
ALTER FUNCTION validate_current_scope_state() SET plan_cache_mode = force_generic_plan;
--> statement-breakpoint
ALTER FUNCTION validate_current_estimate_state() SET plan_cache_mode = force_generic_plan;
--> statement-breakpoint
ALTER FUNCTION validate_latest_current_revision() SET plan_cache_mode = force_generic_plan;
--> statement-breakpoint
ALTER FUNCTION validate_current_phase_state() SET plan_cache_mode = force_generic_plan;
--> statement-breakpoint
ALTER FUNCTION validate_scope_revision_sequence() SET plan_cache_mode = force_generic_plan;
--> statement-breakpoint
ALTER FUNCTION validate_project_revision_committed_sequence() SET plan_cache_mode = force_generic_plan;
--> statement-breakpoint
ALTER FUNCTION validate_change_set_committed_sequence() SET plan_cache_mode = force_generic_plan;
--> statement-breakpoint
ALTER FUNCTION validate_audit_event_committed_sequence() SET plan_cache_mode = force_generic_plan;
--> statement-breakpoint
ALTER FUNCTION validate_mutation_receipt_sequence() SET plan_cache_mode = force_generic_plan;
--> statement-breakpoint
ALTER FUNCTION guard_pending_owned_insert() SET plan_cache_mode = force_generic_plan;
