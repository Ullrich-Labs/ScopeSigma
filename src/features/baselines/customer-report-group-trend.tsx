import { groupQuery, groupTrendText as copy, maxTrendGroups, type GroupTrend, type GroupTrendResult } from "@/domain/delta/group-trend";
import { reportChartText } from "@/domain/delta/report-charts";
import { formatCustomerHours } from "@/domain/delta/customer-report";
import { groupMarkers, groupTrendFontSize, groupTrendLayout, type GroupMarker } from "./group-trend-geometry";

export interface GroupTrendSection {
  result: Exclude<GroupTrendResult, { kind: "invalid" }>;
  /** Report query string without the group selection, for the add and remove controls. */
  baseQuery: Record<string, string>;
}

function MarkerShape({ marker, size = 5 }: { marker: GroupMarker; size?: number }) {
  switch (marker) {
    case "circle": return <circle r={size} fill="currentColor" />;
    case "ring": return <circle r={size} fill="#fff" stroke="currentColor" strokeWidth="2" />;
    case "triangle": return <polygon points={`0,-${size + 1} ${size + 1},${size} -${size + 1},${size}`} fill="currentColor" />;
    case "triangle-down": return <polygon points={`0,${size + 1} ${size + 1},-${size} -${size + 1},-${size}`} fill="#fff" stroke="currentColor" strokeWidth="2" />;
    case "cross": return <path d={`M-${size},-${size}L${size},${size}M${size},-${size}L-${size},${size}`} stroke="currentColor" strokeWidth="2.5" />;
  }
}

/** The same marker for the table header, so the table reads as the chart's key. */
export function MarkerGlyph({ order }: { order: number }) {
  return <svg className={`group-series-${order + 1}`} width="14" height="14" viewBox="-7 -7 14 14" aria-hidden="true" focusable="false">
    <MarkerShape marker={groupMarkers[order % groupMarkers.length]!} size={4} />
  </svg>;
}

function GroupTrendFigure({ trend }: { trend: GroupTrend }) {
  const layout = groupTrendLayout(trend);
  const { width, height, plot, xs, ticks, series, selections, dateLabels } = layout;
  const gaps = trend.series.reduce((count, line) => count + line.cells.filter(cell => "gap" in cell).length, 0);
  return <svg viewBox={`0 0 ${width} ${height}`} width="100%" fontSize={groupTrendFontSize} role="img"
    aria-labelledby="customer-report-group-trend-title customer-report-group-trend-desc">
    <title id="customer-report-group-trend-title">{copy.title(trend.metric)}</title>
    <desc id="customer-report-group-trend-desc">{copy.description(trend.series.length, trend.baselines.length, gaps)}</desc>
    {ticks.map(({ value, y }) => <g key={value}>
      <line className="trend-grid" x1={plot.left} x2={plot.right} y1={y} y2={y} />
      <text x={plot.left - 8} y={y} dominantBaseline="middle" textAnchor="end">{formatCustomerHours(value)}</text>
    </g>)}
    {selections.map(({ index }) => <line key={index} className="group-trend-selection" x1={xs[index]} x2={xs[index]} y1={plot.top} y2={plot.bottom} />)}
    {series.map((line, order) => {
      const data = trend.series[order]!;
      return <g key={data.id} className={`group-series group-series-${order + 1}`} data-group-id={data.id}>
        {line.segments.map((points, index) => <polyline key={index} className="group-trend-line" points={points} strokeDasharray={line.dash || undefined} />)}
        {line.ys.map((y, index) => {
          const cell = data.cells[index]!;
          if (y === null || !("value" in cell)) return null;
          return <g key={index} transform={`translate(${xs[index]} ${y})`}>
            <title>{copy.pointTitle(data.label, trend.baselines[index]!.name, formatCustomerHours(cell.value))}</title>
            <MarkerShape marker={line.marker} />
          </g>;
        })}
        <line className="group-trend-leader" x1={line.endLabel.fromX + 8} y1={line.endLabel.fromY} x2={line.endLabel.x - 18} y2={line.endLabel.y} />
        <g transform={`translate(${line.endLabel.x - 10} ${line.endLabel.y})`}><MarkerShape marker={line.marker} size={4} /></g>
        <text className="group-trend-end-label" x={line.endLabel.x} y={line.endLabel.y} dominantBaseline="middle">
          {line.endLabel.truncated && <title>{data.label}</title>}{line.endLabel.text}
        </text>
      </g>;
    })}
    {selections.map(({ index, text, anchor, y }) => <text key={index} className="trend-point-label" x={xs[index]} y={y} textAnchor={anchor}>{text}</text>)}
    {dateLabels.map(({ index, text, anchor, y }) => <text key={index} x={xs[index]} y={y} textAnchor={anchor}>{text}</text>)}
  </svg>;
}

function href(baseQuery: Record<string, string>, ids: readonly string[]) {
  return `?${new URLSearchParams({ ...baseQuery, groups: groupQuery(ids) })}`;
}

