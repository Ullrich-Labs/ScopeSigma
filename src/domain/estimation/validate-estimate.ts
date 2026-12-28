import { decimal, fixedDecimal } from "@/domain/decimal";
import { metricCategories, type MetricCategory } from "@/shared/enumerations";

type AllocationPolicy = "NONE" | "OPTIONAL" | "REQUIRED";

export interface EstimateTotals {
  expectedEffortHours: string;
  contingencyHours: string;
  commercialBufferHours: string;
  quotedEffortHours: string;
}

export interface EstimateComponentValue {
  componentKey: string;
  metricCategory: MetricCategory;
  hours: string;
}

export interface AllocationTargetDefinition {
  key: string;
  metricCategory: MetricCategory;
  policy: AllocationPolicy;
}

export interface PhaseAllocationValue {
  allocationTargetKey: string;
  phaseId: string;
  basisType: "HOURS";
  basisValue: string;
  resolvedHours: string;
}

export class EstimateValidationError extends Error {
  readonly code: string;
  readonly details: Record<string, unknown>;

  constructor(code: string, message: string, details: Record<string, unknown> = {}) {
    super(message);
    this.name = "EstimateValidationError";
    this.code = code;
    this.details = details;
  }
}

function metricValue(totals: EstimateTotals, category: MetricCategory): string {
  switch (category) {
    case "EXPECTED":
      return totals.expectedEffortHours;
    case "CONTINGENCY":
      return totals.contingencyHours;
    case "COMMERCIAL_BUFFER":
      return totals.commercialBufferHours;
  }
}

/** A proposal can be incomplete: report its arithmetic before commit validation. */
export function summarizeAllocations(totals: EstimateTotals, targets: readonly AllocationTargetDefinition[], allocations: readonly PhaseAllocationValue[]) {
  return targets.filter(target => target.policy !== "NONE").map(target => {
    const totalHours = metricValue(totals, target.metricCategory);
    const allocated = allocations.filter(row => row.allocationTargetKey === target.key).reduce((sum, row) => sum.plus(row.resolvedHours), decimal("0"));
    return { target: target.key, totalHours, allocatedHours: fixedDecimal(allocated, 6), unallocatedHours: fixedDecimal(decimal(totalHours).minus(allocated), 6) };
  });
}

