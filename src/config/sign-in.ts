import { isAllowedRequestHost, readAllowedHosts } from "./request-host";

const microsoftAuthority = "https://login.microsoftonline.com";
export const signInCallbackPath = "/api/auth/callback/microsoft-entra-id";
export const signedOutPath = "/signed-out";
export const identityUuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const loopbackHosts = ["127.0.0.1", "localhost", "[::1]"];

export type EntraConfiguration = {
  mode: "entra";
  tenantId: string;
  clientId: string;
  clientSecret: string;
  publicOrigin: string;
  authority: string;
  issuer: string;
  allowGuests: boolean;
};

function invalid(variable: string): never {
  throw new Error(`Invalid sign-in configuration: ${variable}.`);
}

function parseOrigin(value: string, variable: string): URL {
  const authority = /^https?:\/\/([^/?#]+)\/?$/i.exec(value)?.[1];
  if (!authority) return invalid(variable);
  let url: URL;
  try { url = new URL(value); }
  catch { return invalid(variable); }
  if (!isAllowedRequestHost(authority, [url.hostname])) invalid(variable);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && loopbackHosts.includes(url.hostname))) {
    invalid(variable);
  }
  return url;
}

export function readSignInConfiguration(env: Record<string, string | undefined> = process.env): EntraConfiguration | { mode: "unprotected-local" } {
  const mode = env.SCOPESIGMA_SIGN_IN;
  const tenantId = env.SCOPESIGMA_ENTRA_TENANT_ID;
  const clientId = env.SCOPESIGMA_ENTRA_CLIENT_ID;
  const clientSecret = env.SCOPESIGMA_ENTRA_CLIENT_SECRET;
  const origin = env.SCOPESIGMA_PUBLIC_ORIGIN;
  const authorityOverride = env.SCOPESIGMA_ENTRA_AUTHORITY;
  const allowGuests = env.SCOPESIGMA_ENTRA_ALLOW_GUESTS;
  if (mode === "unprotected-local") {
    if ([tenantId, clientId, clientSecret, origin, authorityOverride, allowGuests].some(Boolean)) invalid("SCOPESIGMA_SIGN_IN");
    return { mode };
  }
  if (mode !== "entra") return invalid("SCOPESIGMA_SIGN_IN");
  if (!tenantId || !identityUuid.test(tenantId)) return invalid("SCOPESIGMA_ENTRA_TENANT_ID");
  if (!clientId || !identityUuid.test(clientId)) return invalid("SCOPESIGMA_ENTRA_CLIENT_ID");
  if (!clientSecret?.trim()) return invalid("SCOPESIGMA_ENTRA_CLIENT_SECRET");
  if (!origin) return invalid("SCOPESIGMA_PUBLIC_ORIGIN");
  const publicOrigin = parseOrigin(origin, "SCOPESIGMA_PUBLIC_ORIGIN");
  if (!isAllowedRequestHost(publicOrigin.host, readAllowedHosts(env.SCOPESIGMA_ALLOWED_HOSTS))) {
    return invalid("SCOPESIGMA_PUBLIC_ORIGIN");
  }
  let authority = microsoftAuthority;
  if (authorityOverride && authorityOverride !== microsoftAuthority) {
    const mock = parseOrigin(authorityOverride, "SCOPESIGMA_ENTRA_AUTHORITY");
    if (mock.protocol !== "http:" || !["127.0.0.1", "localhost"].includes(mock.hostname)) {
      return invalid("SCOPESIGMA_ENTRA_AUTHORITY");
    }
    authority = mock.origin;
  }
  if (allowGuests && !["true", "false"].includes(allowGuests)) return invalid("SCOPESIGMA_ENTRA_ALLOW_GUESTS");
  return { mode, tenantId: tenantId.toLowerCase(), clientId, clientSecret, publicOrigin: publicOrigin.origin,
    authority, issuer: `${authority}/${tenantId.toLowerCase()}/v2.0`, allowGuests: allowGuests === "true" };
}
