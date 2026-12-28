import { describe, expect, it } from "vitest";
import { baselineResponse, validateBaselineWriteRequest } from "@/application/baseline-http";

function request(headers: Record<string, string> = {}) {
  return new Request("http://127.0.0.1:3000/api/projects/example/baselines", {
    method: "POST", headers: { "content-type": "application/json", "X-ScopeSigma-Actor-Key": "1b377cb6-3e49-44e5-a084-a5363288bc53", "X-ScopeSigma-Actor-Name": "Test%20author", ...headers }, body: "{}",
  });
}

describe("baseline browser write boundary", () => {
  it("accepts same-origin browser JSON and origin-less JSON API clients", () => {
    expect(() => validateBaselineWriteRequest(request({ origin: "http://127.0.0.1:3000", "sec-fetch-site": "same-origin" }))).not.toThrow();
    expect(() => validateBaselineWriteRequest(request({ "content-type": "application/json; charset=utf-8" }))).not.toThrow();
    const bound = new Request("http://0.0.0.0:3000/api/projects/example/baselines", { method: "POST",
      headers: { host: "127.0.0.1:3000", origin: "http://127.0.0.1:3000", "content-type": "application/json", "X-ScopeSigma-Actor-Key": "1b377cb6-3e49-44e5-a084-a5363288bc53", "X-ScopeSigma-Actor-Name": "Test%20author", "sec-fetch-site": "same-origin" }, body: "{}" });
    expect(() => validateBaselineWriteRequest(bound)).not.toThrow();
  });
  it("rejects foreign, sibling, opaque and malformed browser origins", () => {
    for (const origin of ["https://other.example", "http://127.0.0.1:3001", "null", "not a URL"]) {
      expect(() => validateBaselineWriteRequest(request({ origin }))).toThrow("Open ScopeΣ directly");
    }
    for (const fetchSite of ["cross-site", "same-site"]) {
      expect(() => validateBaselineWriteRequest(request({ "sec-fetch-site": fetchSite }))).toThrow("Open ScopeΣ directly");
    }
  });
  it("rejects simple cross-origin form/text content types before JSON is parsed", () => {
    for (const contentType of ["text/plain", "application/x-www-form-urlencoded", "multipart/form-data", ""]) {
      expect(() => validateBaselineWriteRequest(request({ "content-type": contentType }))).toThrow("must use JSON");
    }
    const missing = request(); missing.headers.delete("content-type");
    expect(() => validateBaselineWriteRequest(missing)).toThrow("must use JSON");
  });
  it("returns friendly structured errors for rejected browser requests", async () => {
    const forbidden = await baselineResponse(async () => validateBaselineWriteRequest(request({ origin: "https://other.example" })));
    expect(forbidden.status).toBe(403);
    expect(await forbidden.json()).toMatchObject({ error: { code: "BASELINE_ORIGIN_REJECTED", retryable: false } });
    const badContent = await baselineResponse(async () => validateBaselineWriteRequest(request({ "content-type": "text/plain" })));
    expect(badContent.status).toBe(415);
    expect(await badContent.json()).toMatchObject({ error: { code: "BASELINE_JSON_REQUIRED", retryable: false } });
  });
});
