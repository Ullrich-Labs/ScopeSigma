"use client";
import { useSessionQueryClient } from "@/features/auth/auth-context";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState } from "react";
import { DiagnosticsScreen } from "./diagnostics-screen";
export function DiagnosticsProvider() {
  const [client] = useState(() => new QueryClient({ defaultOptions: { queries: { retry: 1, refetchOnWindowFocus: false } } }));
  useSessionQueryClient(client);
  return <QueryClientProvider client={client}><DiagnosticsScreen /></QueryClientProvider>;
}
