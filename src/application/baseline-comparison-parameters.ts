import { z } from "zod";
import { workspaceId } from "@/application/workspace-http";
import { comparisonMetrics } from "@/contracts/baseline-delta";
import { maxTrendGroups } from "@/domain/delta/group-trend";

export const comparisonParameters = z.object({ a: workspaceId, b: workspaceId, metric: z.enum(comparisonMetrics).default("EXPECTED_EFFORT") });
export const customerReportParameters = comparisonParameters.extend({ levels: z.enum(["1", "2", "3", "all"]).default("2"), internal: z.literal("1").optional() });
export const reportBranchLevels = (levels: "1" | "2" | "3" | "all"): 1 | 2 | 3 | "all" => levels === "all" ? "all" : levels === "1" ? 1 : levels === "3" ? 3 : 2;

/**
 * Group-trend selection (#493): comma-separated stable scope-item ids, also accepted as repeated parameters so a plain
 * GET form can append one. Never silently dropped: a malformed, duplicated or over-long list fails validation.
 */
const groupIds = z.preprocess(value => Array.isArray(value) ? value.join(",") : value,
  z.string().transform(value => value.split(",")).pipe(z.array(workspaceId).min(1).max(maxTrendGroups)
    .refine(ids => new Set(ids).size === ids.length, "Each group can be chosen once.")));

const reportSections = ["answer", "notes", "drivers", "where", "tables", "trend", "groups"] as const;
export type CustomerReportSection = (typeof reportSections)[number];

const sectionCode = z.enum(reportSections);
const uniqueSections = z.array(sectionCode)
  .refine(sections => new Set(sections).size === sections.length, "Each report element can be chosen once.");

/** The report page only; the XLSX export keeps customerReportParameters unchanged. */
export const customerReportPageParameters = customerReportParameters.extend({
  groups: groupIds.optional(),
  hide: z.string().default("").transform(value => value === "" ? [] : value.split(",")).pipe(uniqueSections),
  pick: z.literal("1").optional(),
  show: z.preprocess(value => typeof value === "string" ? [value] : value, uniqueSections.default([])),
}).transform(({ hide, pick, show, ...options }) => {
  const hidden = pick ? reportSections.filter(section => !show.includes(section)) : hide;
  return { ...options, pick, hide: hidden.join(","), sections: reportSections.filter(section => !hidden.includes(section)) };
});
