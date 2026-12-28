import { PRODUCT_NAME } from "@/shared/product-name";
import { NextResponse, type NextRequest } from "next/server";
import { isAllowedRequestHost, readAllowedHosts } from "@/config/request-host";
import { randomBytes } from "node:crypto";
import { ANTI_FRAMING_HEADERS, contentSecurityPolicy, frameAncestorForRequest } from "@/config/anti-framing";
import { readSignInConfiguration } from "@/config/sign-in";
import { readAuthCookie, sessionCookie, verifiedSession } from "@/application/auth/session";
import { safeReturnTo } from "@/config/return-to";
import { hasLocalActorHeaders } from "@/application/request-actor";
import { getDatabase } from "@/db/client";
export { ANTI_FRAMING_HEADERS } from "@/config/anti-framing";

// No matcher exclusions: reads, writes, pages and future routes share this boundary.
export const config = { matcher: "/:path*" };
const noStore = { "Cache-Control": "no-store" };
const jsonError = (status: number, code: string, message: string) =>
  NextResponse.json({ error: { code, message, retryable: code === "SIGN_IN_UNAVAILABLE" } }, { status, headers: noStore });

export async function proxy(request: NextRequest) {
  const requestId = crypto.randomUUID();
  const nonce = randomBytes(16).toString("base64");
  const pathname = request.nextUrl.pathname;
  const host = request.headers.get("host");
  const ancestor = frameAncestorForRequest(pathname, host, request.method);
  const policy = contentSecurityPolicy(nonce, process.env.NODE_ENV === "development", ancestor);
  const headers = new Headers(request.headers);
  headers.set("X-Request-Id", requestId);
  headers.set("x-nonce", nonce);
  headers.set("Content-Security-Policy", policy);

  const crossed = await accessGate(request, headers, host);
  for (const [key, value] of Object.entries(ANTI_FRAMING_HEADERS)) {
    if ((key !== "X-Frame-Options" || !ancestor) && !crossed.headers.has(key)) crossed.headers.set(key, value);
  }
  crossed.headers.set("Content-Security-Policy", policy);
  crossed.headers.set("X-Request-Id", requestId);
  return crossed;
}

function staticAsset(path: string): boolean {
  return path.startsWith("/_next/static/") || path.startsWith("/fonts/report/")
    || ["/favicon.ico", "/icon.svg", "/apple-icon.png"].includes(path);
}

async function accessGate(request: NextRequest, headers: Headers, host: string | null) {
  let allowed: readonly string[];
  try {
    allowed = readAllowedHosts(process.env.SCOPESIGMA_ALLOWED_HOSTS);
  } catch {
    return jsonError(503, "HOST_CONFIGURATION_INVALID", `${PRODUCT_NAME} host configuration is invalid. Contact the operator.`);
  }
  if (!isAllowedRequestHost(host, allowed)) {
    return jsonError(403, "HOST_REJECTED", `Open ${PRODUCT_NAME} using an approved address.`);
  }
  let settings: ReturnType<typeof readSignInConfiguration>;
  try { settings = readSignInConfiguration(); }
  catch { return jsonError(503, "SIGN_IN_CONFIGURATION_INVALID", "Sign-in configuration is invalid. Contact the operator."); }

  const { pathname, search } = request.nextUrl;
  const authApi = pathname.startsWith("/api/auth/");
  if (settings.mode === "unprotected-local") {
    if (authApi || pathname === "/api/auth" || pathname === "/sign-in" || pathname === "/signed-out") {
      return jsonError(404, "NOT_FOUND", "Not found.");
    }
    return NextResponse.next({ request: { headers } });
  }

  // Health probes run on the internal loopback address, and carry no project data.
  if (pathname === "/api/health") return NextResponse.next({ request: { headers } });
  const api = pathname === "/api" || pathname.startsWith("/api/");
  const returnTo = safeReturnTo(pathname + search);
  if (host?.toLowerCase() !== new URL(settings.publicOrigin).host) {
    // Do not copy authorization codes or logout identifiers to a different host.
    if (api || !["HEAD", "GET"].includes(request.method)) return jsonError(403, "HOST_REJECTED", "Use the public address to sign in.");
    const target = pathname === "/sign-in" || pathname === "/signed-out" ? pathname : returnTo;
    return NextResponse.redirect(settings.publicOrigin + target, { status: 308, headers: noStore });
  }
  if (authApi || staticAsset(pathname) || pathname === "/sign-in" || pathname === "/signed-out") {
    const response = NextResponse.next({ request: { headers } });
    if (!staticAsset(pathname)) {
      response.headers.set("Cache-Control", "no-store");
      response.headers.set("Referrer-Policy", "no-referrer");
    }
    return response;
  }

  const token = readAuthCookie(request, sessionCookie);
  try {
    if (token && await verifiedSession(getDatabase(), token, settings.tenantId, true)) {
      if (["POST", "PUT", "PATCH", "DELETE"].includes(request.method) && hasLocalActorHeaders(request)) {
        return jsonError(400, "LOCAL_ACTOR_REJECTED", "Sign-in supplies the actor for this request.");
      }
      const response = NextResponse.next({ request: { headers } });
      response.headers.set("Cache-Control", "private, no-store");
      return response;
    }
  } catch {
    return jsonError(503, "SIGN_IN_UNAVAILABLE", "Sign-in is unavailable. Try again.");
  }

  if (api) return jsonError(401, "SIGN_IN_REQUIRED", "Sign in with Microsoft to continue.");
  const signIn = new URL("/sign-in", settings.publicOrigin);
  signIn.searchParams.set("returnTo", returnTo);
  return NextResponse.redirect(signIn, { status: 302, headers: noStore });
}
