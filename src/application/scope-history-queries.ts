import type { Actor } from "./project-command-schemas";
import { sql, type SQL } from "drizzle-orm";
import type { ScopeSigmaDatabase, ScopeSigmaTransaction } from "@/db/client";
import { HISTORY_LIMITS, type HistoryField, type HistoryValue, type WorkspaceHistoryRevision } from "@/contracts/scope-workspace";

// These are storage projections, not calculations. Numeric values remain decimal
// strings. Association surrogate/owner IDs are excluded: carry-forward inserts
// new association rows but preserves their semantic content and exact pins.
const scopeFields = {
  nodeType: "node_type", parentScopeItemId: "parent_scope_item_id", sortOrder: "sort_order",
  outlineCode: "outline_code", title: "title", description: "description",
  // D-208: one resolved Department/Expertise per work-package revision, compared by entry id.
  // Revisions from before migration 0032 resolve through converted_from with the same btrim the
  // migration used; later revisions store the id and no text. Comparing the two raw columns
  // would report changes that never happened. Groups keep only their legacy text.
  department: "(case when r.node_type = 'WORK_PACKAGE' then coalesce(r.department_id, (select d.id from departments d where d.project_id = r.project_id and d.converted_from = btrim(r.discipline))) end)",
  discipline: "(case when r.node_type = 'GROUP' then r.discipline end)",
  // D-222: the item's own billing package, shown as its ID and name as of each revision.
  billingPackage: "billing_package_id",
  actualEffortHours: "actual_effort_hours::text", completionPercent: "completion_percent::text", contractType: "contract_type::text", statusCode: "status_code", lifecycleState: "lifecycle_state", retiredReason: "retired_reason",
};
const estimateFields = {
  scopeItemId: "scope_item_id", modelVersionId: "model_version_id", inputs: "inputs_json",
  expectedEffortHours: "expected_effort_hours::text", contingencyHours: "contingency_hours::text",
  commercialBufferHours: "commercial_buffer_hours::text", quotedEffortHours: "quoted_effort_hours::text",
  trace: "calculation_trace_json", warnings: "warnings_json", overrideSummary: "override_summary",
  lifecycleState: "lifecycle_state", retiredReason: "retired_reason",
};

function scalarFields(fields: Record<string, string>): SQL {
  // Only the fixed identifiers above are interpolated; all request data is bound.
  return sql.raw(`jsonb_build_object(${Object.entries(fields).map(([key, column]) => `'${key}', ${column.startsWith("(") ? column : `r.${column}`}`).join(", ")})`);
}

function collection(table: string, owner: string, order: string, value: string): SQL {
  return sql`(select jsonb_build_object('value', coalesce(jsonb_agg(entry.value order by entry.position)
    filter (where entry.position <= ${HISTORY_LIMITS.collectionEntries}), '[]'::jsonb),
    'incomplete', count(*) > ${HISTORY_LIMITS.collectionEntries})
    from (select ${sql.raw(value)} as value, row_number() over (order by ${sql.raw(order)}) as position
      from (select * from ${sql.raw(table)} a
        where a.project_id = r.project_id and a.${sql.raw(owner)} = r.id
        order by ${sql.raw(order)} limit ${HISTORY_LIMITS.collectionEntries + 1}) a) entry)`;
}

const scopeCollections = sql`jsonb_build_object(
  'tags', ${collection("scope_item_revision_tags", "scope_item_revision_id", "a.tag_id", "to_jsonb(a.tag_id)")},
  'dimensions', ${collection("scope_item_revision_dimension_values", "scope_item_revision_id", "a.dimension_id, a.value_id", "jsonb_build_object('dimensionId', a.dimension_id, 'valueId', a.value_id)")},
  'resourceAssignments', ${collection("scope_item_revision_resource_assignments", "scope_item_revision_id", "a.resource_type_id, a.phase_id", "jsonb_build_object('resourceTypeId', a.resource_type_id, 'phaseId', a.phase_id, 'phaseRevisionId', a.phase_revision_id, 'assignmentUnits', a.assignment_units::text, 'sortOrder', a.sort_order)")}
)`;
const estimateCollections = sql`jsonb_build_object(
  'lookupVersionIds', ${collection("estimate_revision_lookup_versions", "estimate_revision_id", "a.lookup_set_version_id", "to_jsonb(a.lookup_set_version_id)")},
  'components', ${collection("estimate_components", "estimate_revision_id", "a.component_key", "jsonb_build_object('key', a.component_key, 'label', a.label, 'category', a.metric_category, 'hours', a.hours::text, 'source', a.source_kind, 'isOverridden', a.is_overridden, 'overrideReason', a.override_reason, 'trace', a.trace_json, 'sortOrder', a.sort_order)")},
  'allocations', ${collection("phase_allocations", "estimate_revision_id", "a.allocation_target_key, a.phase_id", "jsonb_build_object('target', a.allocation_target_key, 'phaseId', a.phase_id, 'phaseRevisionId', a.phase_revision_id, 'basisType', a.basis_type, 'basisValue', a.basis_value::text, 'hours', a.resolved_hours::text, 'sortOrder', a.sort_order)")}
)`;

