import type { ProjectTransferDocument, TransferScopeItem } from "@/contracts/project-transfer";

export interface TransferDepartment { name: string; retired: boolean }

function workPackageDisciplines(item: TransferScopeItem | undefined, out: string[]): string[] {
  if (!item) return out;
  if (item.type === "WORK_PACKAGE") { const name = item.discipline?.trim(); if (name) out.push(name); }
  else for (const child of item.children ?? []) workPackageDisciplines(child, out);
  return out;
}

/** The trimmed Department/Expertise a transfer work package names, or null. */
export function transferDepartmentName(item: { type: string; discipline?: string | null }): string | null {
  return item.type === "WORK_PACKAGE" ? item.discipline?.trim() || null : null;
}

/**
 * D-208 / ADR-109: a 1.6 file lists its departments. Earlier files only carry free-text
 * disciplines; like migration 0032, each distinct trimmed work-package value becomes one entry
 * (exact text, file order), never merged with entries that differ only in case or spacing.
 */
export function transferDepartments(document: Pick<ProjectTransferDocument, "departments" | "scope">): TransferDepartment[] {
  if (document.departments) return document.departments.map(row => ({ name: row.name.trim(), retired: row.retired === true }));
  return [...new Set(workPackageDisciplines(document.scope, []))].map(name => ({ name, retired: false }));
}
