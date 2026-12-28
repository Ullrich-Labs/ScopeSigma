import { isAllowedRequestHost, readAllowedHosts } from "@/config/request-host";
const names = new Set(["Error", "TypeError", "RangeError", "SyntaxError", "ReferenceError", "URIError", "EvalError", "AggregateError", "ApplicationError", "NotFoundError", "ValidationError", "ConflictError", "IdempotencyConflictError", "ProjectLockTimeoutError"]);
// Never infer a client-safe code from an arbitrary exception string.
const codes = new Set(["NOT_FOUND", "VALIDATION_FAILED", "STALE_REVISION", "IDEMPOTENCY_KEY_REUSED", "PROJECT_LOCK_TIMEOUT", "INVALID_REQUEST", "INVALID_ACTOR", "ACCESS_ACTIVATION_DEFERRED"]);
export function sanitizeError(error: unknown) {
  const result: { error_name: string | null; error_code: string | null; error_stack: string | null } = { error_name: null, error_code: null, error_stack: null };
  if (!error || typeof error !== "object") return result;
  const value = error as { name?: unknown; code?: unknown; stack?: unknown };
  result.error_name = typeof value.name === "string" && names.has(value.name) ? value.name : "Error";
  if (typeof value.code === "string" && (/^(?:[0-9A-Z]{5}|[1-5][0-9]{2})$/.test(value.code) || codes.has(value.code))) result.error_code = value.code;
  if (typeof value.stack !== "string") return result;
  const frames: string[] = [];
  const allLines = value.stack.split("\n");
  const firstFrame = allLines.findIndex(line => /^\s*at /.test(line));
  const lines = firstFrame >= 0 ? allLines.slice(firstFrame) : /^(?:Error|[A-Za-z_$][\w.$]*Error)(?: \[[^\]\r\n]*\])?(?::|$)/.test(allLines[0] ?? "") ? [] : allLines;
  let omitted = Math.max(0, lines.length - 100);
  let allowedHosts: readonly string[] = [];
  try { allowedHosts = readAllowedHosts(process.env.SCOPESIGMA_ALLOWED_HOSTS); } catch {}
  for (const line of lines.slice(0, 100)) {
    const trimmed = line.trim();
    // Context already contains sanitized frames. Preserve its trailing summary exactly.
    const summary = /^<(\d+) frames omitted>$/.exec(trimmed);
    if (line === lines.at(-1) && summary && Number.isSafeInteger(Number(summary[1]))) { omitted += Number(summary[1]); continue; }
    const v8 = /^at (.*?) \((.*)\)$/.exec(trimmed);
    const firefox = /^([^@]*)@(.*)$/.exec(trimmed);
    const rawName = v8?.[1] ?? firefox?.[1] ?? "";
    const rawLocation = v8?.[2] ?? firefox?.[2] ?? (/^at /.test(trimmed) ? trimmed.slice(3) : "");
    const location = /^(.*):(\d{1,9}):(\d{1,9})$/.exec(rawLocation);
    if (!location || /eval|sourceURL/i.test(line)) { omitted++; continue; }
    let path = location[1]!;
    if (/^https?:\/\//.test(path)) {
      try {
        const url = new URL(path);
        if (url.username || url.password || !isAllowedRequestHost(url.host, allowedHosts)) { omitted++; continue; }
        path = url.pathname;
      } catch { omitted++; continue; }
    } else {
      path = path.replace(/^file:\/\/\/app\//, "").replace(/^\/app\//, "").split(/[?#]/)[0]!;
    }
    if (!/^(?:src\/|\/_next\/static\/)[A-Za-z0-9_./[\]-]+$/.test(path) || path.split("/").includes("..")) { omitted++; continue; }
    const fn = /^[A-Za-z_$][A-Za-z0-9_$.]{0,79}$/.test(rawName) ? rawName : "<anonymous>";
    const frame = `at ${fn} (${path}:${location[2]}:${location[3]})`;
    if (Buffer.byteLength([...frames, frame, "<9007199254740991 frames omitted>"].join("\n")) > 2048) { omitted++; continue; }
    frames.push(frame);
  }
  if (omitted) frames.push(`<${omitted} frames omitted>`);
  result.error_stack = frames.join("\n") || null;
  return result;
}
