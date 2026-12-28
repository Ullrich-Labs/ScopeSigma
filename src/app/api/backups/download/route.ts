import { withSystemAdmin } from "@/application/project-access";
import { withSignedInActor } from "@/application/request-actor";
import { withDiagnostics } from "@/application/diagnostics/http";
import { backupDownloadResponse } from "@/application/backup-download-http";

export const runtime = "nodejs";

async function handlePOST(request: Request) {
  return backupDownloadResponse(request);
}

export const POST = withDiagnostics("/api/backups/download", withSystemAdmin(withSignedInActor(handlePOST)));
