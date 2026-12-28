import { readCompanyLogoMetadata } from "@/application/company-logo-service";
import { authorizeProject, pageAccess } from "@/application/project-access";
import { redirect } from "next/navigation";
import { PRODUCT_NAME } from "@/shared/product-name";
import { countLabel } from "@/shared/display-text";
import { customerReportPageParameters, reportBranchLevels, type CustomerReportSection } from "@/application/baseline-comparison-parameters";
import { BaselineQueries } from "@/application/baseline-queries";
import { ApplicationError } from "@/application/errors";
import { workspaceId } from "@/application/workspace-http";
import { getDatabase } from "@/db/client";
import { buildCustomerReport } from "@/domain/delta/customer-report";
import { buildBaselineTrend, buildReportDriverChart, reportChartText } from "@/domain/delta/report-charts";
import { buildGroupTrend, groupQuery, groupTrendText } from "@/domain/delta/group-trend";
import { CustomerReportDocument } from "@/features/baselines/customer-report";
import { CustomerReportPrintButton } from "@/features/baselines/customer-report-toolbar";
import "./report.css";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const metadata = { title: `Customer baseline comparison · ${PRODUCT_NAME}` };

const reportContentGroups = [
  { label: "Main report", contents: [
    ["answer", "Headline and totals"],
    ["notes", "Notes"],
    ["drivers", reportChartText.driversHeading],
    ["where", reportChartText.packagesHeading],
  ] },
  { label: "Appendix", contents: [
    ["tables", "Detail tables"],
    ["trend", reportChartText.trendHeading],
    ["groups", groupTrendText.heading],
  ] },
] as const satisfies readonly { label: string; contents: readonly (readonly [CustomerReportSection, string])[] }[];

export default async function CustomerReportPage({ params, searchParams }: {
  params: Promise<{ projectId: string }>; searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const project = workspaceId.safeParse((await params).projectId);
  const raw = await searchParams;
  const parameters = customerReportPageParameters.safeParse(raw);
  const unavailable = <main className="customer-report-page"><h1>Report unavailable</h1><p>Go back to the Baselines tab, choose two baselines and a metric, then open the customer report again.</p></main>;
  if (!project.success || !parameters.success) return unavailable;
  const values = parameters.data;
  const comparisonOptions = {
    a: values.a, b: values.b, metric: values.metric, levels: values.levels, ...(values.internal ? { internal: "1" } : {}),
  };
  const base = { ...comparisonOptions, ...(values.hide ? { hide: values.hide } : {}) };
  // Keep one short address for both the contents form and the group picker.
  if (values.pick || Array.isArray(raw.groups)) {
    const query = new URLSearchParams(base);
    if (values.groups) query.set("groups", groupQuery(values.groups));
    redirect(`/projects/${project.data}/baselines/report?${query}`);
  }
  let comparison, history, logo;
  try {
    const db = getDatabase();
    await authorizeProject(db, await pageAccess(db), project.data, "read");
    const queries = new BaselineQueries(db);
    comparison = await queries.compare(project.data, values.a, values.b, values.metric);
    history = await queries.groupHistory(project.data);
    logo = await readCompanyLogoMetadata(db);
  }
  catch (error) { return <main className="customer-report-page"><h1>Report unavailable</h1><p>{error instanceof ApplicationError && [401, 404].includes(error.httpStatus) ? "Could not find this project or the selected baselines." : "Could not load the report. Check the database connection and try again."}</p></main>; }
  const report = buildCustomerReport(comparison, { includeInternalReasons: values.internal === "1", branchLevels: reportBranchLevels(values.levels), generatedAt: new Date().toISOString() });
  // Group ids are checked against Baseline B; an unknown, foreign or non-group id is never dropped (#493).
  const groups = buildGroupTrend(history, values.metric, { a: values.a, b: values.b }, values.groups ?? null);
  if (groups.kind === "invalid") return unavailable;
  const charts = {
    drivers: buildReportDriverChart(report),
    trend: buildBaselineTrend(history.baselines, values.metric, { a: values.a, b: values.b }, report),
    groups: { result: groups, baseQuery: base },
  };
  const excelQuery = new URLSearchParams(comparisonOptions);
  return <main className="customer-report-page">
    <aside className="customer-report-toolbar" aria-label="Report options" data-testid="customer-report-toolbar">
      <form method="get">
        <CustomerReportPrintButton />
        <div className="customer-report-excel">
          <a href={`/api/projects/${project.data}/baselines/report/xlsx?${excelQuery}`}>Download Excel (.xlsx)</a>
          <p>The Excel download always contains the full report, whatever is ticked here.</p>
        </div>
        <input type="hidden" name="a" value={values.a} />
        <input type="hidden" name="b" value={values.b} />
        <input type="hidden" name="metric" value={values.metric} />
        {values.groups && <input type="hidden" name="groups" value={groupQuery(values.groups)} />}
        <label>Branch depth <select name="levels" defaultValue={values.levels}><option value="1">1 level</option><option value="2">2 levels</option><option value="3">3 levels</option><option value="all">All levels</option></select></label>
        <label><input type="checkbox" name="internal" value="1" defaultChecked={values.internal === "1"} /> Include internal reasons</label>
        <input type="hidden" name="pick" value="1" />
        <fieldset className="customer-report-contents">
          <legend>Report contents</legend>
          <div className="customer-report-content-groups">
            {reportContentGroups.map(({ label, contents }) => <fieldset key={label}>
              <legend>{label}</legend>
              {contents.map(([code, title]) => <label key={code}>
                <input type="checkbox" name="show" value={code} defaultChecked={values.sections.includes(code)} /> {title}
              </label>)}
            </fieldset>)}
          </div>
        </fieldset>
        <button type="submit">Apply options</button>
      </form>
      <p>{countLabel(report.warningCount, "technical warning", "technical warnings")}. For details, use Export ▸ Download comparison report (.md) on the Baselines tab. When printing, turn off browser headers and footers so the page address does not appear in the PDF.{report.commercial ? " This metric includes commercial values. Review it before sharing." : ""}</p>
    </aside><CustomerReportDocument report={report} charts={charts} sections={values.sections} logo={logo ? {
      src: `/api/projects/${project.data}/baselines/report/logo?v=${logo.id}`, width: logo.width, height: logo.height,
    } : null} />
  </main>;
}
