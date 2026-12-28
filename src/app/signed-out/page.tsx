import { headers } from "next/headers";
import "../admin/admin.css";
import { notFound } from "next/navigation";
import { endEntraSessions } from "@/application/auth/session";
import { readSignInConfiguration } from "@/config/sign-in";
import { getDatabase } from "@/db/client";
import { NotifySignedOut } from "@/features/auth/auth-context";

export default async function SignedOutPage({ searchParams }: { searchParams: Promise<{ sid?: string | string[]; iss?: string | string[] }> }) {
  const [{ sid, iss }, requestHeaders] = await Promise.all([searchParams, headers()]);
  const settings = readSignInConfiguration();
  if (settings.mode !== "entra") notFound();
  // A cross-site iframe does not receive SameSite=Lax cookies. The provider's
  // opaque SID is the revocation key. Only sign-out state can be changed here.
  const validIssuer = iss === undefined || iss === settings.issuer;
  if (validIssuer && typeof sid === "string" && /^[\w.-]{1,255}$/.test(sid)
    && !requestHeaders.has("next-router-prefetch") && requestHeaders.get("purpose") !== "prefetch") {
    await endEntraSessions(getDatabase(), settings.tenantId, sid);
  }
  return <main className="admin-screen">
    {validIssuer && <NotifySignedOut />}
    <section className="admin-panel">
      <h1>Signed out</h1>
      <a className="tool-button" href="/sign-in">Sign in again</a>
    </section>
  </main>;
}
