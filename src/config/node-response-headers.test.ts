import { request as httpRequest, createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, it } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { vi } from "vitest";
vi.stubEnv("BACKUP_DIRECTORY", mkdtempSync(join(tmpdir(), "headers-test-")));
await import("./node-response-headers");
it("replaces spoofed internal addresses before the HTTP listener copies headers", async () => {
  const server = createServer((request, response) => response.end(JSON.stringify(new Headers(request.headers as Record<string, string>).get("x-scopesigma-client-address"))));
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  try {
    const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}`, { headers: { "x-scopesigma-client-address": "spoofed", "x-forwarded-for": "203.0.113.1" } });
    expect(await response.json()).toBe("127.0.0.1");
  } finally { await new Promise<void>(resolve => server.close(() => resolve())); }
});

it("rejects a declared oversized upload before reading its body or invoking Next", async () => {
  let invoked = false;
  const server = createServer((_req, res) => { invoked = true; res.end("unexpected"); });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  try {
    const result = await new Promise<{status: number; body: string}>(resolve => {
      const req = httpRequest({ host: "127.0.0.1", port: (server.address() as AddressInfo).port, path: "/api/projects", method: "POST", headers: { "Content-Length": 300000 } }, res => {
        let body = ""; res.on("data", chunk => body += chunk); res.on("end", () => resolve({ status: res.statusCode!, body }));
      });
      req.flushHeaders(); // Send zero body bytes: waiting for full upload would hang this test.
    });
    expect(result.status).toBe(413); expect(JSON.parse(result.body).error.retryable).toBe(false);
    expect(invoked).toBe(false);
  } finally { await new Promise<void>(resolve => server.close(() => resolve())); }
});

// Public upload routes must accept a 10 MiB file in its escaped JSON envelope.
const documentedBodyLimit = 20 * 1024 * 1024 + 64 * 1024;
const projectPath = "/api/projects/0190f1a2-0000-7000-8000-000000000000";

it.each([
  ["/api/projects/import", "IMPORT", "Import"],
  [`${projectPath}/refresh`, "REFRESH", "Refresh"],
  [`${projectPath}/jira-logged-effort`, "JIRA_EFFORT", "Jira logged effort"],
].flatMap(([path, prefix, noun]) => ["preview", "commit"].map(action =>
  [`${path}/${action}`, `${prefix}_BODY_TOO_LARGE`, `${noun} request exceeds the upload limit (10 MiB file).`] as const,
)))("enforces the documented upload limit for %s", async (path, code, message) => {
  let invoked = 0;
  const server = createServer((_req, res) => {
    invoked++;
    res.writeHead(204, { Connection: "close" }).end();
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const send = (size: number) => new Promise<{ status: number; body: string }>((resolve, reject) => {
    const req = httpRequest({
      host: "127.0.0.1", port: (server.address() as AddressInfo).port, path, method: "POST",
      headers: { "Content-Length": size },
    }, res => {
      let body = "";
      res.on("data", chunk => body += chunk);
      res.on("end", () => resolve({ status: res.statusCode!, body }));
      res.on("error", reject);
    });
    req.on("error", reject);
    req.flushHeaders();
  });
  try {
    expect((await send(documentedBodyLimit)).status).toBe(204);
    const result = await send(documentedBodyLimit + 1);
    expect(result.status).toBe(413);
    expect(JSON.parse(result.body).error).toEqual({ code, message, retryable: false });
    expect(invoked).toBe(1);
  } finally { await new Promise<void>(resolve => server.close(() => resolve())); }
});

it("gives other upload-like paths only the ordinary cap", async () => {
  const server = createServer((_req, res) => res.end("unexpected"));
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  try {
    for (const path of ["/api/admin/refresh/preview", "/api/x/import", "/api/projects/import/other", `${projectPath}/jira-logged-effort/other`, "/api/admin/jira-logged-effort/preview"]) {
      const result = await new Promise<{status: number; body: string}>(resolve => {
        const req = httpRequest({ host: "127.0.0.1", port: (server.address() as AddressInfo).port, path, method: "POST", headers: { "Content-Length": 300000 } }, res => {
          let body = ""; res.on("data", chunk => body += chunk); res.on("end", () => resolve({ status: res.statusCode!, body }));
        });
        req.flushHeaders();
      });
      expect(result.status).toBe(413);
      expect(JSON.parse(result.body).error.code).toBe("REQUEST_BODY_TOO_LARGE");
    }
  } finally { await new Promise<void>(resolve => server.close(() => resolve())); }
});
