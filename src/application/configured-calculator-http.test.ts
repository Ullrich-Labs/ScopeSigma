import { describe, expect, it } from "vitest";
import { plcCustomerRequest } from "@/domain/calculators/plc-customer-request";
import { POST } from "@/app/api/calculators/route";
const actor = { "X-ScopeSigma-Actor-Key": "182c60c1-8f86-4566-bf33-c78d6ee08488", "X-ScopeSigma-Actor-Name": "HTTP%20author" };
describe("configured calculator HTTP safeguards before any database write", () => {
  it("rejects a missing actor, foreign origin, invalid definition and oversized streamed body", async () => {
    const request = (body: string, headers: Record<string,string>) => new Request("http://local/api/calculators", { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body });
    expect((await POST(request("{}", {}))).status).toBe(400);
    expect((await POST(request("{}", { ...actor, Origin: "https://foreign.example" }))).status).toBe(403);
    expect((await POST(request('{"action":"create"}', actor))).status).toBe(400);
    expect((await POST(request("x".repeat(262145), actor))).status).toBe(413);
  });
  it("reports malformed numeric definition values as input errors, never server failures", async () => {
    for (const value of ["bad", "NaN", "-1", "1e6", "1,5", "Infinity"]) {
      const definition = structuredClone(plcCustomerRequest); definition.components[0]!.quantity.min = value;
      const response = await POST(new Request("http://local/api/calculators", { method: "POST", headers: { "Content-Type": "application/json", ...actor },
        body: JSON.stringify({ action: "create", requestId: "282c60c1-8f86-4566-bf33-c78d6ee08488", version: "1", definition }) }));
      expect(response.status).toBe(400);
    }
  });

});
