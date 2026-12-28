import { beforeEach, describe, expect, it, vi } from "vitest";
import { NotFoundError, ValidationError } from "@/application/errors";

const { snapshot, getDatabase } = vi.hoisted(() => ({ snapshot: vi.fn(), getDatabase: vi.fn(() => ({})) }));
vi.mock("@/db/client", () => ({ getDatabase }));
vi.mock("@/application/project-plan-queries", () => ({
  ProjectPlanQueries: class { snapshot = snapshot; },
}));
import { GET } from "@/app/api/projects/[projectId]/plan/route";

const projectId = "019d835e-1000-7000-8000-000000000001";
const read = (query = "", id = projectId) => GET(new Request(`http://local/api/projects/${id}/plan${query}`), { params: Promise.resolve({ projectId: id }) });

describe("read-only project plan GET", () => {
  beforeEach(() => { vi.clearAllMocks(); });
  it("serializes the query result without caching and forwards the pinned sequence", async () => {
    const plan = { project: { id: projectId }, sequence: 4, phases: [] };
    snapshot.mockResolvedValue(plan);
    const result = await read("?sequence=4");
    expect(result.status).toBe(200); expect(await result.json()).toEqual(plan);
    expect(result.headers.get("cache-control")).toBe("no-store");
    expect(snapshot).toHaveBeenCalledWith(projectId, 4);
    await read(); expect(snapshot).toHaveBeenLastCalledWith(projectId, undefined);
  });
  it("rejects malformed project IDs and sequences before querying", async () => {
    for (const query of ["?sequence=-1", "?sequence=1.5", "?sequence=1&sequence=2", "?sequence=9007199254740992"]) {
      expect((await read(query)).status).toBe(400);
    }
    expect((await read("", "bad-id")).status).toBe(400);
    expect(snapshot).not.toHaveBeenCalled();
    expect(getDatabase).not.toHaveBeenCalled();
  });
  it("keeps not-found and out-of-range responses and conceals database failures", async () => {
    snapshot.mockRejectedValueOnce(new NotFoundError("Project was not found."));
    expect((await read()).status).toBe(404);
    snapshot.mockRejectedValueOnce(new ValidationError("Requested project sequence is outside the committed range."));
    expect((await read("?sequence=100")).status).toBe(422);
    snapshot.mockRejectedValueOnce(new Error("private SQL credentials"));
    const unexpected = await read();
    expect(unexpected.status).toBe(500); expect(await unexpected.text()).not.toContain("credentials");
    snapshot.mockRejectedValueOnce(Object.assign(new Error("private SQL credentials"), { code: "08006" }));
    const unavailable = await read();
    expect(unavailable.status).toBe(503); expect(await unavailable.text()).not.toContain("credentials");
  });
});
