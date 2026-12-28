import { isDeepStrictEqual } from "node:util";
import { decimal, fixedDecimal } from "@/domain/decimal";
import { calculateVersionedModel } from "@/domain/calculators/registry";
import { summarizeSyntheticRows, type SyntheticDataset } from "@/domain/fixtures/synthetic-project";

export function evaluateM3Evidence(dataset: SyntheticDataset | null) {
  if (!dataset) return { numericalParity: "NOT_RUN", hierarchy: "NOT_RUN", reasons: ["Synthetic evidence is absent; workbook import retired by D-167."] };
  const reasons: string[] = [];
  for (const [index,row] of dataset.rows.entries()) {
    if (row.parentIndex !== null && (row.parentIndex >= index || dataset.rows[row.parentIndex]?.nodeType !== "GROUP")) reasons.push("Invalid synthetic hierarchy.");
    const calculation=row.calculator;
    if (!calculation) { if(row.nodeType==="WORK_PACKAGE") reasons.push("Work package has no complete calculation."); continue; }
    if (!isDeepStrictEqual(calculateVersionedModel(calculation.calculatorFamily,calculation.calculatorVersion,calculation.inputs),calculation)) reasons.push("Calculation replay failed.");
    if(fixedDecimal(row.allocations.reduce((n,a)=>n.add(a.resolvedHours),decimal("0")),6)!==calculation.expectedEffortHours) reasons.push("Phase allocation differs.");
    for(const [category,total] of [["EXPECTED",calculation.expectedEffortHours],["CONTINGENCY",calculation.contingencyHours],["COMMERCIAL_BUFFER",calculation.commercialBufferHours]] as const)
      if(fixedDecimal(calculation.components.filter(c=>c.metricCategory===category).reduce((n,c)=>n.add(c.hours),decimal("0")),6)!==total) reasons.push("Component sum differs.");
  }
  if(!isDeepStrictEqual(summarizeSyntheticRows(dataset.rows),dataset.summary)) reasons.push("Project summaries differ from rows.");
  return {numericalParity:reasons.length?"FAIL":"PASS",hierarchy:reasons.length?"FAIL":"PASS",reasons};
}
