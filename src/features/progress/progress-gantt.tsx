"use client";
import { defaultRangeExtractor, useVirtualizer } from "@tanstack/react-virtual";
import { ChevronRight, Circle, CircleCheck, CircleMinus, TriangleAlert, type LucideIcon } from "lucide-react";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties, KeyboardEvent, ReactNode } from "react";
import { PROGRESS_WORDING, type ProgressFigures, type ProgressPhaseStatus, type ProgressScopeLevel } from "@/contracts/progress";
import { decimal } from "@/domain/decimal";
import { padTimelineRange, position, spacedTimelineLabels, timelineTicks, type TimelineResolution } from "@/domain/workspace/timeline-axis";
import { TimelineResolutionSelect } from "@/features/timeline/timeline-resolution";
import { formatCalendarDate } from "@/shared/calendar-date";
import {
  calculatedTitle, dayNumber, exactPercentText, expandedToLevel, ganttRows, hoursText, partialTitle, percentText, statusMarker, statusTone, timelineRange, type GanttRow,
} from "@/features/progress/progress-presentation";

/** Gantt plan (D-218 / ADR-115 decision 5): phase → level 1–3 rows, virtualised so 1 000+ work packages stay responsive. */
const ROW_HEIGHT = 32;
const HEADER_HEIGHT = 44;
const PERIOD_PIXELS = 48;
/** Room after the last bar for its percentage label. */
const LANE_GUTTER = 70;

const statusIcons: Record<Exclude<ProgressPhaseStatus, "NOT_JUDGED">, LucideIcon> = {
  FINISHED: CircleCheck, ON_TRACK: CircleCheck, BEHIND: TriangleAlert, NOT_STARTED: Circle,
  NO_COMPLETION: CircleMinus, NOT_SCHEDULED: CircleMinus, NO_PLANNED_HOURS: CircleMinus,
};

function Status({ row }: { row: GanttRow }) {
  const { status } = row.figures;
  const partial = partialTitle(row.figures);
  const mark = partial ? <span className="progress-status__partial">· partial<span className="sr-only">. {partial}</span></span> : null;
  // Below level 1 a row gets no Behind / On track verdict (D-221 / ADR-117 decision 5): a dash, the words for screen readers.
  if (status === "NOT_JUDGED") {
    return <span className="progress-status progress-status--neutral" title={partial ?? undefined}>
      <span aria-hidden="true">–</span><span className="sr-only">{PROGRESS_WORDING.phaseStatus[status]}</span>{mark}</span>;
  }
  const Icon = statusIcons[status];
  return <span className={`progress-status progress-status--${statusTone[status]}`} title={partial ?? undefined}>
    <Icon size={14} aria-hidden="true" /><span>{PROGRESS_WORDING.phaseStatus[status]}</span>{mark}
  </span>;
}

/** Complete % with the "calc." mark when it includes a calculated completion (ADR-117 decision 4). */
function Complete({ figures }: { figures: GanttRow["figures"] }) {
  if (figures.completePercent === null) return <>–</>;
  const calculated = calculatedTitle(figures);
  return <span title={`${exactPercentText(figures.completePercent)}${calculated ? ` · ${calculated}` : ""}`}>{percentText(figures.completePercent)}
    {calculated ? <> <span className="progress-calc">calc.<span className="sr-only">: {calculated}</span></span></> : null}</span>;
}

function Spent({ row }: { row: GanttRow }) {
  const { overHours } = row.figures;
  const { spentHours } = row.display;
  const over = overHours !== null && decimal(overHours).toDecimalPlaces(1).gt(0);
  if (!over) return <>{hoursText(spentHours)}</>;
  const text = `${hoursText(overHours)} h over for the completed work`;
  return <span className="progress-over" title={text}><TriangleAlert size={13} aria-hidden="true" />{hoursText(spentHours)}<span className="sr-only">, {text}</span></span>;
}

