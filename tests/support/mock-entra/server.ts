import { createHash, randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { exportJWK, generateKeyPair, SignJWT, UnsecuredJWT, type JWTPayload } from "jose";
import { signInCallbackPath } from "../../../src/config/sign-in";

const tenantId = "2b1f47f6-3a66-4db7-8e8e-c396efeaf820";
const clientId = "7cae15a9-37f1-4e23-aae8-7c19e54c1a8a";
const objectId = "dde59796-ecde-40d5-a561-0d19c0400301";
const sid = "mock-entra-sid";
const kid = "mock-key";
const alternateAccounts = new Map<string, JWTPayload>([
  ["mock-entra-account=sharing", {
    sub: "mock-sharing-subject", oid: "e5cf176a-5da0-4d0e-aaca-6241c889bae6", name: "Sharing Recipient",
    email: "sharing-recipient@example.test", preferred_username: "sharing-upn@example.test", sid: "mock-sharing-sid",
  }],
  ["mock-entra-account=second-session", {
    sub: "mock-second-subject", oid: "dde59796-ecde-40d5-a561-0d19c0400302", name: "Second Account",
    email: "second-account@example.test", preferred_username: "second-account@example.test", sid: "mock-second-sid",
  }],
]);

function json(response: ServerResponse, value: object, status = 200) {
  response.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
  response.end(JSON.stringify(value));
}

async function form(request: IncomingMessage) {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(Buffer.from(chunk));
  return new URLSearchParams(Buffer.concat(chunks).toString());
}

export async function startMockEntra(publicOrigin: string, { browserAccounts = false, port = 0 } = {}) {
  const { publicKey, privateKey } = await generateKeyPair("RS256");
  const jwk = { ...await exportJWK(publicKey), kid, alg: "RS256", use: "sig" };
  const secret = randomBytes(32).toString("base64url");
  const codes = new Map<string, { nonce: string; challenge: string; account?: JWTPayload }>();
  const faults: { claims?: Record<string, unknown>; signing?: "none" | "HS256" | "unknown-kid"; authorizeError?: boolean } = {};
  let authority = "";
  const tenantPath = `/${tenantId}`;
  const redirectUri = publicOrigin + signInCallbackPath;
  const logoutUri = publicOrigin + "/signed-out";

  async function respond(request: IncomingMessage, response: ServerResponse) {
    const url = new URL(request.url ?? "/", authority);
    const params = url.searchParams;
    const issuer = authority + tenantPath + "/v2.0";
    const oauth = authority + tenantPath + "/oauth2/v2.0";
    if (request.method === "GET" && url.pathname === tenantPath + "/v2.0/.well-known/openid-configuration") {
      return json(response, {
        issuer, authorization_endpoint: oauth + "/authorize", token_endpoint: oauth + "/token",
        end_session_endpoint: oauth + "/logout", jwks_uri: oauth + "/keys",
        id_token_signing_alg_values_supported: ["RS256"], response_types_supported: ["code"],
        token_endpoint_auth_methods_supported: ["client_secret_post"], code_challenge_methods_supported: ["S256"],
      });
    }
    if (request.method === "GET" && url.href === oauth + "/keys") return json(response, { keys: [jwk] });

    if (request.method === "GET" && url.pathname === tenantPath + "/oauth2/v2.0/authorize") {
      const challenge = params.get("code_challenge"), nonce = params.get("nonce"), state = params.get("state");
      if (params.get("client_id") !== clientId || params.get("redirect_uri") !== redirectUri
        || params.get("response_type") !== "code" || params.get("response_mode") !== "query"
        || params.get("scope") !== "openid profile email" || params.get("code_challenge_method") !== "S256"
        || !challenge || !nonce || !state) return json(response, { error: "invalid_request" }, 400);
      const target = new URL(redirectUri);
      target.searchParams.set("state", state);
      if (faults.authorizeError) {
        target.searchParams.set("error", "access_denied");
      } else {
        const code = randomBytes(32).toString("base64url");
        const account = browserAccounts
          ? (request.headers.cookie ?? "").split(";").map(cookie => alternateAccounts.get(cookie.trim())).find(Boolean)
          : undefined;
        codes.set(code, { nonce, challenge, account });
        target.searchParams.set("code", code);
      }
      response.writeHead(302, { Location: target.href }).end();
      return;
    }

    if (request.method === "POST" && url.pathname === tenantPath + "/oauth2/v2.0/token") {
      const body = await form(request);
      const code = body.get("code") ?? "";
      const grant = codes.get(code);
      const challenge = createHash("sha256").update(body.get("code_verifier") ?? "").digest("base64url");
      if (body.get("client_id") !== clientId || body.get("client_secret") !== secret) {
        return json(response, { error: "invalid_client" }, 401);
      }
      if (body.get("grant_type") !== "authorization_code" || body.get("redirect_uri") !== redirectUri
        || !grant || grant.challenge !== challenge) return json(response, { error: "invalid_grant" }, 400);
      codes.delete(code);
      const now = Math.floor(Date.now() / 1000);
      const payload: JWTPayload = {
        iss: issuer, aud: clientId, sub: "mock-subject", iat: now, exp: now + 3600,
        nonce: grant.nonce, tid: tenantId, oid: objectId, ver: "2.0", acct: 0,
        name: "Synthetic Entra Member", email: "MEMBER@EXAMPLE.TEST", preferred_username: "UPN@EXAMPLE.TEST", sid,
        ...grant.account,
        ...faults.claims,
      };
      const jwt = new SignJWT(payload);
      const id_token = faults.signing === "none" ? new UnsecuredJWT(payload).encode()
        : faults.signing === "HS256" ? await jwt.setProtectedHeader({ alg: "HS256", kid }).sign(new TextEncoder().encode(secret))
        : await jwt.setProtectedHeader({ alg: "RS256", kid: faults.signing === "unknown-kid" ? "other" : kid }).sign(privateKey);
      return json(response, { access_token: "mock-unused-access-token", token_type: "Bearer", id_token });
    }

    if (request.method === "GET" && url.pathname === tenantPath + "/oauth2/v2.0/logout"
      && params.get("post_logout_redirect_uri") === logoutUri) {
      response.writeHead(302, { Location: logoutUri }).end();
      return;
    }
    return json(response, { error: "not_found" }, 404);
  }

  const server = createServer((request, response) => {
    void respond(request, response).catch(() => { if (!response.headersSent) json(response, { error: "server_error" }, 500); });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (typeof address !== "object" || !address) throw new Error("Mock Entra did not bind to loopback.");
  authority = `http://127.0.0.1:${address.port}`;
  return { authority, tenantId, clientId, objectId, sid, secret, faults,
    environment: {
      SCOPESIGMA_SIGN_IN: "entra",
      SCOPESIGMA_PUBLIC_ORIGIN: publicOrigin,
      SCOPESIGMA_ENTRA_AUTHORITY: authority,
      SCOPESIGMA_ENTRA_TENANT_ID: tenantId,
      SCOPESIGMA_ENTRA_CLIENT_ID: clientId,
      SCOPESIGMA_ENTRA_CLIENT_SECRET: secret,
    },
    stop: () => new Promise<void>(resolve => server.close(() => resolve())),
  };
}
