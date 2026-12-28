import { withProjectAccess } from "@/application/project-access";
import { withDiagnostics } from "@/application/diagnostics/http";
import { customerReportParameters, reportBranchLevels } from "@/application/baseline-comparison-parameters";
import { BaselineQueries } from "@/application/baseline-queries";
import { customerReportDisposition, renderCustomerReportXlsx } from "@/application/customer-report-xlsx";
import { httpFailure } from "@/application/http-error-envelope";
import { workspaceId } from "@/application/workspace-http";
import { getDatabase } from "@/db/client";
import { buildCustomerReport } from "@/domain/delta/customer-report";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
async function handleGET(request: Request, context: { params: Promise<{ projectId: string }> }) {
  try {
    const projectId = workspaceId.parse((await context.params).projectId);
    const values = customerReportParameters.parse(Object.fromEntries(new URL(request.url).searchParams));
    const comparison = await new BaselineQueries(getDatabase()).compare(projectId, values.a, values.b, values.metric);
    const report = buildCustomerReport(comparison, { includeInternalReasons: values.internal === "1", branchLevels: reportBranchLevels(values.levels), generatedAt: new Date().toISOString() });
    return new Response(new Uint8Array(renderCustomerReportXlsx(report)), { headers: { "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "Content-Disposition": customerReportDisposition(report), "Cache-Control": "no-store" } });
  } catch (error) {
    return httpFailure(error, { invalid: "Go back to the Baselines tab, choose two baselines and a metric, then open the customer report again.", details: false,
      unavailable: { code: "BASELINES_UNAVAILABLE", message: "Could not load the report. Check the database connection and try again." } });
  }
}

export const GET = withDiagnostics("/api/projects/[projectId]/baselines/report/xlsx", withProjectAccess("read", handleGET));
