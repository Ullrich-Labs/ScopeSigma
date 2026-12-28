import type { PlanPhase } from "@/contracts/project-plan";

import { dateOfDay, dayOf } from "@/domain/progress/calendar";
import { defaultTimelineResolution, padTimelineRange, position, timelineTicks, type TimelineRange, type TimelineResolution } from "./timeline-axis";

interface PlanRow {
  phase: PlanPhase;
  depth: number;
  isParent: boolean;
  missing: Array<"start date" | "end date">;
  calendarDays: number | null;
  bar: { offset: number; width: number } | null;
}
export interface PlanTimeline {
  rows: PlanRow[];
  scheduledCount: number;
  startDate: string | null;
  finishDate: string | null;
  calendarDays: number | null;
  range: TimelineRange | null;
  resolution: TimelineResolution;
  ticks: ReturnType<typeof timelineTicks>;
  todayPosition: number | null;
  /** Today outside the shown periods: the edge the marker is pinned to (#767). */
  todayEdge: "start" | "end" | null;
  /** Today before the plan's start or after its finish, in whole calendar days (#767). */
  todayOffset: { relation: "starts-in" | "finished-ago"; days: number } | null;
}

/** Recorded ISO dates only: duration and child dates never supply missing dates. */
export function buildProjectPlan(phases: readonly PlanPhase[], today: string, preferredResolution: TimelineResolution | null = null): PlanTimeline {
  const byId = new Map(phases.map(phase => [phase.id, phase]));
  const parents = new Map(phases.map(phase => [phase.id,
    phase.parentPhaseId && byId.has(phase.parentPhaseId) ? phase.parentPhaseId : null]));
  // Detach every member of a cycle, retaining ordinary descendants. Iterative
  // traversal also handles very deep imported trees without call-stack recursion.
  const checked = new Set<string>();
  for (const phase of phases) {
    const path: string[] = [];
    const positions = new Map<string, number>();
    let cursor: string | null = phase.id;
    while (cursor !== null && !checked.has(cursor)) {
      const cycleStart = positions.get(cursor);
      if (cycleStart !== undefined) {
        for (const id of path.slice(cycleStart)) parents.set(id, null);
        break;
      }
      positions.set(cursor, path.length); path.push(cursor);
      cursor = parents.get(cursor) ?? null;
    }
    for (const id of path) checked.add(id);
  }
  const children = new Map<string | null, PlanPhase[]>();
  for (const phase of phases) {
    const parent = parents.get(phase.id) ?? null;
    const siblings = children.get(parent) ?? [];
    siblings.push(phase); children.set(parent, siblings);
  }
  for (const siblings of children.values()) siblings.sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  const rows: PlanRow[] = [];
  const stack = [...(children.get(null) ?? [])].reverse().map(phase => ({ phase, depth: 0 }));
  while (stack.length) {
    const { phase, depth } = stack.pop()!;
    const missing: PlanRow["missing"] = [];
    if (!phase.startDate) missing.push("start date");
    if (!phase.finishDate) missing.push("end date");
    const descendants = children.get(phase.id) ?? [];
    rows.push({ phase, depth, isParent: descendants.length > 0, missing,
      calendarDays: missing.length ? null : dayOf(phase.finishDate!) - dayOf(phase.startDate!) + 1, bar: null });
    for (let i = descendants.length - 1; i >= 0; i--) stack.push({ phase: descendants[i]!, depth: depth + 1 });
  }
  const scheduled = rows.filter(row => row.missing.length === 0);
  if (!scheduled.length) return { rows, scheduledCount: 0, startDate: null, finishDate: null, calendarDays: null, range: null, resolution: preferredResolution ?? "weeks", ticks: [], todayPosition: null, todayEdge: null, todayOffset: null };
  let start = Infinity; let finish = -Infinity;
  for (const { phase } of scheduled) { start = Math.min(start, dayOf(phase.startDate!)); finish = Math.max(finish, dayOf(phase.finishDate!)); }
  const scheduledRange = { startDay: start, endDay: finish + 1 };
  const resolution = preferredResolution ?? defaultTimelineResolution(scheduledRange);
  const range = padTimelineRange(scheduledRange, resolution);
  for (const row of scheduled) row.bar = {
    offset: position(range, dayOf(row.phase.startDate!)),
    width: row.calendarDays! / (range.endDay - range.startDay),
  };
  const todayDay = dayOf(today);
  const inRange = todayDay >= range.startDay && todayDay < range.endDay;
  return { rows, scheduledCount: scheduled.length, startDate: dateOfDay(start), finishDate: dateOfDay(finish), calendarDays: finish - start + 1,
    range, resolution, ticks: timelineTicks(range, resolution),
    todayPosition: inRange ? position(range, todayDay) : null,
    todayEdge: inRange ? null : todayDay < range.startDay ? "start" : "end",
    todayOffset: todayDay < start ? { relation: "starts-in", days: start - todayDay }
      : todayDay > finish ? { relation: "finished-ago", days: todayDay - finish } : null };
}
