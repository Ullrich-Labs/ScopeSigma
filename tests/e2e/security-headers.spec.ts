import { expect, test, type APIResponse } from "./base-test";
import { request as httpRequest } from "node:http";

// The served responses, not only the proxy function, must refuse framing.
function expectAntiFraming(response: APIResponse) {
  const headers = response.headers();
  expect(headers["content-security-policy"]).toContain("frame-ancestors 'none'");
  expect(headers["x-frame-options"]).toBe("DENY");
  expect(headers["x-content-type-options"]).toBe("nosniff");
  expect(headers["referrer-policy"]).toBe("same-origin");
}

for (const path of ["/", "/admin", "/api/projects", "/api/admin/status"]) {
  test(`${path} refuses to be framed`, { tag: "@smoke" }, async ({ request }) => {
    const response = await request.get(path);
    expect(response.status()).toBe(200);
    expectAntiFraming(response);
  });
}

for (const [path, location] of [["/admin/", "/admin"], ["//admin", "/admin"], ["/api/projects/", "/api/projects"],
  ["//admin/?keep=1", "/admin/?keep=1"], ["/admin/?keep=1", "/admin?keep=1"]]) {
  test(`${path} keeps its 308 target and refuses framing before following redirects`, { tag: "@smoke" }, async ({ request, baseURL }) => {
    // An absolute URL preserves // as a request path, rather than a new URL host.
    const response = await request.get(`${baseURL}${path}`, { maxRedirects: 0 });
    expect(response.status()).toBe(308);
    expect(response.headers().location).toBe(location);
    expectAntiFraming(response);
  });
}

test("a foreign Host on a trailing-slash URL redirects without exposing application data", { tag: "@smoke" }, async ({ request }) => {
  const response = await request.get("/admin/", { headers: { host: "foreign.invalid" }, maxRedirects: 0 });
  expect(response.status()).toBe(308);
  expect(response.headers().location).toBe("/admin");
  expect(await response.text()).toBe("/admin");
  expectAntiFraming(response);
  const target = await request.get("/admin", { headers: { host: "foreign.invalid" } });
  expect(target.status()).toBe(403);
  expectAntiFraming(target);
});

test("static assets and Host-rejected responses refuse to be framed", { tag: "@smoke" }, async ({ request }) => {
  const html = await (await request.get("/")).text();
  const asset = html.match(/\/_next\/static\/[^"'\s]+\.js/)?.[0];
  expect(asset).toBeTruthy();
  const assetResponse = await request.get(asset!);
  expect(assetResponse.status()).toBe(200);
  expectAntiFraming(assetResponse);
  const rejected = await request.get("/admin", { headers: { host: "foreign.invalid" } });
  expect(rejected.status()).toBe(403);
  expectAntiFraming(rejected);
});

test("an absolute-form request target keeps its documented 308 and refuses framing", { tag: "@smoke" }, async ({ baseURL }) => {
  // Known loopback-only limitation (caddy-host-check F1/F2): unchanged here, but headers are added.
  const { hostname, port } = new URL(baseURL!);
  const response = await new Promise<{ status?: number; headers: Record<string, string | string[] | undefined>; body: string }>((resolve, reject) => {
    const outgoing = httpRequest({ hostname, port, path: "http://foreign.invalid/admin/", method: "GET" }, incoming => {
      let body = "";
      incoming.setEncoding("utf8").on("data", chunk => { body += chunk; }).on("end", () =>
        resolve({ status: incoming.statusCode, headers: incoming.headers, body }));
    });
    outgoing.on("error", reject).end();
  });
  expect(response.status).toBe(308);
  expect(response.headers.location).toMatch(/^http:\/\/foreign\.invalid\/admin\/?$/);
  expect(response.body).not.toContain("ScopeΣ");
  expect(response.headers["content-security-policy"]).toContain("frame-ancestors 'none'");
  expect(response.headers["x-frame-options"]).toBe("DENY");
  expect(response.headers["x-content-type-options"]).toBe("nosniff");
  expect(response.headers["referrer-policy"]).toBe("same-origin");
});

for (const method of ["get", "head"] as const) {
  test(`${method} health and missing pages carry security headers`, { tag: "@smoke" }, async ({ request }) => {
    for (const url of ["/api/health", "/missing-security-test-page"]) {
      const response = await request[method](url);
      expect(response.status()).toBe(url === "/api/health" ? 200 : 404);
      expectAntiFraming(response);
    }
  });
}