export interface HistoryFieldRow {
  field: string; changed: boolean; previousPresent: boolean;
  previousText: string | null; nextText: string; previousTruncated: boolean; nextTruncated: boolean;
  previousCollectionTruncated: boolean; nextCollectionTruncated: boolean;
}

function value(present: boolean, text: string | null, truncated: boolean, collectionTruncated: boolean): HistoryValue {
  return { present, value: present && !truncated && text !== null ? JSON.parse(text) : null,
    preview: truncated ? text : null, truncated, collectionTruncated };
}

export function historyField(row: HistoryFieldRow): HistoryField {
  const incomplete = row.previousCollectionTruncated || row.nextCollectionTruncated;
  const status = incomplete ? "INCOMPLETE" : !row.previousPresent ? "ADDED" : row.changed ? "CHANGED" : "UNCHANGED";
  return { field: row.field, status,
    previous: status === "UNCHANGED"
      ? { present: row.previousPresent, truncated: row.previousTruncated, collectionTruncated: row.previousCollectionTruncated }
      : value(row.previousPresent, row.previousText, row.previousTruncated, row.previousCollectionTruncated),
    next: value(true, row.nextText, row.nextTruncated, row.nextCollectionTruncated) };
}

interface HistoryRow extends Record<string, unknown> {
  // Raw node-postgres execution bypasses Drizzle column mapping: int4 is a
  // number, int8 is a string, and Drizzle's timestamp parser returns a string.
  kind: "Scope" | "Estimate"; entity_id: string; id: string; revision_number: number; project_sequence: string;
  title: string; lifecycle: string; change_set_id: string; created_by: string; actor_assurance: Actor["assurance"]; created_at: string;
  previous_id: string | null; previous_number: number | null; previous_sequence: string | null;
  code: string | null; reason: string; explanation: string; source_type: string; source_reference: string | null; actor_name: string;
  fields: HistoryFieldRow[]; metadata_truncated: string[];
}

type DepartmentNames = (id: string, sequence: number) => string;

/** D-208: the as-of name of each department the page shows; renames never count as item changes. */
async function departmentNamesAt(tx: ScopeSigmaTransaction, projectId: string, rows: HistoryRow[], sequence: number): Promise<DepartmentNames> {
  const ids = new Set<string>();
  for (const row of rows) for (const field of row.fields) {
    if (field.field !== "department") continue;
    for (const text of [field.nextText, field.previousText]) { const id = text ? JSON.parse(text) as unknown : null; if (typeof id === "string") ids.add(id); }
  }
  if (!ids.size) return id => id;
  const list = sql.join([...ids].map(id => sql`${id}::uuid`), sql`, `);
  const entries = await tx.execute<{ id: string; original_name: string }>(sql`select id, original_name from departments where project_id = ${projectId}::uuid and id in (${list})`);
  const revisions = await tx.execute<{ department_id: string; change_sequence: string; name: string }>(sql`select department_id, change_sequence, name from department_revisions
    where project_id = ${projectId}::uuid and department_id in (${list}) and change_sequence <= ${sequence} order by change_sequence`);
  const original = new Map(entries.rows.map(row => [row.id, row.original_name]));
  return (id, at) => revisions.rows.filter(row => row.department_id === id && Number(row.change_sequence) <= at).at(-1)?.name ?? original.get(id) ?? id;
}

/** D-222: "ID · name" of each billing package the page shows, as of the revision's sequence. */
async function billingPackageNamesAt(tx: ScopeSigmaTransaction, projectId: string, rows: HistoryRow[], sequence: number): Promise<DepartmentNames> {
  const ids = new Set<string>();
  for (const row of rows) for (const field of row.fields) {
    if (field.field !== "billingPackage") continue;
    for (const text of [field.nextText, field.previousText]) { const id = text ? JSON.parse(text) as unknown : null; if (typeof id === "string") ids.add(id); }
  }
  if (!ids.size) return id => id;
  const list = sql.join([...ids].map(id => sql`${id}::uuid`), sql`, `);
  const revisions = await tx.execute<{ billing_package_id: string; project_sequence: string; code: string; name: string }>(sql`select billing_package_id, project_sequence, code, name
    from billing_package_revisions where project_id = ${projectId}::uuid and billing_package_id in (${list}) and project_sequence <= ${sequence} order by project_sequence`);
  return (id, at) => {
    const revision = revisions.rows.filter(row => row.billing_package_id === id && Number(row.project_sequence) <= at).at(-1);
    return revision ? `${revision.code} · ${revision.name}` : id;
  };
}

