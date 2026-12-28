import Decimal from "decimal.js";

import { decimal, fixedDecimal } from "@/domain/decimal";
import {
  BASE_HOURS_LOOKUP_VERSION,
  LEGACY_PARAMETERS,
  PLANNING_HOURS,
  PLANNING_HOURS_LOOKUP_VERSION,
  normalizeSize,
  requireKnownType,
} from "../260722-v1/legacy-lookups";
import { CalculatorInputError, type CalculatorComponent, type CalculatorResult } from "../../types";

import { assertStorageBounds, exactInputDecimal, legacyPspInputSchema, parseCalculationInput } from "./input-schemas";

const LEGACY_CALCULATOR_VERSION = "260722-v2" as const;
const NON_NEGATIVE = /^\d+(?:\.\d+)?$/;

export interface LegacyPspInput {
  workPackageType: string;
  sizeOrDirectHours: string;
  novelty?: string;
  integration?: string;
  safety?: string;
  reusePercent?: string;
  overheadHours?: string;
  documentationHours?: string;
  officeTestingHours?: string;
  machineTestingHours?: string;
  riskLikelihood?: string | null;
  riskImpact?: string | null;
  commercialMode: "EFFORT_DRIVEN" | "FIXED";
  commercialBufferRate?: string | null;
  selectedEffortOverride?: {
    hours: string;
    reason: string;
    sourceFormula: string | null;
  } | null;
}

function nonNegative(value: string | null | undefined, field: string, maximum?: string): Decimal {
  const normalized = value == null || value.trim() === "" ? "0" : value.trim();
  if (!NON_NEGATIVE.test(normalized)) {
    throw new CalculatorInputError("INVALID_DECIMAL", `${field} must be a non-negative decimal.`, {
      field,
      value,
    });
  }
  const parsed = decimal(normalized);
  if (maximum !== undefined && parsed.gt(decimal(maximum))) {
    throw new CalculatorInputError("DECIMAL_OUT_OF_RANGE", `${field} exceeds its maximum.`, {
      field,
      value,
      maximum,
    });
  }
  return parsed;
}

function optionalNonNegative(value: string | null | undefined, field: string): Decimal | null {
  if (value == null || value.trim() === "") {
    return null;
  }
  return nonNegative(value, field);
}

function roundUpZero(value: Decimal): Decimal {
  return value.toDecimalPlaces(0, Decimal.ROUND_UP);
}

function value6(value: Decimal): string {
  return fixedDecimal(value, 6);
}

function component(
  componentKey: string,
  label: string,
  hours: Decimal,
  sortOrder: number,
  options: Partial<Pick<CalculatorComponent, "metricCategory" | "sourceKind" | "isOverridden" | "overrideReason" | "traceJson">> = {},
): CalculatorComponent {
  return {
    componentKey,
    label,
    metricCategory: options.metricCategory ?? "EXPECTED",
    hours: value6(hours),
    sourceKind: options.sourceKind ?? "CALCULATED",
    isOverridden: options.isOverridden ?? false,
    overrideReason: options.overrideReason ?? null,
    traceJson: options.traceJson ?? null,
    sortOrder,
  };
}

