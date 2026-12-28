import { reportChartText as copy, type BaselineTrend, type TrendPoint } from "@/domain/delta/report-charts";
import { formatCustomerHours } from "@/domain/delta/customer-report";
import { trendFontSize, trendLayout } from "./report-chart-geometry";

function diamond(radius: number) {
  return `0,-${radius} ${radius},0 0,${radius} -${radius},0`;
}

function TrendMarker({ point, x, y, radius }: { point: TrendPoint; x: number; y: number; radius: number }) {
  const { selection } = point;
  return <g transform={`translate(${x} ${y})`}>
    <title>{copy.pointTitle(point, formatCustomerHours(point.value))}</title>
    {(selection === "A" || selection === "AB") &&
      <rect x="-6" y="-6" width="12" height="12" fill="#fff" stroke="currentColor" strokeWidth="2" />}
    {selection === "B" && <polygon points={diamond(7)} fill="currentColor" />}
    {selection === "AB" && <polygon points={diamond(3)} fill="currentColor" />}
    {!selection && <circle r={radius} fill="currentColor" />}
  </g>;
}

function TrendFigure({ metric, points }: Pick<BaselineTrend, "metric" | "points">) {
  const { width, height, plot, xs, ys, ticks, dateLabels, pointLabels } = trendLayout(points);
  const a = points.find(point => point.selection === "A" || point.selection === "AB")!;
  const b = points.find(point => point.selection === "B" || point.selection === "AB")!;

  // The highest point label sits just above the plot. Include its print-font ascent.
  return <svg viewBox={`0 -4 ${width} ${height + 4}`} width="100%" fontSize={trendFontSize} role="img"
    aria-labelledby="customer-report-trend-title customer-report-trend-desc">
    <title id="customer-report-trend-title">{copy.trendTitle(metric)}</title>
    <desc id="customer-report-trend-desc">{copy.trendDescription(points.length,
      points[0]!.date, points.at(-1)!.date, formatCustomerHours(a.value), formatCustomerHours(b.value))}</desc>
    {ticks.map(({ value, y }) => <g key={value}>
      <line className="trend-grid" x1={plot.left} x2={plot.right} y1={y} y2={y} />
      <text x={plot.left - 8} y={y} dominantBaseline="middle" textAnchor="end">{formatCustomerHours(value)}</text>
    </g>)}
    {points.length > 1 && <polyline className="trend-guide" points={xs.map((x, index) => `${x},${ys[index]}`).join(" ")} />}
    {points.map((point, index) => <TrendMarker key={index} point={point} x={xs[index]!} y={ys[index]!} radius={points.length > 40 ? 3 : 4} />)}
    {dateLabels.map(({ index, text, anchor, y }) => <text key={index} x={xs[index]} y={y} textAnchor={anchor}>{text}</text>)}
    {pointLabels.map(({ index, text, anchor, y }) =>
      <text key={index} className="trend-point-label" x={xs[index]} y={y} textAnchor={anchor}>{text}</text>)}
  </svg>;
}

export function CustomerReportTrend({ trend }: { trend: BaselineTrend }) {
  const { metric, points, reversed } = trend;
  return <section className="customer-report-chart customer-report-appendix-wide">
    <div className="customer-report-chart-figure">
      <h3>{copy.trendHeading}</h3>
      <p>{copy.trendNote(metric)}{reversed ? ` ${copy.reversed}` : ""}{points.length === 1 ? ` ${copy.singleBaseline}` : ""}</p>
      <TrendFigure metric={metric} points={points} />
    </div>
    <table>
      <caption className="sr-only">{copy.trendHeading}</caption>
      <thead><tr>
        <th scope="col">{copy.baseline}</th><th scope="col">{copy.version}</th><th scope="col">{copy.savedUtc}</th>
        <th scope="col" className="customer-report-number">{copy.metricHours(metric)}</th><th scope="col">{copy.selected}</th>
      </tr></thead>
      <tbody>{points.map((point, index) => <tr key={index} className={point.selection ? "customer-report-chart-selected" : undefined}>
        <th scope="row">{point.name}</th><td>{point.versionLabel ?? copy.noVersion}</td><td>{point.savedAt}</td>
        <td className="customer-report-number">{formatCustomerHours(point.value)}</td>
        <td>{point.selection ? copy.selection[point.selection] : ""}</td>
      </tr>)}</tbody>
    </table>
  </section>;
}
