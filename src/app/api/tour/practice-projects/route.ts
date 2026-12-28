import { requestAccess } from "@/application/project-access";
import { requestActor } from "@/application/request-actor";
import { withDiagnostics } from "@/application/diagnostics/http";
import { tourPracticeResponse } from "@/application/tour-practice-http";
import { createTourPracticeProject } from "@/application/tour-practice-service";
import { getDatabase } from "@/db/client";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function handlePOST(request: Request) {
  return tourPracticeResponse(request, async () => {
    const database = getDatabase();
    return createTourPracticeProject(database, await requestActor(database, request), undefined, await requestAccess(database, request));
  });
}

export const POST = withDiagnostics("/api/tour/practice-projects", handlePOST);
