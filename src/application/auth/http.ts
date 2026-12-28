import { NextResponse } from "next/server";
import { buildEndSessionUrl } from "openid-client";
import { diagnostics } from "@/application/diagnostics";
import { noteDiagnosticError } from "@/application/diagnostics/context";
import { ApplicationError } from "@/application/errors";
import { classifyHttpError, httpErrorResponse } from "@/application/http-error-envelope";
import { guardWriteRequest } from "@/application/http-request-guard";
import { readSignInConfiguration, signedOutPath } from "@/config/sign-in";
import { getDatabase } from "@/db/client";
import { beginEntraSignIn, discoverEntra, EntraGuestError, openTransaction, signInCookie, signInLifetimeSeconds, verifyEntraCallback } from "./entra";
import { endSession, readAuthCookie, sessionCookie, startEntraSession } from "./session";

const noStore = { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" };
const cookies = { httpOnly: true, secure: true, sameSite: "lax", path: "/" } as const;

/** The one error envelope, as a NextResponse so callers can still set or clear cookies. */
function authFailure(failure: ApplicationError): NextResponse {
  const response = httpErrorResponse(failure, { headers: () => noStore });
  return new NextResponse(response.body, response);
}
function authError(status: number, code: string, message: string): NextResponse {
  return authFailure(new ApplicationError({ code, message, httpStatus: status, retryable: status === 503 }));
}

const disabled = () => authError(404, "NOT_FOUND", "Not found.");
const failed = () => authError(400, "SIGN_IN_FAILED", "Sign-in could not be verified. Open /sign-in to try again.");
const unavailable = () => authError(503, "SIGN_IN_UNAVAILABLE", "Microsoft sign-in is unavailable. Open /sign-in to try again.");
/** Session writes use the one error mapper (#235): database loss stays the retryable 503, a defect is a 500. */
function sessionFailure(error: unknown): NextResponse {
  noteDiagnosticError(error);
  return authFailure(classifyHttpError(error, { unavailable: { code: "SIGN_IN_UNAVAILABLE", message: "Microsoft sign-in is unavailable. Open /sign-in to try again." } }));
}

export async function signInResponse(request: Request) {
  const settings = readSignInConfiguration();
  if (settings.mode !== "entra") return disabled();
  try {
    const { url, cookie } = await beginEntraSignIn(settings, new URL(request.url).searchParams.get("returnTo"));
    const response = NextResponse.redirect(url, { status: 302, headers: noStore });
    response.cookies.set(signInCookie, cookie, { ...cookies, maxAge: signInLifetimeSeconds });
    return response;
  } catch {
    return unavailable();
  }
}

export async function callbackResponse(request: Request) {
  const settings = readSignInConfiguration();
  if (settings.mode !== "entra") return disabled();
  const url = new URL(request.url);
  const transaction = openTransaction(settings.clientSecret, readAuthCookie(request, signInCookie));
  let response: NextResponse;
  if (!transaction || url.searchParams.getAll("state").length !== 1 || url.searchParams.get("state") !== transaction.state) {
    response = failed();
  } else if (url.searchParams.has("error")) {
    const retry = new URL("/sign-in", settings.publicOrigin);
    retry.searchParams.set("error", "provider");
    retry.searchParams.set("returnTo", transaction.returnTo);
    response = NextResponse.redirect(retry, { status: 303, headers: noStore });
  } else {
    const identity = await verifyEntraCallback(settings, url.search, transaction)
      .catch((error: unknown) => error instanceof EntraGuestError ? error : null);
    if (identity instanceof EntraGuestError) {
      diagnostics.warn({ action: "auth.guest_rejected", outcome: "rejected",
        request_id: request.headers.get("X-Request-Id") ?? undefined });
      response = authError(403, "ENTRA_GUEST_REJECTED", "This application does not allow Microsoft guest accounts.");
    } else if (identity) {
      try {
        const token = await startEntraSession(getDatabase(), identity);
        response = NextResponse.redirect(settings.publicOrigin + transaction.returnTo, { status: 303, headers: noStore });
        response.cookies.set(sessionCookie, token, cookies);
      } catch (error) {
        response = sessionFailure(error);
      }
    } else {
      response = failed();
    }
  }
  response.cookies.set(signInCookie, "", { ...cookies, maxAge: 0 });
  return response;
}

export async function signOutResponse(request: Request) {
  const settings = readSignInConfiguration();
  if (settings.mode !== "entra") return disabled();
  try { guardWriteRequest(request, "signOut"); }
  catch (error) { return sessionFailure(error); }
  const landing = settings.publicOrigin + signedOutPath;
  let endSessionUrl = landing;
  try {
    const config = await discoverEntra(settings);
    endSessionUrl = buildEndSessionUrl(config, { post_logout_redirect_uri: landing, client_id: settings.clientId }).href;
  } catch {
    // Local revocation is still available during a provider outage.
  }
  try {
    await endSession(getDatabase(), readAuthCookie(request, sessionCookie));
  } catch (error) {
    return sessionFailure(error);
  }
  const response = NextResponse.json({ endSessionUrl }, { headers: noStore });
  response.cookies.set(sessionCookie, "", { ...cookies, maxAge: 0 });
  return response;
}
