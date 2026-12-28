import nextConfig from "../../next.config";
import { afterEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { readEnvironment } from "./environment";
import { readSignInConfiguration } from "./sign-in";
import { isCrossOriginRequest } from "@/application/request-origin";
import { safeReturnTo } from "./return-to";
import { proxy } from "@/proxy";
import { signInResponse, callbackResponse, signOutResponse } from "@/application/auth/http";

const entra = {
  SCOPESIGMA_SIGN_IN: "entra",
  SCOPESIGMA_ENTRA_TENANT_ID: "2b1f47f6-3a66-4db7-8e8e-c396efeaf820",
  SCOPESIGMA_ENTRA_CLIENT_ID: "7cae15a9-37f1-4e23-aae8-7c19e54c1a8a",
  SCOPESIGMA_ENTRA_CLIENT_SECRET: "synthetic-config-test",
  SCOPESIGMA_ALLOWED_HOSTS: "public.example.test,localhost,127.0.0.1",
  SCOPESIGMA_PUBLIC_ORIGIN: "https://public.example.test",
};
function setEnv(values: Record<string, string | undefined>) {
  for (const [key, value] of Object.entries(values)) vi.stubEnv(key, value);
}
const request = (path: string, host = "public.example.test", headers: Record<string, string> = {}) =>
  new NextRequest(`http://0.0.0.0:3000${path}`, { headers: { host, ...headers } });
afterEach(() => vi.unstubAllEnvs());

it("refuses missing or invalid mode, mixed local/Entra settings, or incomplete Entra settings", async () => {
  for (const mode of [undefined, "", "local"]) expect(() => readEnvironment({ SCOPESIGMA_SIGN_IN: mode })).toThrow("SCOPESIGMA_SIGN_IN");
  const settings = Object.entries(entra).filter(([key]) => key.startsWith("SCOPESIGMA_ENTRA_") || key === "SCOPESIGMA_PUBLIC_ORIGIN");
  for (const [name, value] of settings) {
    expect(() => readEnvironment({ ...entra, [name]: "" })).toThrow(name);
    expect(() => readEnvironment({ SCOPESIGMA_SIGN_IN: "unprotected-local", [name]: value })).toThrow("SCOPESIGMA_SIGN_IN");
  }
  setEnv({ ...entra, SCOPESIGMA_SIGN_IN: "unprotected-local" });
  const response = await proxy(request("/api/health"));
  expect(response.status).toBe(503);
  expect(await response.json()).toMatchObject({ error: { code: "SIGN_IN_CONFIGURATION_INVALID" } });
});

it("validates the public origin and restricts the mock authority to HTTP loopback", () => {
  for (const origin of ["https://foreign.example.test", "http://public.example.test", "https://public.example.test/path",
    "https://public.example.test?query", "https://public.example.test#hash", "https://secret@public.example.test"]) {
    expect(() => readSignInConfiguration({ ...entra, SCOPESIGMA_PUBLIC_ORIGIN: origin })).toThrow("SCOPESIGMA_PUBLIC_ORIGIN");
  }
  for (const authority of ["https://foreign.example.test", "http://0.0.0.0", "http://localhost.evil.test", "http://127.0.0.1/mock"]) {
    expect(() => readSignInConfiguration({ ...entra, SCOPESIGMA_ENTRA_AUTHORITY: authority })).toThrow("SCOPESIGMA_ENTRA_AUTHORITY");
  }
  expect(readSignInConfiguration({ ...entra, SCOPESIGMA_ENTRA_AUTHORITY: "http://127.0.0.1:43562" }))
    .toMatchObject({ authority: "http://127.0.0.1:43562", allowGuests: false });
  expect(readSignInConfiguration({ ...entra, SCOPESIGMA_ENTRA_ALLOW_GUESTS: "true" })).toMatchObject({ allowGuests: true });
  expect(readSignInConfiguration({ ...entra, SCOPESIGMA_PUBLIC_ORIGIN: "https://public.example.test:443" }))
    .toMatchObject({ publicOrigin: "https://public.example.test" });
});

it("returns 404 on auth routes and pages in explicit unprotected-local mode", async () => {
  setEnv({ SCOPESIGMA_SIGN_IN: "unprotected-local" });
  for (const path of ["/sign-in", "/signed-out", "/api/auth/sign-in", "/api/auth/sign-out", "/api/auth/callback/microsoft-entra-id"]) {
    expect((await proxy(request(path, "localhost"))).status).toBe(404);
  }
  for (const handler of [signInResponse, callbackResponse, signOutResponse]) {
    expect((await handler(request("/api/auth/sign-in", "localhost"))).status).toBe(404);
  }
  expect((await proxy(request("/", "localhost"))).headers.get("x-middleware-next")).toBe("1");
});

it("redirects unsigned page reads, refuses unsigned API reads, and exempts health and assets", async () => {
  setEnv(entra);
  const page = await proxy(request("/?view=scope"));
  expect(page.status).toBe(302);
  expect(new URL(page.headers.get("location")!).searchParams.get("returnTo")).toBe("/?view=scope");
  for (const path of ["/api/projects", "/api/projects.json", "/api/projects/data.csv"]) {
    const api = await proxy(request(path));
    expect(api.status).toBe(401);
    expect(await api.json()).toMatchObject({ error: { code: "SIGN_IN_REQUIRED" } });
  }
  for (const path of ["/api/health", "/_next/static/file.js", "/favicon.ico", "/sign-in"]) {
    expect((await proxy(request(path))).headers.get("x-middleware-next")).toBe("1");
  }
  const wrongHost = await proxy(request("/admin", "localhost"));
  expect(wrongHost.status).toBe(308);
  expect(wrongHost.headers.get("location")).toBe("https://public.example.test/admin");
  expect((await proxy(request("/api/projects", "localhost"))).status).toBe(403);
});

it("compares the configured HTTPS origin exactly when a reverse proxy uses upstream HTTP", () => {
  setEnv(entra);
  expect(isCrossOriginRequest(request("/api/projects", undefined, { origin: "https://public.example.test" }))).toBe(false);
  for (const origin of ["http://public.example.test", "https://public.example.test:443", "https://public.example.test/"]) {
    expect(isCrossOriginRequest(request("/api/projects", undefined, { origin }))).toBe(true);
  }
  expect(isCrossOriginRequest(request("/api/projects", undefined, { "sec-fetch-site": "cross-site" }))).toBe(true);
});

it("rejects open redirects and retains a normalized same-origin return path", () => {
  for (const path of ["//evil.test", "https://evil.test", "/\\evil.test", "/a/..//evil.test", "/sign-in", "/api/auth/sign-in"]) {
    expect(safeReturnTo(path)).toBe("/");
  }
  expect(safeReturnTo("/admin?view=log#latest")).toBe("/admin?view=log#latest");
  expect(safeReturnTo("/" + "é".repeat(1000))).toBe("/");
});

it("preserves anti-framing everywhere except /signed-out on the public host", async () => {
  setEnv(entra);
  for (const path of ["/api/health", "/", "/sign-in", "/api/auth/sign-out", "/signed-out/other"]) {
    const response = await proxy(request(path));
    expect(response.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    expect(response.headers.get("x-frame-options")).toBe("DENY");
  }
  const response = await proxy(request("/signed-out?sid=synthetic"));
  expect(response.headers.get("content-security-policy")).toContain("frame-ancestors https://login.microsoftonline.com");
  expect(response.headers.get("x-frame-options")).toBeNull();
  expect((await proxy(request("/signed-out", "localhost"))).headers.get("x-frame-options")).toBe("DENY");
});


it("excludes callback codes and front-channel session IDs from incoming request logging", () => {
  const logging = nextConfig.logging;
  const rules = logging && typeof logging.incomingRequests === "object" ? logging.incomingRequests.ignore ?? [] : [];
  for (const url of ["/api/auth/callback/microsoft-entra-id?code=synthetic-code&state=synthetic-state", "/signed-out?sid=synthetic-session"]) {
    expect(rules.some(rule => rule.test(url))).toBe(true);
  }
});
