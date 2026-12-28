/**
 * D-208 / ADR-109: the Department/Expertise of a scope item revision. New revisions carry a
 * department id; revisions written before migration 0032 keep only their free-text discipline,
 * which resolves to the entry converted from exactly that trimmed text. Groups have none.
 */
export interface DepartmentSource { nodeType: string; departmentId: string | null; discipline: string | null }

export function resolveDepartmentId(revision: DepartmentSource, convertedFrom: ReadonlyMap<string, string>): string | null {
  if (revision.nodeType !== "WORK_PACKAGE") return null;
  if (revision.departmentId) return revision.departmentId;
  const text = legacyDisciplineKey(revision.discipline);
  return text ? convertedFrom.get(text) ?? null : null;
}

/**
 * The converted-from key of legacy discipline text. Migration 0032 uses PostgreSQL `btrim(text)`,
 * which strips only the space character; JavaScript `trim()` would also strip tabs, line breaks,
 * no-break spaces and BOMs and resolve such text to no entry or a different one.
 */
export function legacyDisciplineKey(text: string | null | undefined): string | null {
  const key = text?.replace(/^ +| +$/g, "");
  return key ? key : null;
}

/** The converted-from lookup for one project's departments. */
export function convertedDepartmentIndex(rows: ReadonlyArray<{ id: string; convertedFrom: string | null }>): Map<string, string> {
  return new Map(rows.flatMap(row => row.convertedFrom ? [[row.convertedFrom, row.id] as const] : []));
}

export const DEPARTMENT_LABEL = "Department/Expertise";
export const UNASSIGNED_DEPARTMENT = "Unassigned department";

/** Starter list of every new project without a template (owner decision 2026-12-03). */
export const STARTER_DEPARTMENTS = ["Project Management", "Engineering", "Software", "Testing", "Service"] as const;