export function calculateLegacyPsp(input: LegacyPspInput): CalculatorResult {
  input = parseCalculationInput(legacyPspInputSchema, input);
  const type = input.workPackageType.trim();
  const sizeOrDirect = input.sizeOrDirectHours.trim();
  const numericSize = NON_NEGATIVE.test(sizeOrDirect) ? decimal(parseCalculationInput(exactInputDecimal, sizeOrDirect)) : null;
  const size = numericSize === null ? normalizeSize(sizeOrDirect) : null;
  let base = decimal("0");
  let baseResolution: "BLANK_TYPE" | "DIRECT_NUMBER" | "LOOKUP";
  if (type === "") {
    baseResolution = "BLANK_TYPE";
  } else if (numericSize !== null) {
    requireKnownType(type);
    base = numericSize;
    baseResolution = "DIRECT_NUMBER";
  } else {
    const lookup = requireKnownType(type);
    if (!size) {
      if (sizeOrDirect === "") {
        baseResolution = "LOOKUP";
        base = decimal("0");
      } else {
        throw new CalculatorInputError("UNKNOWN_SIZE", "Unknown legacy work-package size.", {
          sizeOrDirectHours: input.sizeOrDirectHours,
        });
      }
    } else {
      base = decimal(lookup[size]);
      baseResolution = "LOOKUP";
    }
  }

  const planning = size ? decimal(PLANNING_HOURS[size]) : decimal("0");
  const novelty = nonNegative(input.novelty, "novelty");
  const integration = nonNegative(input.integration, "integration");
  const safety = nonNegative(input.safety, "safety");
  const reusePercent = nonNegative(input.reusePercent, "reusePercent", "100");
  const overhead = nonNegative(input.overheadHours, "overheadHours");
  const documentation = nonNegative(input.documentationHours, "documentationHours");
  const officeTesting = nonNegative(input.officeTestingHours, "officeTestingHours");
  const machineTesting = nonNegative(input.machineTestingHours, "machineTestingHours");
  const riskLikelihood = optionalNonNegative(input.riskLikelihood, "riskLikelihood");
  const riskImpact = optionalNonNegative(input.riskImpact, "riskImpact");

  if (input.commercialMode === "FIXED" && (input.commercialBufferRate == null || input.commercialBufferRate.trim() === "")) {
    throw new CalculatorInputError(
      "MISSING_COMMERCIAL_BUFFER",
      "Fixed commercial mode requires a buffer rate.",
    );
  }
  const commercialRate = input.commercialMode === "FIXED"
    ? nonNegative(input.commercialBufferRate, "commercialBufferRate")
    : decimal("0");

  const noveltyAdjustment = base.mul(novelty).mul(LEGACY_PARAMETERS.noveltyMultiplier);
  const integrationAdjustment = base.mul(integration).mul(LEGACY_PARAMETERS.integrationMultiplier);
  const safetyAdjustment = base.mul(safety).mul(LEGACY_PARAMETERS.safetyMultiplier);
  const adjustedBase = base.add(noveltyAdjustment).add(integrationAdjustment).add(safetyAdjustment);
  const reuseAdjustment = adjustedBase.mul(reusePercent).div(100).negated();
  const likelyRaw = adjustedBase
    .add(reuseAdjustment)
    .add(planning)
    .add(overhead)
    .add(documentation)
    .add(officeTesting)
    .add(machineTesting);
  const likelyRounded = roundUpZero(likelyRaw);
  const likelyRoundingAdjustment = likelyRounded.sub(likelyRaw);

  const uncertainty = riskLikelihood !== null && riskImpact !== null
    ? riskLikelihood.mul(riskImpact).div(25).mul(LEGACY_PARAMETERS.uncertaintyGain)
    : decimal("0");
  const riskBias = riskImpact !== null
    ? riskImpact.div(5).mul(LEGACY_PARAMETERS.riskBiasGain)
    : decimal("0");
  const scenariosAreBlank = likelyRounded.isZero();
  const optimistic = scenariosAreBlank
    ? null
    : roundUpZero(
        likelyRounded.mul(
          decimal("1").sub(
            decimal("1")
              .sub(LEGACY_PARAMETERS.optimisticBase)
              .mul(decimal("1").add(uncertainty.mul(decimal("1").sub(riskBias)))),
          ),
        ),
      );
  const pessimistic = scenariosAreBlank
    ? null
    : roundUpZero(
        likelyRounded.mul(
          decimal("1").add(
            decimal(LEGACY_PARAMETERS.pessimisticBase)
              .sub("1")
              .mul(decimal("1").add(uncertainty.mul(decimal("1").add(riskBias)))),
          ),
        ),
      );
  const pert = scenariosAreBlank || optimistic === null || pessimistic === null
    ? null
    : roundUpZero(optimistic.add(likelyRounded.mul(4)).add(pessimistic).div(6));
  const defaultSelected = input.commercialMode === "EFFORT_DRIVEN" ? likelyRounded : pert;
  const override = input.selectedEffortOverride ?? null;
  if (override && override.reason.trim() === "") {
    throw new CalculatorInputError("MISSING_OVERRIDE_REASON", "An effort override requires a reason.");
  }
  const selected = override ? nonNegative(override.hours, "selectedEffortOverride.hours") : defaultSelected;
  const selectionAdjustment = selected === null ? null : selected.sub(likelyRounded);
  const commercialBuffer = selected === null ? null : selected.mul(commercialRate);
  const quoted = selected === null || commercialBuffer === null ? null : selected.add(commercialBuffer);

  const components = [
    component("legacy_psp/base_hours", "Base hours", base, 0, { traceJson: { resolution: baseResolution } }),
    component("legacy_psp/novelty_adjustment", "Novelty adjustment", noveltyAdjustment, 1),
    component("legacy_psp/integration_adjustment", "Integration adjustment", integrationAdjustment, 2),
    component("legacy_psp/safety_adjustment", "Safety adjustment", safetyAdjustment, 3),
    component("legacy_psp/reuse_adjustment", "Reuse adjustment", reuseAdjustment, 4),
    component("legacy_psp/planning_hours", "Planning hours", planning, 5),
    component("legacy_psp/overhead_hours", "Overhead hours", overhead, 6),
    component("legacy_psp/documentation_hours", "Documentation hours", documentation, 7),
    component("legacy_psp/office_testing_hours", "Office testing hours", officeTesting, 8),
    component("legacy_psp/machine_testing_hours", "Machine testing hours", machineTesting, 9),
    component("legacy_psp/likely_rounding_adjustment", "Likely rounding adjustment", likelyRoundingAdjustment, 10),
  ];
  // Reconcile serialization separately from Excel's business ROUNDUP.
  const roundingComponent = components.find(item => item.componentKey === "legacy_psp/likely_rounding_adjustment")!;
  const storedBeforeRounding = components.filter(item => item !== roundingComponent)
    .reduce((sum, item) => sum.add(item.hours), decimal("0"));
  const storedRounding = likelyRounded.sub(storedBeforeRounding);
  roundingComponent.hours = value6(storedRounding);
  roundingComponent.traceJson = {
    businessRule: "EXCEL_ROUNDUP_0",
    rawBusinessAdjustmentHours: likelyRoundingAdjustment.toFixed(),
    storedBusinessAdjustmentHours: value6(likelyRoundingAdjustment),
    serializationResidualHours: value6(storedRounding.sub(value6(likelyRoundingAdjustment))),
    classification: "ROUNDING_ADJUSTMENT",
  };
  if (selectionAdjustment !== null) {
    components.push(
      component("legacy_psp/selected_effort_adjustment", "Selected effort adjustment", selectionAdjustment, 11, override ? {
        sourceKind: "MANUAL_OVERRIDE",
        isOverridden: true,
        overrideReason: override.reason,
        traceJson: { sourceFormula: override.sourceFormula },
      } : {}),
    );
  }
  if (commercialBuffer !== null) {
    components.push(
      component("legacy_psp/commercial_buffer", "Commercial buffer", commercialBuffer, 12, {
        metricCategory: "COMMERCIAL_BUFFER",
      }),
    );
  }

  const relativeRisk = scenariosAreBlank || pessimistic === null
    ? decimal("0")
    : pessimistic.sub(likelyRounded).div(likelyRounded);
  const warnings = selected === null
    ? [{ code: "FIXED_ZERO_LIKELY_RETURNS_BLANK", message: "Excel returns blank PERT and selected effort for a fixed zero-effort row." }]
    : [];

  return assertStorageBounds({
    calculatorFamily: "legacy_psp",
    calculatorVersion: LEGACY_CALCULATOR_VERSION,
    lookupVersions: [BASE_HOURS_LOOKUP_VERSION, PLANNING_HOURS_LOOKUP_VERSION],
    inputs: {
      ...input,
      sizeOrDirectHours: numericSize === null ? sizeOrDirect : value6(numericSize),
      selectedEffortOverride: override === null ? null : { ...override, hours: value6(nonNegative(override.hours, "selectedEffortOverride.hours")) },
      novelty: value6(novelty),
      integration: value6(integration),
      safety: value6(safety),
      reusePercent: value6(reusePercent),
      overheadHours: value6(overhead),
      documentationHours: value6(documentation),
      officeTestingHours: value6(officeTesting),
      machineTestingHours: value6(machineTesting),
      riskLikelihood: riskLikelihood === null ? null : value6(riskLikelihood),
      riskImpact: riskImpact === null ? null : value6(riskImpact),
      commercialBufferRate: input.commercialMode === "FIXED" ? value6(commercialRate) : null,
    },
    expectedEffortHours: selected === null ? null : value6(selected),
    contingencyHours: "0.000000",
    commercialBufferHours: commercialBuffer === null ? null : value6(commercialBuffer),
    quotedEffortHours: quoted === null ? null : value6(quoted),
    components,
    trace: {
      modelVersion: `legacy_psp/${LEGACY_CALCULATOR_VERSION}`,
      lookupVersions: [BASE_HOURS_LOOKUP_VERSION, PLANNING_HOURS_LOOKUP_VERSION],
      parameters: LEGACY_PARAMETERS,
      baseResolution,
      baseHours: value6(base),
      planningHours: value6(planning),
      adjustedBaseBeforeReuse: value6(adjustedBase),
      likelyRawHours: value6(likelyRaw),
      likelyEffortHours: value6(likelyRounded),
      uncertainty: value6(uncertainty),
      riskBias: value6(riskBias),
      optimisticHours: optimistic === null ? null : value6(optimistic),
      likelyHours: scenariosAreBlank ? null : value6(likelyRounded),
      pessimisticHours: pessimistic === null ? null : value6(pessimistic),
      pertExpectedHours: pert === null ? null : value6(pert),
      relativeRisk: value6(relativeRisk),
      selectedBy: override ? "MANUAL_OVERRIDE" : input.commercialMode === "EFFORT_DRIVEN" ? "LIKELY" : "PERT",
      arithmetic: "DECIMAL_EXACT",
      rounding: "EXCEL_ROUNDUP_0",
      storageRounding: { scale: 6, mode: "HALF_UP", componentResidual: roundingComponent.traceJson },
    },
    warnings,
    overrideSummary: override?.reason ?? null,
  });
}

