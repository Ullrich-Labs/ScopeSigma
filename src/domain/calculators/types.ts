import type { ComponentSourceKind, MetricCategory } from "@/shared/enumerations";
export type { ComponentSourceKind, MetricCategory };

export interface CalculatorComponent {
  componentKey: string;
  label: string;
  metricCategory: MetricCategory;
  hours: string;
  sourceKind: ComponentSourceKind;
  isOverridden: boolean;
  overrideReason: string | null;
  traceJson: Record<string, unknown> | null;
  sortOrder: number;
}

export interface CalculatorResult<Family extends string = "legacy_psp" | "direct_hours" | "pert" | "service" | "admin_duration", Version extends string = "260722-v1" | "260722-v2" | "261124-v1" | "261202-v1"> {
  calculatorFamily: Family;
  calculatorVersion: Version;
  lookupVersions: string[];
  inputs: Record<string, unknown>;
  expectedEffortHours: string | null;
  contingencyHours: string;
  commercialBufferHours: string | null;
  quotedEffortHours: string | null;
  components: CalculatorComponent[];
  trace: Record<string, unknown>;
  warnings: Array<{ code: string; message: string }>;
  overrideSummary: string | null;
}

export class CalculatorInputError extends Error {
  readonly code: string;
  readonly details: Record<string, unknown>;

  constructor(code: string, message: string, details: Record<string, unknown> = {}) {
    super(message);
    this.name = "CalculatorInputError";
    this.code = code;
    this.details = details;
  }
}

export type AnyCalculatorResult = CalculatorResult<string, string>;
