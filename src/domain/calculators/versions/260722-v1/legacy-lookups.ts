import { CalculatorInputError } from "../../types";

export const LEGACY_CALCULATOR_VERSION = "260722-v1" as const;
export const BASE_HOURS_LOOKUP_VERSION = "base-hours/260722-v1" as const;
export const PLANNING_HOURS_LOOKUP_VERSION = "planning-hours/260722-v1" as const;

export const LEGACY_PARAMETERS = {
  noveltyMultiplier: "0.3",
  integrationMultiplier: "0.2",
  safetyMultiplier: "0.2",
  optimisticBase: "0.8",
  pessimisticBase: "1.2",
  uncertaintyGain: "1",
  riskBiasGain: "1",
} as const;

export const SIZE_KEYS = ["XS", "S", "M", "L", "XL"] as const;
export type LegacySizeKey = (typeof SIZE_KEYS)[number];

export const BASE_HOURS: Readonly<Record<string, Readonly<Record<LegacySizeKey, string>>>> = {
  "Programming logic (per module/sequence)": { XS: "6", S: "12", M: "24", L: "48", XL: "80" },
  "Robot task": { XS: "4", S: "8", M: "16", L: "32", XL: "64" },
  "Robot configuration": { XS: "2", S: "4", M: "8", L: "16", XL: "32" },
  "OPC UA interface (per endpoint/model)": { XS: "4", S: "8", M: "16", L: "32", XL: "48" },
  "HMI view/flow": { XS: "3", S: "6", M: "12", L: "24", XL: "36" },
  "Safety/interlocks package": { XS: "6", S: "12", M: "24", L: "48", XL: "72" },
  "System integration glue": { XS: "4", S: "8", M: "16", L: "32", XL: "48" },
  "PLC SW/HW Configuration": { XS: "4", S: "8", M: "16", L: "32", XL: "48" },
  Structure: { XS: "0", S: "0", M: "0", L: "0", XL: "0" },
  "Based on Master": { XS: "0", S: "0", M: "0", L: "0", XL: "0" },
};

export const PLANNING_HOURS: Readonly<Record<LegacySizeKey, string>> = {
  XS: "1",
  S: "2",
  M: "4",
  L: "8",
  XL: "12",
};

export function normalizeSize(value: string): LegacySizeKey | null {
  const normalized = value.trim().toUpperCase();
  return SIZE_KEYS.find((size) => size === normalized) ?? null;
}

export function requireKnownType(type: string): Readonly<Record<LegacySizeKey, string>> {
  const row = BASE_HOURS[type];
  if (!row) {
    throw new CalculatorInputError("UNKNOWN_WORK_PACKAGE_TYPE", "Unknown legacy work-package type.", {
      workPackageType: type,
    });
  }
  return row;
}
