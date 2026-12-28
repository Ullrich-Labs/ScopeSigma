import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { editorKeyAction, Field } from "./editor-modal";
import { NumericInput } from "./numeric-input";

const context = { tag: "INPUT", type: "text", inBody: true, nested: false, busy: false, asking: false, hostReadOnly: false, hasPrimary: true, hasPreview: true };
describe("editor-local keyboard scoping", () => {
  it.each(["text", "search", "number", "email", "url", "tel", "password", ""])("handles eligible %s input", type => {
    expect(editorKeyAction({ key: "Enter" }, { ...context, type })).toBe("save");
    expect(editorKeyAction({ key: "Enter", shiftKey: true }, { ...context, type })).toBe("preview");
  });
  it("leaves native textarea behaviour", () => expect(editorKeyAction({ key: "Enter" }, { ...context, tag: "TEXTAREA" })).toBeNull());
  it.each(["checkbox", "hidden"])("ignores %s input", type => expect(editorKeyAction({ key: "Enter" }, { ...context, type })).toBeNull());
  it.each(["busy", "asking", "hostReadOnly", "nested", "disabled", "readOnly"] as const)("ignores %s state", key => expect(editorKeyAction({ key: "Enter" }, { ...context, [key]: true })).toBeNull());
  it("ignores events outside the body or without a shortcut action", () => {
    expect(editorKeyAction({ key: "Enter" }, { ...context, inBody: false })).toBeNull();
    expect(editorKeyAction({ key: "Enter" }, { ...context, hasPrimary: false, hasPreview: false })).toBeNull();
  });
  it.each([{ isComposing: true }, { keyCode: 229 }, { ctrlKey: true }, { altKey: true }, { metaKey: true }, { defaultPrevented: true }])("ignores composing, modified or already handled events %j", event => {
    expect(editorKeyAction({ key: "Enter", ...event }, context)).toBeNull();
  });
  it("consumes Shift+Enter without preview rather than falling through to native submission", () => {
    expect(editorKeyAction({ key: "Enter", shiftKey: true }, { ...context, hasPreview: false })).toBe("consume");
    expect(editorKeyAction({ key: "Enter", shiftKey: true }, context)).toBe("preview");
  });
});
describe("required marker", () => {
  it("derives required from native and NumericInput children", () => {
    for (const child of [createElement("input", { required: true }), createElement("select", { required: true }), createElement(NumericInput, { required: true, value: "", onValueChange: () => {} })]) {
      const html = renderToStaticMarkup(createElement(Field, { label: "Hours" }, child));
      expect(html).toContain('class="required-marker" aria-hidden="true">*</span>');
      expect(html).toContain("required");
    }
  });
  it("omits optional markers and respects explicit overrides for wrapped controls", () => {
    expect(renderToStaticMarkup(createElement(Field, { label: "Optional" }, createElement("input")))).not.toContain("required-marker");
    expect(renderToStaticMarkup(createElement(Field, { label: "Wrapped", required: true }, createElement("div", null, createElement("input", { required: true }))))).toContain("required-marker");
    expect(renderToStaticMarkup(createElement(Field, { label: "Override", required: false }, createElement("input", { required: true })))).not.toContain("required-marker");
  });
});
