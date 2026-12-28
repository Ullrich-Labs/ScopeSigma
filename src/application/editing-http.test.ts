import { describe, expect, it } from "vitest";
import { editingCommandSchema } from "@/application/editing-command-schemas";
import { editingResponse, validateEditingWriteRequest } from "@/application/editing-http";
import { newUuidV7 } from "@/shared/uuid";
import { ValidationError } from "@/application/errors";
import { calculateVersionedModel, CURRENT_CALCULATOR_VERSION } from "@/domain/calculators/registry";
import { CalculatorInputError } from "@/domain/calculators/types";

const request = (headers: Record<string, string> = {}) => new Request("http://127.0.0.1:3000/api/projects/example/editing", {
  method: "POST", headers: { "content-type": "application/json", "X-ScopeSigma-Actor-Key": "1b377cb6-3e49-44e5-a084-a5363288bc53", "X-ScopeSigma-Actor-Name": "Test%20author", ...headers }, body: "{}",
});

describe("M6 editing HTTP input boundary", () => {
  it("accepts partial scope edits without a title and limits submitted titles to 500 characters", async () => {
    const command = { action: "scope.revise", requestId: newUuidV7(), changeSetId: newUuidV7(), scopeItemId: newUuidV7(), baseRevisionId: newUuidV7() };
    expect(editingCommandSchema.parse({ ...command, patch: { statusCode: "Ready" } })).toMatchObject({ patch: { statusCode: "Ready" } });
    expect(editingCommandSchema.parse({ ...command, patch: { title: "x".repeat(500) } })).toMatchObject({ patch: { title: "x".repeat(500) } });
    const response = await editingResponse(async () => editingCommandSchema.parse({ ...command, patch: { title: "x".repeat(501) } }));
    expect(response.status).toBe(400);
    expect((await response.json()).error.details.issues[0].path).toEqual(["patch", "title"]);
  });
  it("accepts only same-origin browser JSON and reports foreign requests clearly", async () => {
    expect(() => validateEditingWriteRequest(request({ origin: "http://127.0.0.1:3000", "sec-fetch-site": "same-origin" }))).not.toThrow();
    const foreignHeaders: Array<Record<string, string>> = [{ origin: "https://foreign.example" }, { "sec-fetch-site": "same-site" }, { origin: "null" }];
    for (const headers of foreignHeaders) {
      const response = await editingResponse(async () => validateEditingWriteRequest(request(headers)));
      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({ error: {
        code: "EDITING_ORIGIN_REJECTED", retryable: false, message: expect.stringMatching(/^Open .+ directly to preview or save changes\.$/),
      } });
    }
    const response = await editingResponse(async () => validateEditingWriteRequest(request({ "content-type": "text/plain" })));
    expect(response.status).toBe(415);
    expect(await response.json()).toMatchObject({ error: {
      code: "EDITING_JSON_REQUIRED", retryable: false, message: expect.stringMatching(/^Editing requests must use JSON\. Reload .+ and retry\.$/),
    } });
  });

  it("rejects actor spoofing and fabricated outputs at every estimate request boundary", async () => {
    const base = { action: "estimate.revise", requestId: newUuidV7(), changeSetId: newUuidV7(), estimateId: newUuidV7(), baseRevisionId: newUuidV7(), patch: { inputsJson: {} } };
    for (const field of ["expectedEffortHours", "quotedEffortHours", "components", "calculationTraceJson", "warningsJson", "overrideSummary"]) {
      const response = await editingResponse(async () => editingCommandSchema.parse({ ...base, patch: { ...base.patch, [field]: "999" } }));
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ error: { code: "INVALID_REQUEST", details: { issues: [{ path: ["patch"] }] } } });
    }
    expect(() => editingCommandSchema.parse({ ...base, actor: { userId: newUuidV7(), assurance: "LOCAL_UNVERIFIED" } })).toThrow();
    const allocation = { allocationTargetKey: "EXPECTED_TOTAL", phaseId: newUuidV7(), phaseRevisionId: newUuidV7(), hours: "4", sortOrder: 0, resolvedHours: "999" };
    expect(() => editingCommandSchema.parse({ ...base, patch: { allocations: [allocation] } })).toThrow();
  });

  it("returns field locations for invalid dates and quantities and hides unexpected internals", async () => {
    const bad = { action: "phase.create", requestId: newUuidV7(), changeSetId: newUuidV7(), values: {
      parentPhaseId: null, phaseCode: null, name: "Planning", sortOrder: 0, startDate: "2026-02-30", finishDate: null,
      workingDurationMinutes: "-1", calendarName: null, notes: null,
    } };
    const response = await editingResponse(async () => editingCommandSchema.parse(bad));
    const body = await response.json();
    expect(response.status).toBe(400);
    expect(body.error.details.issues.map((issue: { path: string[] }) => issue.path.join("."))).toEqual(expect.arrayContaining(["values.startDate", "values.workingDurationMinutes"]));
    const unexpected = await editingResponse(async () => { throw new Error("postgres://secret/password"); });
    expect(unexpected.status).toBe(500);
    expect(await unexpected.text()).not.toContain("secret");
    const unavailable = await editingResponse(async () => { throw Object.assign(new Error("postgres://secret/password"), { code: "ECONNREFUSED" }); });
    expect([unavailable.status, (await unavailable.json()).error]).toEqual([503, expect.objectContaining({ code: "EDITING_UNAVAILABLE", retryable: true })]);
  });

  it("preserves create/revise allocation paths, including numeric row indexes", async () => {
    const allocations = ["4", "bad"].map((hours, sortOrder) => ({ allocationTargetKey: "direct_hours/direct_effort",
      phaseId: newUuidV7(), phaseRevisionId: newUuidV7(), hours, sortOrder }));
    for (const nesting of ["values", "patch"] as const) {
      const command = nesting === "values"
        ? { action: "estimate.create", scopeItemId: newUuidV7(), values: { modelVersionId: newUuidV7(), inputsJson: {}, lookupSetVersionIds: [], allocations } }
        : { action: "estimate.revise", estimateId: newUuidV7(), baseRevisionId: newUuidV7(), patch: { allocations } };
      const response = await editingResponse(async () => editingCommandSchema.parse({ ...command, requestId: newUuidV7(), changeSetId: newUuidV7() }));
      expect(response.status).toBe(400);
      expect((await response.json()).error.details.issues).toEqual([{ path: [nesting, "allocations", 1, "hours"], message: "Use a non-negative decimal with at most 6 places." }]);
    }
  });

  it("preserves calculator-relative nested paths and keeps pathless database failures general", async () => {
    const response = await editingResponse(async () => {
      try { return calculateVersionedModel("legacy_psp", CURRENT_CALCULATOR_VERSION, {
        workPackageType: "Programming logic (per module/sequence)", sizeOrDirectHours: "M", commercialMode: "EFFORT_DRIVEN",
        selectedEffortOverride: { hours: "bad", reason: "", sourceFormula: null },
      }); }
      catch (error) {
        if (error instanceof CalculatorInputError) throw new ValidationError(error.message, { calculationCode: error.code, ...error.details });
        throw error;
      }
    });
    expect(response.status).toBe(422);
    const failure = (await response.json()).error;
    expect(failure.details.calculationCode).toBe("INVALID_INPUT");
    expect(failure.details.issues.map((issue: { path: string[] }) => issue.path)).toEqual([
      ["selectedEffortOverride", "hours"], ["selectedEffortOverride", "reason"],
    ]);
    const databaseFailure = await editingResponse(async () => { throw { cause: { code: "23514", detail: "private database detail" } }; });
    expect(databaseFailure.status).toBe(422);
    expect((await databaseFailure.json()).error.details).toBeUndefined();
  });
});
