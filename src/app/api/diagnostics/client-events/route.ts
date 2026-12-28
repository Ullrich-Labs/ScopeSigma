import { withSignedInActor } from "@/application/request-actor";
import { diagnostics } from "@/application/diagnostics";
import { createClientEventsHandler } from "@/application/diagnostics/client-events";
import { withDiagnostics } from "@/application/diagnostics/http";
export const runtime = "nodejs";
export const POST = withDiagnostics("/api/diagnostics/client-events", withSignedInActor(createClientEventsHandler(diagnostics)));
