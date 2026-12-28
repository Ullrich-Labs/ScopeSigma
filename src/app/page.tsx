import { diagnostics } from "@/application/diagnostics";
import { systemAdminPageAllowed } from "@/application/project-access";
import { bugReportConfiguration } from "@/config/bug-report";
import { readEnvironment } from "@/config/environment";
import { readWorkspaceAddress } from "@/features/scope/workspace-address";
import { WorkspaceProvider } from "@/features/scope/workspace-provider";

export const dynamic = "force-dynamic";

export default async function HomePage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const canDownloadBackup = await systemAdminPageAllowed().catch(error => {
    diagnostics.error({ action: "workspace.admin_access_failed", error });
    return false;
  });
  const params = await searchParams;
  const initialAddress = readWorkspaceAddress(name => {
    const value = params[name];
    return typeof value === "string" ? value : value?.[0] ?? null;
  });
  const environment = readEnvironment();

  const configuration = bugReportConfiguration();
  return <WorkspaceProvider initialAddress={initialAddress} databaseConfigured={Boolean(environment.DATABASE_URL)} canDownloadBackup={canDownloadBackup} bugReportUrl={configuration.enabled ? configuration.url : null} />;
}
