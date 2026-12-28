import { diagnostics } from "@/application/diagnostics";
import { DiagnosticsCapture } from "@/features/diagnostics/diagnostics-capture";
import { PRODUCT_NAME } from "@/shared/product-name";
import { cookies, headers } from "next/headers";
import { hasSystemAdminGrant } from "@/application/project-access";
import { sessionCookie, verifiedSession } from "@/application/auth/session";
import { readSignInConfiguration } from "@/config/sign-in";
import { getDatabase } from "@/db/client";
import { AuthProvider } from "@/features/auth/auth-context";
import type { Metadata } from "next";
import { appearanceScript } from "@/features/appearance/theme-preference";
import { workspaceHistoryBootstrap } from "@/features/scope/workspace-history-bootstrap";

import "./globals.css";

export const metadata: Metadata = {
  title: `${PRODUCT_NAME}`,
  description: "Engineering scope, estimation, baseline, and delta analysis",
};

export default async function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  const settings = readSignInConfiguration();
  const { mode } = settings;
  const token = mode === "entra" ? (await cookies()).get(sessionCookie)?.value : undefined;
  const user = token && mode === "entra" ? await verifiedSession(getDatabase(), token, settings.tenantId) : null;
  const isSystemAdmin = !!user && await hasSystemAdminGrant(getDatabase(), user.userId).catch(error => {
    diagnostics.error({ action: "layout.admin_access_failed", error });
    return false;
  });
  return (
    <html lang="en" suppressHydrationWarning data-sign-in-mode={mode} data-session-user={user?.userId}>
      <head><script nonce={nonce} dangerouslySetInnerHTML={{ __html: "globalThis.__zod_globalConfig ??= {}; globalThis.__zod_globalConfig.jitless = true;" + appearanceScript + workspaceHistoryBootstrap }} /></head>
      <body><AuthProvider auth={{ mode, user, isSystemAdmin }}><DiagnosticsCapture />{children}</AuthProvider></body>
    </html>
  );
}
