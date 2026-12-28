import { callbackResponse } from "@/application/auth/http";
import { withDiagnostics } from "@/application/diagnostics/http";

export const GET = withDiagnostics("/api/auth/callback/microsoft-entra-id", callbackResponse);
