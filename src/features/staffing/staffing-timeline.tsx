"use client";

import { useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import type { StaffingMatrix as Matrix } from "@/domain/staffing/staffing-matrix";
import { buildMachineTimeline, type MachineBand, type MachineTimeline, type MachineTimelineItem } from "@/domain/staffing/machine-timeline";
import { packIntervals } from "@/domain/staffing/pack-intervals";
import { centeredTimelineInterval, layoutTimelineLabels } from "@/domain/staffing/timeline-label-layout";
import { dateFraction, layoutTimelineAxis, timelineMonthCount } from "./timeline-axis";
import { isZeroHours } from "./staffing-query";
import { staffingPhaseFill } from "./staffing-matrix";

/** The machine timeline restored from the retired evidence view (#955), drawn from the project's phase dates (#949). */

const barHeight = 26;
const barPitch = 30;
const calloutPitch = 28;
const calloutHeight = 24;
const labelGap = 6;
const barInset = 12;
const compactMonthWidth = 22;
const maxCompactTrackWidth = 1440;
// Bar labels use --type-grid-heading (12px/600) and captions --type-hint (12px) in staffing.css; layout measures with them.
const labelFontSize = 12;
const captionFontSize = 12;

type Axis = NonNullable<MachineTimeline["axis"]>;
type Bar = Extract<MachineTimelineItem, { kind: "bar" }>;
type MeasureText = (text: string, size: number, weight: number) => number;

function textMeasure(fontFamily: string): MeasureText {
  const context = document.createElement("canvas").getContext("2d");
  return (text, size, weight) => {
    if (!context) return text.length * size;
    context.font = `${weight} ${size}px ${fontFamily}`;
    return Math.ceil(context.measureText(text).width);
  };
}

function percent(value: number) {
  return `${Math.max(0, Math.min(1, value)) * 100}%`;
}

function shortDate(value: string) {
  return `${value.slice(8, 10)}.${value.slice(5, 7)}.${value.slice(2, 4)}`;
}

function barLabel(band: MachineBand, bar: Bar, hasHours: boolean) {
  return `${band.label}: ${bar.label}, ${bar.startDate} to ${bar.finishDate}${hasHours ? "" : ", no allocated hours"}`;
}

function layoutBand(band: MachineBand, axis: Axis, trackWidth: number, measure: MeasureText) {
  const bars = band.items.filter((item): item is Bar => item.kind === "bar").map((bar, index) => {
    const from = dateFraction(bar.startDate, axis) * trackWidth;
    const width = Math.min(trackWidth, Math.max(barInset, dateFraction(bar.finishDate, axis, true) * trackWidth - from));
    const start = Math.min(from, trackWidth - width);
    const dates = `${shortDate(bar.startDate)} – ${shortDate(bar.finishDate)}`;
    const labelWidth = measure(bar.label, labelFontSize, 600);
    const labelFits = width >= labelWidth + barInset;
    const dateFits = width >= measure(dates, captionFontSize, 400) + barInset;
    return {
      bar, index, start, end: start + width, width,
      outsideLabelWidth: labelFits ? 0 : labelWidth + 2,
      dates: labelFits && dateFits ? dates : null,
    };
  });
  const packed = layoutTimelineLabels(bars, trackWidth, labelGap)
    .map(({ interval, ...placement }) => ({ item: interval, ...placement }))
    .sort((a, b) => a.item.start - b.item.start || a.item.index - b.item.index);
  const calloutLevels = Math.max(0, ...packed.map(({ bubble }) => bubble ? bubble.level + 1 : 0));
  const calloutSpace = calloutLevels ? calloutLevels * calloutPitch + 6 : 0;
  const lastRow = Math.max(-1, ...packed.map(({ row }) => row));
  const barSpace = lastRow < 0 ? 0 : calloutSpace + lastRow * barPitch + barHeight;
  const barRows = new Map(packed.map(({ item, row }) => [item.bar.id, row]));
  const markers = band.items.flatMap(({ id, milestone }) => {
    if (!milestone?.date) return [];
    const { label, date } = milestone;
    const at = dateFraction(date, axis, true) * trackWidth;
    const caption = shortDate(date);
    const width = Math.min(trackWidth, Math.max(measure(label, captionFontSize, 400), measure(caption, captionFontSize, 400)) + 4);
    const barRow = barRows.get(id);
    const drop = barRow === undefined ? barSpace : (lastRow - barRow) * barPitch;
    return [{ id, label, date, at, caption, drop, ...centeredTimelineInterval(at, width, trackWidth) }];
  });

  return { bars: packed, calloutSpace, barSpace, milestones: packIntervals(markers, labelGap) };
}

function DateTable({ timeline }: { timeline: MachineTimeline }) {
  return <details className="staffing-date-table"><summary>Timeline dates as a table</summary>
    <div className="plan-table-scroll"><table className="detail-table">
      <thead><tr>{["Machine", "Phase", "Shown as", "Start", "Finish", "Milestone"].map(label => <th scope="col" key={label}>{label}</th>)}</tr></thead>
      <tbody>{timeline.bands.flatMap(band => band.items.map(item => <tr key={item.id}>
        <td>{band.label}</td><th scope="row">{item.name}</th><td>{item.kind === "bar" ? "Bar" : `Not shown: ${item.reason}`}</td>
        <td>{item.startDate ?? "no date"}</td><td>{item.finishDate ?? "no date"}</td>
        <td>{item.milestone ? `${item.milestone.label} · ${item.milestone.date ?? "date n/a"}` : "—"}</td>
      </tr>))}</tbody>
    </table></div>
  </details>;
}

export function StaffingTimeline({ columns, columnTotals }: Pick<Matrix, "columns" | "columnTotals">) {
  const axisRef = useRef<HTMLDivElement>(null);
  const [track, setTrack] = useState<{ width: number; fontFamily: string } | null>(null);
  const timeline = useMemo(() => buildMachineTimeline(columns.flatMap((column, columnIndex) => column.kind === "phase"
    ? [{ ...column, columnIndex }] : [])), [columns]);
  const { axis, bands } = timeline;
  const hasAxis = axis !== null;
  useLayoutEffect(() => {
    const element = axisRef.current;
    if (!hasAxis || !element) return;
    const fontFamily = getComputedStyle(element).fontFamily;
    const update = () => {
      const width = element.clientWidth;
      setTrack(previous => previous?.width === width && previous.fontFamily === fontFamily ? previous : { width, fontFamily });
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, [hasAxis]);
  const trackWidth = track?.width ?? 0;
  const layout = useMemo(() => {
    if (!axis || !track || !trackWidth) return null;
    const measure = textMeasure(track.fontFamily);
    return {
      bands: bands.map(band => layoutBand(band, axis, trackWidth, measure)),
      ticks: layoutTimelineAxis(axis, trackWidth, label => measure(label, captionFontSize, 400) + 4),
    };
  }, [axis, bands, track, trackWidth]);
  const compactWidth = axis ? Math.min(maxCompactTrackWidth, timelineMonthCount(axis) * compactMonthWidth) : 0;

  return <section className="plan-card staffing-timeline" aria-labelledby="staffing-timeline-heading">
    <header>
      <h2 id="staffing-timeline-heading" className="plan-card__title">Machine timeline</h2>
      <p>Phases per machine on the calendar. Bars stacked in one band overlap in time.</p>
    </header>
    {axis ? <div className="staffing-timeline-scroll" tabIndex={0} role="region" aria-label="Scrollable machine timeline">
      <div className="staffing-timeline-chart" style={{ "--compact-track-width": `${compactWidth}px` } as CSSProperties}>
        <div className="staffing-time-axis-corner" aria-hidden="true" />
        <div className="staffing-time-axis" ref={axisRef} role="img" aria-label={`Date axis: ${axis.start} to ${axis.finish}`}>
          {layout?.ticks.years.map(tick => <span key={tick.date} className="staffing-year-tick" style={{ left: percent(tick.at) }}>{tick.label}</span>)}
          {layout?.ticks.months.map(tick => <span key={tick.date} className="staffing-month-tick" style={{ left: percent(tick.at) }}>{tick.label}</span>)}
        </div>
        {bands.map((band, bandIndex) => {
          const { bars = [], calloutSpace = 0, barSpace = 0, milestones = [] } = layout?.bands[bandIndex] ?? {};
          const extraRows = Math.max(0, ...milestones.map(({ row }) => row));
          const undated = band.items.filter(item => item.kind === "undated");
          return <div className="staffing-lane" key={band.id} data-machine={band.label}>
            <div className="staffing-lane-label">
              <strong>{band.label}</strong>
              {undated.length ? <small title={undated.map(item => item.name).join(", ")}>
                {undated.length} {undated.length === 1 ? "phase" : "phases"} without dates
              </small> : null}
            </div>
            <div className="staffing-track">
              <div className="staffing-bars" role="group" aria-label={`${band.label} phases`} style={{ height: barSpace }}>
                {calloutSpace > 0 ? <svg className="staffing-callout-leaders" width={trackWidth} height={barSpace} aria-hidden="true">
                  {bars.map(({ item, row, bubble }) => {
                    if (!bubble) return null;
                    const { level, stem, anchor } = bubble;
                    const top = calloutSpace + row * barPitch;
                    const from = calloutSpace - 6 - (level + 1) * calloutPitch + calloutHeight;
                    const bend = top - 3;
                    const end = top + 4;
                    const points = `${stem},${from} ${stem},${bend} ${anchor},${bend} ${anchor},${end}`;
                    return <g key={item.bar.id} data-leader-for={item.bar.id}>
                      <polyline className="staffing-callout-halo" points={points} />
                      <polyline className="staffing-callout-leader" points={points} />
                      <circle cx={anchor} cy={end} r={1.5} />
                    </g>;
                  })}
                </svg> : null}
                {bars.map(({ item, row, bubble, beside }) => {
                  const { bar, start, width, dates } = item;
                  const top = calloutSpace + row * barPitch;
                  const hasHours = !isZeroHours(columnTotals[bar.columnIndex]!.hours);
                  const label = barLabel(band, bar, hasHours);
                  return <span key={bar.id} className="staffing-bar" role="img" aria-label={label} title={label} data-phase-id={bar.id}
                    data-no-hours={!hasHours || undefined}
                    style={{ left: start, top, width, height: barHeight, ...(hasHours ? staffingPhaseFill(bar.columnIndex) : undefined) }}>
                    {bubble ? <span className="staffing-callout" aria-hidden="true" style={{
                      left: bubble.start - start - 1, top: calloutSpace - 6 - (bubble.level + 1) * calloutPitch - top - 1,
                      width: bubble.end - bubble.start, height: calloutHeight,
                    }}>{bar.label}</span> : beside ? <span className="staffing-bar-label-outside" aria-hidden="true" style={{
                      left: beside.start - start - 1, width: beside.end - beside.start,
                    }}>{bar.label}</span> : <span className="staffing-bar-label" aria-hidden="true">{bar.label}</span>}
                    {dates ? <small aria-hidden="true">{dates}</small> : null}
                  </span>;
                })}
              </div>
              {milestones.length ? <div className="staffing-milestones" role="group" aria-label={`${band.label} milestones`} style={{ "--extra-rows": extraRows } as CSSProperties}>
                {milestones.map(({ interval: { id, label, date, at, caption, start, end, drop }, row }) => {
                  const description = `${band.label}: milestone ${label}, ${date}`;
                  return <span key={id} className="staffing-milestone" role="img" title={description} aria-label={description}
                    style={{ "--at": `${at}px`, "--row": row, "--label-offset": `${start - at}px`, "--label-width": `${end - start}px`, "--drop": `${drop}px` } as CSSProperties}>
                    <i aria-hidden="true" /><span>{label}<br />{caption}</span>
                  </span>;
                })}
              </div> : null}
            </div>
          </div>;
        })}
        {layout?.ticks.quarters.map(tick => <div key={tick.date} className="staffing-quarter-line"
          data-year={tick.year || undefined} aria-hidden="true"
          style={{ left: percent(tick.at), gridRow: `2 / ${bands.length + 2}` }} />)}
      </div>
    </div> : <p className="staffing-timeline-empty">Switch to Editing in Scope and add start and end dates in Phases to show the timeline.</p>}
    <p className="staffing-key">
      <i className="staffing-key-diamond" aria-hidden="true" /> Finish milestone · Bar colours match the matrix · Dashed bar has no hours
    </p>
    <DateTable timeline={timeline} />
  </section>;
}
