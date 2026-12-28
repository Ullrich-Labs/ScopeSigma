import { afterEach, describe, expect, it, vi } from "vitest";
import { assertActorPresent, diagnosticActor, requestActor } from "./request-actor";
import { baselineResponse, validateBaselineWriteRequest } from "./baseline-http";
import { editingResponse, validateEditingWriteRequest } from "./editing-http";
import { ProjectService } from "./project-service";
import type { ScopeSigmaDatabase } from "@/db/client";

const key = "1b377cb6-3e49-44e5-a084-a5363288bc53";
const request = (headers: Record<string, string> = {}) => new Request("http://localhost/api/projects/p/editing", {
  method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: "{}",
});
const headers = (name: string) => ({ "X-ScopeSigma-Actor-Key": key, "X-ScopeSigma-Actor-Name": encodeURIComponent(name) });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

describe("required browser attribution", () => {
  it("rejects missing actors even when server actor environment values exist", async () => {
    vi.stubEnv("LOCAL_ACTOR_ID", "fallback-key"); vi.stubEnv("LOCAL_ACTOR_NAME", "Fallback name");
    const ensure = vi.spyOn(ProjectService.prototype, "ensureLocalUser");
    expect(() => assertActorPresent(request())).toThrow("Set Your name");
    for (const respond of [baselineResponse, editingResponse]) {
      const response = await respond(() => requestActor({} as ScopeSigmaDatabase, request()));
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ error: { code: "INVALID_ACTOR", message: expect.stringContaining("Set Your name") } });
    }
    expect(ensure).not.toHaveBeenCalled();
  });
  it("decodes UTF-8, trims the name, and resolves a browser key without changing assurance", async () => {
    const ensure = vi.spyOn(ProjectService.prototype, "ensureLocalUser").mockResolvedValue({ userId: key });
    const input = request(headers("  Zoë 工程  "));
    expect(diagnosticActor(input)).toEqual({ actor_key: key, actor_name: "Zoë 工程" });
    expect(await requestActor({} as ScopeSigmaDatabase, input)).toMatchObject({ userId: key, assurance: "LOCAL_UNVERIFIED" });
    expect(ensure).toHaveBeenCalledExactlyOnceWith({ externalKey: `browser:${key}`, name: "Zoë 工程" });
  });
  it.each<Record<string, string>>([
    { "X-ScopeSigma-Actor-Key": key }, { "X-ScopeSigma-Actor-Name": "Name" },
    { ...headers("Name"), "X-ScopeSigma-Actor-Key": "not-a-uuid" },
    headers(""), headers("   "), headers("a".repeat(81)), headers("\nName"), headers("a\u007fb"), headers("a\u0085b"),
    headers("Bob\u202Eecila"), headers("Ann\u2028"),
    { ...headers("Name"), "X-ScopeSigma-Actor-Name": "%ZZ" },
    { ...headers("Name"), "X-ScopeSigma-Actor-Name": "%C0%AF" },
  ])("rejects invalid or incomplete headers with field errors before any write: %j", async supplied => {
    const ensure = vi.spyOn(ProjectService.prototype, "ensureLocalUser");
    for (const respond of [baselineResponse, editingResponse]) {
      const response = await respond(() => requestActor({} as ScopeSigmaDatabase, request(supplied)));
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ error: { code: "INVALID_ACTOR", details: { issues: [
        { path: [expect.stringMatching(/^X-ScopeSigma-Actor-(Key|Name)$/)], message: expect.any(String) },
      ] } } });
    }
    expect(ensure).not.toHaveBeenCalled();
    expect(() => validateBaselineWriteRequest(request(supplied))).toThrow("Set Your name");
    expect(() => validateEditingWriteRequest(request(supplied))).toThrow("Set Your name");
  });
  it("normalizes names to NFC so equal-looking names share one form", () => {
    expect(diagnosticActor(request(headers("Zoe\u0308")))?.actor_name).toBe("Zo\u00eb");
  });
  it("accepts an 80-character name", () => {
    expect(diagnosticActor(request(headers("a".repeat(80))))?.actor_name).toHaveLength(80);
  });
});
