import { and, eq, lte, sql } from "drizzle-orm";
import type { ScopeSigmaDatabase, ScopeSigmaTransaction } from "@/db/client";
import { auditEvents, departments, departmentRevisions, tags, tagRevisions, projectDimensionValues, projectDimensionValueRevisions, resourceTypes, resourceTypeRevisions } from "@/db/schema";
import { resolveVocabularyAsOf } from "@/domain/vocabulary";
import type { LifecycleState } from "@/shared/enumerations";

/** Batched once per read: one indexed revision join per kind, never one lookup per item. */
export async function vocabularyAtSequence(database: ScopeSigmaDatabase | ScopeSigmaTransaction, projectId: string, sequence: number) {
  const [tagRows, valueRows, resourceRows, departmentRows] = await Promise.all([
    database.select({ entry: tags, revision: tagRevisions, createdAtKey: sql<string>`(${tags.createdAt} at time zone 'UTC')::text` }).from(tags).leftJoin(tagRevisions,
      and(eq(tagRevisions.projectId, tags.projectId), eq(tagRevisions.entryId, tags.id), lte(tagRevisions.changeSequence, sequence))).where(eq(tags.projectId, projectId)),
    database.select({ entry: projectDimensionValues, revision: projectDimensionValueRevisions, createdAtKey: sql<string>`(${projectDimensionValues.createdAt} at time zone 'UTC')::text` }).from(projectDimensionValues).leftJoin(projectDimensionValueRevisions,
      and(eq(projectDimensionValueRevisions.projectId, projectDimensionValues.projectId), eq(projectDimensionValueRevisions.entryId, projectDimensionValues.id), lte(projectDimensionValueRevisions.changeSequence, sequence))).where(eq(projectDimensionValues.projectId, projectId)),
    database.select({ entry: resourceTypes, revision: resourceTypeRevisions, createdAtKey: sql<string>`(${resourceTypes.createdAt} at time zone 'UTC')::text` }).from(resourceTypes).leftJoin(resourceTypeRevisions,
      and(eq(resourceTypeRevisions.projectId, resourceTypes.projectId), eq(resourceTypeRevisions.entryId, resourceTypes.id), lte(resourceTypeRevisions.changeSequence, sequence))).where(eq(resourceTypes.projectId, projectId)),
    database.select({ entry: departments, revision: departmentRevisions, createdAtKey: sql<string>`(${departments.createdAt} at time zone 'UTC')::text` }).from(departments).leftJoin(departmentRevisions,
      and(eq(departmentRevisions.projectId, departments.projectId), eq(departmentRevisions.entryId, departments.id), lte(departmentRevisions.changeSequence, sequence))).where(eq(departments.projectId, projectId)),
  ]);
  // A definition observed above must also have its committed creation evidence
  // visible here. New writers use stable-ID audits; timestamps are only a bounded
  // compatibility fallback for older imports and are never assumed unique.
  const creations = await database.select({ createdAt: sql<string>`(${auditEvents.createdAt} at time zone 'UTC')::text`,
    minSequence: sql<number>`min(${auditEvents.projectSequence})`.mapWith(Number),
    maxSequence: sql<number>`max(${auditEvents.projectSequence})`.mapWith(Number),
    entries: sql<Array<{ id: string; type: string; sequence: number }> | null>`jsonb_agg(jsonb_build_object('id', ${auditEvents.subjectId}, 'type', ${auditEvents.eventType}, 'sequence', ${auditEvents.projectSequence}))
      filter (where ${auditEvents.eventType} in ('TAG_CREATED','DIMENSION_VALUE_CREATED','RESOURCE_TYPE_CREATED','DEPARTMENT_CREATED'))`,
  }).from(auditEvents).where(eq(auditEvents.projectId, projectId)).groupBy(auditEvents.createdAt);
  const bounds = new Map(creations.map(row => [row.createdAt, row]));
  const created = new Map<string, number>();
  for (const group of creations) for (const row of group.entries ?? []) {
    const key = `${row.type}:${row.id}`;
    created.set(key, Math.min(created.get(key) ?? Infinity, row.sequence));
  }
  function resolve<E extends { id: string; createdAt: Date }, R extends { id: string; entryId: string; changeSequence: number; lifecycleState: LifecycleState }>(
    rows: Array<{ entry: E; revision: R | null; createdAtKey: string }>, original: (row: E) => string, label: (row: R) => string, creationType: string,
  ) {
    const entries = [...new Map(rows.map(row => [row.entry.id, { ...row.entry, createdAtKey: row.createdAtKey }])).values()].sort((a, b) => a.id.localeCompare(b.id));
    const resolved = resolveVocabularyAsOf(entries.map(row => {
      let createdSequence = created.get(`${creationType}:${row.id}`);
      const evidence = bounds.get(row.createdAtKey);
      // Ambiguous older timestamp evidence never fails a read: the entry is treated as
      // present. Only unused entries are affected; assigned labels and amounts are not.
      if (createdSequence === undefined && evidence && !(evidence.minSequence <= sequence && evidence.maxSequence > sequence)) {
        createdSequence = evidence.maxSequence;
      }
      return { id: row.id, label: original(row), createdSequence };
    }),
      rows.flatMap(({ revision }) => revision ? [{ ...revision, label: label(revision) }] : []), sequence);
    return entries.flatMap(entry => { const state = resolved.get(entry.id); return state ? [{ ...entry, lifecycleState: state.lifecycleState, currentRevisionId: state.revisionId, resolvedLabel: state.label }] : []; });
  }
  return {
    tags: resolve(tagRows, row => row.originalName, row => row.name, "TAG_CREATED").map(row => ({ id: row.id, category: row.category, name: row.resolvedLabel, lifecycleState: row.lifecycleState, currentRevisionId: row.currentRevisionId })),
    dimensionValues: resolve(valueRows, row => row.originalLabel, row => row.label, "DIMENSION_VALUE_CREATED").map(row => ({ id: row.id, dimensionId: row.dimensionId, key: row.key, label: row.resolvedLabel, sortOrder: row.sortOrder, lifecycleState: row.lifecycleState, currentRevisionId: row.currentRevisionId })),
    resourceTypes: resolve(resourceRows, row => row.originalName, row => row.name, "RESOURCE_TYPE_CREATED").map(row => ({ id: row.id, key: row.key, name: row.resolvedLabel, sortOrder: row.sortOrder, lifecycleState: row.lifecycleState, currentRevisionId: row.currentRevisionId })),
    departments: resolve(departmentRows, row => row.originalName, row => row.name, "DEPARTMENT_CREATED").map(row => ({ id: row.id, name: row.resolvedLabel, convertedFrom: row.convertedFrom, sortOrder: row.sortOrder, lifecycleState: row.lifecycleState, currentRevisionId: row.currentRevisionId })),
  };
}
