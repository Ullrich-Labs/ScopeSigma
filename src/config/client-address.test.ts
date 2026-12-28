import { expect, it, vi } from "vitest";
import { PRELOAD_MARKER, requestClientKey, limiterAddressKey, CLIENT_ADDRESS_HEADER, clientAddressKey, normalizeAddress, trustedProxies } from "./client-address";
const key = (socket: string | null, forwarded: string, proxies: string[] = []) => clientAddressKey(new Headers({ ...(socket ? { [CLIENT_ADDRESS_HEADER]: socket } : {}), "x-forwarded-for": forwarded }), proxies);
it("ignores spoofed forwarding headers unless the socket is explicitly trusted", () => {
  expect(key("::ffff:192.0.2.1", "203.0.113.5")).toBe("192.0.2.1");
  expect(key(null, "203.0.113.5", ["127.0.0.1"])).toBe("unknown");
  expect(key("127.0.0.1", "spoof, 203.0.113.5, ::ffff:192.0.2.2", ["127.0.0.1", "192.0.2.2"])).toBe("203.0.113.5");
  expect(key("127.0.0.1", "203.0.113.5, invalid", ["127.0.0.1"])).toBe("unknown");
  expect(normalizeAddress("fe80::1%eth0")).toBe("unknown");
  expect(normalizeAddress("2001:0db8::1")).toBe("2001:db8::1");
  expect(trustedProxies("::ffff:127.0.0.1, ::1")).toEqual(["127.0.0.1", "::1"]);
  expect(() => trustedProxies("127.0.0.1,10.0.0.0/8")).toThrow();
});

it.each(["::ffff:127.0.0.1", "::FFFF:7F00:1", "0:0:0:0:0:ffff:7f00:0001", "0000:0000:0000:0000:0000:FFFF:127.0.0.1"])("canonicalizes mapped address %s", value => expect(normalizeAddress(value)).toBe("127.0.0.1"));
it("groups IPv6 /64 clients but matches trusted proxies exactly", () => {
  expect(limiterAddressKey("2001:db8:1:2::abcd")).toBe(limiterAddressKey("2001:db8:1:2:ffff::1"));
  expect(key("2001:db8::2", "203.0.113.1", ["2001:db8::1"])).toBe("2001:db8::2");
  expect(key("127.0.0.1", "", ["127.0.0.1"])).toBe("127.0.0.1");
  expect(key("127.0.0.1", "  ", ["127.0.0.1"])).toBe("127.0.0.1");
});
it("ignores the internal client header without the preload marker", () => {
  const state = globalThis as Record<symbol, unknown>, previous = state[PRELOAD_MARKER];
  delete state[PRELOAD_MARKER];
  try { expect(requestClientKey(new Request("http://localhost", { headers: { [CLIENT_ADDRESS_HEADER]: "192.0.2.1" } }))).toBe("unknown"); }
  finally { state[PRELOAD_MARKER] = previous; }
});

// #182: the live host-side proxy reaches the container through the Docker bridge gateway.
it("keys distinct LAN clients separately behind the trusted gateway and ignores untrusted forwarding", async () => {
  const state = globalThis as Record<symbol, unknown>, previous = state[PRELOAD_MARKER];
  vi.resetModules(); vi.stubEnv("SCOPESIGMA_TRUSTED_PROXIES", "172.18.0.1"); state[PRELOAD_MARKER] = true;
  try {
    const { requestClientKey: fresh } = await import("./client-address");
    const via = (socket: string, forwarded: string) => fresh(new Request("http://127.0.0.1:3000/api/admin/session", { headers: { [CLIENT_ADDRESS_HEADER]: socket, "x-forwarded-for": forwarded } }));
    expect(via("172.18.0.1", "192.168.1.20")).toBe("192.168.1.20");
    expect(via("172.18.0.1", "192.168.1.21")).toBe("192.168.1.21");
    expect(via("172.18.0.1", "203.0.113.9, 192.168.1.20")).toBe("192.168.1.20");
    expect(via("172.18.0.3", "192.168.1.20")).toBe("172.18.0.3");
    expect(via("192.168.1.30", "192.168.1.20")).toBe("192.168.1.30");
  } finally { vi.unstubAllEnvs(); vi.resetModules(); state[PRELOAD_MARKER] = previous; }
});
