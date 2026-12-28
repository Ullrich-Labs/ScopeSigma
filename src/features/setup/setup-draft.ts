import type { ProjectSetupValues } from "@/contracts/editing";

/** Removes one staged row; removing a staged dimension drops its staged values and re-points later ones. */
export function removeStaged(draft: ProjectSetupValues, list: keyof ProjectSetupValues, index: number): ProjectSetupValues {
  const next = { ...draft, [list]: draft[list].filter((_, i) => i !== index) } as ProjectSetupValues;
  if (list !== "dimensions") return next;
  return { ...next, dimensionValues: draft.dimensionValues.filter(row => row.newDimensionIndex !== index)
    .map(row => row.newDimensionIndex !== undefined && row.newDimensionIndex > index ? { ...row, newDimensionIndex: row.newDimensionIndex - 1 } : row) };
}
