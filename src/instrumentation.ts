export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { startDiagnostics } = await import("@/application/diagnostics/runtime");
    startDiagnostics();
    const { bugReportConfiguration } = await import("@/config/bug-report");
    bugReportConfiguration();
  }
}
