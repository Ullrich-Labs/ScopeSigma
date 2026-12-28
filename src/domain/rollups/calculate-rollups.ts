import { decimal, fixedDecimal } from "@/domain/decimal";
import type { EstimateTotals } from "@/domain/estimation/validate-estimate";
import type { LifecycleState, ScopeNodeType } from "@/shared/enumerations";

export interface RollupNode {
  id: string;
  parentId: string | null;
  nodeType: ScopeNodeType;
  lifecycleState: LifecycleState;
}

export interface WorkPackageMetricValue extends EstimateTotals {
  scopeItemId: string;
}

export interface RollupValue extends EstimateTotals {
  scopeItemId: string;
}

const metricKeys = [
  "expectedEffortHours",
  "contingencyHours",
  "commercialBufferHours",
  "quotedEffortHours",
] as const;

export function calculatePureGroupRollups(
  nodes: readonly RollupNode[],
  workPackageValues: readonly WorkPackageMetricValue[],
): RollupValue[] {
  const activeNodes = nodes.filter((node) => node.lifecycleState === "ACTIVE");
  const byId = new Map(activeNodes.map((node) => [node.id, node]));
  const valuesByWorkPackage = new Map(
    workPackageValues.map((value) => [value.scopeItemId, value]),
  );
  const totals = new Map<
    string,
    Record<(typeof metricKeys)[number], ReturnType<typeof decimal>>
  >();

  for (const node of activeNodes) {
    totals.set(node.id, {
      expectedEffortHours: decimal("0"),
      contingencyHours: decimal("0"),
      commercialBufferHours: decimal("0"),
      quotedEffortHours: decimal("0"),
    });
  }

  for (const node of activeNodes) {
    if (node.nodeType !== "WORK_PACKAGE") {
      continue;
    }
    const value = valuesByWorkPackage.get(node.id);
    if (!value) {
      continue;
    }
    let cursor: RollupNode | undefined = node;
    while (cursor) {
      const target = totals.get(cursor.id);
      if (!target) {
        throw new Error(`Missing rollup accumulator for ${cursor.id}.`);
      }
      for (const key of metricKeys) {
        target[key] = target[key].plus(value[key]);
      }
      cursor = cursor.parentId ? byId.get(cursor.parentId) : undefined;
    }
  }

  return activeNodes.map((node) => {
    const total = totals.get(node.id)!;
    return {
      scopeItemId: node.id,
      expectedEffortHours: fixedDecimal(total.expectedEffortHours, 6),
      contingencyHours: fixedDecimal(total.contingencyHours, 6),
      commercialBufferHours: fixedDecimal(total.commercialBufferHours, 6),
      quotedEffortHours: fixedDecimal(total.quotedEffortHours, 6),
    };
  });
}
