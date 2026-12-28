"use client";

import { useState } from "react";
import { allocationHoursFromRate, allocationRate } from "@/domain/estimation/allocation-draft";
import { decimal } from "@/domain/decimal";
import { Field } from "./editor-modal";
import { NumericInput } from "./numeric-input";

export function AllocationAmounts({ index, hours, expected, remaining, noteId, onHoursChange }: {
  index: number;
  hours: string;
  expected: string | null;
  remaining: string | null;
  noteId: string;
  onHoursChange: (hours: string) => void;
}) {
  const [entry, setEntry] = useState<{ hours: string; rate: string } | null>(null);
  const rate = entry?.hours === hours ? entry.rate : expected === null ? "" : allocationRate(hours, expected);
  const canUsePercent = expected !== null && decimal(expected).gt(0);
  return <div>
    <Field path={["allocations", index, "hours"]} hideLabel helpKey="allocationHours" label={`Allocation ${index + 1} hours`}>
      <NumericInput aria-describedby={noteId} required value={hours} onValueChange={value => {
        setEntry(null);
        onHoursChange(value);
      }} />
    </Field>
    <Field label="% of expected hours">
      <NumericInput aria-label={`Allocation ${index + 1} percent of expected hours`} aria-describedby={noteId}
        percentage maxIntegerDigits={20} disabled={!canUsePercent} value={rate}
        validate={value => {
          const result = expected === null ? null : allocationHoursFromRate(decimal(value).div(100).toFixed(), expected);
          return result && result.split(".")[0]!.length > 12 ? "This percentage produces too many hours. Enter a smaller percentage (at most 12 digits before the dot in hours)." : null;
        }}
        onValueChange={value => {
          if (expected === null) return;
          const next = allocationHoursFromRate(value, expected);
          const nextHours = next === null ? value === "" ? "" : hours
            : next.split(".")[0]!.length > 12 ? hours : next;
          setEntry({ hours: nextHours, rate: value });
          if (next !== null || nextHours !== hours) onHoursChange(nextHours);
        }} />
    </Field>
    <button type="button" className="text-action" disabled={remaining === null}
      aria-label={`Allocate remaining to allocation ${index + 1}`} onClick={() => {
        if (remaining === null) return;
        setEntry(null);
        onHoursChange(remaining);
      }}>Allocate remaining</button>
  </div>;
}
