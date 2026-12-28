import { readSignInConfiguration, signedOutPath } from "./sign-in";

export function contentSecurityPolicy(nonce?: string, development = false, ancestor = "'none'"): string {
  const scripts = nonce ? `'nonce-${nonce}' 'strict-dynamic'` : "";
  return `default-src 'self'; script-src 'self'${scripts ? ` ${scripts}` : ""}${development ? " 'unsafe-eval'" : ""}; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'${development ? " ws: wss:" : ""}; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors ${ancestor}`;
}
export const ANTI_FRAMING_HEADERS = {
  "Content-Security-Policy": contentSecurityPolicy(),
  "X-Frame-Options": "DENY",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "same-origin",
} as const;


export function frameAncestorForRequest(pathname: string, host: string | null, method: string): string | undefined {
  if (pathname !== signedOutPath || !["GET", "HEAD"].includes(method)) return;
  try {
    const settings = readSignInConfiguration();
    if (settings.mode === "entra" && host?.toLowerCase() === new URL(settings.publicOrigin).host) return settings.authority;
  } catch { /* Invalid configuration keeps the deny framing policy. */ }
}
