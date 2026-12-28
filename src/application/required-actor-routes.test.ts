import { describe, expect, it, vi } from "vitest";
import { READ_ONLY_POST_ROUTES, allRouteMethods } from "./auth/access-route-fixtures";
import * as database from "@/db/client";

describe("HTTP actor requirement", () => {
  it("rejects a blank actor name on every project-writing route before accessing the database", async () => {
    const projectId = "1b377cb6-3e49-44e5-a084-a5363288bc53";
    const headers = { "Content-Type": "application/json", "X-ScopeSigma-Actor-Key": projectId, "X-ScopeSigma-Actor-Name": "%20%20" };
    const connect = vi.spyOn(database, "getDatabase");
    try {
      for (const { file, path } of allRouteMethods().filter(row => row.method === "POST" && /^\/api\/(projects|tour)\b/.test(row.path) && !READ_ONLY_POST_ROUTES.has(row.path))) {
        const { POST: post } = await import(/* @vite-ignore */ "../../src/app/" + file);
        expect(post, path).toBeTypeOf("function");
        const request = new Request("http://localhost/api/test", { method: "POST", headers, body: "{}" });
        const response = await post(request, { params: Promise.resolve({ projectId }) });
        const entraOnly = path.startsWith("/api/projects/[projectId]/access");
        expect(response.status, path).toBe(entraOnly ? 404 : 400);
        if (entraOnly) continue;
        expect(await response.json()).toMatchObject({ error: { code: "INVALID_ACTOR", message: expect.stringContaining("Set Your name") } });
      }
      expect(connect).not.toHaveBeenCalled();
    } finally { connect.mockRestore(); }
  });
});
