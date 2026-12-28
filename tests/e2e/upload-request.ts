import { request as httpRequest, type ClientRequest } from "node:http";

// Early 411/413 responses can close the socket before a concurrent upload write
// lets Node parse them. Give headers three seconds under gate load; a peer that
// waits for the body still receives the original chunks after this bounded grace.
export const UPLOAD_HEADER_GRACE_MS = 3_000;

/** Read an early HTTP rejection independently of the remaining upload. */
export function postUpload(url: URL, options: { headers: Record<string, string>; chunks: readonly string[] }): Promise<{ status: number; body: string }> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let headerGraceTimer: ReturnType<typeof setTimeout> | undefined;
  let request: ClientRequest | undefined;
  return new Promise<{ status: number; body: string }>((resolve, reject) => {
    let responseStarted = false;
    let uploadError: Error | undefined;
    request = httpRequest(url, { method: "POST", headers: options.headers }, response => {
      responseStarted = true;
      clearTimeout(headerGraceTimer);
      let body = "";
      response.setEncoding("utf8");
      response.on("data", chunk => { body += chunk; });
      response.on("end", () => resolve({ status: response.statusCode!, body }));
      response.on("error", reject);
      response.on("aborted", () => reject(new Error("Upload response aborted before its body completed.")));
    });
    const uploadFailed = (error: NodeJS.ErrnoException) => {
      // The read side may still have a complete response queued when a write fails.
      if (["EPIPE", "ECONNRESET"].includes(error.code ?? "")) uploadError = error;
      else reject(error);
    };
    request.on("error", uploadFailed);
    request.on("close", () => {
      if (!responseStarted) reject(uploadError ?? new Error("Upload closed without an HTTP response."));
    });
    timer = setTimeout(() => reject(new Error("Upload timed out without a complete HTTP response.")), 15_000);
    function* slices() {
      for (const chunk of options.chunks) {
        const bytes = Buffer.from(chunk);
        for (let offset = 0; offset < bytes.length; offset += 64 * 1024) yield bytes.subarray(offset, offset + 64 * 1024);
      }
    }
    const chunks = slices();
    const writeNext = () => {
      if (request!.destroyed || responseStarted) return;
      const next = chunks.next();
      if (next.done) { request!.end(); return; }
      // One bounded write at a time lets Node parse an early response before a
      // huge pending upload fails and destroys the connection's read side.
      request!.write(next.value, error => { if (error) uploadFailed(error); else setImmediate(writeNext); });
    };
    request.flushHeaders();
    if (!responseStarted) headerGraceTimer = setTimeout(writeNext, UPLOAD_HEADER_GRACE_MS);
  }).finally(() => { clearTimeout(timer); clearTimeout(headerGraceTimer); request?.destroy(); });
}
