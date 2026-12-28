import { readReportLogo } from "@/application/company-logo-service";
import { withDiagnostics } from "@/application/diagnostics/http";
import { NotFoundError } from "@/application/errors";
import { httpFailure } from "@/application/http-error-envelope";
import { withProjectAccess } from "@/application/project-access";
import { workspaceId } from "@/application/workspace-http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const read = withProjectAccess("read", async (request, { db, access, projectId }) => {
  try {
    const project = workspaceId.safeParse(projectId);
    if (!project.success) throw new NotFoundError("Project was not found.");
    const revision = new URL(request.url).searchParams.get("v");
    const logo = await readReportLogo(db, access, project.data, revision);
    return new Response(new Uint8Array(logo.bytes), { headers: {
      "Content-Type": logo.mimeType,
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "private, no-store",
    } });
  } catch (error) {
    return httpFailure(error, {
      details: false, unavailable: { code: "LOGO_UNAVAILABLE", message: "Could not load the company logo." },
    });
  }
});

export const GET = withDiagnostics("/api/projects/[projectId]/baselines/report/logo", read);
