import { isIP } from "node:net";

const localHosts = ["localhost", "127.0.0.1", "[::1]"];

function validHostname(value: string): boolean {
  if (value.startsWith("[")) return value.endsWith("]") && isIP(value.slice(1, -1)) === 6;
  if (isIP(value) === 4) return true;
  // Do not interpret shortened, octal or integer IP addresses as loopback aliases.
  if (/^[\d.]+$/.test(value)) return false;
  return value.length <= 253 && value.split(".").every(label =>
    /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label));
}

/** Exact ASCII hostnames; no URLs, ports, wildcards or implicit subdomains. */
export function readAllowedHosts(value: string | undefined): readonly string[] {
  if (value === undefined) return localHosts;
  const hosts = value.split(",").map(host => host.trim().toLowerCase());
  if (hosts.some(host => !validHostname(host))) {
    // Configuration may contain accidental secrets; never include it in the error.
    throw new Error("Invalid SCOPESIGMA_ALLOWED_HOSTS configuration.");
  }
  return hosts;
}

/** Validate the HTTP Host authority without URL-parser normalization or fallback. */
export function isAllowedRequestHost(host: string | null, allowed: readonly string[]): boolean {
  if (host === null) return false;
  const match = /^(\[[0-9a-f:.]+\]|[a-z0-9.-]+)(?::([0-9]{1,5}))?$/i.exec(host);
  if (!match || match[0] !== host) return false;
  const hostname = match[1]!.toLowerCase();
  if (!validHostname(hostname)) return false;
  if (match[2] !== undefined && (Number(match[2]) < 1 || Number(match[2]) > 65535)) return false;
  return allowed.includes(hostname);
}