function GroupPicker({ section, selected }: { section: GroupTrendSection; selected: string[] }) {
  if (section.result.kind === "none" || !section.result.options.length) return null;
  const { options } = section.result;
  const labels = new Map(options.map(option => [option.id, option.path]));
  const available = options.filter(option => !selected.includes(option.id));
  return <div className="customer-report-group-picker" data-testid="customer-report-group-picker">
    <p><strong>{copy.choose}:</strong></p>
    <ul>{selected.map(id => <li key={id}>
      <span>{labels.get(id)}</span>
      {selected.length > 1 && <a href={href(section.baseQuery, selected.filter(other => other !== id))} aria-label={copy.remove(labels.get(id)!)}>{copy.removeShort}</a>}
    </li>)}</ul>
    {selected.length >= maxTrendGroups ? <p>{copy.limit}</p> : available.length > 0 && <form method="get">
      {Object.entries(section.baseQuery).map(([name, value]) => <input key={name} type="hidden" name={name} value={value} />)}
      <input type="hidden" name="groups" value={groupQuery(selected)} />
      <label>{copy.add} <select name="groups" required defaultValue="">
        <option value="" disabled>Choose a group</option>
        {available.map(option => <option key={option.id} value={option.id}>{copy.levelPrefix(option.level)} · {option.path}</option>)}
      </select></label>
      <button type="submit">{copy.addButton}</button>
    </form>}
  </div>;
}

export function CustomerReportGroupTrend({ section }: { section: GroupTrendSection }) {
  const { result } = section;
  if (result.kind === "none") return <section className="customer-report-chart customer-report-appendix-wide">
    <h3>{copy.heading}</h3><p>{copy.noGroups}</p>
  </section>;
  return <section className="customer-report-chart customer-report-appendix-wide" data-testid="customer-report-group-trend">
    <div className="customer-report-chart-figure">
      <h3>{copy.heading}</h3>
      {result.kind === "mismatch" ? <p role="status">{copy.mismatch}</p> : <>
        <p>{copy.note(result.metric)}{result.reversed ? ` ${reportChartText.reversed}` : ""}</p>
        <GroupTrendFigure trend={result} />
      </>}
    </div>
    <GroupPicker section={section} selected={result.selected} />
    {result.kind === "trend" && <GroupTrendTables trend={result} />}
  </section>;
}

function GroupTrendTable({ trend, first, last, media }: {
  trend: GroupTrend; first: number; last: number; media?: "screen" | "print";
}) {
  const series = trend.series.slice(first, last);
  return <table className={`customer-report-group-table${media ? ` customer-report-group-table--${media}` : ""}`}>
    <caption className="sr-only">{copy.heading}</caption>
    <thead><tr>
      <th scope="col">{reportChartText.baseline}</th><th scope="col">{reportChartText.savedUtc}</th><th scope="col">{reportChartText.selected}</th>
      {series.map((line, order) => <th key={line.id} scope="col" className="customer-report-number">
        <MarkerGlyph order={first + order} /> {line.label} h
      </th>)}
    </tr></thead>
    <tbody>{trend.baselines.map((baseline, index) => <tr key={index} className={baseline.selection ? "customer-report-chart-selected" : undefined}>
      <th scope="row">{baseline.name}{baseline.versionLabel ? ` · ${baseline.versionLabel}` : ""}</th>
      <td>{baseline.savedAt}</td>
      <td>{baseline.selection ? reportChartText.selection[baseline.selection] : ""}</td>
      {series.map(line => {
        const cell = line.cells[index]!;
        return "value" in cell
          ? <td key={line.id} className="customer-report-number">{formatCustomerHours(cell.value)}</td>
          : <td key={line.id} className="customer-report-number customer-report-gap">{copy.gaps[cell.gap]}</td>;
      })}
    </tr>)}</tbody>
  </table>;
}

function GroupTrendTables({ trend }: { trend: GroupTrend }) {
  // A4 has 680 CSS px. Reserve 160 px for baseline details and leave
  // the rest for numeric columns at their unbroken 12 px print widths.
  const printBudget = 520;
  const printStarts = [0];
  let width = 0;
  for (const [index, line] of trend.series.entries()) {
    const column = line.cells.reduce((max, cell) => "value" in cell
      ? Math.max(max, formatCustomerHours(cell.value).length * 8 + 12) : max, 24);
    if (width > 0 && width + column > printBudget) {
      printStarts.push(index);
      width = 0;
    }
    width += column;
  }
  if (printStarts.length === 1) return <GroupTrendTable trend={trend} first={0} last={trend.series.length} />;
  return <>
    <GroupTrendTable trend={trend} first={0} last={trend.series.length} media="screen" />
    {printStarts.map((first, index) => <GroupTrendTable key={first} trend={trend} first={first}
      last={printStarts[index + 1] ?? trend.series.length} media="print" />)}
  </>;
}
