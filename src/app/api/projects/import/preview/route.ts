import { withDiagnostics } from "@/application/diagnostics/http";
import { handleProjectImport } from "@/application/project-import-http";
import { getDatabase } from "@/db/client";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
async function handlePOST(request: Request) {
  return handleProjectImport(getDatabase, request, "preview");
}

export const POST = withDiagnostics("/api/projects/import/preview", handlePOST);
