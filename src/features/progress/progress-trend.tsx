"use client";
import type { ReactNode } from "react";
import { PROGRESS_WORDING, type ProgressFigures } from "@/contracts/progress";
import { decimal } from "@/domain/decimal";
import { position, spacedTimelineLabels, timelineTicks, type TimelineResolution } from "@/domain/workspace/timeline-axis";
import { StatePanel } from "@/features/scope/state-panel";
import { formatCalendarDate } from "@/shared/calendar-date";
import { chartScale, dayNumber, hoursText, linePoints, seriesValueAt, shortDate, tickText } from "@/features/progress/progress-presentation";

/** Trend (ADR-104 decision 7, relabelled by ADR-115): cumulative planned, spent and completed hours with the status date. */
const CHART = { left: 56, width: 800, top: 40, height: 190 } as const;
const PERIOD_PIXELS = 48;

export function ProgressTrend({ figures, viewSwitch, resolution }: { figures: ProgressFigures; viewSwitch: ReactNode; resolution: TimelineResolution }) {
  const { series, today, statusDate } = figures;
  const scale = chartScale(series, today, statusDate);
  // Ticks cover the inclusive last plotted date, but their coordinates use the plotted extent.
  const ticks = scale ? timelineTicks({ startDay: scale.startDay, endDay: scale.lastDay + 1 }, resolution)
    .map(tick => ({ ...tick, at: position(scale, tick.startDay) })) : [];
  const chart = { ...CHART, width: Math.max(CHART.width, ticks.length * PERIOD_PIXELS) };
  const totalWidth = chart.width + 180;
  const labels = spacedTimelineLabels(ticks, chart.width);
  // The lines follow dated phases only (ADR-104 §6); say so when undated phases hold planned hours.
  const undated = figures.phases.filter(phase => !phase.scheduled && decimal(phase.plannedHours).gt(0)).length;
  const plannedEnd = series.planned.at(-1), spentNow = series.spent.at(-1), completedNow = series.completed.at(-1);
  const x = (day: number) => scale ? chart.left + position(scale, day) * chart.width : 0;
  const xAt = (date: string) => x(dayNumber(date));
  const y = (hours: string) => scale ? chart.top + chart.height - decimal(hours).toNumber() / scale.maxHours * chart.height : 0;
  // The status date ends at midnight: its line sits at the start of the next day, which the scale always includes.
  const statusX = scale ? x(Math.min(dayNumber(statusDate) + 1, scale.endDay)) : 0;
  const statusLeft = scale !== null && statusX - chart.left < 40;
  const summary = `Hours over time. Planned ${plannedEnd ? `${hoursText(plannedEnd.hours)} hours at finish` : "0 hours"}. Status date ${formatCalendarDate(statusDate)}. Up to today, ${spentNow ? `${hoursText(spentNow.hours)} hours were spent` : "no hours spent were recorded"} and ${completedNow ? `${hoursText(completedNow.hours)} hours of planned work were completed` : "no completion was recorded"}.`;
  const dates = [...new Set([...series.planned, ...series.spent, ...series.completed].map(point => point.date))].sort();
  return <>
    <div className="progress-view__head" data-region="toolbar">
      {viewSwitch}
      <span className="progress-divider" aria-hidden="true" />
      <span className="progress-view__note">Hours over time: what was planned, what was spent, and how much planned work is completed</span>
    </div>
    {!scale ? <StatePanel title="No lines to draw yet" message="No phase in this baseline has both a start and an end date. Add dates to the phases, then create a new baseline." /> : <>
      <ul className="progress-legend progress-legend--trend" aria-hidden="true">
        <li><svg width="22" height="8"><line x1="0" x2="22" y1="4" y2="4" className="progress-line--planned" /></svg>Planned</li>
        <li><svg width="22" height="8"><line x1="0" x2="22" y1="4" y2="4" className="progress-line--spent" /><circle cx="11" cy="4" r="3" className="progress-dot--spent" /></svg>Spent</li>
        <li><svg width="22" height="8"><line x1="0" x2="22" y1="4" y2="4" className="progress-line--completed" /><rect x="8" y="1" width="6" height="6" className="progress-dot--completed" /></svg>Completed (planned h × completion)</li>
        <li><svg width="10" height="14"><line x1="5" x2="5" y1="0" y2="14" className="progress-chart__status" /></svg>Status date</li>
      </ul>
      <div className="progress-chart-scroll" role="region" aria-label="Trend chart, scroll horizontally" tabIndex={0}>
        <svg className="progress-chart" viewBox={`0 0 ${totalWidth} 260`} style={{ minWidth: totalWidth }} role="img" aria-label={summary}>
          {scale.ticks.map(tick => <g key={tick}><line x1={chart.left} x2={chart.left + chart.width} y1={y(String(tick))} y2={y(String(tick))} className="progress-chart__grid" />
            <text x={chart.left - 6} y={y(String(tick)) + 4} textAnchor="end" className="progress-chart__axis">{tickText(tick)}</text></g>)}
          {labels.map(tick => <text key={tick.startDay} x={chart.left + tick.at * chart.width} y={chart.top + chart.height + 18} className="progress-chart__axis" data-axis="time">{tick.label}</text>)}
          <line x1={statusX} x2={statusX} y1={chart.top - 16} y2={chart.top + chart.height} className="progress-chart__status" />
          <text x={statusX} y={chart.top - 22} textAnchor={statusLeft ? "start" : "middle"} className="progress-chart__status-label">Status {shortDate(statusDate)}</text>
          {series.planned.length ? <polyline points={linePoints(series.planned, scale, chart, false)} className="progress-line--planned" /> : null}
          {series.spent.length ? <polyline points={linePoints(series.spent, scale, chart, true)} className="progress-line--spent" /> : null}
          {series.completed.length ? <polyline points={linePoints(series.completed, scale, chart, true)} className="progress-line--completed" /> : null}
          {/* Inside the plot, above the end of the line, so it shows without scrolling sideways. */}
          {plannedEnd ? <text x={xAt(plannedEnd.date)} y={y(plannedEnd.hours) - 8} textAnchor="end" className="progress-chart__axis progress-chart__halo">Planned {hoursText(plannedEnd.hours)} h</text> : null}
          {spentNow ? <><circle cx={xAt(spentNow.date)} cy={y(spentNow.hours)} r="4" className="progress-dot--spent" />
            <text x={xAt(spentNow.date) + 8} y={y(spentNow.hours) - 6} className="progress-chart__label progress-chart__halo">● Spent {hoursText(spentNow.hours)} h</text></> : null}
          {completedNow ? <><rect x={xAt(completedNow.date) - 4} y={y(completedNow.hours) - 4} width="8" height="8" className="progress-dot--completed" />
            <text x={xAt(completedNow.date) + 8} y={y(completedNow.hours) + 14} className="progress-chart__label progress-chart__halo">■ Completed {hoursText(completedNow.hours)} h</text></> : null}
          {!spentNow && !completedNow ? <text x={chart.left + 12} y={chart.top + chart.height - 10} className="progress-chart__axis">No hours recorded yet</text> : null}
        </svg>
      </div>
      <details className="progress-details progress-records"><summary>Show as table</summary>
        <div className="progress-table-scroll" role="region" aria-label="Trend table, scroll horizontally" tabIndex={0}>
          <table className="detail-table progress-plain-table"><caption>Running total of hours on each date where a line changes. A dash means that line has not started yet or has already ended.</caption>
            <thead><tr><th scope="col">Date</th><th scope="col">Planned h</th><th scope="col">Spent h</th><th scope="col">Completed h</th></tr></thead>
            <tbody>{dates.map(date => <tr key={date}><th scope="row">{date}{date === today ? <small> · Today</small> : null}</th>
              {([[series.planned, false], [series.spent, true], [series.completed, true]] as const).map(([points, step], index) => {
                const value = seriesValueAt(points, date, step);
                return <td key={index} className="numeric">{value === null ? "—" : hoursText(value)}</td>;
              })}</tr>)}</tbody>
          </table>
        </div>
      </details>
      {undated ? <p className="progress-view__foot" data-testid="progress-chart-undated">{PROGRESS_WORDING.notScheduled} ({undated}): their hours are left out of these lines and of “planned by”, though the tiles still include them.</p> : null}
    </>}
  </>;
}
