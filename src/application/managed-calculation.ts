import { z } from "zod";
import { calculateConfigured } from "@/domain/calculators/component-build-up-v1";
import { isDeepStrictEqual } from "node:util";
import { eq, inArray } from "drizzle-orm";
import { ValidationError } from "@/application/errors";
import { requireManagedLookup, requireManagedModel } from "@/application/legacy-definitions";
import type { ScopeSigmaDatabase } from "@/db/client";
import { lookupSets, lookupSetVersions } from "@/db/schema";
import { calculateVersionedModel } from "@/domain/calculators/registry";
import { CalculatorInputError, type AnyCalculatorResult as CalculatorResult } from "@/domain/calculators/types";
import { decimal, fixedDecimal } from "@/domain/decimal";

type Reader = Pick<ScopeSigmaDatabase, "select">;

export async function calculateMaintainedEstimate(reader: Reader, input: {
  modelVersionId: string; inputsJson: Record<string, unknown>; lookupSetVersionIds: string[];
}) {
  const model = await requireManagedModel(reader, input.modelVersionId);
  const expectedKeys = model.key === "legacy_psp" ? ["base-hours", "planning-hours"] : [];
  const refs = input.lookupSetVersionIds.length === 0 ? [] : await reader.select({ id: lookupSetVersions.id, key: lookupSets.key })
    .from(lookupSetVersions).innerJoin(lookupSets, eq(lookupSets.id, lookupSetVersions.lookupSetId))
    .where(inArray(lookupSetVersions.id, input.lookupSetVersionIds));
  if (new Set(input.lookupSetVersionIds).size !== input.lookupSetVersionIds.length
    || refs.length !== expectedKeys.length
    || !isDeepStrictEqual(refs.map(row => row.key).sort(), [...expectedKeys].sort())) {
    throw new ValidationError("Estimate must reference exactly the lookups executed by its calculator.");
  }
  for (const ref of refs) await requireManagedLookup(reader, ref.id, ref.key as "base-hours" | "planning-hours");
  try {
    const result = model.model.configuredDefinitionJson
      ? calculateConfigured(model.model.configuredDefinitionJson, input.inputsJson, { familyKey: model.key, version: model.model.version })
      : calculateVersionedModel(model.key, model.model.version, input.inputsJson);
    if (result.expectedEffortHours === null || result.commercialBufferHours === null || result.quotedEffortHours === null) {
      throw new ValidationError("An active estimate requires numeric calculator outputs.");
    }
    return result;
  } catch (error) {
    if (error instanceof z.ZodError) throw new ValidationError("Check the configured calculator inputs.", { issues: error.issues });
    if (error instanceof CalculatorInputError) throw new ValidationError(error.message, { calculationCode: error.code, ...error.details });
    throw error;
  }
}

export function estimateValuesFromCalculation(result: CalculatorResult) {
  if (result.expectedEffortHours === null || result.commercialBufferHours === null || result.quotedEffortHours === null) {
    throw new ValidationError("An active estimate requires numeric calculator outputs.");
  }
  return {
    inputsJson: result.inputs, expectedEffortHours: result.expectedEffortHours,
    contingencyHours: result.contingencyHours, commercialBufferHours: result.commercialBufferHours,
    quotedEffortHours: result.quotedEffortHours, calculationTraceJson: result.trace,
    warningsJson: result.warnings, overrideSummary: result.overrideSummary, components: result.components,
  };
}

type SubmittedCalculation = Omit<ReturnType<typeof estimateValuesFromCalculation>, "contingencyHours" | "warningsJson"> & { contingencyHours: string; warningsJson: unknown[] };

export function assertCalculatedValues(candidate: SubmittedCalculation, result: CalculatorResult) {
  const expected = estimateValuesFromCalculation(result);
  const normalized = { ...candidate,
    inputsJson: result.inputs,
    expectedEffortHours: fixedDecimal(decimal(candidate.expectedEffortHours), 6),
    contingencyHours: fixedDecimal(decimal(candidate.contingencyHours), 6),
    commercialBufferHours: fixedDecimal(decimal(candidate.commercialBufferHours), 6),
    quotedEffortHours: fixedDecimal(decimal(candidate.quotedEffortHours), 6),
    components: candidate.components.map(row => ({ ...row, hours: fixedDecimal(decimal(row.hours), 6) })).sort((a,b) => a.sortOrder - b.sortOrder),
  };
  if (!isDeepStrictEqual(normalized, expected)) {
    throw new ValidationError("Submitted outputs, components, warnings, or trace differ from server calculation.");
  }
}
