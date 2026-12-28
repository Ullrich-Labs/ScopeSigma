import { machineGroup, machineLabel } from "./machine-name";

/**
 * Staffing machine timeline (#955): the project's phases grouped into one band per machine.
 * Pure: no clock, database or browser. Dates are ISO `YYYY-MM-DD` strings from the project's phases (#949).
 *
 * - A phase named `<machine> - <name>` (for example `M1 - Assembly`) belongs to that machine; `M1` reads "Machine 1".
 * - A phase with valid dates is drawn as a bar. A flagged phase also has a milestone at its finish date.
 */

export interface MachineTimelinePhase {
  id: string;
  name: string;
  startDate: string | null;
  finishDate: string | null;
  endsWithMilestone: boolean;
  resolvedMilestoneLabel: string;
  /** Position in the Staffing matrix columns; selects the shared phase colour. */
  columnIndex: number;
}

interface ItemBase {
  id: string;
  name: string;
  label: string;
  columnIndex: number;
  startDate: string | null;
  finishDate: string | null;
  milestone: { label: string; date: string | null } | null;
}

export type MachineTimelineItem =
  | ItemBase & { kind: "bar"; startDate: string; finishDate: string }
  | ItemBase & { kind: "undated"; reason: "no dates" | "invalid dates" };

export interface MachineBand { id: string; label: string; items: MachineTimelineItem[] }
export interface MachineTimeline { axis: { start: string; finish: string } | null; bands: MachineBand[] }

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const NO_MACHINE = "";

function isDate(value: string | null): value is string {
  if (value === null || !ISO_DATE.test(value)) return false;
  const parsed = new Date(value);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function classify(phase: MachineTimelinePhase, label: string): MachineTimelineItem {
  const { id, name, columnIndex, startDate, finishDate } = phase;
  const validStart = isDate(startDate);
  const validFinish = isDate(finishDate);
  const invalid = (startDate !== null && !validStart) || (finishDate !== null && !validFinish)
    || (validStart && validFinish && startDate > finishDate);
  const milestone = phase.endsWithMilestone
    ? { label: phase.resolvedMilestoneLabel, date: !invalid && validFinish ? finishDate : null }
    : null;
  const base = { id, name, label, columnIndex, startDate, finishDate, milestone };
  if (!invalid && validStart && validFinish) {
    return { ...base, kind: "bar", startDate, finishDate };
  }
  return { ...base, kind: "undated", reason: invalid ? "invalid dates" : "no dates" };
}

/** Groups phases (in plan order) into machine bands, in order of each machine's first phase. */
export function buildMachineTimeline(phases: readonly MachineTimelinePhase[]): MachineTimeline {
  const bands = new Map<string, MachineBand>();
  let start: string | undefined;
  let finish: string | undefined;
  for (const phase of phases) {
    const { machine, shortLabel } = machineGroup(phase.name);
    const key = machine ?? NO_MACHINE;
    let band = bands.get(key);
    if (!band) {
      band = { id: key, label: machine ? machineLabel(machine) : "", items: [] };
      bands.set(key, band);
    }
    const item = classify(phase, shortLabel);
    band.items.push(item);
    const first = item.kind === "bar" ? item.startDate : item.milestone?.date ?? null;
    const last = item.kind === "bar" ? item.finishDate : item.milestone?.date ?? null;
    if (first !== null && (start === undefined || first < start)) start = first;
    if (last !== null && (finish === undefined || last > finish)) finish = last;
  }
  const list = [...bands.values()];
  const unassigned = bands.get(NO_MACHINE);
  if (unassigned) unassigned.label = list.length === 1 ? "Phases" : "Other phases";
  return { axis: start && finish ? { start, finish } : null, bands: list };
}
