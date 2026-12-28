import type { DeltaLeg, ScopeItemDelta } from "@/contracts/baseline-delta";
import { decimal, fixedDecimal } from "@/domain/decimal";
import type { ScopeNodeType } from "@/shared/enumerations";

/**
 * Branch rules shared by the customer report and the internal evidence report (ADR-055 §5, N8/N8b).
 * A branch is a scope item that is a GROUP in baseline A or B. It is placed where it is a group: B first; a group
 * only in A (removed, or retyped to a work package in B) keeps its A parent, order and path. Its amounts are always the
 * comparison item's own ledger totals, so a retyped node is never counted twice.
 */
interface BranchSides { before: { nodeType: ScopeNodeType } | null; after: { nodeType: ScopeNodeType } | null }

export const isBranch = (item: BranchSides) => item.before?.nodeType === "GROUP" || item.after?.nodeType === "GROUP";

/** A Work packages row exists if the item is a work package in either baseline. */
export const isWorkPackage = (item: BranchSides) => item.before?.nodeType === "WORK_PACKAGE" || item.after?.nodeType === "WORK_PACKAGE";

/** Own estimate contributions only; exclude the group-side descendant rollup of a retyped item.
 * Match summarize's six-place sums over stored amounts and signed amounts, preserving ledger order.
 */
export function workPackageAmounts(item: Pick<ScopeItemDelta, "scopeItemId">, legs: readonly DeltaLeg[]) {
  const own = legs.filter(leg => leg.scopeItemId === item.scopeItemId);
  const sum = (values: readonly string[]) => fixedDecimal(values.reduce((total, value) => total.plus(value), decimal("0")), 6);
  return { before: sum(own.filter(leg => leg.side === "A").map(leg => leg.amount)),
    after: sum(own.filter(leg => leg.side === "B").map(leg => leg.amount)),
    delta: sum(own.map(leg => leg.signedAmount)), legIds: own.map(leg => leg.id) };
}

/** The side whose placement names the branch: B where the item is a group there, otherwise A. */
export const branchSide = (item: BranchSides): "before" | "after" => item.after?.nodeType === "GROUP" ? "after" : "before";

/** Plain-language mark for a node whose type differs between A and B, or null. */
export const retypeMark = (item: BranchSides) => item.before && item.after && item.before.nodeType !== item.after.nodeType
  ? item.after.nodeType === "GROUP" ? "previously a work package" : "now a work package"
  : null;
