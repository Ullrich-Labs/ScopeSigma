import { and, desc, eq, lte } from "drizzle-orm";
import type { BillingPackageListEntry, BillingPackageView } from "@/contracts/billing-packages";
import type { ScopeSigmaDatabase, ScopeSigmaTransaction } from "@/db/client";
import { billingPackageRevisions, billingPackages, estimateRevisions, estimates, scopeItemRevisions, scopeItems } from "@/db/schema";
import { billingPackageFigures } from "@/domain/billing-packages";
import type { ContractType } from "@/shared/enumerations";

/** Read side of billing packages (D-222 / ADR-118); no writes. */
type Database = ScopeSigmaDatabase | ScopeSigmaTransaction;
/** The current list, sorted by ID; retired packages are included and marked. */
export async function readBillingPackages(database: Database, projectId: string): Promise<BillingPackageListEntry[]> {
  const rows = await database.select({ id: billingPackages.id, code: billingPackages.code, name: billingPackages.name, modul: billingPackages.modul,
    lifecycleState: billingPackages.lifecycleState, currentRevisionId: billingPackages.currentRevisionId })
    .from(billingPackages).where(eq(billingPackages.projectId, projectId));
  return rows.sort((a, b) => a.code.localeCompare(b.code, "en", { numeric: true, sensitivity: "base" }) || a.id.localeCompare(b.id));
}

/**
 * The Billing packages view (ADR-118 decision 7) over the current working state: every current item with its own
 * assignment, and every current work package with the expected effort of its active estimate and its recorded values.
 */
export async function readBillingPackageView(database: Database, projectId: string, contractType?: ContractType | "NOT_SET"): Promise<BillingPackageView> {
  const [packages, items, planned] = await Promise.all([
    readBillingPackages(database, projectId),
    database.select({ id: scopeItems.id, parentId: scopeItemRevisions.parentScopeItemId, billingPackageId: scopeItemRevisions.billingPackageId,
      nodeType: scopeItemRevisions.nodeType, lifecycleState: scopeItemRevisions.lifecycleState, code: scopeItemRevisions.outlineCode, title: scopeItemRevisions.title,
      spentHours: scopeItemRevisions.actualEffortHours, completionPercent: scopeItemRevisions.completionPercent, contractType: scopeItemRevisions.contractType })
      .from(scopeItems)
      .innerJoin(scopeItemRevisions, and(eq(scopeItemRevisions.projectId, scopeItems.projectId), eq(scopeItemRevisions.id, scopeItems.currentRevisionId)))
      .where(eq(scopeItems.projectId, projectId))
      .orderBy(scopeItemRevisions.outlineCode, scopeItemRevisions.title, scopeItems.id),
    database.select({ scopeItemId: estimates.scopeItemId, hours: estimateRevisions.expectedEffortHours })
      .from(estimates)
      .innerJoin(estimateRevisions, and(eq(estimateRevisions.projectId, estimates.projectId), eq(estimateRevisions.id, estimates.currentRevisionId)))
      .where(and(eq(estimates.projectId, projectId), eq(estimates.lifecycleState, "ACTIVE"))),
  ]);
  const plannedHours = new Map(planned.map(row => [row.scopeItemId, row.hours]));
  const figures = billingPackageFigures({
    packages, items,
    workPackages: items.filter(item => item.nodeType === "WORK_PACKAGE").map(item => ({ id: item.id, code: item.code, title: item.title,
      plannedHours: plannedHours.get(item.id) ?? null, spentHours: item.spentHours, completionPercent: item.completionPercent, contractType: item.contractType,
      lifecycleState: item.lifecycleState })),
    ...(contractType ? { contractType } : {}),
  });
  return figures;
}

/** The list as of a project sequence (ID, name, Modul and lifecycle valid then), for workspace and history reads. */
export async function billingPackagesAtSequence(database: Database, projectId: string, sequence: number): Promise<BillingPackageListEntry[]> {
  const rows = await database.selectDistinctOn([billingPackageRevisions.billingPackageId], {
    id: billingPackageRevisions.billingPackageId, code: billingPackageRevisions.code, name: billingPackageRevisions.name, modul: billingPackageRevisions.modul,
    lifecycleState: billingPackageRevisions.lifecycleState, currentRevisionId: billingPackageRevisions.id,
  }).from(billingPackageRevisions)
    .where(and(eq(billingPackageRevisions.projectId, projectId), lte(billingPackageRevisions.projectSequence, sequence)))
    .orderBy(billingPackageRevisions.billingPackageId, desc(billingPackageRevisions.projectSequence));
  return rows.sort((a, b) => a.code.localeCompare(b.code, "en", { numeric: true, sensitivity: "base" }) || a.id.localeCompare(b.id));
}
