import { describe, expect, it } from "vitest";
import { projectSetupValuesSchema } from "./project-setup-schemas";
import { projectCreateSchema } from "./project-create-http";
import { normalizeControlledName } from "@/domain/project-vocabulary";
const empty = { tags: [], dimensions: [], dimensionValues: [], resourceTypes: [] };
describe("project setup validation", () => {
  it("requires exactly one dimension reference", () => {
    const value = { key: "line", label: "Line" };
    for (const reference of [{}, { dimensionId: crypto.randomUUID(), newDimensionIndex: 0 }]) expect(projectSetupValuesSchema.safeParse({ ...empty, dimensionValues: [{ ...value, ...reference }] }).success).toBe(false);
    for (const reference of [{ dimensionId: crypto.randomUUID() }, { newDimensionIndex: 0 }]) expect(projectSetupValuesSchema.parse({ ...empty, dimensionValues: [{ ...value, ...reference }] }).dimensionValues).toHaveLength(1);
  });
  it("limits the total across all lists to 1..200", () => {
    expect(projectSetupValuesSchema.safeParse(empty).success).toBe(false);
    const tags = Array.from({ length: 199 }, (_, i) => ({ category: "FEATURE", name: String(i) }));
    const dimensions = [{ key: "machine", name: "Machine", isMultiValue: false }];
    expect(projectSetupValuesSchema.safeParse({ ...empty, tags, dimensions }).success).toBe(true);
    expect(projectSetupValuesSchema.safeParse({ ...empty, tags, dimensions, resourceTypes: [{ key: "plc", name: "PLC" }] }).success).toBe(false);
  });
  it.each(["a\n", "a\u0000", "a\u202e", "a\u2028"])("rejects controls before trimming %j", name => {
    expect(projectSetupValuesSchema.safeParse({ ...empty, tags: [{ category: "FEATURE", name }] }).success).toBe(false);
    expect(projectCreateSchema.safeParse({ requestId: crypto.randomUUID(), code: name, name: "Project" }).success).toBe(false);
  });
  it("trims input, enforces lengths and rejects unexpected fields", () => {
    expect(projectCreateSchema.parse({ requestId: crypto.randomUUID(), code: " CODE ", name: " Project " })).toMatchObject({ code: "CODE", name: "Project" });
    for (const patch of [{ extra: true }, { code: "x".repeat(101) }, { name: "x".repeat(301) }]) expect(projectCreateSchema.safeParse({ requestId: crypto.randomUUID(), code: "CODE", name: "Project", ...patch }).success).toBe(false);
    expect(projectSetupValuesSchema.safeParse({ ...empty, resourceTypes: [{ key: "x".repeat(101), name: "Resource" }] }).success).toBe(false);
  });
  it("compares NFKC, case and collapsed whitespace without changing stored text", () => {
    expect(normalizeControlledName("  ＭＡＣＨＩＮＥ   Line  ")).toBe("machine line");
    expect(normalizeControlledName("Café\u00a0\u00a0A")).toBe(normalizeControlledName("CAFE\u0301 A"));
    const parsed = projectSetupValuesSchema.parse({ ...empty, tags: [{ category: "FEATURE", name: "Machine   Line" }] });
    expect(parsed.tags[0]!.name).toBe("Machine   Line");
  });
});