function namedDepartment(field: HistoryField, names: DepartmentNames, sequence: number, previousSequence: number | null): HistoryField {
  const name = <T,>(value: T, at: number | null): T | string => typeof value === "string" && at !== null ? names(value, at) : value;
  const previous = "value" in field.previous ? { ...field.previous, value: name(field.previous.value, previousSequence) } : field.previous;
  return { ...field, previous, next: { ...field.next, value: name(field.next.value, sequence) } };
}

/** One bounded SQL statement, independent of the number of revisions returned.
 * Exact predecessors use the existing (project, entity, project_sequence) index.
 * Collections use owner-prefixed indexes and inspect at most 101 entries per side.
 */
export async function scopeHistory(database: ScopeSigmaDatabase, projectId: string, itemId: string, sequence: number) {
  const result = await database.transaction(async tx => {
    await tx.execute(sql`set local statement_timeout = ${sql.raw(String(HISTORY_LIMITS.statementTimeoutMs))}`);
    const rows = await tx.execute<HistoryRow>(sql`
    with candidates as materialized (
      (select 'Scope'::text as kind, id, scope_item_id as entity_id, project_sequence
        from scope_item_revisions where project_id = ${projectId}::uuid and scope_item_id = ${itemId}::uuid
          and project_sequence <= ${sequence} order by project_sequence desc limit ${HISTORY_LIMITS.revisions + 1})
      union all
      (select 'Estimate'::text, id, estimate_id, project_sequence
        from estimate_revisions where project_id = ${projectId}::uuid and scope_item_id = ${itemId}::uuid
          and project_sequence <= ${sequence} order by project_sequence desc, id desc limit ${HISTORY_LIMITS.revisions + 1})
    ), page as materialized (
      select * from candidates order by project_sequence desc, kind, id desc limit ${HISTORY_LIMITS.revisions + 1}
    ), pairs as materialized (
      select c.*, n.revision_number, n.change_set_id, n.created_by, n.actor_assurance, n.created_at,
        n.title, n.lifecycle_state::text as lifecycle,
        p.id as previous_id, p.revision_number as previous_number, p.project_sequence as previous_sequence
      from page c join scope_item_revisions n on c.kind = 'Scope' and n.project_id = ${projectId}::uuid and n.id = c.id
      left join lateral (select p.* from scope_item_revisions p
        where p.project_id = n.project_id and p.scope_item_id = n.scope_item_id and p.project_sequence < n.project_sequence
        order by p.project_sequence desc limit 1) p on true
      union all
      select c.*, n.revision_number, n.change_set_id, n.created_by, n.actor_assurance, n.created_at,
        n.expected_effort_hours::text || ' expected hours', n.lifecycle_state::text,
        p.id, p.revision_number, p.project_sequence
      from page c join estimate_revisions n on c.kind = 'Estimate' and n.project_id = ${projectId}::uuid and n.id = c.id
      left join lateral (select p.* from estimate_revisions p
        where p.project_id = n.project_id and p.estimate_id = n.estimate_id and p.project_sequence < n.project_sequence
        order by p.project_sequence desc limit 1) p on true
    ), owners as materialized (
      select kind, id from pairs union select kind, previous_id from pairs where previous_id is not null
    ), contents as materialized (
      select o.kind, r.id, ${scalarFields(scopeFields)} as scalars, ${scopeCollections} as collections
      from owners o join scope_item_revisions r on o.kind = 'Scope' and r.project_id = ${projectId}::uuid and r.id = o.id
      union all
      select o.kind, r.id, ${scalarFields(estimateFields)}, ${estimateCollections}
      from owners o join estimate_revisions r on o.kind = 'Estimate' and r.project_id = ${projectId}::uuid and r.id = o.id
    ), fields as materialized (
      select kind, id, key as field, value, false as incomplete from contents cross join lateral jsonb_each(scalars)
      union all
      select kind, id, key, value->'value', (value->>'incomplete')::boolean
      from contents cross join lateral jsonb_each(collections)
    )
    select h.kind, h.entity_id, h.id, h.revision_number, h.project_sequence, h.lifecycle,
      left(h.title, ${HISTORY_LIMITS.valueCharacters}) as title,
      h.change_set_id, h.created_by, h.actor_assurance, h.created_at,
      h.previous_id, h.previous_number, h.previous_sequence,
      left(c.code, ${HISTORY_LIMITS.valueCharacters}) as code, c.reason_code::text as reason,
      left(c.internal_reason, ${HISTORY_LIMITS.valueCharacters}) as explanation, c.source_type::text,
      left(c.source_reference, ${HISTORY_LIMITS.valueCharacters}) as source_reference,
      left(u.name, ${HISTORY_LIMITS.valueCharacters}) as actor_name,
      to_jsonb(array(select key from jsonb_each_text(jsonb_build_object('title', h.title, 'code', c.code,
        'explanation', c.internal_reason, 'sourceReference', c.source_reference, 'actorName', u.name))
        where length(value) > ${HISTORY_LIMITS.valueCharacters} order by key)) as metadata_truncated,
      (select jsonb_agg(jsonb_build_object(
        'field', n.field, 'changed', p.value is distinct from n.value, 'previousPresent', h.previous_id is not null,
        'previousText', case when coalesce(p.incomplete, false) or n.incomplete or p.value is distinct from n.value
          then left(p.value::text, ${HISTORY_LIMITS.valueCharacters}) else null end,
        'nextText', left(n.value::text, ${HISTORY_LIMITS.valueCharacters}),
        'previousTruncated', coalesce(length(p.value::text) > ${HISTORY_LIMITS.valueCharacters}, false),
        'nextTruncated', length(n.value::text) > ${HISTORY_LIMITS.valueCharacters},
        'previousCollectionTruncated', coalesce(p.incomplete, false), 'nextCollectionTruncated', n.incomplete
      ) order by n.field) from fields n left join fields p on p.kind = n.kind and p.id = h.previous_id and p.field = n.field
        where n.kind = h.kind and n.id = h.id) as fields
    from pairs h join change_sets c on c.project_id = ${projectId}::uuid and c.id = h.change_set_id
      join users u on u.id = h.created_by
    order by h.project_sequence desc, h.kind, h.id desc
    `);
    return { rows: rows.rows, departmentNames: await departmentNamesAt(tx, projectId, rows.rows, sequence),
      billingPackageNames: await billingPackageNamesAt(tx, projectId, rows.rows, sequence) };
  }, { accessMode: "read only" });
  const history: WorkspaceHistoryRevision[] = result.rows.slice(0, HISTORY_LIMITS.revisions).map(row => {
    const previousSequence = row.previous_sequence === null ? null : Number(row.previous_sequence);
    const fields = row.fields.map(historyField).map(field => field.field === "department"
      ? namedDepartment(field, result.departmentNames, Number(row.project_sequence), previousSequence)
      : field.field === "billingPackage" ? namedDepartment(field, result.billingPackageNames, Number(row.project_sequence), previousSequence) : field);
    return { kind: row.kind, entityId: row.entity_id, revisionId: row.id, revisionNumber: row.revision_number,
      title: row.title, lifecycle: row.lifecycle, actorId: row.created_by, actorAssurance: row.actor_assurance,
      change: { sequence: Number(row.project_sequence), changeSetId: row.change_set_id, code: row.code,
        reason: row.reason, explanation: row.explanation, sourceType: row.source_type, sourceReference: row.source_reference,
        actorName: row.actor_name, at: new Date(row.created_at).toISOString() },
      previousRevision: row.previous_id ? { revisionId: row.previous_id, revisionNumber: row.previous_number!, sequence: Number(row.previous_sequence) } : null,
      comparison: row.previous_id ? "REVISION" : "CREATION", fields,
      changedFields: fields.filter(field => field.status === "CHANGED" || field.status === "ADDED").map(field => field.field),
      carriedForwardFields: fields.filter(field => field.status === "UNCHANGED").map(field => field.field),
      incompleteFields: fields.filter(field => field.status === "INCOMPLETE").map(field => field.field),
      metadataTruncated: row.metadata_truncated };
  });
  const oldest = history.at(-1);
  return { history, historyWindow: { limit: HISTORY_LIMITS.revisions, hasMore: result.rows.length > HISTORY_LIMITS.revisions,
    oldestSequence: oldest?.change.sequence ?? null,
    oldestKey: oldest ? { sequence: oldest.change.sequence, kind: oldest.kind, revisionId: oldest.revisionId } : null } };
}
