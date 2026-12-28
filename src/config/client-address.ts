import { isIP } from "node:net";

export const PRELOAD_MARKER = Symbol.for("scopesigma.http-preload");
export const CLIENT_ADDRESS_HEADER = "x-scopesigma-client-address";
export function normalizeAddress(address: string): string {
  const value = address.trim();
  if (!isIP(value) || value.includes("%")) return "unknown";
  if (isIP(value) === 4) return value;
  const canonical = new URL(`http://[${value}]`).hostname.slice(1, -1);
  const mapped = /^::ffff:([0-9a-f]+):([0-9a-f]+)$/.exec(canonical);
  if (mapped) {
    const bits = (parseInt(mapped[1]!, 16) * 65536 + parseInt(mapped[2]!, 16)) >>> 0;
    return [bits >>> 24, bits >>> 16 & 255, bits >>> 8 & 255, bits & 255].join(".");
  }
  return canonical;
}
/** Invalid configuration trusts nobody, rather than partially trusting an operator typo. */
export function trustedProxies(value: string | undefined): readonly string[] {
  if (!value?.trim()) return [];
  const addresses = value.split(",").map(normalizeAddress);
  if (addresses.includes("unknown")) throw new Error("Invalid SCOPESIGMA_TRUSTED_PROXIES: use comma-separated exact IP addresses.");
  return addresses;
}
export function clientAddressKey(headers: Pick<Headers, "get">, trusted: readonly string[]): string {
  const socket = normalizeAddress(headers.get(CLIENT_ADDRESS_HEADER) ?? "");
  if (socket === "unknown" || !trusted.includes(socket)) return socket;
  if (!headers.get("x-forwarded-for")?.trim()) return socket;
  const chain = (headers.get("x-forwarded-for") ?? "").split(",").map(normalizeAddress);
  for (const address of chain.reverse()) {
    if (address === "unknown") return "unknown";
    if (!trusted.includes(address)) return address;
  }
  return socket;
}
let configured: readonly string[] | undefined;
export function requestClientKey(request: Request): string {
  if (!(globalThis as Record<symbol, unknown>)[PRELOAD_MARKER]) return "unknown";
  if (!configured) {
    try { configured = trustedProxies(process.env.SCOPESIGMA_TRUSTED_PROXIES); }
    catch { console.warn("Invalid SCOPESIGMA_TRUSTED_PROXIES; forwarding headers ignored."); configured = []; }
  }
  return limiterAddressKey(clientAddressKey(request.headers, configured));
}

/** IPv6 clients share their /64; proxy trust continues to use full canonical addresses. */
export function limiterAddressKey(address: string): string {
  if (isIP(address) !== 6) return address;
  const [left, right = ""] = address.split("::");
  const start = left ? left.split(":") : [], end = right ? right.split(":") : [];
  const words = address.includes("::") ? [...start, ...Array(8 - start.length - end.length).fill("0"), ...end] : start;
  return words.slice(0, 4).map(word => word.padStart(4, "0")).join(":") + "::/64";
}
