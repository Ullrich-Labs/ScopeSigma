import { describe, expect, it } from "vitest";
import { clampColumnWidth, parseColumnWidths, pinnedColumns } from "./column-widths";

describe("column width preferences", () => {
  it("accepts known finite numeric widths and clamps both bounds", () => {
    expect(parseColumnWidths('{"code":2,"title":900,"hours":123.5,"unknown":200,"quoted":"150","status":null}',
      ["code", "title", "hours", "quoted", "status"])).toEqual({ code: 56, title: 800, hours: 123.5 });
    expect(clampColumnWidth(56)).toBe(56);
    expect(clampColumnWidth(800)).toBe(800);
  });
  it.each([null, "broken", "[]", "42", '{"hours":1e999}'])("ignores malformed or unusable storage: %s", raw => {
    expect(parseColumnWidths(raw, ["hours"])).toEqual({});
  });
  it("ignores inherited and unknown keys, retaining known hidden review columns", () => {
    expect(parseColumnWidths('{"result:expectedEffortHours":144,"input:directEffortHours":160,"constructor":100}',
      ["result:expectedEffortHours", "input:directEffortHours", "title"])).toEqual({ "result:expectedEffortHours": 144, "input:directEffortHours": 160 });
    expect(parseColumnWidths('{}', ["toString"])).toEqual({});
  });
  it("keeps every finite stored width when merging before a save", () => {
    expect(parseColumnWidths('{"input:legacyOnly":300,"code":2,"bad":"x"}', null)).toEqual({ "input:legacyOnly": 300, code: 56 });
  });
});

describe("pinned grid columns", () => {
  it("keeps Outline and title pinned while 160 px stay scrollable", () => {
    expect(pinnedColumns(112, 348, null)).toBe("code-title");
    expect(pinnedColumns(112, 348, 620)).toBe("code-title");
    expect(pinnedColumns(112, 348, 619)).toBe("code");
  });
  it("unpins the title, then everything, for enlarged saved widths beside the pane", () => {
    expect(pinnedColumns(300, 800, 834)).toBe("code");
    expect(pinnedColumns(300, 800, 459)).toBe("none");
  });
});
