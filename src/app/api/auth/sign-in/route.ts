import { signInResponse } from "@/application/auth/http";
import { withDiagnostics } from "@/application/diagnostics/http";

export const GET = withDiagnostics("/api/auth/sign-in", signInResponse);
