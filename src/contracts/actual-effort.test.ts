import { describe, expect, it } from "vitest";
import { actualEffortSchema } from "./actual-effort";
import { transferScopeItemSchema, parseProjectTransferDocument } from "./project-transfer";
import { transferFixture } from "@/domain/project-transfer/fixtures";
describe("actual effort decimal contract", () => {
  it.each([null, "0", "12.5", "999999999999.123456"])("accepts %s", value => expect(actualEffortSchema.safeParse(value).success).toBe(true));
  it.each(["", "-1", "+1", "1e2", " 1", "1 ", "1,5", "1.1234567", "1000000000000", 1])("rejects %s without coercion", value => expect(actualEffortSchema.safeParse(value).success).toBe(false));
  it("rejects actual effort on groups including zero", () => {
    expect(transferScopeItemSchema.safeParse({ type: "GROUP", ref: "root", title: "Root", actualEffortHours: "0" }).success).toBe(false);
  });
  it("still reads format 1.1 without inventing actual hours", () => {
    const result = parseProjectTransferDocument({ ...transferFixture(), formatVersion: "1.1" });
    expect(result).toMatchObject({ success: true, sourceFormatVersion: "1.1" });
  });
});
