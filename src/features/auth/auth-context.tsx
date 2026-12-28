"use client";
import { createContext, useContext, useEffect, type ReactNode } from "react";
import type { QueryClient } from "@tanstack/react-query";
import { broadcastSignedOut, listenForSignOut, trackSessionQueries } from "./client-session";

type AuthState = {
  mode: "unprotected-local" | "entra";
  isSystemAdmin: boolean;
  user: { userId: string; name: string } | null;
};
const AuthContext = createContext<AuthState>({ mode: "unprotected-local", user: null, isSystemAdmin: false });

export function AuthProvider({ auth, children }: { auth: AuthState; children: ReactNode }) {
  useEffect(() => auth.mode === "entra" ? listenForSignOut() : undefined, [auth.mode]);
  return <AuthContext.Provider value={auth}>{children}</AuthContext.Provider>;
}

export function useAuth() { return useContext(AuthContext); }

export function useSessionQueryClient(client: QueryClient) {
  const { mode } = useAuth();
  useEffect(() => mode === "entra" ? trackSessionQueries(client) : undefined, [client, mode]);
}

export function NotifySignedOut() {
  useEffect(() => { broadcastSignedOut(); }, []);
  return null;
}
