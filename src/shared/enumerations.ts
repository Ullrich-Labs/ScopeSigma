/**
 * The only place each stored enumeration is written (#729). Database enums, contracts,
 * command schemas and display tables import these lists; enumerations.test.ts fails when
 * a copy reappears elsewhere in src/. Changing a list changes the database enum and needs
 * a migration.
 */
export const changeReasonCodes = [
  "NEW_CUSTOMER_REQUIREMENT",
  "CLARIFIED_SCOPE",
  "MISSING_SCOPE_ADDED",
  "SCOPE_REMOVED",
  "ARCHITECTURE_CHANGE",
  "ADDITIONAL_INTERFACE",
  "SAFETY_REQUIREMENT",
  "REUSE_ASSUMPTION_CHANGED",
  "TESTING_STRATEGY_CHANGED",
  "DOCUMENTATION_REQUIREMENT",
  "ESTIMATION_CORRECTION",
  "MODEL_OR_LOOKUP_CHANGE",
  "PHASE_ALLOCATION_CHANGED",
  "STRUCTURAL_REORGANISATION",
  "LEGACY_IMPORT",
  "OTHER",
] as const;
export type ChangeReasonCode = (typeof changeReasonCodes)[number];

/** Transfer files never carry the legacy workbook import reason. */
export type TransferReasonCode = Exclude<ChangeReasonCode, "LEGACY_IMPORT">;
export const transferReasonCodes: readonly TransferReasonCode[] = changeReasonCodes.filter(
  (code): code is TransferReasonCode => code !== "LEGACY_IMPORT",
);

export const retiredReasons = ["CREATED_IN_ERROR", "SCOPE_REMOVED", "REPLACED"] as const;
export type RetiredReason = (typeof retiredReasons)[number];

export const lifecycleStates = ["ACTIVE", "RETIRED"] as const;
export type LifecycleState = (typeof lifecycleStates)[number];

export const scopeNodeTypes = ["GROUP", "WORK_PACKAGE"] as const;
export type ScopeNodeType = (typeof scopeNodeTypes)[number];

export const contractTypes = ["FIXED_PRICE", "EFFORT_BASED"] as const;
export type ContractType = typeof contractTypes[number];

export const contractTypeLabels = {
  FIXED_PRICE: "Fixed price",
  EFFORT_BASED: "Effort based",
} satisfies Record<ContractType, string>;

export function contractTypeLabel(value: ContractType | null | undefined): string {
  return value == null ? "Not set" : contractTypeLabels[value];
}

export const changeSourceTypes = ["MANUAL", "LEGACY_IMPORT", "SYSTEM"] as const;
export type ChangeSourceType = (typeof changeSourceTypes)[number];

export const metricCategories = ["EXPECTED", "CONTINGENCY", "COMMERCIAL_BUFFER"] as const;
export type MetricCategory = (typeof metricCategories)[number];

export const componentSourceKinds = ["CALCULATED", "DIRECT_INPUT", "MANUAL_OVERRIDE"] as const;
export type ComponentSourceKind = (typeof componentSourceKinds)[number];

export const actorAssurances = ["LOCAL_UNVERIFIED", "ENTRA_VERIFIED"] as const;
export type ActorAssurance = (typeof actorAssurances)[number];
