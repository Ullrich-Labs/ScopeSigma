import { createHmac, hkdfSync, timingSafeEqual } from "node:crypto";
import * as oidc from "openid-client";
import { z } from "zod";
import { normalizeAccessAddress } from "@/shared/access-address";
import { safeReturnTo } from "@/config/return-to";
import { identityUuid, signInCallbackPath, type EntraConfiguration } from "@/config/sign-in";
import type { EntraIdentity } from "./session";

export const signInCookie = "__Host-scopesigma-signin";
export const signInLifetimeSeconds = 10 * 60;

const transactionSchema = z.object({
  state: z.string(), nonce: z.string(), verifier: z.string(), returnTo: z.string(), exp: z.number(),
});
type SignInTransaction = z.infer<typeof transactionSchema>;

function authenticate(secret: string, payload: string) {
  const key = hkdfSync("sha256", secret, "", "scopesigma:oidc-sign-in:v1", 32);
  return createHmac("sha256", Buffer.from(key)).update(payload).digest();
}

export function sealTransaction(secret: string, transaction: SignInTransaction): string {
  const payload = Buffer.from(JSON.stringify(transaction)).toString("base64url");
  return `${payload}.${authenticate(secret, payload).toString("base64url")}`;
}

export function openTransaction(secret: string, value: string | undefined): SignInTransaction | null {
  if (!value || value.length > 3500 || !/^[\w-]+\.[\w-]{43}$/.test(value)) return null;
  const [payload, encodedMac] = value.split(".");
  if (!timingSafeEqual(authenticate(secret, payload!), Buffer.from(encodedMac!, "base64url"))) return null;
  try {
    const result = transactionSchema.safeParse(JSON.parse(Buffer.from(payload!, "base64url").toString()));
    return result.success && result.data.exp > Date.now() ? result.data : null;
  } catch {
    return null;
  }
}

let cached: { settings: EntraConfiguration; discovery: Promise<oidc.Configuration> } | undefined;
export function discoverEntra(settings: EntraConfiguration): Promise<oidc.Configuration> {
  if (cached?.settings.issuer === settings.issuer && cached.settings.clientId === settings.clientId
    && cached.settings.clientSecret === settings.clientSecret) return cached.discovery;

  const allowHttp = settings.authority.startsWith("http:");
  const discovery = oidc.discovery(new URL(settings.issuer), settings.clientId, {
    client_secret: settings.clientSecret, id_token_signed_response_alg: "RS256",
  }, oidc.ClientSecretPost(settings.clientSecret), {
    timeout: 5,
    execute: allowHttp ? [oidc.allowInsecureRequests, oidc.enableNonRepudiationChecks] : [oidc.enableNonRepudiationChecks],
  }).then(config => {
    const metadata = config.serverMetadata();
    if (metadata.issuer !== settings.issuer) throw new Error("Unexpected Entra issuer.");
    for (const endpoint of [metadata.authorization_endpoint, metadata.token_endpoint, metadata.jwks_uri, metadata.end_session_endpoint]) {
      if (!endpoint || new URL(endpoint).origin !== settings.authority) throw new Error("Unexpected Entra endpoint.");
    }
    return config;
  });
  cached = { settings, discovery };
  void discovery.catch(() => { if (cached?.discovery === discovery) cached = undefined; });
  return discovery;
}

export async function beginEntraSignIn(settings: EntraConfiguration, returnTo: string | null) {
  const config = await discoverEntra(settings);
  const transaction = {
    nonce: oidc.randomNonce(), state: oidc.randomState(), verifier: oidc.randomPKCECodeVerifier(),
    returnTo: safeReturnTo(returnTo), exp: Date.now() + signInLifetimeSeconds * 1000,
  };
  const url = oidc.buildAuthorizationUrl(config, {
    redirect_uri: settings.publicOrigin + signInCallbackPath,
    response_type: "code", response_mode: "query", scope: "openid profile email",
    code_challenge_method: "S256", code_challenge: await oidc.calculatePKCECodeChallenge(transaction.verifier),
    state: transaction.state, nonce: transaction.nonce,
  });
  return { url, cookie: sealTransaction(settings.clientSecret, transaction) };
}

function textClaim(claim: unknown): string | undefined {
  return typeof claim === "string" && claim.trim() && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(claim) ? claim.trim() : undefined;
}

export class EntraGuestError extends Error {}

export async function verifyEntraCallback(settings: EntraConfiguration, search: string, transaction: SignInTransaction): Promise<EntraIdentity> {
  const config = await discoverEntra(settings);
  const tokens = await oidc.authorizationCodeGrant(config, new URL(settings.publicOrigin + signInCallbackPath + search), {
    pkceCodeVerifier: transaction.verifier, expectedState: transaction.state,
    expectedNonce: transaction.nonce, idTokenExpected: true,
  });
  const claims = tokens.claims();
  if (!claims || claims.iss !== settings.issuer || claims.tid !== settings.tenantId || claims.ver !== "2.0"
    || typeof claims.oid !== "string" || !identityUuid.test(claims.oid)
    || (Array.isArray(claims.aud) && claims.aud.some(audience => audience !== settings.clientId))) {
    throw new Error("Unexpected Entra identity.");
  }
  const invitationUpn = textClaim(claims.upn === undefined ? claims.preferred_username : claims.upn);
  const blankUpn = claims.upn === null || (typeof claims.upn === "string" && claims.upn.trim() === "");
  const upn = blankUpn ? textClaim(claims.preferred_username) : invitationUpn;
  const guest = claims.acct === 1 || claims.acct === "1"
    || [claims.upn, claims.preferred_username, claims.email].some(claim => typeof claim === "string" && /#EXT#/i.test(claim))
    || (claims.idp !== undefined && claims.idp !== claims.iss);
  if (!settings.allowGuests && guest) throw new EntraGuestError("Entra guest sign-in is disabled.");
  const email = textClaim(claims.email);
  const address = (email ?? upn)?.toLowerCase();
  if (!address || address.length > 254) throw new Error("Entra email or UPN required.");
  // Profile fallback for a blank UPN grants no new invitation match.
  const invitationAddresses = [email, invitationUpn].filter((claim): claim is string => claim !== undefined);
  return {
    tenantId: settings.tenantId, objectId: claims.oid.toLowerCase(), name: textClaim(claims.name)?.slice(0, 80) ?? address,
    email: address, upn: upn ? normalizeAccessAddress(upn) ?? null : null, guest, emailSource: email ? "email" : "upn", sid: textClaim(claims.sid) ?? null,
    invitationAddresses,
  };
}
