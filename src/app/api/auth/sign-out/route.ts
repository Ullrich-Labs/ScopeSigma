import { signOutResponse } from "@/application/auth/http";
import { withDiagnostics } from "@/application/diagnostics/http";

export const POST = withDiagnostics("/api/auth/sign-out", signOutResponse);
