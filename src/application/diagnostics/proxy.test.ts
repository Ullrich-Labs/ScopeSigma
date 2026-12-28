import { expect, it } from "vitest";
import { NextRequest } from "next/server";
import { proxy } from "@/proxy";
it("assigns its own request UUID and forwards/returns it even for Host refusals", async () => {
  for (const host of ["localhost", "foreign.invalid"]) {
    const response = await proxy(new NextRequest("http://localhost/api/health", { headers: { host, "X-Request-Id": "untrusted" } }));
    const id = response.headers.get("X-Request-Id");
    expect(id).toMatch(/^[a-f0-9-]{36}$/);
    if (host === "localhost") expect(response.headers.get("x-middleware-request-x-request-id")).toBe(id);
    else expect(response.status).toBe(403);
  }
});
