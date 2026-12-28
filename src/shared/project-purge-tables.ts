/** ADR-049: exact count keys. Catalog coverage is checked by integration tests. */
export const projectPurgeTables = [
  "audit_events", "baseline_estimate_revisions", "baseline_membership_seals", "baseline_phase_revisions", "baseline_scope_item_revisions", "baselines",
  "billing_package_revisions", "billing_packages", "change_sets", "department_revisions", "departments", "estimate_components", "estimate_revision_lookup_versions", "estimate_revisions", "estimates", "legacy_import_rows", "legacy_imports",
  "legacy_source_mappings", "phase_allocations", "phase_revisions", "phases", "project_access_grants", "project_dimension_value_revisions", "project_dimension_values", "project_dimensions", "project_mutation_requests", "project_staffing_setting_revisions", "project_template_revisions", "project_weekly_hours_setting_revisions",
  "resource_type_revisions", "resource_types", "scope_item_copy_provenance", "scope_item_revision_dimension_values", "scope_item_revision_resource_assignments", "scope_item_revision_tags", "scope_item_revisions", "scope_items", "tag_revisions", "tags", "weekly_hours_snapshots",
] as const;
export type ProjectRowCounts = Record<(typeof projectPurgeTables)[number], number>;
