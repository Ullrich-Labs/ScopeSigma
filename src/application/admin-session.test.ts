import { randomBytes } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { AdminAccess, getAdminAccess } from "@/application/admin-session";
import { adminResponse } from "@/application/admin-http";
import { hashAdminPassword, normalizeAdminPassword, parseAdminPasswordHash, verifyAdminPassword } from "@/application/admin-password";
const password = "Synthetic cafe\u0301 admin password", hash = `scrypt-v1:17:8:1:${Buffer.alloc(16, 1).toString("base64url")}:${Buffer.alloc(32, 2).toString("base64url")}`;
const environment = { SCOPESIGMA_ADMIN_PASSWORD_HASH: hash, DATABASE_URL: "postgresql://app:private@synthetic/scopesigma", PURGE_DATABASE_URL: "postgresql://purge:private@synthetic/scopesigma" };
const bearer = (token: string) => new Request("http://localhost", { headers: { authorization: `Bearer ${token}` } });
const tick = () => new Promise(resolve => setTimeout(resolve, 0));
describe("strict install-time hash", () => {
  it("accepts only canonical base64url and the exact supported tuple", () => {
    expect(parseAdminPasswordHash(hash)?.salt).toHaveLength(16);
    for (const invalid of ["", hash.replace(":17:", ":15:"), hash.replace(":17:", ":20:"), hash.replace(":8:", ":9:"), hash.replace(":1:", ":4:"), `${hash}=`, hash.replace(/.$/, "J"), hash.replace("scrypt-v1", "scrypt-v2"), hash.replace(/.$/, "+")]) expect(parseAdminPasswordHash(invalid)).toBeUndefined();
  });
  it("generates fresh salt, normalizes NFC, verifies safely, and enforces normalized length", async () => {
    const encoded = await hashAdminPassword(password), parsed = parseAdminPasswordHash(encoded)!;
    expect(await verifyAdminPassword(password.normalize("NFC"), parsed)).toBe(true);
    expect(await verifyAdminPassword("Synthetic incorrect password", parsed)).toBe(false);
    expect(await hashAdminPassword(password)).not.toBe(encoded);
    for (const size of [14, 257]) expect(() => normalizeAdminPassword("x".repeat(size))).toThrow("15–256");
    expect(normalizeAdminPassword("e\u0301".repeat(256))).toHaveLength(256);
    expect(normalizeAdminPassword("x".repeat(15))).toHaveLength(15);
  }, 10000);
  it("fails closed for unset, malformed and absent purge connection", () => {
    expect(new AdminAccess({}).status).toEqual({ configured: false });
    expect(new AdminAccess({ ...environment, SCOPESIGMA_ADMIN_PASSWORD_HASH: "malformed" }).status).toEqual({ configured: false, problem: "INVALID_PASSWORD_HASH" });
    expect(new AdminAccess({ SCOPESIGMA_ADMIN_PASSWORD_HASH: hash }).status).toEqual({ configured: false, problem: "PURGE_CONNECTION_MISSING" });
    expect(new AdminAccess(environment).status).toEqual({ configured: true });
  });
  it("reports unsafe purge connections using only a problem code", () => {
    for (const [url, problem] of [
      ["postgresql://purge:private@other/scopesigma", "PURGE_CONNECTION_MISMATCH"],
      ["postgresql://purge:scopesigma_purge_local_only@synthetic/scopesigma", "PURGE_CONNECTION_DEFAULT_PASSWORD"],
      ["postgresql://purge@synthetic/scopesigma", "PURGE_CONNECTION_DEFAULT_PASSWORD"],
    ]) {
      const access = new AdminAccess({ ...environment, NODE_ENV: "production", PURGE_DATABASE_URL: url });
      expect(access.status).toEqual({ configured: false, problem });
      expect(JSON.stringify(access.status)).not.toContain(url);
    }
  });
  it("shares parsed configuration and stores across route module callers", () => { expect(getAdminAccess()).toBe(getAdminAccess()); });
});
describe("login admission and sessions", () => {
  it("serializes verification, bounds waiting at four, and holds its slot until verification settles", async () => {
    const finish: Array<(value: boolean) => void> = [], verify = vi.fn(() => new Promise<boolean>(resolve => finish.push(resolve)));
    const access = new AdminAccess(environment, Date.now, verify);
    const requests = Array.from({ length: 5 }, () => access.login(password)); await tick();
    expect(verify).toHaveBeenCalledTimes(1);
    expect((await adminResponse(() => access.login(password))).status).toBe(429);
    for (let index = 0; index < 5; index++) { expect(verify).toHaveBeenCalledTimes(index + 1); finish[index]!(true); await tick(); }
    expect(await Promise.all(requests)).toHaveLength(5);
  });
  it("expires waiting requests with ADMIN_BUSY/Retry-After 5 and retains the active slot", async () => {
    let finish!: (value: boolean) => void;
    const verify = vi.fn(() => new Promise<boolean>(resolve => { finish = resolve; }));
    const access = new AdminAccess(environment, Date.now, verify, 10), active = access.login(password); await tick();
    const response = await adminResponse(() => access.login(password));
    expect(response.status).toBe(429); expect(response.headers.get("Retry-After")).toBe("5"); expect(await response.json()).toMatchObject({ error: { code: "ADMIN_BUSY" } });
    expect(verify).toHaveBeenCalledOnce(); finish(true); await active;
  });
  it("rechecks the rolling failure limit on dequeue, keeps existing sessions usable, and clears on restart/window expiry", async () => {
    let now = 1000, good = true; const verify = vi.fn(async () => good);
    const access = new AdminAccess(environment, () => now, verify), { token } = await access.login(password); good = false;
    for (let index = 0; index < 4; index++) expect((await adminResponse(() => access.login(password, `client-${index}`))).status).toBe(401);
    const attempts = Array.from({ length: 5 }, () => adminResponse(() => access.login(password)));
    const responses = await Promise.all(attempts); expect(responses.filter(response => response.status === 429).length).toBeGreaterThan(0);
    expect(verify.mock.calls.length).toBe(6); expect(access.require(bearer(token))).toBeDefined();
    for (let index = 0; index < 10; index++) expect(() => access.require(bearer(randomBytes(32).toString("base64url")))).toThrow("expired");
    expect((await adminResponse(() => access.login(password))).status).toBe(429);
    expect(() => new AdminAccess(environment, () => now, async () => true).require(bearer(token))).toThrow("expired");
    now += 15 * 60000; good = true; expect(await access.login(password)).toHaveProperty("token");
    expect(await new AdminAccess(environment, () => now, async () => true).login(password)).toHaveProperty("token");
  });
  it("refreshes idle at request start/completion, enforces absolute expiry and revoke", async () => {
    let now = 0; const access = new AdminAccess(environment, () => now, async () => true);
    const { token } = await access.login(password); now += 14 * 60000;
    const lease = access.require(bearer(token)); now += 14 * 60000; lease.complete(); now += 14 * 60000;
    lease.assertValid(); now = 59 * 60000; // More than idle since 42 minutes: should expire.
    expect(() => lease.assertValid()).toThrow("expired");
    now = 0; const second = await access.login(password);
    for (now = 14 * 60000; now < 60 * 60000; now += 14 * 60000) access.require(bearer(second.token));
    now = 60 * 60000; expect(() => access.require(bearer(second.token))).toThrow("expired");
    const third = await access.login(password), revoked = access.require(bearer(third.token)); revoked.revoke(); expect(() => revoked.assertValid()).toThrow("expired");
  });
  it("evicts the oldest at sixteen sessions and expires idle sessions exactly at fifteen minutes", async () => {
    let now = 0; const access = new AdminAccess(environment, () => now, async () => true), tokens: string[] = [];
    for (let index = 0; index < 17; index++) tokens.push((await access.login(password)).token);
    expect(() => access.require(bearer(tokens[0]!))).toThrow("expired"); expect(access.require(bearer(tokens[1]!))).toBeDefined();
    now = 15 * 60000; expect(() => access.require(bearer(tokens[16]!))).toThrow("expired");
    expect(JSON.stringify(access)).not.toContain(tokens[1]);
  });
});

it("blocks one client's failures before the global backstop while another client may log in", async () => {
  const verify = vi.fn(async (value: string) => value === "correct");
  const access = new AdminAccess(environment, () => 0, verify);
  for (let i = 0; i < 3; i++) await access.login("incorrect", "a").catch(() => {});
  expect((await adminResponse(() => access.login("correct", "a"))).status).toBe(429);
  expect(verify).toHaveBeenCalledTimes(3);
  expect(await access.login("correct", "b")).toHaveProperty("token");
});
