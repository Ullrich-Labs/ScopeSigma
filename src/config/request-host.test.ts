import { describe, expect, it } from "vitest";
import { isAllowedRequestHost, readAllowedHosts } from "./request-host";

describe("explicit request Host boundary", () => {
  it.each(["localhost", "LOCALHOST:3000", "127.0.0.1:13301", "127.0.0.1:13000", "[::1]:65535"])("permits local control %s", host => {
    expect(isAllowedRequestHost(host, readAllowedHosts(undefined))).toBe(true);
  });

  it.each([null, "", "foreign.invalid", "127.0.0.1.foreign.invalid", "localhost.",
    "foreign.invalid,localhost", "localhost,foreign.invalid", "user@localhost", "http://localhost",
    "localhost/path", "localhost\\path", "localhost?x", "localhost#x", " localhost", "localhost ",
    "local\thost", "localhost\n", "%6cocalhost", "localhost:0", "localhost:65536", "localhost:",
    "localhost:+3000", "localhost:3e3", "127.1", "2130706433", "0177.0.0.1", "0x7f000001",
    "::1", "[0:0:0:0:0:0:0:1]", "[::ffff:127.0.0.1]", "[::1].foreign.invalid",
    "0.0.0.0", "app", "scopesigma.example.internal"])("rejects unapproved/malformed authority %s", host => {
    expect(isAllowedRequestHost(host, readAllowedHosts(undefined))).toBe(false);
  });

  it("allows exact configured Compose and private names without trusting subdomains", () => {
    const hosts = readAllowedHosts("localhost,127.0.0.1,[::1], app, ScopeSigma.Example.Internal");
    for (const host of ["app:3000", "scopesigma.example.internal", "SCOPEsigma.example.internal:443"]) {
      expect(isAllowedRequestHost(host, hosts)).toBe(true);
    }
    for (const host of ["other.example.internal", "scopesigma.example.internal.foreign.invalid", "x.scopesigma.example.internal"]) {
      expect(isAllowedRequestHost(host, hosts)).toBe(false);
    }
  });

  it.each(["", " ", "localhost,", "*.example.internal", "https://scopesigma.example.internal", "localhost:3000",
    "localhost/path", "localhost.", "[invalid]", "127.1", "bad_name", "user:secret@host"])("fails closed for invalid configuration %s", value => {
    expect(() => readAllowedHosts(value)).toThrow("Invalid SCOPESIGMA_ALLOWED_HOSTS configuration.");
  });
});
