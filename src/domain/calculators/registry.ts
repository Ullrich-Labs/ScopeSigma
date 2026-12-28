import pertInputSchema from "./versions/261124-v1/published-input-schemas.json" with { type: "json" };
import { calculatePert, PERT_VERSION, pertComponentManifest, pertRoundingManifest } from "./versions/261124-v1/pert";
import adr108InputSchemas from "./versions/261202-v1/published-input-schemas.json" with { type: "json" };
import { calculateService, SERVICE_VERSION, serviceComponentManifest, serviceRoundingManifest } from "./versions/261202-v1/service";
import { ADMIN_DURATION_VERSION, adminDurationComponentManifest, adminDurationRoundingManifest, calculateAdminDuration } from "./versions/261202-v1/admin-duration";
import publishedInputSchemas from "./versions/260722-v2/published-input-schemas.json" with { type: "json" };
import { BASE_HOURS, LEGACY_PARAMETERS, PLANNING_HOURS } from "./versions/260722-v1/legacy-lookups";
import { calculateLegacyPsp as legacyV1 } from "./versions/260722-v1/legacy-psp";
import { calculateDirectHours as directV1 } from "./versions/260722-v1/direct-hours";
import { calculateLegacyPsp, legacyPspComponentManifest, type LegacyPspInput } from "./legacy-psp";
import { calculateDirectHours, directHoursComponentManifest, type DirectHoursInput } from "./direct-hours";
import { CalculatorInputError, type CalculatorResult } from "./types";

export const CURRENT_CALCULATOR_VERSION = "260722-v2" as const;
// For a new maintained family, follow docs/CALCULATOR_DEVELOPMENT.md.
// Immutable publication artifacts, captured from the original v2 publication.
// Runtime Zod schemas still validate inputs; dependency upgrades must not rewrite
// the JSON metadata checked against existing published database definitions.
const storage = { scale: 6, mode: "HALF_UP", inputPrecision: "12 integer digits, 6 decimal places" };
export const managedModels = {
  legacy_psp: {
    name: "Legacy PSP", version: CURRENT_CALCULATOR_VERSION,
    inputSchemaJson: publishedInputSchemas.legacy_psp,
    componentManifestJson: legacyPspComponentManifest,
    roundingManifestJson: {
      arithmetic: "DECIMAL_EXACT", rounding: "EXCEL_ROUNDUP_0", parameters: LEGACY_PARAMETERS,
      storage: { ...storage, reconciliation: "Named likely_rounding_adjustment with explicit serialization residual" },
    },
    implementationReference: "src/domain/calculators/versions/260722-v2/legacy-psp.ts",
  },
  direct_hours: {
    name: "Direct Hours", version: CURRENT_CALCULATOR_VERSION,
    inputSchemaJson: publishedInputSchemas.direct_hours,
    componentManifestJson: directHoursComponentManifest,
    roundingManifestJson: { arithmetic: "DECIMAL_EXACT", rounding: "STORAGE_HALF_UP_6", storage },
    implementationReference: "src/domain/calculators/versions/260722-v2/direct-hours.ts",
  },
  pert: {
    name: "PERT", version: PERT_VERSION,
    inputSchemaJson: pertInputSchema,
    componentManifestJson: pertComponentManifest,
    roundingManifestJson: pertRoundingManifest,
    implementationReference: "src/domain/calculators/versions/261124-v1/pert.ts",
  },
  service: {
    name: "Service", version: SERVICE_VERSION,
    inputSchemaJson: adr108InputSchemas.service,
    componentManifestJson: serviceComponentManifest,
    roundingManifestJson: serviceRoundingManifest,
    implementationReference: "src/domain/calculators/versions/261202-v1/service.ts",
  },
  admin_duration: {
    name: "Admin duration", version: ADMIN_DURATION_VERSION,
    inputSchemaJson: adr108InputSchemas.admin_duration,
    componentManifestJson: adminDurationComponentManifest,
    roundingManifestJson: adminDurationRoundingManifest,
    implementationReference: "src/domain/calculators/versions/261202-v1/admin-duration.ts",
  },
};

export const managedLookups = {
  "base-hours": {
    name: "Legacy base hours", version: "260722-v1",
    entries: Object.entries(BASE_HOURS).flatMap(([workPackageType, sizes], typeIndex) =>
      Object.entries(sizes).map(([size, hours], sizeIndex) => ({
        key: String(typeIndex + 1) + ":" + size, inputJson: { workPackageType, size },
        outputJson: { hours }, sortOrder: typeIndex * 5 + sizeIndex,
      }))),
  },
  "planning-hours": {
    name: "Legacy planning hours", version: "260722-v1",
    entries: Object.entries(PLANNING_HOURS).map(([size, hours], index) => ({
      key: size, inputJson: { size }, outputJson: { hours }, sortOrder: index,
    })),
  },
};

export type ManagedModelKey = keyof typeof managedModels;

const maintainedCalculators = {
  legacy_psp: new Map([
    [CURRENT_CALCULATOR_VERSION, calculateLegacyPsp],
    ["260722-v1", legacyV1],
  ]),
  direct_hours: new Map([
    [CURRENT_CALCULATOR_VERSION, calculateDirectHours],
    ["260722-v1", directV1],
  ]),
  pert: new Map<string, typeof calculatePert>([[PERT_VERSION, calculatePert]]),
  service: new Map<string, typeof calculateService>([[SERVICE_VERSION, calculateService]]),
  admin_duration: new Map<string, typeof calculateAdminDuration>([[ADMIN_DURATION_VERSION, calculateAdminDuration]]),
};

export function isMaintained(family: string, version: string): family is ManagedModelKey {
  return Object.hasOwn(maintainedCalculators, family) && maintainedCalculators[family as ManagedModelKey].has(version);
}

export function calculateVersionedModel(family: string, version: string, inputs: Record<string, unknown>): CalculatorResult {
  if (!isMaintained(family, version)) {
    throw new CalculatorInputError("UNSUPPORTED_MODEL", "No maintained calculator exists for this model version.", { family, version });
  }
  if (family === "legacy_psp") return maintainedCalculators.legacy_psp.get(version)!(inputs as unknown as LegacyPspInput);
  if (family === "direct_hours") return maintainedCalculators.direct_hours.get(version)!(inputs as unknown as DirectHoursInput);
  if (family === "service") return maintainedCalculators.service.get(version)!(inputs);
  if (family === "admin_duration") return maintainedCalculators.admin_duration.get(version)!(inputs);
  return maintainedCalculators.pert.get(version)!(inputs);
}
