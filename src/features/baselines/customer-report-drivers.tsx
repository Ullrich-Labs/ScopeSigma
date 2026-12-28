import { reportChartText as copy, type ReportBar, type ReportDriverChart } from "@/domain/delta/report-charts";
import { CustomerReportChange, roundedChangeTitle } from "./customer-report-change";
import { customerChangeDescription, customerChangeIsZero, formatCustomerDelta, formatCustomerHours } from "@/domain/delta/customer-report";
import { barGeometry, waterfallLayout, waterfallTableFontSize } from "./report-chart-geometry";
import { WaterfallLevel } from "./customer-report-waterfall-level";

const hatch = "customer-report-hatch";

function DecreasePattern() {
  return <defs>
    <pattern id={hatch} patternUnits="userSpaceOnUse" patternTransform="rotate(45)" width="5" height="5">
      <rect width="5" height="5" fill="#fff" />
      <path d="M2.5 0V5" stroke="currentColor" strokeWidth="1.8" />
    </pattern>
  </defs>;
}

function SignedBar({ row, maxAbs }: { row: ReportBar; maxAbs: string }) {
  const { direction, halfPercent } = barGeometry(row.delta, maxAbs);
  return <svg width="100%" height="16" aria-hidden="true" focusable="false">
    <rect className="zero-line" x="50%" width="1" height="16" />
    {direction === "zero"
      ? <rect className="bar-zero" x="50%" y="3" width="2" height="10" transform="translate(-0.5)" />
      : <rect className={`bar-${direction}`} x={`${direction === "decrease" ? 50 - halfPercent : 50}%`} y="2"
          width={`${halfPercent}%`} height="12" />}
  </svg>;
}

function PackageTable({ rows, maxAbs }: { rows: readonly ReportBar[]; maxAbs: string }) {
  return <table className="customer-report-driver-table">
    <caption className="sr-only">{copy.packagesCaption}</caption>
    <thead><tr>
      <th scope="col">{copy.workPackage}</th>
      <th scope="col"><span className="sr-only">{copy.directions}</span></th>
      <th scope="col" className="customer-report-number">{copy.changeHours}</th>
    </tr></thead>
    <tbody>{rows.map((row, index) => {
      const className = row.kind === "total" ? "customer-report-chart-total" : customerChangeIsZero(row.delta) ? "customer-report-zero" : undefined;
      return <tr key={index} className={className}>
        <th scope="row">{row.label}</th>
        <td><SignedBar row={row} maxAbs={maxAbs} /></td>
        <td className="customer-report-number customer-report-change" title={customerChangeDescription(row.delta) ? roundedChangeTitle : undefined}><CustomerReportChange value={row.delta} /></td>
      </tr>;
    })}</tbody>
  </table>;
}

type PositionedBar = ReturnType<typeof waterfallLayout>["total"];

function WaterfallBar({ bar, valuesInTable, total = false }: {
  bar: PositionedBar; valuesInTable: boolean; total?: boolean;
}) {
  const { x, y, width, height, labelX, value, valueY, direction, order } = bar;
  const mark = direction === "zero"
    ? <line className="waterfall-zero" x1={x} x2={x + width} y1={y} y2={y} />
    : <rect className={`bar-${direction}${total ? " waterfall-total" : ""}`} x={x} y={y} width={width} height={height} />;
  return <g>
    {mark}
    <text className={valuesInTable ? "waterfall-key" : "waterfall-value"} x={labelX} y={valueY}>
      {valuesInTable ? order : value}
    </text>
  </g>;
}

type WaterfallProps = { chart: ReportDriverChart; totalA: string; totalB: string; showDetailTable: boolean };

