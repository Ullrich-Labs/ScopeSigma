import { expect, it, vi } from "vitest";
import { POST as purge } from "@/app/api/admin/projects/[projectId]/purge/route";
vi.mock("@/application/admin-session", () => ({ requireAdminSession: () => ({ assertValid() {}, complete() {} }) }));
import { POST as projects } from "@/app/api/projects/route";
import { POST as baselines } from "@/app/api/projects/[projectId]/baselines/route";
import { POST as editing } from "@/app/api/projects/[projectId]/editing/route";
import { POST as visibility } from "@/app/api/projects/[projectId]/visibility/route";
import { tourPracticeResponse } from "./tour-practice-http";
const id = "00000000-0000-7000-8000-000000000001";
const context = { params: Promise.resolve({ projectId: id }) };
const cases = [
  { name: "purge", cap: 256 * 1024, run: (request: Request) => purge(request, context) },
  { name: "projects", cap: 256 * 1024, run: (request: Request) => projects(request) },
  { name: "baseline", cap: 256 * 1024, run: (request: Request) => baselines(request, context) },
  { name: "visibility", cap: 256 * 1024, run: (request: Request) => visibility(request, context) },
  { name: "tour", cap: 256 * 1024, run: (request: Request) => tourPracticeResponse(request, async () => { throw new Error("must not create"); }) },
];
it.each(cases)("$name rejects oversized streamed JSON with 413", async ({ cap, run }) => {
  const request = new Request("http://localhost/api", { method: "POST", headers: { host: "localhost", "content-type": "application/json",
    "x-scopesigma-actor-key": id, "x-scopesigma-actor-name": "Synthetic" }, body: " ".repeat(cap + 1) });
  const response = await run(request); expect(response.status).toBe(413);
  expect(await response.json()).toMatchObject({ error: { code: "REQUEST_BODY_TOO_LARGE" } });
});

it("editing rejects undeclared streamed JSON over 256 KiB with 411", async () => {
  const request = new Request("http://localhost/api", { method: "POST", headers: { host: "localhost", "content-type": "application/json",
    "x-scopesigma-actor-key": id, "x-scopesigma-actor-name": "Synthetic" }, body: " ".repeat(256 * 1024 + 1) });
  const response = await editing(request, context);
  expect(response.status).toBe(411);
  expect(await response.json()).toMatchObject({ error: { code: "CONTENT_LENGTH_REQUIRED" } });
});
it("editing rejects declared JSON over 20 MiB with 413", async () => {
  const body = " ".repeat(20 * 1024 * 1024 + 1);
  const request = new Request("http://localhost/api", { method: "POST", headers: { host: "localhost", "content-type": "application/json",
    "content-length": String(body.length), "x-scopesigma-actor-key": id, "x-scopesigma-actor-name": "Synthetic" }, body });
  const response = await editing(request, context);
  expect(response.status).toBe(413);
  expect(await response.json()).toMatchObject({ error: { code: "REQUEST_BODY_TOO_LARGE" } });
});
