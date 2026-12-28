import { withSystemAdmin } from "@/application/project-access";
import { withSignedInActor } from "@/application/request-actor";
import { verbose } from "@/application/diagnostics";
import { createVerboseHandler } from "@/application/diagnostics/verbose-http";
import { withDiagnostics } from "@/application/diagnostics/http";
export const runtime = "nodejs";
export const POST = withDiagnostics("/api/diagnostics/verbose", withSystemAdmin(withSignedInActor(createVerboseHandler(verbose))));