function WaterfallFigure({ chart, totalA, totalB, showDetailTable }: WaterfallProps) {
  const { drivers, total } = chart;
  const a = formatCustomerHours(totalA);
  const b = formatCustomerHours(totalB);
  const aLabel = copy.levelLabel("A", a);
  const bLabel = copy.levelLabel("B", b);
  const layout = waterfallLayout(drivers.map(row => row.delta), total.delta, [aLabel, bLabel]);
  const { width, height, valuesInTable, plotLeft, plotRight, aY, bY, aLabelY, bLabelY, bars } = layout;
  const description = copy.waterfallDescription(a, b,
    drivers.map(({ label, delta }, index) => ({ label, value: customerChangeDescription(delta) ?? bars[index]!.value })),
    customerChangeDescription(total.delta) ?? layout.total.value, showDetailTable);

  const numberedRows = [...drivers, total].map((row, index) => ({
    label: row.kind === "total" ? copy.totalChange : row.label,
    bar: bars[index] ?? layout.total,
    delta: row.delta,
  }));

  return <>
    {valuesInTable && <div className="waterfall-levels">
      <span>{aLabel}</span><span>{bLabel}</span>
    </div>}
    <svg className="customer-report-waterfall-figure" viewBox={`0 0 ${width} ${height}`}
      role="img" aria-label={description}>
      <DecreasePattern />
      <line className="waterfall-reference" x1={plotLeft} x2={plotRight} y1={bY} y2={bY} />
      <line className="waterfall-axis" x1="0" x2={plotRight} y1={aY} y2={aY} />
      {!valuesInTable && <>
        <WaterfallLevel text={aLabel} y={aLabelY} width={plotLeft - 6} />
        <WaterfallLevel text={bLabel} y={bLabelY} width={plotLeft - 6} />
      </>}
      {bars.map((bar, index) => <line key={index} className="waterfall-reference" x1={bar.x + bar.width}
        x2={(bars[index + 1] ?? layout.total).x} y1={bar.endY} y2={bar.endY} />)}
      {bars.map((bar, index) => <WaterfallBar key={drivers[index]!.label} bar={bar} valuesInTable={valuesInTable} />)}
      <WaterfallBar bar={layout.total} valuesInTable={valuesInTable} total />
    </svg>
    {/* Match the bar slots and let wrapped names set the row height. */}
    {!valuesInTable && <div className="waterfall-categories" aria-hidden="true" style={{
      gridTemplateColumns: `repeat(${bars.length + 1}, minmax(0, 1fr))`,
      paddingLeft: `${plotLeft / width * 100}%`,
      paddingRight: `${(width - plotRight) / width * 100}%`,
    }}>
      {drivers.map(({ label }) => <div className="waterfall-category" key={label}>{label}</div>)}
      <div className="waterfall-category">{copy.totalChange}<span>{copy.baselineDifference}</span></div>
    </div>}
    {valuesInTable && <table className="waterfall-values" style={{ fontSize: waterfallTableFontSize }}>
      <caption className="sr-only">Waterfall values in bar order</caption>
      <thead><tr><th scope="col">Bar</th><th scope="col">Change</th><th scope="col" className="customer-report-number">Change h</th></tr></thead>
      <tbody>{numberedRows.map(({ bar, label, delta }) => <tr key={bar.order}>
        <td>{bar.order}</td><th scope="row">{label}</th>
        <td className="customer-report-number waterfall-value" title={customerChangeDescription(delta) ? roundedChangeTitle : undefined}><CustomerReportChange value={delta} display={bar.value} /></td>
      </tr>)}</tbody>
    </table>}
  </>;
}

function WaterfallSum({ drivers, totalA, totalB }: { drivers: readonly ReportBar[]; totalA: string; totalB: string }) {
  return <p className="waterfall-sum">
    <span className="waterfall-equation"><strong>{formatCustomerHours(totalA)}</strong>
      {drivers.map(({ label, delta }) => {
        const amount = formatCustomerDelta(delta);
        const sign = amount.startsWith("−") ? "−" : "+";
        const magnitude = amount.replace(/^[+−]/, "");
        return <span key={label}> <strong><CustomerReportChange value={delta} display={`${sign} ${magnitude}`} /></strong></span>;
      })}
      {" = "}<strong>{formatCustomerHours(totalB)} h</strong>
    </span>
    <span className="waterfall-legend">
      <span><i className="waterfall-increase-swatch" aria-hidden="true" />{copy.increaseLegend}</span>
      <span><i className="waterfall-decrease-swatch" aria-hidden="true" />{copy.decreaseLegend}</span>
    </span>
  </p>;
}

export function CustomerReportDrivers({ chart, totalA, totalB, showDetailTable }: WaterfallProps) {
  if (chart.movement === "none") return <section className="customer-report-chart">
    <h2>{copy.driversHeading}</h2>
    <p>{copy.noMovement}</p>
  </section>;

  const { drivers, remainder } = chart;
  const offsets = chart.movement === "offsetting" || [...drivers, ...(remainder ? [remainder] : [])].some(row => customerChangeIsZero(row.delta));
  return <section className="customer-report-chart customer-report-waterfall" aria-labelledby="customer-report-waterfall-heading">
    <header>
      <h2 id="customer-report-waterfall-heading">{copy.driversHeading}</h2>
      <span className="waterfall-reconciles"><svg width="20" height="16" viewBox="0 0 20 16" aria-hidden="true">
        <path d="M2 9L7 14L18 2" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
      </svg> {copy.addsUpBeforeRounding}</span>
    </header>
    <WaterfallFigure chart={chart} totalA={totalA} totalB={totalB} showDetailTable={showDetailTable} />
    <WaterfallSum drivers={drivers} totalA={totalA} totalB={totalB} />
    {offsets && <p className="waterfall-offsets">{copy.offsets}</p>}
  </section>;
}

export function CustomerReportWhere({ chart }: { chart: ReportDriverChart }) {
  const { workPackages, remainder, total, maxAbs } = chart;
  return <section className="customer-report-chart customer-report-where">
    <h2>{copy.packagesHeading}</h2>
    {workPackages.length === 0 ? <p>{copy.noPackages}</p>
      : <PackageTable rows={[...workPackages, ...(remainder ? [remainder] : []), total]} maxAbs={maxAbs} />}
  </section>;
}
