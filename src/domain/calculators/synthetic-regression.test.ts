// Characterization of the published code, not independent workbook parity evidence.
// One-off capture: pnpm exec tsx scripts/dev/capture-calculator-regression.ts
// Expected decimal strings, component metadata, traces (including rounding) and warnings
// are frozen in the JSON; tests never regenerate them. Changes require explicit review.
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { calculateVersionedModel } from "./registry";
import type { CalculatorResult } from "./types";
import { BASE_HOURS, SIZE_KEYS } from "./legacy-lookups";

it("preserves every type × size × commercial mode × binary modifier in both published versions", () => {
  const cases = JSON.parse(readFileSync("src/domain/calculators/synthetic-regression.json", "utf8")) as Array<{ version: string; family: string; input: Record<string, unknown>; expected: CalculatorResult }>;
  expect(cases).toHaveLength(1650);
  const covered = new Set(cases.map(row => JSON.stringify([row.version, row.input.workPackageType, row.input.sizeOrDirectHours,
    row.input.commercialMode, row.input.novelty, row.input.integration, row.input.safety])));
  for (const version of ["260722-v1", "260722-v2"]) for (const type of Object.keys(BASE_HOURS)) for (const size of SIZE_KEYS) {
    for (const mode of ["FIXED", "EFFORT_DRIVEN"]) for (let flags = 0; flags < 8; flags++) {
      expect(covered.has(JSON.stringify([version, type, size, mode, String(flags & 1), String((flags >> 1) & 1), String((flags >> 2) & 1)]))).toBe(true);
    }
  }
  for (const row of cases) expect(calculateVersionedModel(row.family, row.version, row.input), JSON.stringify([row.version, row.input])).toEqual(row.expected);
});
