"use client";
import { useSessionQueryClient } from "@/features/auth/auth-context";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState } from "react";
import type { WorkspaceAddress } from "./workspace-address";
import { ScopeWorkspaceScreen } from "./workspace-screen";

/** The public new-issue URL comes from validated server configuration (D-170). */
export function WorkspaceProvider({ initialAddress, databaseConfigured, bugReportUrl = null, canDownloadBackup = true }: { initialAddress: WorkspaceAddress; databaseConfigured: boolean; bugReportUrl?: string | null; canDownloadBackup?: boolean }) {
  const [client] = useState(() => new QueryClient({ defaultOptions: {
    queries: { staleTime: 60_000, retry: 1, refetchOnWindowFocus: false },
  } }));
  useSessionQueryClient(client);
  return <QueryClientProvider client={client}><ScopeWorkspaceScreen initialAddress={initialAddress} databaseConfigured={databaseConfigured} bugReportUrl={bugReportUrl} canDownloadBackup={canDownloadBackup} /></QueryClientProvider>;
}
