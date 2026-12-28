import { calculateDirectHours, calculateLegacyPsp, type CalculatorResult, type LegacyPspInput } from "@/domain/calculators";
import { decimal, fixedDecimal } from "@/domain/decimal";
import type { ScopeNodeType } from "@/shared/enumerations";

// Invented calculator examples, independent of any external file format.
export const SYNTHETIC_PHASES = [
  {
    "phaseCode": "M1-MRR",
    "name": "M1 - MRR Phase"
  },
  {
    "phaseCode": "M1-SW-PROG",
    "name": "M1 - SW Programming"
  },
  {
    "phaseCode": "M1-PROC-INST",
    "name": "M1 - Proc & Inst"
  },
  {
    "phaseCode": "M1-SW-COM",
    "name": "M1 - SW Com"
  },
  {
    "phaseCode": "M1-HW-COM",
    "name": "M1 - HW Com"
  },
  {
    "phaseCode": "M1-FUNCT-COM",
    "name": "M1 - Funct. Com"
  },
  {
    "phaseCode": "M1-FAT",
    "name": "M1 - FAT Phase"
  },
  {
    "phaseCode": "M1-DEL",
    "name": "M1 - DEL Phase"
  },
  {
    "phaseCode": "M1-SAT1",
    "name": "M1 - SAT1 Phase"
  },
  {
    "phaseCode": "M1-INSTALL-2",
    "name": "M1 - Installation 2"
  },
  {
    "phaseCode": "M1-SAT2",
    "name": "M1 - SAT2 Phase"
  },
  {
    "phaseCode": "M2-INSTALL",
    "name": "M2 - Installation"
  },
  {
    "phaseCode": "M2-HW-COM",
    "name": "M2 - HW Com"
  },
  {
    "phaseCode": "M2-SW-COM",
    "name": "M2 - SW Com"
  },
  {
    "phaseCode": "M2-FUNCT-COM",
    "name": "M2 - Funct. Com"
  },
  {
    "phaseCode": "M2-FAT",
    "name": "M2 - FAT Phase"
  },
  {
    "phaseCode": "M2-DEL",
    "name": "M2 - DEL Phase"
  },
  {
    "phaseCode": "M2-SAT1",
    "name": "M2 - SAT1 Phase"
  },
  {
    "phaseCode": "M2-INSTALL-2",
    "name": "M2 - Installation 2"
  },
  {
    "phaseCode": "M2-SAT2",
    "name": "M2 - SAT2 Phase"
  }
] as const;
export interface SyntheticRow {
  title: string; description: string | null; nodeType: ScopeNodeType;
  outlineCode: string; parentIndex: number | null;
  dimensions: { systemSplitType: string | null; machine: string | null };
  tags: Array<{ category: string; name: string }>;
  calculator: CalculatorResult | null;
  allocations: Array<{ phaseCode: string; resolvedHours: string }>;
}
export interface SyntheticDataset { rows: SyntheticRow[]; summary: ReturnType<typeof summarizeSyntheticRows> }
export function summarizeSyntheticRows(rows: SyntheticRow[]) {
  const sum = (values: string[]) => fixedDecimal(values.reduce((total,value) => total.add(value), decimal("0")),6);
  return { sourceRows: rows.length, groups: rows.filter(r => r.nodeType === "GROUP").length,
    workPackages: rows.filter(r => r.nodeType === "WORK_PACKAGE").length,
    calculatedEstimates: rows.filter(r => r.calculator?.calculatorFamily === "legacy_psp").length,
    directEstimates: rows.filter(r => r.calculator?.calculatorFamily === "direct_hours").length,
    expectedEffortHours: sum(rows.flatMap(r => r.calculator?.expectedEffortHours ? [r.calculator.expectedEffortHours] : [])),
    quotedEffortHours: sum(rows.flatMap(r => r.calculator?.quotedEffortHours ? [r.calculator.quotedEffortHours] : [])),
    allocatedExpectedHours: sum(rows.flatMap(r => r.allocations.map(a => a.resolvedHours))) };
}
export function createSyntheticDataset(): SyntheticDataset {
  const definitions: Array<[string, LegacyPspInput]> = [
    ["Sanitized programming fixed", { workPackageType: "Programming logic (per module/sequence)", sizeOrDirectHours: "S", reusePercent: "25", overheadHours: "0.75", documentationHours: "1.25", officeTestingHours: "2.5", machineTestingHours: "0.5", riskLikelihood: "2", riskImpact: "3", commercialMode: "FIXED", commercialBufferRate: "0.125" }],
    ["Sanitized robot task", { workPackageType: "Robot task", sizeOrDirectHours: "XS", novelty: "1", officeTestingHours: "0.75", commercialMode: "EFFORT_DRIVEN" }],
    ["Sanitized robot configuration", { workPackageType: "Robot configuration", sizeOrDirectHours: "M", safety: "1", documentationHours: "0.5", commercialMode: "EFFORT_DRIVEN" }],
    ["Sanitized OPC fixed", { workPackageType: "OPC UA interface (per endpoint/model)", sizeOrDirectHours: "L", reusePercent: "25", overheadHours: "1.75", officeTestingHours: "0.5", riskLikelihood: "2", riskImpact: "1", commercialMode: "FIXED", commercialBufferRate: "0.125" }],
    ["Sanitized HMI novelty", { workPackageType: "HMI view/flow", sizeOrDirectHours: "XL", novelty: "1", reusePercent: "25", documentationHours: "1.75", commercialMode: "EFFORT_DRIVEN" }],
    ["Sanitized safety high reuse", { workPackageType: "Safety/interlocks package", sizeOrDirectHours: "S", safety: "1", reusePercent: "75", officeTestingHours: "0.75", commercialMode: "FIXED", commercialBufferRate: "0.125" }],
    ["Sanitized integration glue", { workPackageType: "System integration glue", sizeOrDirectHours: "M", integration: "1", officeTestingHours: "1.75", commercialMode: "EFFORT_DRIVEN" }],
    ["Sanitized PLC safety", { workPackageType: "PLC SW/HW Configuration", sizeOrDirectHours: "M", safety: "1", machineTestingHours: "0.75", commercialMode: "FIXED", commercialBufferRate: "0.125" }],
    ["Sanitized blank-size additive work", { workPackageType: "Programming logic (per module/sequence)", sizeOrDirectHours: "", overheadHours: "6.125", documentationHours: "2.25", riskLikelihood: "2", riskImpact: "1", commercialMode: "FIXED", commercialBufferRate: "0.125" }],
    ["Sanitized manual override", { workPackageType: "Robot task", sizeOrDirectHours: "M", overheadHours: "0.625", commercialMode: "EFFORT_DRIVEN", selectedEffortOverride: { hours: "73.25", reason: "Invented synthetic override", sourceFormula: null } }],
  ];

  const rows: SyntheticRow[] = Array.from({length:3},(_,i) => ({title:`Sanitized group ${i+1}`, description:null,
    nodeType:"GROUP", outlineCode:`S_GROUP_${i+1}`, parentIndex:null, dimensions:{systemSplitType:"S",machine:null},tags:[],calculator:null,allocations:[]}));
  const estimates = definitions.map(([title,input]) => ({title,calculator:calculateLegacyPsp(input)}));
  for (const [i,hours] of ["37.5","18.75"].entries()) estimates.push({title:`Sanitized direct formula M${i+1}`,
    calculator:calculateDirectHours({directEffortHours:hours,commercialMode:"FIXED",commercialBufferRate:"0.125",sourceFormula:i===0?"7.5*5":"3.75*5",sourceKind:"DIRECT_FORMULA"})});
  for (const [i,estimate] of estimates.entries()) {
    const hours=estimate.calculator.expectedEffortHours!;
    const allocations: Array<[number,string]> = [0,3,9].includes(i) ? [[0,"0.125"],[1,decimal(hours).minus("0.5").toString()],[3,"0.375"]] : [[i===10?3:i===11?13:1,hours]];
    rows.push({...estimate,description:"Synthetic calculation fixture",nodeType:"WORK_PACKAGE",outlineCode:`S_FIXTURE_${String(i+1).padStart(3,"0")}`,
      parentIndex:i%2,dimensions:{systemSplitType:"S",machine:i<6?"Machine 1":"Machine 2"},tags:i%2===0?[{category:"legacy_mvp",name:"1"}]:[],
      allocations:allocations.map(([p,value])=>({phaseCode:SYNTHETIC_PHASES[p]!.phaseCode,resolvedHours:fixedDecimal(decimal(value),6)}))});
  }
  return {rows,summary:summarizeSyntheticRows(rows)};
}
export function createLargeSyntheticDataset(directOnly = false): SyntheticDataset {
  const base=createSyntheticDataset(), templates=base.rows.filter(r=>r.calculator && (!directOnly || r.calculator.calculatorFamily==="direct_hours"));
  const rows: SyntheticRow[]=[];
  for(let group=0;group<30;group++) {
    const parentIndex=rows.length;
    rows.push({...structuredClone(base.rows[0]!),title:directOnly?`Synthetic system ${String(group+1).padStart(2,"0")}`:`Synthetic performance group ${group+1}`,outlineCode:`${directOnly?"P":"M7"}.${group+1}`});
    for(let leaf=0;leaf<100;leaf++) {const i=group*100+leaf;
      rows.push({...structuredClone(templates[directOnly?0:i%templates.length]!),parentIndex,title:`Synthetic ${directOnly?"package":"performance package"} ${String(i+1).padStart(4,"0")}`,outlineCode:`${directOnly?"P":"M7"}.${group+1}.${leaf+1}`});}
  }
  return {rows,summary:summarizeSyntheticRows(rows)};
}
