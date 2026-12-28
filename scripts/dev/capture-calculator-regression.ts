// Explicit, one-off characterization capture. Never run automatically in tests or gates.
// Inputs are constructed here from public enumerations and invented decimal examples;
// no workbook, source mapping, CSV, cached result or private evidence is read.
import { writeFileSync } from "node:fs";
import { BASE_HOURS, SIZE_KEYS } from "../../src/domain/calculators/legacy-lookups";
import { calculateVersionedModel } from "../../src/domain/calculators/registry";
import type { CalculatorResult } from "../../src/domain/calculators/types";
const cases: Array<{ family: string; version: string; input: Record<string, unknown>; expected: CalculatorResult }> = [];
for (const version of ["260722-v1", "260722-v2"]) {
  const capture = (family: string, input: Record<string, unknown>) => cases.push({ family, version, input, expected: calculateVersionedModel(family, version, input) });
  for (const workPackageType of Object.keys(BASE_HOURS)) for (const sizeOrDirectHours of SIZE_KEYS) {
    for (const commercialMode of ["FIXED", "EFFORT_DRIVEN"]) for (let flags = 0; flags < 8; flags++) {
      capture("legacy_psp", { workPackageType, sizeOrDirectHours, commercialMode,
        commercialBufferRate: "0.125", novelty: String(flags & 1), integration: String((flags >> 1) & 1), safety: String((flags >> 2) & 1),
        reusePercent: "37.5", overheadHours: "0.625", documentationHours: "1.125", officeTestingHours: "2.375", machineTestingHours: "0.875", riskLikelihood: "2", riskImpact: "3" });
    }
  }
  for (const sizeOrDirectHours of ["", "0", "0.000001", "3.000001"]) for (const commercialMode of ["FIXED", "EFFORT_DRIVEN"]) {
    capture("legacy_psp", { workPackageType: "Robot task", sizeOrDirectHours, commercialMode, commercialBufferRate: "0", overheadHours: "0.125" });
  }
  for (const riskLikelihood of ["0", "1", "5"]) for (const riskImpact of ["0", "1", "5"]) {
    capture("legacy_psp", { workPackageType: "Robot task", sizeOrDirectHours: "S", commercialMode: "FIXED", commercialBufferRate: "0.125", riskLikelihood, riskImpact });
  }
  for (const directEffortHours of ["0", "0.000001", "7.125", "19.875"]) for (const commercialMode of ["FIXED", "EFFORT_DRIVEN"]) {
    capture("direct_hours", { directEffortHours, commercialMode, commercialBufferRate: "0.125", sourceKind: "DIRECT", sourceFormula: null });
  }
}
writeFileSync("src/domain/calculators/synthetic-regression.json", "[\n" + cases.map(row => JSON.stringify(row)).join(",\n") + "\n]\n");
console.log(`Captured ${cases.length} synthetic published-code cases; review the JSON before accepting changes.`);
