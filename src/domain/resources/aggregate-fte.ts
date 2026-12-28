import { decimal, fixedDecimal } from "@/domain/decimal";

export interface FteAssignmentValue {
  resourceTypeId: string;
  phaseId: string | null;
  phaseRevisionId: string | null;
  assignmentUnits: string | null;
  workingDurationMinutes: string | null;
}

export interface FteDemandBucket {
  resourceTypeId: string;
  phaseId: string;
  phaseRevisionId: string;
  assignmentUnits: string;
  resourceDemandHours: string | null;
}

export function aggregateFteDemand(
  assignments: readonly FteAssignmentValue[],
  mode: "WORKING" | "CAPTURED_PHASE" | "LEGACY_PINNED" = "WORKING",
): FteDemandBucket[] {
  const buckets = new Map<
    string,
    {
      resourceTypeId: string;
      phaseId: string;
      phaseRevisionId: string;
      units: ReturnType<typeof decimal>;
      durationMinutes: string | null;
    }
  >();

  const effective = new Map<string, string>();
  for (const assignment of assignments) {
    if (mode !== "LEGACY_PINNED" && assignment.phaseId) {
      const value = JSON.stringify([assignment.phaseRevisionId, assignment.workingDurationMinutes]);
      if (effective.has(assignment.phaseId) && effective.get(assignment.phaseId) !== value) throw new Error("One effective phase must have one revision and working duration.");
      effective.set(assignment.phaseId, value);
    }
    if (assignment.assignmentUnits === null) {
      continue;
    }
    if (!assignment.phaseId || !assignment.phaseRevisionId) {
      throw new Error("A quantitative FTE assignment must pin a phase revision.");
    }
    const key = `${assignment.resourceTypeId}:${mode === "LEGACY_PINNED" ? assignment.phaseRevisionId : assignment.phaseId}`;
    const existing = buckets.get(key);
    if (existing) {
      if (existing.phaseRevisionId !== assignment.phaseRevisionId || existing.durationMinutes !== assignment.workingDurationMinutes) {
        throw new Error("One effective phase must have one revision and working duration.");
      }
      existing.units = existing.units.plus(assignment.assignmentUnits);
    } else {
      buckets.set(key, {
        resourceTypeId: assignment.resourceTypeId,
        phaseId: assignment.phaseId,
        phaseRevisionId: assignment.phaseRevisionId,
        units: decimal(assignment.assignmentUnits),
        durationMinutes: assignment.workingDurationMinutes,
      });
    }
  }

  return [...buckets.values()]
    .map((bucket) => ({
      resourceTypeId: bucket.resourceTypeId,
      phaseId: bucket.phaseId,
      phaseRevisionId: bucket.phaseRevisionId,
      assignmentUnits: fixedDecimal(bucket.units, 4),
      resourceDemandHours:
        bucket.durationMinutes === null
          ? null
          : fixedDecimal(bucket.units.times(bucket.durationMinutes).dividedBy(60), 6),
    }))
    .sort((left, right) =>
      `${left.phaseRevisionId}:${left.resourceTypeId}`.localeCompare(
        `${right.phaseRevisionId}:${right.resourceTypeId}`,
      ),
    );
}
