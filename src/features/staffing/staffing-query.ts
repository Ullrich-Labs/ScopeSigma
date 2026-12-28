"use client";

import { useQuery } from "@tanstack/react-query";
import type { StaffingResponse } from "@/contracts/staffing";
import { decimal, ExactDecimal } from "@/domain/decimal";
import type { StaffingMatrixRow } from "@/domain/staffing/staffing-matrix";
import { formatHours } from "@/domain/workspace/project-view";
import { readWorkspace } from "@/features/scope/api";

export type StaffingMeasureMode = "hours" | "fte";
/** A selected cell, row or column. `departmentId` uses NO_DEPARTMENT_KEY for the No Department/Expertise row. */
export interface StaffingSelection { departmentId: string | null; phaseId: string | null }
export const emptyStaffingSelection: StaffingSelection = { departmentId: null, phaseId: null };
export const NO_DEPARTMENT_KEY = "no-department";

export const rowKey = (row: Pick<StaffingMatrixRow, "departmentId">) => row.departmentId ?? NO_DEPARTMENT_KEY;

export const isZeroHours = (hours: string) => decimal(hours).isZero();

export function displayHours(hours: string): string {
  const rounded = formatHours(hours, 0);
  return rounded === "0" && !isZeroHours(hours) ? "<1" : rounded;
}

/** FTE for display: half up to 2 decimal places, without trailing zeros (ADR-110 decision 5). */
export function displayFte(fte: string): string {
  return decimal(fte).toDecimalPlaces(2, ExactDecimal.ROUND_HALF_UP).toFixed();
}

/**
 * The calculated matrix for one saved project sequence (D-209 / ADR-110). The figures depend only on project data, so a
 * newer saved sequence reads them again; nothing outside the project can change them.
 */
export function useStaffing(projectId: string, sequence: number | undefined) {
  return useQuery({
    queryKey: ["staffing", projectId, sequence],
    enabled: sequence !== undefined,
    queryFn: ({ signal }) => readWorkspace<StaffingResponse>(`/api/projects/${projectId}/staffing`, signal),
  });
}
