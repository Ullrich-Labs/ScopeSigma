import type { Decimal } from "decimal.js";
import { decimal } from "@/domain/decimal";
import type { ContractType, LifecycleState } from "@/shared/enumerations";

/**
 * Billing packages (D-222 / ADR-118). Pure: no clock, database or React; decimal arithmetic only.
 * The effective billing package of an item is its own assignment, otherwise the nearest assigned ancestor's.
 */
export interface BillingItem { id: string; parentId: string | null; billingPackageId: string | null }
export interface EffectiveBillingPackage { billingPackageId: string | null; inherited: boolean }

const zero = decimal("0");

export function effectiveBillingPackages(items: readonly BillingItem[]): Map<string, EffectiveBillingPackage> {
  const byId = new Map(items.map(row => [row.id, row]));
  const resolved = new Map<string, EffectiveBillingPackage>();
  for (const start of items) {
    // Walk up iteratively until an assigned or already resolved item; a cycle or missing parent ends the walk.
    const path: BillingItem[] = [];
    const seen = new Set<string>();
    let current: BillingItem | undefined = start;
    let found: string | null = null;
    while (current && !seen.has(current.id)) {
      const known = resolved.get(current.id);
      if (known) { found = known.billingPackageId; break; }
      seen.add(current.id);
      path.push(current);
      if (current.billingPackageId !== null) { found = current.billingPackageId; break; }
      current = current.parentId === null ? undefined : byId.get(current.parentId);
    }
    for (const row of path) {
      resolved.set(row.id, row.billingPackageId !== null
        ? { billingPackageId: row.billingPackageId, inherited: false }
        : { billingPackageId: found, inherited: found !== null });
    }
  }
  return resolved;
}

export interface RemainingEffortInput {
  /** Current expected effort of the active estimate; null = no estimate (0 h). */
  plannedHours: string | null;
  /** Recorded actual effort; null = not recorded (0 h). */
  spentHours: string | null;
  /** Hand-entered completion on a 0–100 scale; null = none. */
  completionPercent: string | null;
}

/** Remaining effort = planned − spent, never below 0; with a hand-entered completion c: planned × (1 − c ÷ 100). */
export function remainingEffortHours({ plannedHours, spentHours, completionPercent }: RemainingEffortInput): Decimal {
  const planned = decimal(plannedHours ?? "0");
  if (completionPercent !== null) {
    const remaining = planned.times(decimal("100").minus(completionPercent)).div(100);
    return remaining.gt(0) ? remaining : zero;
  }
  const remaining = planned.minus(spentHours ?? "0");
  return remaining.gt(0) ? remaining : zero;
}

export interface BillingPackageEntry { id: string; code: string; name: string; modul: string | null; lifecycleState: LifecycleState }
export interface BillingWorkPackage extends RemainingEffortInput {
  id: string; code: string | null; title: string; contractType: ContractType | null;
  /** Retired work keeps its planned and spent hours but has no remaining effort; omitted = active. */
  lifecycleState?: LifecycleState;
}
export interface BillingFigureInput {
  packages: readonly BillingPackageEntry[];
  /** Every current item (groups and work packages, active and retired) with its own assignment. */
  items: readonly BillingItem[];
  /** The work packages that count: current work packages with their planned and spent hours. */
  workPackages: readonly BillingWorkPackage[];
  /** Page-wide contract filter; omitted = all work. */
  contractType?: ContractType | "NOT_SET";
}
export interface BillingSums { plannedHours: string; spentHours: string; remainingHours: string; workPackageCount: number }
export interface BillingPackageRow extends BillingPackageEntry, BillingSums {}
export interface BillingUnassignedWorkPackage {
  id: string; code: string | null; title: string; plannedHours: string; spentHours: string; remainingHours: string;
}
export interface BillingPackageFigures {
  rows: BillingPackageRow[];
  unassigned: BillingSums;
  unassignedWorkPackages: BillingUnassignedWorkPackage[];
  total: BillingSums;
}

interface Sum { planned: Decimal; spent: Decimal; remaining: Decimal; count: number }
const emptySum = (): Sum => ({ planned: zero, spent: zero, remaining: zero, count: 0 });
const sums = (sum: Sum): BillingSums => ({
  plannedHours: sum.planned.toFixed(), spentHours: sum.spent.toFixed(), remainingHours: sum.remaining.toFixed(), workPackageCount: sum.count,
});

/** Rows add up to the total: every counted work package lands in exactly one package row or in Unassigned work. */
export function billingPackageFigures(input: BillingFigureInput): BillingPackageFigures {
  const effective = effectiveBillingPackages(input.items);
  const known = new Set(input.packages.map(entry => entry.id));
  const perPackage = new Map(input.packages.map(entry => [entry.id, emptySum()]));
  const unassigned = emptySum();
  const total = emptySum();
  const unassignedWorkPackages: BillingUnassignedWorkPackage[] = [];
  // Retired work without hours spent carries no figure (ADR-118 decision 6): it is not listed, counted or kept as a reason
  // for a retired package's row.
  const counted = input.workPackages.filter(row => row.lifecycleState !== "RETIRED" || decimal(row.spentHours ?? "0").gt(0));
  for (const workPackage of counted) {
    if (input.contractType !== undefined && (workPackage.contractType ?? "NOT_SET") !== input.contractType) continue;
    const planned = decimal(workPackage.plannedHours ?? "0");
    const spent = decimal(workPackage.spentHours ?? "0");
    const remaining = workPackage.lifecycleState === "RETIRED" ? zero : remainingEffortHours(workPackage);
    const packageId = effective.get(workPackage.id)?.billingPackageId ?? null;
    const target = packageId !== null && known.has(packageId) ? perPackage.get(packageId)! : unassigned;
    for (const sum of [target, total]) {
      sum.planned = sum.planned.plus(planned);
      sum.spent = sum.spent.plus(spent);
      sum.remaining = sum.remaining.plus(remaining);
      sum.count += 1;
    }
    if (target === unassigned) {
      unassignedWorkPackages.push({ id: workPackage.id, code: workPackage.code, title: workPackage.title,
        plannedHours: planned.toFixed(), spentHours: spent.toFixed(), remainingHours: remaining.toFixed() });
    }
  }
  // Retired packages appear only while work is still assigned to them (before the contract filter).
  const assigned = new Set(counted.map(row => effective.get(row.id)?.billingPackageId ?? null));
  const rows = input.packages
    .filter(entry => entry.lifecycleState === "ACTIVE" || assigned.has(entry.id))
    .map(entry => ({ ...entry, ...sums(perPackage.get(entry.id)!) }))
    .sort((a, b) => a.code.localeCompare(b.code, "en", { numeric: true, sensitivity: "base" }) || a.id.localeCompare(b.id));
  return { rows, unassigned: sums(unassigned), unassignedWorkPackages, total: sums(total) };
}
