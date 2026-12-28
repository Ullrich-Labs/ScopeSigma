import { cleanupDownloadArchives } from "./download-archives";
import { resolve } from "node:path";
import { subscribe } from "node:diagnostics_channel";
import { CLIENT_ADDRESS_HEADER, normalizeAddress, trustedProxies } from "./client-address";
import { Server } from "node:http";
import { COPY_BODY_LIMIT, EDITING_BODY_LIMIT, FILE_UPLOAD_BODY_LIMIT, FILE_UPLOADS, JSON_BODY_LIMIT, fileUploadBodyTooLarge } from "../contracts/request-body-limits";
import { PRELOAD_MARKER } from "./client-address";
import type { IncomingMessage, ServerResponse } from "node:http";
import { ANTI_FRAMING_HEADERS, contentSecurityPolicy, frameAncestorForRequest } from "./anti-framing";

const registered = Symbol.for("scopesigma.anti-framing-headers");
const fileUploads = Object.values(FILE_UPLOADS);

/** Set defaults before Next's internal redirects, without changing request targets. */
export function registerAntiFramingHeaders(): void {
  const state = globalThis as typeof globalThis & { [registered]?: boolean };
  if (state[registered]) return;
  cleanupDownloadArchives(process.env.BACKUP_DIRECTORY ?? resolve("reports/private/backups"));
  try { trustedProxies(process.env.SCOPESIGMA_TRUSTED_PROXIES); }
  catch { console.warn("Invalid SCOPESIGMA_TRUSTED_PROXIES; forwarding headers ignored."); }
  subscribe("http.server.request.start", message => {
    const { response, request } = message as { response: ServerResponse; request: IncomingMessage };
    delete request.headers[CLIENT_ADDRESS_HEADER];
    request.headers[CLIENT_ADDRESS_HEADER] = normalizeAddress(request.socket.remoteAddress ?? "");
    const pathname = request.url?.split("?", 1)[0] ?? "/";
    const ancestor = frameAncestorForRequest(pathname, request.headers.host ?? null, request.method ?? "");
    for (const [key, value] of Object.entries(ANTI_FRAMING_HEADERS)) {
      if (key !== "X-Frame-Options" || !ancestor) response.setHeader(key, value);
    }
    if (ancestor) response.setHeader("Content-Security-Policy", contentSecurityPolicy(undefined, false, ancestor));
  });
  const emit = Server.prototype.emit;
  Server.prototype.emit = function(event: string | symbol, ...args: unknown[]): boolean {
    if (event === "request") {
      const [request, response] = args as [IncomingMessage, ServerResponse];
      let pathname = "/";
      try { pathname = new URL(request.url ?? "/", "http://localhost").pathname; } catch { /* Next handles malformed targets. */ }
      const upload = fileUploads.find(policy => policy.route.test(pathname));
      const copyRoute = /^\/api\/projects\/[^/]+\/copy\/(?:preview|commit)$/.test(pathname);
      const cap = upload ? FILE_UPLOAD_BODY_LIMIT : copyRoute ? COPY_BODY_LIMIT
        : /\/(?:editing|retire)(?:\/|$)/.test(pathname) ? EDITING_BODY_LIMIT : JSON_BODY_LIMIT;
      if (["POST", "PUT", "PATCH", "DELETE"].includes(request.method ?? "") && Number(request.headers["content-length"]) > cap) {
        response.writeHead(413, { ...ANTI_FRAMING_HEADERS, "Content-Type": "application/json", "Cache-Control": "no-store", Connection: "close" });
        const error = upload ? fileUploadBodyTooLarge(upload)
          : { code: "REQUEST_BODY_TOO_LARGE", message: "The request exceeds this operation's size limit.", retryable: false };
        response.end(JSON.stringify({ error }));
        return true;
      }
    }
    return Reflect.apply(emit, this, [event, ...args]);
  };
  (globalThis as Record<symbol, unknown>)[PRELOAD_MARKER] = true;
  state[registered] = true;
}

// Preloaded by Node before Next starts, including its very first response.
registerAntiFramingHeaders();

const originalClose = Server.prototype.close;
Server.prototype.close = function(callback?: (error?: Error) => void) {
  const drain = (globalThis as typeof globalThis & { scopeSigmaDiagnosticDrain?: () => Promise<void> }).scopeSigmaDiagnosticDrain;
  if (!callback || !drain) return originalClose.call(this, callback);
  return originalClose.call(this, (error?: Error) => {
    void drain().catch(() => {}).finally(() => callback(error));
  });
};
