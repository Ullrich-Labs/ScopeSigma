import { EventEmitter } from "node:events";
import type { ClientRequest, IncomingMessage, RequestOptions } from "node:http";
import { PassThrough } from "node:stream";
import { afterEach, expect, it, vi } from "vitest";
import { postUpload, UPLOAD_HEADER_GRACE_MS } from "../../tests/e2e/upload-request";

const transport = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock("node:http", () => ({ request: transport.request }));
afterEach(() => { vi.resetAllMocks(); vi.useRealTimers(); });

function connection() {
  const request = Object.assign(new EventEmitter(), { flushHeaders: vi.fn(), write: vi.fn(), end: vi.fn(), destroy: vi.fn() });
  const response = Object.assign(new PassThrough(), { statusCode: 413 });
  let receive!: (response: IncomingMessage) => void;
  transport.request.mockImplementation((_url: URL, _options: RequestOptions, callback: typeof receive) => {
    receive = callback;
    return request as unknown as ClientRequest;
  });
  const pending = postUpload(new URL("http://127.0.0.1/import"), { headers: { "content-length": "999" }, chunks: ["upload"] });
  return { request, response, pending, receive: () => receive(response as unknown as IncomingMessage) };
}

it("reads the complete early rejection despite an EPIPE while uploading", async () => {
  const { request, response, pending, receive } = connection();
  receive(); response.write('{"error":');
  request.emit("error", Object.assign(new Error("write EPIPE"), { code: "EPIPE" }));
  response.end('{"code":"IMPORT_BODY_TOO_LARGE"}}');
  const result = await pending;
  expect(result.status).toBe(413);
  expect(JSON.parse(result.body)).toEqual({ error: { code: "IMPORT_BODY_TOO_LARGE" } });
});

it("still reads a response whose headers arrive after a reset of the upload", async () => {
  const { request, response, pending, receive } = connection();
  request.emit("error", Object.assign(new Error("write ECONNRESET"), { code: "ECONNRESET" }));
  receive(); response.end('{"error":{"code":"IMPORT_BODY_TOO_LARGE"}}');
  expect(await pending).toEqual({ status: 413, body: '{"error":{"code":"IMPORT_BODY_TOO_LARGE"}}' });
});

it("fails an incomplete response even after upload EPIPE", async () => {
  const { request, response, pending, receive } = connection();
  const rejected = expect(pending).rejects.toThrow(/response.*aborted/i);
  receive(); response.write('{"error":');
  request.emit("error", Object.assign(new Error("write EPIPE"), { code: "EPIPE" }));
  response.emit("aborted");
  await rejected;
});

it("fails when no response arrives before the deadline", async () => {
  vi.useFakeTimers();
  const { pending, request } = connection();
  const rejected = expect(pending).rejects.toThrow(/timed out/i);
  await vi.advanceTimersByTimeAsync(15_000);
  await rejected;
  expect(request.destroy).toHaveBeenCalled();
});

it.each(["EPIPE", "ECONNRESET"])("fails %s if the connection closes without an HTTP response", async code => {
  const { request, pending } = connection();
  const error = Object.assign(new Error(`write ${code}`), { code });
  const rejected = expect(pending).rejects.toBe(error);
  request.emit("error", error); request.emit("close");
  await rejected;
});

it("fails a connection that closes without any response or write error", async () => {
  const { request, pending } = connection();
  const rejected = expect(pending).rejects.toThrow(/without an HTTP response/);
  request.emit("close");
  await rejected;
});

it("does not hide a response read failure behind an upload reset", async () => {
  const { request, response, pending, receive } = connection();
  const error = new Error("response read failed");
  const rejected = expect(pending).rejects.toBe(error);
  receive(); request.emit("error", Object.assign(new Error("write ECONNRESET"), { code: "ECONNRESET" }));
  response.emit("error", error);
  await rejected;
});

it("does not hide unrelated request failures after response headers", async () => {
  const { request, pending, receive } = connection();
  const error = Object.assign(new Error("I/O failure"), { code: "EIO" });
  const rejected = expect(pending).rejects.toBe(error);
  receive(); request.emit("error", error);
  await rejected;
});

it("avoids losing an early response to a large outstanding upload write", async () => {
  vi.useFakeTimers();
  const request = Object.assign(new EventEmitter(), { flushHeaders: vi.fn(), write: vi.fn(), end: vi.fn(), destroy: vi.fn() });
  transport.request.mockImplementation((_url: URL, _options: RequestOptions, receive: (response: IncomingMessage) => void) => {
    request.write.mockImplementation((chunk: Buffer | string) => {
      queueMicrotask(() => {
        // Model a peer that refuses immediately: a large pending write resets
        // before response parsing, while a bounded write leaves the read side open.
        if (Buffer.byteLength(chunk) > 64 * 1024) {
          request.emit("error", Object.assign(new Error("write EPIPE"), { code: "EPIPE" }));
          request.emit("close");
        } else {
          const response = Object.assign(new PassThrough(), { statusCode: 413 });
          receive(response as unknown as IncomingMessage);
          response.end('{"error":{"code":"IMPORT_BODY_TOO_LARGE"}}');
        }
      });
      return true;
    });
    return request as unknown as ClientRequest;
  });
  const pending = postUpload(new URL("http://127.0.0.1/import"), {
    headers: { "content-length": String(21 * 1024 * 1024) }, chunks: [" ".repeat(21 * 1024 * 1024)],
  });
  await vi.advanceTimersByTimeAsync(UPLOAD_HEADER_GRACE_MS);
  const result = await pending;
  expect(result.status).toBe(413);
  expect(JSON.parse(result.body)).toEqual({ error: { code: "IMPORT_BODY_TOO_LARGE" } });
});

