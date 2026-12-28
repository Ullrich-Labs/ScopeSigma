import { describe, expect, it } from "vitest";
import { createSyntheticDataset } from "@/domain/fixtures/synthetic-project";
import { evaluateM3Evidence } from "./m3-evidence";
describe("Truthful synthetic acceptance evidence after workbook retirement",()=>{
  it("keeps absent evidence explicit",()=>expect(evaluateM3Evidence(null).numericalParity).toBe("NOT_RUN"));
  it("replays invented calculations, components, allocations and hierarchy",()=>{
    const data=createSyntheticDataset();
    expect(evaluateM3Evidence(data)).toMatchObject({numericalParity:"PASS",hierarchy:"PASS"});
    expect(data.summary).toMatchObject({groups:3,workPackages:12,calculatedEstimates:10,directEstimates:2,expectedEffortHours:"321.500000",quotedEffortHours:"340.531250"});
  });
  it("rejects altered calculations, allocations, totals and hierarchy",()=>{
    for(const alter of [(d:ReturnType<typeof createSyntheticDataset>)=>{d.summary.expectedEffortHours="999";},
      (d:ReturnType<typeof createSyntheticDataset>)=>{d.rows[3]!.calculator!.expectedEffortHours="999";},
      (d:ReturnType<typeof createSyntheticDataset>)=>{d.rows[3]!.allocations[0]!.resolvedHours="999";},
      (d:ReturnType<typeof createSyntheticDataset>)=>{d.rows[3]!.parentIndex=3;}]) {
      const d=createSyntheticDataset();alter(d);expect(evaluateM3Evidence(d).numericalParity).toBe("FAIL");
    }
  });
});
