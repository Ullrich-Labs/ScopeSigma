import { describe, expect, it } from "vitest";
import { customerReportPageParameters } from "./baseline-comparison-parameters";

const base = {
  a: "019a0000-0000-7000-8000-000000000001",
  b: "019a0000-0000-7000-8000-000000000002",
};

describe("customer report content parameters", () => {
  it.each([undefined, ""])("includes all content with hide=%s", hide => {
    expect(customerReportPageParameters.parse({ ...base, hide })).toMatchObject({
      hide: "",
      sections: ["answer", "notes", "drivers", "where", "tables", "trend", "groups"],
    });
  });

  it.each(["unknown", "notes,notes", ["notes", "tables"]])("rejects ambiguous or unknown exclusions (%j)", hide => {
    expect(customerReportPageParameters.safeParse({ ...base, hide }).success).toBe(false);
  });

  it("preserves a form selection through the short address", () => {
    const { hide, sections } = customerReportPageParameters.parse({ ...base, pick: "1", show: ["answer", "tables"] });
    expect(hide).toBe("notes,drivers,where,trend,groups");
    const address = new URLSearchParams({ ...base, hide });
    expect(customerReportPageParameters.parse(Object.fromEntries(address)).sections).toEqual(sections);
    expect(sections).toEqual(["answer", "tables"]);
  });

  it("allows clearing every tick", () => {
    expect(customerReportPageParameters.parse({ ...base, pick: "1" }).sections).toEqual([]);
  });
});
