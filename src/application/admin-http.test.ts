import { randomBytes } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { adminResponse, readAdminLogin, validateAdminRequest } from "@/application/admin-http";
import { childEnvironment } from "../../scripts/ops/child-environment";
const secret = randomBytes(32).toString("base64url"), password = "Disposable login password", hash = `scrypt-v1:17:8:1:${Buffer.alloc(16).toString("base64url")}:${Buffer.alloc(32).toString("base64url")}`;
function request(body = "{}", headers = {}) { return new Request("http://localhost/api/admin/session", { method: "POST", headers: { host: "localhost", "Content-Type": "application/json", ...headers }, body }); }
describe("admin HTTP boundary", () => {
  it("sanitizes malicious errors and JSON parse errors without stdout/stderr", async () => {
    const output: string[] = [];
    const stdout = vi.spyOn(process.stdout, "write").mockImplementation(value => { output.push(String(value)); return true; });
    const stderr = vi.spyOn(process.stderr, "write").mockImplementation(value => { output.push(String(value)); return true; });
    let responses: Response[] = [];
    try { responses = await Promise.all([adminResponse(async () => { throw { code: "bad", message: password, detail: secret, stack: hash }; }), adminResponse(() => readAdminLogin(request(`{"password":"${secret}" INVALID`)))]); }
    finally { stdout.mockRestore(); stderr.mockRestore(); }
    expect(responses.map(response => response.status)).toEqual([500, 400]);
    for (const response of responses) { const body = await response.text(); for (const value of [secret, password, hash]) expect(body).not.toContain(value); }
    for (const value of [secret, password, hash]) expect(output.join("")).not.toContain(value);
  });
  it("requires allowed Host, JSON and same-origin writes", () => {
    for (const headers of [{ host: "foreign.invalid" }, { origin: "http://foreign.invalid" }, { origin: ":invalid" }, { "sec-fetch-site": "same-site" }, { "sec-fetch-site": "cross-site" }, { "Content-Type": "text/plain" }]) expect(() => validateAdminRequest(request("{}", headers), true)).toThrow();
    expect(() => validateAdminRequest(request("{}", { origin: "http://localhost", "sec-fetch-site": "same-origin" }), true)).not.toThrow();
  });
  it("limits streamed bytes to 4 KiB even without Content-Length and cancels oversized streams", async () => {
    const cancel = vi.fn(), encoder = new TextEncoder(); let count = 0;
    const body = new ReadableStream({ pull(controller) { if (count++ < 5) controller.enqueue(encoder.encode(" ".repeat(1024))); else controller.close(); }, cancel });
    const streamed = new Request("http://localhost", { method: "POST", body, duplex: "half" } as RequestInit);
    const response = await adminResponse(() => readAdminLogin(streamed)); expect(response.status).toBe(413); expect(cancel).toHaveBeenCalled();
  });
  it("normalizes and validates passwords and rejects unexpected fields and excessive length", async () => {
    const value = "cafe\u0301-".repeat(4);
    expect(await readAdminLogin(request(JSON.stringify({ password: value })))).toBe(value.normalize("NFC"));
    for (const password of [null, 123, "short", "x".repeat(257)]) expect((await adminResponse(() => readAdminLogin(request(JSON.stringify({ password }))))).status).toBe(400);
    expect((await adminResponse(() => readAdminLogin(request(JSON.stringify({ password: secret, extra: true }))))).status).toBe(400);
  });
  it("strips both runtime admin variables without altering the parent environment", () => {
    const parent = { NODE_ENV: "test" as const, PATH: "/bin", SCOPESIGMA_ADMIN_PASSWORD_HASH: secret, PURGE_DATABASE_URL: secret };
    expect(childEnvironment(parent)).toEqual({ NODE_ENV: "test", PATH: "/bin" }); expect(parent.PURGE_DATABASE_URL).toBe(secret);
  });
});
