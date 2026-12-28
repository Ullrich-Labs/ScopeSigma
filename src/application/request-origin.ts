import { readSignInConfiguration } from "@/config/sign-in";

/**
 * True when the request comes from another site or origin (Origin header or Fetch Metadata). The one
 * origin check for every browser write route (#235).
 */
export function isCrossOriginRequest(request: Request): boolean {
  const origin = request.headers.get("origin");
  const fetchSite = request.headers.get("sec-fetch-site");
  const settings = readSignInConfiguration();
  if (fetchSite === "cross-site" || fetchSite === "same-site") return true;
  if (settings.mode === "entra") return origin !== null && origin !== settings.publicOrigin;
  if (origin === null) return false;
  try {
    // Next may build request.url with the server's bind hostname (0.0.0.0).
    // Host is the browser's actual target; browsers cannot supply an arbitrary Host header.
    // Serialized origins compare an explicit default port equal to an omitted one.
    const target = new URL(request.url);
    const browserTarget = new URL(`${target.protocol}//${request.headers.get("host") ?? target.host}`);
    const source = new URL(origin);
    return source.origin !== browserTarget.origin || !!source.username || !!source.password;
  } catch { return true; }
}
