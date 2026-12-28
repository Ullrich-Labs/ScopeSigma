import { and, isNull, notExists, sql } from "drizzle-orm";
import { auditEvents, changeSets } from "@/db/schema";

/** ADR-062/ADR-063: code or source type alone never identifies file provenance. The project/sequence
 * correlation uses audit_events_project_sequence_index, including for old open sets. */
export function eligibleForManualEdits() {
  // Compose predicates so correlated columns retain their qualifiers in both
  // SELECT expressions (the write guard) and WHERE clauses (the picker).
  return and(isNull(changeSets.closedAt), notExists(sql`(
    select 1 from ${auditEvents}
    where ${auditEvents.projectId} = ${changeSets.projectId}
      and ${auditEvents.changeSetId} = ${changeSets.id}
      and ${auditEvents.projectSequence} = ${changeSets.createdSequence}
      and ((${auditEvents.eventType} = 'PROJECT_IMPORTED' and ${changeSets.code} = 'IMPORT')
        or (${auditEvents.eventType} = 'PROJECT_REFRESHED' and ${changeSets.code} = 'REFRESH')
        or (${auditEvents.eventType} = 'LEGACY_IMPORT_COMMITTED' and ${changeSets.sourceType} = 'LEGACY_IMPORT'))
  )`))!;
}
