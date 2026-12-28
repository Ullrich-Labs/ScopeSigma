import { describe, expect, it, vi } from "vitest";
import { tourPracticeResponse } from "@/application/tour-practice-http";

const request = (body: string, headers: Record<string, string> = {}) => new Request("http://localhost:3000/api/tour/practice-projects", {
  method: "POST", headers: { "Content-Type": "application/json", "X-ScopeSigma-Actor-Key": "1b377cb6-3e49-44e5-a084-a5363288bc53", "X-ScopeSigma-Actor-Name": "Test%20author", ...headers }, body,
});
describe("tour practice HTTP boundary", () => {
  it("accepts only the empty JSON object and serializes a fresh project without caching", async () => {
    const create = vi.fn(async () => ({ projectId: "synthetic-id", code: "TOUR-20261014-180000" }));
    const result = await tourPracticeResponse(request("{}"), create);
    expect(result.status).toBe(200); expect(result.headers.get("Cache-Control")).toBe("no-store");
    expect(await result.json()).toEqual(await create.mock.results[0]!.value);
    expect(create).toHaveBeenCalledTimes(1);
  });
  it("rejects malformed/extra input and foreign browser writes before creation", async () => {
    const create = vi.fn();
    for (const body of ["", "{", "null", "[]", '{"code":"REAL"}']) expect((await tourPracticeResponse(request(body), create)).status).toBe(400);
    expect((await tourPracticeResponse(request("{}", { Origin: "https://foreign.example" }), create)).status).toBe(403);
    expect((await tourPracticeResponse(request("{}", { "Content-Type": "text/plain" }), create)).status).toBe(415);
    expect((await tourPracticeResponse(request("{}", { "X-ScopeSigma-Actor-Key": "not-a-uuid" }), create)).status).toBe(400);
    expect(create).not.toHaveBeenCalled();
  });
});
