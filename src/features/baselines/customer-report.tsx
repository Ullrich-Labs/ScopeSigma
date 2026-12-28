import type { CSSProperties } from "react";
import type { CustomerReportSection } from "@/application/baseline-comparison-parameters";
import { customerChangeDescription, customerChangeIsZero, customerReportRoundingNote, formatCustomerHours, customerReportHeadline, customerReportBlockers, customerReportTables, formatCustomerDelta, formatReportUtc, type CustomerCell, type CustomerReport, type CustomerTable } from "@/domain/delta/customer-report";
import { reportChartText, type BaselineTrendResult, type ReportDriverChart } from "@/domain/delta/report-charts";
import { CustomerReportTrend } from "./customer-report-trend";
import { CustomerReportGroupTrend, type GroupTrendSection } from "./customer-report-group-trend";
import { CustomerReportDrivers, CustomerReportWhere } from "./customer-report-drivers";
import { CustomerReportChange, roundedChangeTitle } from "./customer-report-change";
import { PRODUCT_WORDMARK } from "@/shared/product-name";

function cell(value: CustomerCell) {
  return typeof value === "object" ? value.signed ? formatCustomerDelta(value.hours) : formatCustomerHours(value.hours) : value;
}

function ReportTimestamp({ iso }: { iso: string }) {
  return <time dateTime={iso}>{formatReportUtc(iso)}</time>;
}

function BaselineLegendEntry({ side, baseline }: { side: "A" | "B"; baseline: CustomerReport["baselineA"] }) {
  return <div>
    <dt className={side === "B" ? "customer-report-badge is-baseline-b" : "customer-report-badge"}>{side}</dt>
    <dd><strong>{baseline.name}</strong>{baseline.versionLabel ? ` · ${baseline.versionLabel}` : ""} · <ReportTimestamp iso={baseline.createdAt} /></dd>
  </div>;
}

function ReportTotal({ label, testId, value, change = false }: { label: string; testId: string; value: string; change?: boolean }) {
  return <div className={change ? "customer-report-kpi is-change" : "customer-report-kpi"}>
    <dt>{label}</dt>
    <dd><span data-testid={testId}>{change ? <CustomerReportChange value={value} /> : formatCustomerHours(value)}</span><small aria-hidden={change && customerChangeDescription(value) ? true : undefined}> h</small></dd>
  </div>;
}

const compactTables = new Set<CustomerTable["id"]>(["drivers", "branches", "disciplines", "machines", "tags"]);

function appendixLayout(table: CustomerTable) {
  const prefersCompact = compactTables.has(table.id);
  // Reserve both columns for tables whose hours would split at A4 width.
  const longHours = prefersCompact && table.rows.some(row =>
    row.some(value => typeof value === "object" && String(cell(value)).length > 8));
  return { table, longHours, compact: prefersCompact && !longHours && table.rows.length <= 12 };
}

function AppendixTable({ table, longHours, compact }: ReturnType<typeof appendixLayout>) {
  const tableClass = longHours ? "customer-report-long-hours"
    : table.id === "workPackages" ? "customer-report-work-packages" : undefined;
  const content = <table className={tableClass}>
      <caption className="sr-only">{table.title}</caption>
      <thead><tr>{table.headings.map((heading, column) => {
        const packageCount = table.abbreviatedCountColumn === column;
        return <th key={column} scope="col" aria-label={packageCount ? heading : undefined}
          className={table.numericColumns.includes(column) ? "customer-report-number" : undefined}>
          {packageCount ? <><abbr title="Work packages">WPs</abbr> (A or B)</> : heading}
        </th>;
      })}</tr></thead>
      <tbody>{table.rows.length ? table.rows.map((row, index) => {
        const zero = row.some(value => typeof value === "object" && value.signed && customerChangeIsZero(value.hours));
        return <tr key={index} className={zero ? "customer-report-zero" : undefined}>{row.map((value, column) => {
          const className = typeof value === "object" && value.signed ? "customer-report-number customer-report-change"
            : typeof value === "object" || typeof value === "number" ? "customer-report-number" : undefined;
          return <td key={column} className={className} title={typeof value === "object" && value.signed && customerChangeDescription(value.hours) ? roundedChangeTitle : undefined}>
            {typeof value === "object" && value.signed ? <CustomerReportChange value={value.hours} /> : cell(value)}
          </td>;
        })}</tr>;
      }) : <tr><td colSpan={table.headings.length}>No changes to show.</td></tr>}</tbody>
    </table>;
  return <section className={compact ? undefined : "customer-report-appendix-wide"}>
    <h3>{table.title}</h3>
    <p>{table.note}</p>
    {longHours ? <div className="customer-report-long-hours-wrap">{content}</div> : content}
  </section>;
}

