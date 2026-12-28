import { afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { unstable_doesMiddlewareMatch } from "next/experimental/testing/server";
import { ANTI_FRAMING_HEADERS, config, proxy } from "./proxy";
import { validateBaselineWriteRequest } from "@/application/baseline-http";
import { validateEditingWriteRequest } from "@/application/editing-http";
import { backupDownloadResponse } from "@/application/backup-download-http";
import { BackupOperationalError } from "../scripts/ops/database-recovery";

afterEach(() => vi.unstubAllEnvs());
function request(host: string | null, path = "/api/projects", method = "GET", extra: Record<string, string> = {}) {
  return new NextRequest(`http://0.0.0.0:3000${path}`, { method,
    headers: { ...(host === null ? {} : { host }), ...extra } });
}

describe("application-wide Host gate", () => {
  it("rejects the original matching foreign Host/Origin before project reads", async () => {
    vi.stubEnv("SCOPESIGMA_ALLOWED_HOSTS", undefined);
    const response = await proxy(request("foreign.invalid", "/api/projects", "GET", {
      origin: "http://foreign.invalid", "sec-fetch-site": "same-origin" }));
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ error: { code: "HOST_REJECTED", retryable: false } });
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect((await proxy(request("127.0.0.1:13301"))).headers.get("x-middleware-next")).toBe("1");
  });

  it("does not trust forwarded headers, request URL, Origin or fetch metadata instead of Host", async () => {
    vi.stubEnv("SCOPESIGMA_ALLOWED_HOSTS", undefined);
    for (const host of [null, "foreign.invalid", "127.0.0.1.foreign.invalid", "localhost:65536"]) {
      const r = new NextRequest("http://localhost:3000/api/projects", { headers: {
        ...(host === null ? {} : { host }), "x-forwarded-host": "localhost:3000",
        forwarded: "host=localhost:3000;proto=http", origin: "http://localhost:3000", "sec-fetch-site": "same-origin" } });
      expect((await proxy(r)).status).toBe(403);
    }
  });

  it("covers all route families and methods, including paths with asset-like suffixes", async () => {
    vi.stubEnv("SCOPESIGMA_ALLOWED_HOSTS", undefined);
    const paths = ["/", "/api/projects", "/api/projects/p/scope", "/api/projects/p/scope/i",
      "/api/projects/p/editing", "/api/projects/p/baselines", "/api/projects/p/baselines/b",
      "/api/projects/p/baselines/compare", "/api/projects/p/baselines/preflight",
      "/api/health", "/api/tour/practice-projects", "/api/backups/download", "/api/projects.json", "/_next/static/test.js"];
    for (const path of paths) {
      expect(unstable_doesMiddlewareMatch({ config, nextConfig: {}, url: path })).toBe(true);
      for (const method of ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]) {
        expect((await proxy(request("foreign.invalid", path, method))).status).toBe(403);
        expect((await proxy(request("localhost:3000", path, method))).headers.get("x-middleware-next")).toBe("1");
      }
    }
  });

  it("preserves configured LAN/Compose access, including backup download through the allowlisted host", async () => {
    vi.stubEnv("SCOPESIGMA_ALLOWED_HOSTS", "localhost,127.0.0.1,[::1],app,scopesigma.example.internal");
    for (const host of ["app:3000", "scopesigma.example.internal", "127.0.0.1:13000"]) {
      expect((await proxy(request(host))).headers.get("x-middleware-next")).toBe("1");
    }
    const lan = new NextRequest("https://0.0.0.0:3000/api/projects/p/editing", { method: "POST",
      headers: { host: "scopesigma.example.internal", origin: "https://scopesigma.example.internal",
        "sec-fetch-site": "same-origin", "content-type": "application/json",
        "X-ScopeSigma-Actor-Key": "1b377cb6-3e49-44e5-a084-a5363288bc53", "X-ScopeSigma-Actor-Name": "LAN%20author" }, body: "{}" });
    expect((await proxy(lan)).headers.get("x-middleware-next")).toBe("1");
    expect(() => validateBaselineWriteRequest(lan)).not.toThrow();
    expect(() => validateEditingWriteRequest(lan)).not.toThrow();
    const backupRequest = new NextRequest("https://0.0.0.0:3000/api/backups/download", { method: "POST",
      headers: { host: "scopesigma.example.internal", origin: "https://scopesigma.example.internal",
        "sec-fetch-site": "same-origin", "content-type": "application/json" }, body: "{}" });
    expect((await proxy(backupRequest)).headers.get("x-middleware-next")).toBe("1");
    const prepare = vi.fn(async () => { throw new BackupOperationalError("capture reached"); });
    const backup = await backupDownloadResponse(backupRequest, prepare);
    expect(prepare).toHaveBeenCalledOnce();
    expect(backup.status).toBe(503);
  });

  it("returns a sanitized failure rather than allowing all hosts on invalid configuration", async () => {
    vi.stubEnv("SCOPESIGMA_ALLOWED_HOSTS", "https://user:secret@host");
    const response = await proxy(request("localhost"));
    expect(response.status).toBe(503);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.text()).not.toContain("secret");
  });
});

describe("application-wide anti-framing headers", () => {
  function expectAntiFraming(response: Response) {
    expect(response.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    expect(response.headers.get("x-frame-options")).toBe("DENY");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("referrer-policy")).toBe("same-origin");
  }

  it("sets frame-ancestors 'none' and X-Frame-Options DENY on pages, admin and API routes", async () => {
    vi.stubEnv("SCOPESIGMA_ALLOWED_HOSTS", undefined);
    expect(ANTI_FRAMING_HEADERS).toEqual({ "Content-Security-Policy": expect.stringContaining("frame-ancestors 'none'"), "X-Frame-Options": "DENY", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "same-origin" });
    for (const path of ["/", "/admin", "/api/projects", "/api/admin/status", "/_next/static/test.js"]) {
      for (const method of ["GET", "HEAD", "POST"]) {
        const passed = await proxy(request("localhost:3000", path, method));
        expect(passed.headers.get("x-middleware-next")).toBe("1");
        expectAntiFraming(passed);
      }
    }
  });

  it("also sets them on rejected-host and invalid-configuration responses", async () => {
    vi.stubEnv("SCOPESIGMA_ALLOWED_HOSTS", undefined);
    for (const path of ["/", "/admin", "/api/projects"]) {
      const rejected = await proxy(request("foreign.invalid", path));
      expect(rejected.status).toBe(403);
      expectAntiFraming(rejected);
    }
    vi.stubEnv("SCOPESIGMA_ALLOWED_HOSTS", "https://user:secret@host");
    const invalid = await proxy(request("localhost", "/admin"));
    expect(invalid.status).toBe(503);
    expectAntiFraming(invalid);
  });
});
