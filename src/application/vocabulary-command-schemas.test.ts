import { describe, expect, it } from "vitest";
import { editingCommandSchema, parseEditingCommand } from "./editing-command-schemas";
import { editingResponse } from "./editing-http";
import { newUuidV7 } from "@/shared/uuid";
const base = { requestId: newUuidV7(), changeSetId: newUuidV7(), id: newUuidV7(), kind: "TAG", baseRevisionId: null };
describe("vocabulary editing commands", () => {
  it("accepts a never-revised base and trims names", () => expect(editingCommandSchema.parse({ ...base, action: "vocabulary.rename", name: " Robot " })).toMatchObject({ name: "Robot", baseRevisionId: null }));
  it.each(["  ", "a".repeat(201)])("rejects invalid names", name => expect(editingCommandSchema.safeParse({ ...base, action: "vocabulary.rename", name }).success).toBe(false));
  it("returns 422 with a field issue for a bad rename name over HTTP", async () => {
    const response = await editingResponse(async () => parseEditingCommand({ ...base, action: "vocabulary.rename", name: " " }));
    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({ error: { details: { issues: [{ path: ["name"] }] } } });
  });
  it("requires an explicit nullable base and rejects technical changes", () => {
    const { baseRevisionId, ...missing } = base; void baseRevisionId;
    expect(editingCommandSchema.safeParse({ ...missing, action: "vocabulary.retire" }).success).toBe(false);
    expect(editingCommandSchema.safeParse({ ...base, action: "vocabulary.rename", name: "Robot", category: "OTHER" }).success).toBe(false);
  });
});