it.each([411, 413])("reads a header-only %s before any body write can reset the unread response", async status => {
  const request = Object.assign(new EventEmitter(), { flushHeaders: vi.fn(), write: vi.fn(), end: vi.fn(), destroy: vi.fn() });
  const body = JSON.stringify({ error: { code: status === 413 ? "IMPORT_BODY_TOO_LARGE" : "IMPORT_LENGTH_REQUIRED" } });
  transport.request.mockImplementation((_url: URL, _options: RequestOptions, receive: (response: IncomingMessage) => void) => {
    const reply = () => {
      const response = Object.assign(new PassThrough(), { statusCode: status });
      receive(response as unknown as IncomingMessage); response.end(body);
    };
    request.flushHeaders.mockImplementation(() => { queueMicrotask(reply); });
    request.write.mockImplementation(() => {
      queueMicrotask(() => {
        // The response is queued but still unread when a concurrent body write
        // fails. Node destroys the read side on close, even for a 64 KiB write.
        request.emit("error", Object.assign(new Error("write EPIPE"), { code: "EPIPE" }));
        request.emit("close"); reply();
      });
      return false;
    });
    return request as unknown as ClientRequest;
  });
  const result = await postUpload(new URL("http://127.0.0.1/import"), {
    headers: { "content-length": String(4 * 1024 * 1024) }, chunks: [" ".repeat(4 * 1024 * 1024)],
  });
  expect(result).toEqual({ status, body });
  expect(request.flushHeaders).toHaveBeenCalledOnce();
  expect(request.write).not.toHaveBeenCalled();
});

it("reads a real peer's immediate 413 and close without sending its multi-MiB body", async () => {
  const http = await vi.importActual<typeof import("node:http")>("node:http");
  transport.request.mockImplementation(http.request);
  let receivedBytes = 0;
  const body = '{"error":{"code":"IMPORT_BODY_TOO_LARGE"}}';
  const server = http.createServer((incoming, response) => {
    incoming.on("data", chunk => { receivedBytes += chunk.length; });
    // Closing an intentionally unread request may abort its read side.
    incoming.on("error", () => {});
    response.writeHead(413, { "content-type": "application/json", "connection": "close" });
    response.end(body, () => incoming.socket.destroy());
  });
  await new Promise<void>(resolve => { server.listen(0, "127.0.0.1", resolve); });
  try {
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Expected a local TCP listener.");
    const content = " ".repeat(4 * 1024 * 1024);
    for (let attempt = 0; attempt < 5; attempt++) {
      expect(await postUpload(new URL(`http://127.0.0.1:${address.port}/import`), {
        headers: { "content-length": String(content.length) }, chunks: [content],
      })).toEqual({ status: 413, body });
    }
    await new Promise<void>(resolve => { setImmediate(resolve); });
    expect(receivedBytes).toBe(0);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => { server.close(error => error ? reject(error) : resolve()); });
  }
});

it.each(['{"content":"valid-prefix"}', '{"content":"incomplete'])("streams the original prefix/body after grace when a peer waits for it: %s", async prefix => {
  vi.useFakeTimers();
  const writes: Buffer[] = [];
  const request = Object.assign(new EventEmitter(), { flushHeaders: vi.fn(), write: vi.fn(), end: vi.fn(), destroy: vi.fn() });
  const body = '{"error":{"code":"IMPORT_LENGTH_REQUIRED"}}';
  transport.request.mockImplementation((_url: URL, _options: RequestOptions, receive: (response: IncomingMessage) => void) => {
    request.write.mockImplementation((bytes: Buffer, callback: (error?: Error) => void) => {
      writes.push(bytes); callback(); return true;
    });
    request.end.mockImplementation(() => {
      const response = Object.assign(new PassThrough(), { statusCode: 411 });
      receive(response as unknown as IncomingMessage); response.end(body);
    });
    return request as unknown as ClientRequest;
  });
  const suffix = " ".repeat(2 * 1024 * 1024);
  const pending = postUpload(new URL("http://127.0.0.1/import"), {
    headers: { "transfer-encoding": "chunked" }, chunks: [prefix, suffix],
  });
  expect(request.flushHeaders).toHaveBeenCalledOnce();
  expect(writes).toEqual([]);
  await vi.advanceTimersByTimeAsync(UPLOAD_HEADER_GRACE_MS - 1);
  expect(writes).toEqual([]);
  await vi.advanceTimersByTimeAsync(1);
  expect(writes[0]?.toString()).toBe(prefix);
  await vi.runAllTimersAsync();
  expect(await pending).toEqual({ status: 411, body });
  expect(Buffer.concat(writes).toString()).toBe(prefix + suffix);
  expect(writes.every(bytes => bytes.length <= 64 * 1024)).toBe(true);
  expect(request.end).toHaveBeenCalledOnce();
});