export function CustomerReportDocument({ report: r, charts, logo, sections }: {
  report: CustomerReport;
  charts?: { drivers: ReportDriverChart | null; trend: BaselineTrendResult; groups?: GroupTrendSection };
  logo?: { src: string; width: number; height: number } | null;
  sections?: readonly CustomerReportSection[];
}) {
  const trend = charts?.trend;
  const blocker = !r.reconciled ? customerReportBlockers.unreconciled
    : trend === "mismatch" ? customerReportBlockers.trendMismatch : null;
  const includes = (section: CustomerReportSection) => sections?.includes(section) ?? true;
  const showAnswer = includes("answer");
  const showNotes = includes("notes") && r.notes.length > 0;
  const showTables = includes("tables");
  const chartsAllowed = r.reconciled && trend !== "mismatch";
  const driverChart = chartsAllowed ? charts?.drivers : null;
  const drivers = includes("drivers") && (driverChart
    ? <CustomerReportDrivers chart={driverChart} totalA={r.totalA} totalB={r.totalB} showDetailTable={showTables} />
    : charts && !chartsAllowed && <p>{r.reconciled ? reportChartText.mismatchSuppressed : reportChartText.suppressed}</p>);
  const where = includes("where") && driverChart && driverChart.movement !== "none" && <CustomerReportWhere chart={driverChart} />;
  const savedValues = includes("trend") && chartsAllowed && trend && <CustomerReportTrend trend={trend} />;
  const groupValues = includes("groups") && chartsAllowed && trend && charts?.groups && <CustomerReportGroupTrend section={charts.groups} />;
  const showAppendix = showTables || savedValues || groupValues;
  const appendixOnly = showAppendix && !(showAnswer || showNotes || drivers || where);
  const tables = showTables ? customerReportTables(r).map(appendixLayout).sort((a, b) => Number(b.compact) - Number(a.compact)) : [];
  const [lead, change, tail] = customerReportHeadline(r);
  const alert = blocker && <p className="customer-report-blocker" role="alert">{blocker}</p>;
  const roundingNote = <p className="customer-report-rounding">{customerReportRoundingNote}</p>;
  return <article className={appendixOnly ? "customer-report-document is-appendix-only" : "customer-report-document"}>
    <header className="customer-report-header">
      <div>
        <div className="customer-report-wordmark">{PRODUCT_WORDMARK.lead}<span>{PRODUCT_WORDMARK.accent}</span></div>
        <p className="customer-report-kicker">Baseline comparison · {r.metric}</p>
        <h1>{r.project.code} · {r.project.name}</h1>
      </div>
      <div className="customer-report-meta">
        {/* eslint-disable-next-line @next/next/no-img-element -- authenticated same-origin raster, used directly for print */}
        {logo && <img className="customer-report-logo" src={logo.src} alt="Company logo" width={logo.width} height={logo.height}
          style={{ "--logo-intrinsic-width": `${logo.width}px`, "--logo-aspect": logo.width / logo.height } as CSSProperties} />}
        <dl aria-label="Baseline comparison legend">
          <BaselineLegendEntry side="A" baseline={r.baselineA} />
          <BaselineLegendEntry side="B" baseline={r.baselineB} />
        </dl>
        <p>Generated <ReportTimestamp iso={r.generatedAt} /></p>
      </div>
    </header>
    {showAnswer ? <section className="customer-report-answer">
      {alert}
      <h2>{lead}{change && <em>{change}</em>}{tail}</h2>
      <dl className="customer-report-totals">
        <ReportTotal label="Baseline A" testId="customer-report-total-a" value={r.totalA} />
        <ReportTotal label="Baseline B" testId="customer-report-total-b" value={r.totalB} />
        <ReportTotal label="Change" testId="customer-report-net" value={r.delta} change />
      </dl>
      {roundingNote}
    </section> : <div className="customer-report-always">
      {alert}
      {roundingNote}
      {r.directionNote && <p className="customer-report-direction">{r.directionNote}</p>}
    </div>}
    {showAnswer && r.directionNote && <p>{r.directionNote}</p>}
    {sections?.length === 0 && <p className="customer-report-empty">No report elements selected. Tick at least one to add content.</p>}
    {showNotes && <section className="customer-report-notes"><h2>Notes</h2><ul>{r.notes.map(note => <li key={note}>{note}</li>)}</ul></section>}
    {drivers}
    {where}
    {showAppendix && <section className="customer-report-appendix" aria-labelledby="customer-report-appendix-heading">
      <header>
        <h2 id="customer-report-appendix-heading">Appendix: details</h2>
        <p>Whole hours · {r.metric}</p>
      </header>
      <div className="customer-report-appendix-grid">
        {tables.map(layout => <AppendixTable key={layout.table.id} {...layout} />)}
        {savedValues}
        {groupValues}
      </div>
    </section>}
  </article>;
}