export const legacyPspComponentManifest = {
  components: ([
    ["legacy_psp/base_hours", "Base hours", "EXPECTED"],
    ["legacy_psp/novelty_adjustment", "Novelty adjustment", "EXPECTED"],
    ["legacy_psp/integration_adjustment", "Integration adjustment", "EXPECTED"],
    ["legacy_psp/safety_adjustment", "Safety adjustment", "EXPECTED"],
    ["legacy_psp/reuse_adjustment", "Reuse adjustment", "EXPECTED"],
    ["legacy_psp/planning_hours", "Planning hours", "EXPECTED"],
    ["legacy_psp/overhead_hours", "Overhead hours", "EXPECTED"],
    ["legacy_psp/documentation_hours", "Documentation hours", "EXPECTED"],
    ["legacy_psp/office_testing_hours", "Office testing hours", "EXPECTED"],
    ["legacy_psp/machine_testing_hours", "Machine testing hours", "EXPECTED"],
    ["legacy_psp/likely_rounding_adjustment", "Likely rounding adjustment", "EXPECTED"],
    ["legacy_psp/selected_effort_adjustment", "Selected effort adjustment", "EXPECTED"],
    ["legacy_psp/commercial_buffer", "Commercial buffer", "COMMERCIAL_BUFFER"],
  ] as const).map(([key, label, metricCategory]) => ({ key, label, metricCategory })),
  allocationTargets: [
    { key: "legacy_psp/selected_expected_effort", label: "Selected expected effort", metricCategory: "EXPECTED", policy: "REQUIRED" },
  ],
} as const;