export function validateEstimateValues(input: {
  totals: EstimateTotals;
  components: readonly EstimateComponentValue[];
  allocationTargets: readonly AllocationTargetDefinition[];
  allocations: readonly PhaseAllocationValue[];
}): void {
  const totalEntries = Object.entries(input.totals);
  for (const [key, value] of totalEntries) {
    if (decimal(value).isNegative()) {
      throw new EstimateValidationError("NEGATIVE_TOTAL", `${key} cannot be negative.`, {
        key,
        value,
      });
    }
  }

  const quoted = decimal(input.totals.expectedEffortHours)
    .plus(input.totals.contingencyHours).plus(input.totals.commercialBufferHours);
  if (!quoted.equals(input.totals.quotedEffortHours)) {
    throw new EstimateValidationError(
      "QUOTED_TOTAL_MISMATCH",
      "Quoted effort must equal expected effort plus contingency plus commercial buffer exactly. Recalculate with the current calculation model, or use at most 6 decimal places in inputs.",
      { calculatedQuotedHours: quoted.toFixed(), quotedEffortHours: input.totals.quotedEffortHours },
    );
  }

  const componentKeys = new Set<string>();
  const componentSums = {
    EXPECTED: decimal("0"),
    CONTINGENCY: decimal("0"),
    COMMERCIAL_BUFFER: decimal("0"),
  };
  for (const component of input.components) {
    if (!/^[a-z0-9_]+\/[a-z0-9_]+$/.test(component.componentKey)) {
      throw new EstimateValidationError(
        "INVALID_COMPONENT_KEY",
        `Component key ${component.componentKey} must be fully qualified.`,
      );
    }
    if (componentKeys.has(component.componentKey)) {
      throw new EstimateValidationError(
        "DUPLICATE_COMPONENT_KEY",
        `Component key ${component.componentKey} occurs more than once.`,
      );
    }
    componentKeys.add(component.componentKey);
    componentSums[component.metricCategory] = componentSums[component.metricCategory].plus(
      component.hours,
    );
  }

  for (const category of metricCategories) {
    const expected = decimal(metricValue(input.totals, category));
    if (!componentSums[category].equals(expected)) {
      throw new EstimateValidationError(
        "COMPONENT_TOTAL_MISMATCH",
        `${category} components do not reconcile to the stored total.`,
        {
          category,
          componentHours: fixedDecimal(componentSums[category], 6),
          totalHours: fixedDecimal(expected, 6),
        },
      );
    }
  }

  const targets = new Map<string, AllocationTargetDefinition>();
  for (const target of input.allocationTargets) {
    if (targets.has(target.key)) {
      throw new EstimateValidationError(
        "DUPLICATE_ALLOCATION_TARGET",
        `Allocation target ${target.key} occurs more than once in the model manifest.`,
      );
    }
    if (target.metricCategory === "COMMERCIAL_BUFFER" && target.policy !== "NONE") {
      throw new EstimateValidationError(
        "COMMERCIAL_BUFFER_ALLOCATION",
        "Commercial-buffer phase allocation is not supported in V0.",
      );
    }
    targets.set(target.key, target);
  }

  const allocationKeys = new Set<string>();
  const allocatedByTarget = new Map<string, ReturnType<typeof decimal>>();
  for (const allocation of input.allocations) {
    const target = targets.get(allocation.allocationTargetKey);
    if (!target) {
      throw new EstimateValidationError(
        "UNKNOWN_ALLOCATION_TARGET",
        `Allocation target ${allocation.allocationTargetKey} is not declared by the model.`,
      );
    }
    if (target.policy === "NONE") {
      throw new EstimateValidationError(
        "ALLOCATION_NOT_ALLOWED",
        `Allocation target ${target.key} does not allow phase allocation.`,
      );
    }
    if (target.metricCategory === "COMMERCIAL_BUFFER") {
      throw new EstimateValidationError(
        "COMMERCIAL_BUFFER_ALLOCATION",
        "Commercial-buffer phase allocation is not supported in V0.",
      );
    }
    const duplicateKey = `${allocation.allocationTargetKey}:${allocation.phaseId}`;
    if (allocationKeys.has(duplicateKey)) {
      throw new EstimateValidationError(
        "DUPLICATE_PHASE_ALLOCATION",
        `Target ${allocation.allocationTargetKey} has more than one allocation for phase ${allocation.phaseId}.`,
      );
    }
    allocationKeys.add(duplicateKey);
    const basis = decimal(allocation.basisValue);
    const resolved = decimal(allocation.resolvedHours);
    if (basis.isNegative() || resolved.isNegative()) {
      throw new EstimateValidationError(
        "NEGATIVE_ALLOCATION",
        "Phase allocation values cannot be negative.",
      );
    }
    if (!basis.equals(resolved)) {
      throw new EstimateValidationError(
        "HOURS_BASIS_MISMATCH",
        "The accepted HOURS basis must resolve directly to the same number of hours.",
      );
    }
    allocatedByTarget.set(
      target.key,
      (allocatedByTarget.get(target.key) ?? decimal("0")).plus(resolved),
    );
  }

  for (const target of targets.values()) {
    const targetHours = decimal(metricValue(input.totals, target.metricCategory));
    const allocatedHours = allocatedByTarget.get(target.key) ?? decimal("0");
    if (allocatedHours.greaterThan(targetHours)) {
      throw new EstimateValidationError(
        "OVER_ALLOCATION",
        `Allocations for ${target.key} exceed the target value.`,
        {
          targetHours: fixedDecimal(targetHours, 6),
          allocatedHours: fixedDecimal(allocatedHours, 6),
        },
      );
    }
    if (target.policy === "REQUIRED" && !allocatedHours.equals(targetHours)) {
      throw new EstimateValidationError(
        "REQUIRED_ALLOCATION_INCOMPLETE",
        `Allocations for ${target.key} must reconcile exactly.`,
        {
          targetHours: fixedDecimal(targetHours, 6),
          allocatedHours: fixedDecimal(allocatedHours, 6),
        },
      );
    }
  }
}