export function ProgressGantt({ figures, viewSwitch, resolution, onResolution, open, onOpen }: {
  figures: ProgressFigures; viewSwitch: ReactNode; resolution: TimelineResolution; onResolution: (resolution: TimelineResolution) => void;
  open: ReadonlySet<string>; onOpen: (open: ReadonlySet<string>) => void;
}) {
  const { phases, statusDate } = figures;
  const rows = useMemo(() => ganttRows(phases, open), [phases, open]);
  const frameRef = useRef<HTMLDivElement>(null);
  const [available, setAvailable] = useState(600);
  const [focusedKey, setFocusedKey] = useState<string | null>(null);
  useLayoutEffect(() => {
    const frame = frameRef.current;
    if (!frame) return;
    const measure = () => {
      const left = parseFloat(getComputedStyle(frame).getPropertyValue("--progress-left")) || 640;
      setAvailable(Math.max(240, frame.clientWidth - left - LANE_GUTTER));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(frame);
    return () => observer.disconnect();
  }, []);

  const range = timelineRange(phases);
  const padded = range ? padTimelineRange(range, resolution) : null;
  const ticks = padded ? timelineTicks(padded, resolution) : [];
  const plotWidth = Math.max(available, ticks.length * PERIOD_PIXELS);
  const laneWidth = plotWidth + LANE_GUTTER;
  const labels = spacedTimelineLabels(ticks, plotWidth);
  const marker = padded ? statusMarker(padded, statusDate) : null;
  const x = (day: number) => padded ? position(padded, day) * plotWidth : 0;

  const focusedIndex = focusedKey === null ? -1 : rows.findIndex(row => row.key === focusedKey);
  // eslint-disable-next-line react-hooks/incompatible-library -- imperative virtualization owns row placement and focus.
  const virtual = useVirtualizer({
    count: rows.length, getScrollElement: () => frameRef.current, estimateSize: () => ROW_HEIGHT, overscan: 12,
    scrollMargin: HEADER_HEIGHT, getItemKey: index => rows[index]!.key,
    // Keep the focused row mounted while it scrolls out of view, so keyboard focus is never dropped.
    rangeExtractor: extent => [...new Set([...defaultRangeExtractor(extent), focusedIndex])].filter(index => index >= 0).sort((a, b) => a - b),
  });

  function toggle(key: string, expand?: boolean) {
    const next = new Set(open);
    const opening = expand ?? !next.has(key);
    if (opening === next.has(key)) return;
    if (opening) next.add(key); else next.delete(key);
    onOpen(next);
  }
  function twistyKeys(event: KeyboardEvent<HTMLButtonElement>, key: string) {
    if (event.key === "ArrowRight") { event.preventDefault(); toggle(key, true); }
    if (event.key === "ArrowLeft") { event.preventDefault(); toggle(key, false); }
  }

  const levels: Array<[0 | ProgressScopeLevel, string]> = [[0, "Phases"], [1, "Level 1"], [2, "Level 2"], [3, "Level 3"]];
  // Period lines sit under the bars and their labels; only the status-date line crosses them (its own layer above).
  const grid = <div className="progress-gantt__grid" aria-hidden="true">
    {ticks.map(tick => <i key={tick.startDay} className="progress-gantt__tick" style={{ left: tick.at * plotWidth }} />)}
  </div>;
  const statusLayer = marker ? <div className="progress-gantt__grid progress-gantt__grid--status" aria-hidden="true">
    <i className={`progress-gantt__status-line${marker.pinned ? " is-pinned" : ""}`} style={{ left: marker.at * plotWidth }} />
  </div> : null;

  return <>
    <div className="progress-view__head" data-region="toolbar">
      {viewSwitch}
      <span className="progress-divider" aria-hidden="true" />
      <span className="progress-toolbar__label" id="progress-expand-label">Expand to</span>
      <div className="review-modes progress-modes" role="group" aria-labelledby="progress-expand-label">
        {levels.map(([level, label]) => <button key={level} type="button" onClick={() => onOpen(expandedToLevel(phases, level))}>{label}</button>)}
      </div>
      <TimelineResolutionSelect value={resolution} onChange={onResolution} />
      <ul className="progress-legend">
        <li><i className="progress-legend__bar" aria-hidden="true" />Planned dates, filled to % complete</li>
        <li><i className="progress-legend__status" aria-hidden="true" />Status date: a fill that ends left of this line is behind, once completion is recorded</li>
        <li>Deeper items roll up into level 3</li>
      </ul>
    </div>
    <div className="progress-gantt" ref={frameRef} role="region" aria-label="Plan, scroll to see all rows and dates" tabIndex={0}
      style={{ "--progress-lane": `${laneWidth}px` } as CSSProperties}>
      <div className="progress-gantt__table" role="table" aria-label="Plan by phase and scope item" aria-rowcount={rows.length + 1}>
        <div role="rowgroup" className="progress-gantt__head">
          <div role="row" aria-rowindex={1} className="progress-gantt__row progress-gantt__row--head">
            <div role="none" className="progress-gantt__left">
              <span role="columnheader">Phase / scope item</span>
              <span role="columnheader" className="numeric progress-gantt__planned">Planned h</span>
              <span role="columnheader" className="numeric">Spent h</span>
              <span role="columnheader" className="numeric">Complete</span>
              <span role="columnheader">Status</span>
            </div>
            <div role="columnheader" className="progress-gantt__lane">
              <span className="sr-only">Planned dates</span>
              {labels.map(tick => <span key={tick.startDay} aria-hidden="true" className="progress-gantt__tick-label" style={{ left: tick.at * plotWidth }}>{tick.label}</span>)}
              {marker ? <span className={`progress-gantt__status-label${marker.pinned ? ` is-${marker.pinned}` : ""}`} data-testid="progress-status-marker"
                style={{ left: marker.at * plotWidth }}>{marker.label}</span> : null}
            </div>
          </div>
        </div>
        <div role="rowgroup" className="progress-gantt__body" style={{ height: virtual.getTotalSize() }}>
          {grid}
          {statusLayer}
          {virtual.getVirtualItems().map(item => {
            const row = rows[item.index]!;
            const { figures: values, phase } = row;
            const expanded = open.has(row.key);
            const scheduled = phase.scheduled && phase.startDate && phase.finishDate;
            const start = scheduled ? dayNumber(phase.startDate!) : 0, end = scheduled ? dayNumber(phase.finishDate!) + 1 : 0;
            const fill = values.completePercent === null ? 0 : Math.min(100, decimal(values.completePercent).toNumber());
            const dates = scheduled ? `${formatCalendarDate(phase.startDate!)} → ${formatCalendarDate(phase.finishDate!)}` : PROGRESS_WORDING.notScheduled;
            const tip = `${row.name}: ${hoursText(row.display.completedHours)} of ${hoursText(row.display.plannedHours)} planned hours completed, ${hoursText(row.display.spentHours)} h spent · ${dates}`;
            return <div key={item.key} role="row" aria-rowindex={item.index + 2} className={`progress-gantt__row is-depth-${row.depth}`}
              style={{ top: item.start - HEADER_HEIGHT }} onFocus={() => setFocusedKey(row.key)}>
              <div role="none" className="progress-gantt__left">
                <span role="rowheader" className="progress-gantt__name" style={{ paddingLeft: row.depth * 12 }}>
                  {row.hasChildren ? <button type="button" className="progress-twisty" aria-expanded={expanded}
                    aria-label={`${expanded ? "Collapse" : "Expand"} ${row.name}`} onClick={() => toggle(row.key)} onKeyDown={event => twistyKeys(event, row.key)}>
                    <ChevronRight size={14} aria-hidden="true" />
                  </button> : <span className="progress-twisty-space" />}
                  {row.code ? <><span className="progress-gantt__code">{row.code}</span>{" "}</> : null}
                  <span className="progress-gantt__title" title={row.name}>{row.name}</span>
                </span>
                <span role="cell" className="numeric progress-gantt__planned">{hoursText(row.display.plannedHours)}</span>
                <span role="cell" className="numeric"><Spent row={row} /></span>
                <span role="cell" className="numeric"><Complete figures={values} /></span>
                <span role="cell" className="progress-gantt__status"><Status row={row} /></span>
              </div>
              <div role="cell" className="progress-gantt__lane">
                {!scheduled ? <span className="progress-gantt__unscheduled">{PROGRESS_WORDING.notScheduled}</span>
                  : decimal(values.plannedHours).isZero() ? <span className="sr-only">{dates}</span> : <>
                    <span className="progress-gantt__bar" style={{ left: x(start), width: Math.max(2, x(end) - x(start)) }} title={tip}>
                      <i style={{ width: `${fill}%` }} />
                    </span>
                    <span className="progress-gantt__bar-label" style={{ left: x(end) }} aria-hidden="true">{values.completePercent === null ? "" : percentText(values.completePercent)}</span>
                    <span className="sr-only">{dates}</span>
                  </>}
              </div>
            </div>;
          })}
        </div>
      </div>
    </div>
  </>;
}
