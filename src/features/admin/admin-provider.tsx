"use client";
import { useSessionQueryClient } from "@/features/auth/auth-context";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState } from "react";
import { AdminScreen } from "./admin-screen";
export function AdminProvider() {
  const [client] = useState(() => new QueryClient({ defaultOptions: { queries: { staleTime: 0, retry: 1, refetchOnWindowFocus: false } } }));
  useSessionQueryClient(client);
  return <QueryClientProvider client={client}><AdminScreen /></QueryClientProvider>;
}
