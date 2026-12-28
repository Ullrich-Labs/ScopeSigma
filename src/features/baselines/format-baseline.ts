import { formatExactHours } from "@/domain/workspace/project-view";

/** Baseline screen values preserve every stored decimal place. Reports use their own formatter. */
export const formatBaselineHours = formatExactHours;
