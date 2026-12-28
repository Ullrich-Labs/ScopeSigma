import { ApplicationError } from "./errors";
import { EDITING_BODY_LIMIT, JSON_BODY_LIMIT } from "../contracts/request-body-limits";
export { JSON_BODY_LIMIT, EDITING_BODY_LIMIT } from "../contracts/request-body-limits";

export type BodyReadOptions = {
  /** Largest accepted body in bytes, declared or streamed. */
  limit: number;
  /** Error for a body (or declared Content-Length) above `limit`. */
  tooLarge: () => ApplicationError;
  /** Error when the request must declare Content-Length and does not. */
  lengthRequired?: () => ApplicationError;
  /** A smaller streamed cap that applies only when Content-Length is absent. */
  undeclared?: { limit: number; error: () => ApplicationError };
};

/**
 * The one bounded request-body reader (#235). It counts bytes while streaming, so a missing or
 * false Content-Length cannot bypass the limit; a declared length that is not a non-negative
 * integer or exceeds the limit is rejected before reading. A request without a body yields
 * zero bytes.
 */
export async function readRequestBytes(request: Request, options: BodyReadOptions): Promise<Uint8Array> {
  const declared = request.headers.get("content-length");
  if (declared === null && options.lengthRequired) throw options.lengthRequired();
  if (declared !== null && (!/^\d+$/.test(declared) || Number(declared) > options.limit)) throw options.tooLarge();
  const undeclared = declared === null ? options.undeclared : undefined;
  const reader = request.body?.getReader();
  if (!reader) return new Uint8Array(0);
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      const failure = undeclared && bytes > undeclared.limit ? undeclared.error : bytes > options.limit ? options.tooLarge : undefined;
      if (failure) {
        void reader.cancel().catch(() => undefined);
        throw failure();
      }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  const body = new Uint8Array(bytes);
  let offset = 0;
  for (const chunk of chunks) { body.set(chunk, offset); offset += chunk.byteLength; }
  return body;
}

/** Strict UTF-8 JSON: invalid bytes or syntax raise SyntaxError (mapped to 400 by the error envelope). */
export function parseJsonBytes(bytes: Uint8Array): unknown {
  let text: string;
  try { text = new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
  catch { throw new SyntaxError("Use valid UTF-8 JSON."); }
  return JSON.parse(text);
}

const requestTooLarge = () => new ApplicationError({ code: "REQUEST_BODY_TOO_LARGE", httpStatus: 413,
  message: "The JSON request exceeds this operation's size limit." });
const editingLengthRequired = () => new ApplicationError({ code: "CONTENT_LENGTH_REQUIRED", httpStatus: 411,
  message: "Editing bodies above 256 KiB must declare Content-Length." });

export async function readJsonBody(request: Request, limit = JSON_BODY_LIMIT): Promise<unknown> {
  return parseJsonBytes(await readRequestBytes(request, { limit, tooLarge: requestTooLarge,
    undeclared: limit === EDITING_BODY_LIMIT ? { limit: JSON_BODY_LIMIT, error: editingLengthRequired } : undefined }));
}
