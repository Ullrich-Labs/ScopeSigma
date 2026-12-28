import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { useAuth } from "@/features/auth/auth-context";

const { database, adminLookup, diagnosticError, user } = vi.hoisted(() => ({
  database: {},
  adminLookup: vi.fn(),
  diagnosticError: vi.fn(),
  user: { userId: "synthetic-user", name: "Synthetic member" },
}));

vi.mock("next/headers", () => ({
  headers: async () => new Headers(),
  cookies: async () => new Map([["synthetic-cookie", { value: "synthetic-session" }]]),
}));
vi.mock("@/application/auth/session", () => ({
  sessionCookie: "synthetic-cookie",
  verifiedSession: async () => user,
}));
vi.mock("@/config/sign-in", () => ({
  readSignInConfiguration: () => ({ mode: "entra", tenantId: "synthetic-tenant" }),
}));
vi.mock("@/db/client", () => ({ getDatabase: () => database }));
vi.mock("@/application/project-access", () => ({ hasSystemAdminGrant: adminLookup }));
vi.mock("@/application/diagnostics", () => ({ diagnostics: { error: diagnosticError } }));
vi.mock("@/features/diagnostics/diagnostics-capture", () => ({ DiagnosticsCapture: () => null }));
vi.mock("./globals.css", () => ({}));

function PageContent() {
  const auth = useAuth();
  return createElement("p", null, `${auth.user?.name}: ${auth.isSystemAdmin ? "Admin" : "Member"}`);
}

it("renders a signed-in page as non-admin and reports a failed admin lookup", async () => {
  const { default: RootLayout } = await import("./layout");
  const error = new Error("admin lookup failed");
  adminLookup.mockRejectedValueOnce(error);

  const layout = await RootLayout({ children: createElement(PageContent) });
  expect(renderToStaticMarkup(layout)).toContain("<p>Synthetic member: Member</p>");
  expect(adminLookup).toHaveBeenCalledExactlyOnceWith(database, user.userId);
  expect(diagnosticError).toHaveBeenCalledExactlyOnceWith({ action: "layout.admin_access_failed", error });
});
