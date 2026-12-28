import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { SelectAllWarnings } from "./select-all-warnings";

const warnings = [{ id: "W7:retire" }, { id: "overlap", rule: "W12" }, { id: "W8:similar" }, { id: "W10:base" }];
function render(acknowledged: string[], excludedRules = ["W7", "W12"]) {
  const onChange = vi.fn(), node = SelectAllWarnings({ warnings, excludedRules, acknowledged, disabled: false, onChange });
  const input = node!.props.children[0].props.children[0];
  const element = { indeterminate: false };
  input.props.ref(element);
  return { onChange, markup: renderToStaticMarkup(node), checked: input.props.checked, indeterminate: element.indeterminate,
    toggle: (checked: boolean) => input.props.onChange({ target: { checked } }) };
}
describe("warning bulk acknowledgement", () => {
  it("leaves W7 and W12 unticked while acknowledging W8 and the other warnings", () => {
    const result = render([]); result.toggle(true);
    expect(result.onChange).toHaveBeenLastCalledWith(["W8:similar", "W10:base"]);
    expect(result.markup).toContain("Select all other warnings");
    expect(result.markup).toContain("Retirement warnings and warnings about older export files need their own tick.");
    expect(result.markup).toContain('aria-describedby="warnings-select-all-note"'); expect(result.markup).toContain('id="warnings-select-all-note"');
    expect(result.checked).toBe(false); expect(result.indeterminate).toBe(false);
  });
  it("counts eligible warnings only, and preserves individual excluded ticks in both directions", () => {
    const partial = render(["W7:retire", "overlap", "W8:similar"]);
    expect(partial.checked).toBe(false); expect(partial.indeterminate).toBe(true);
    partial.toggle(true); expect(partial.onChange).toHaveBeenLastCalledWith(["W7:retire", "overlap", "W8:similar", "W10:base"]);
    partial.toggle(false); expect(partial.onChange).toHaveBeenLastCalledWith(["W7:retire", "overlap"]);
    const allEligible = render(["W8:similar", "W10:base"]);
    expect(allEligible.checked).toBe(true); expect(allEligible.indeterminate).toBe(false);
    expect(render(["W7:retire", "overlap"]).indeterminate).toBe(false);
  });
  it("keeps import behaviour when there are no exclusions", () => {
    const result = render([], []); result.toggle(true);
    expect(result.onChange).toHaveBeenLastCalledWith(warnings.map(w => w.id));
    expect(result.markup).toContain("Select all warnings");
    const all = render(warnings.map(w => w.id), []); all.toggle(false);
    expect(all.onChange).toHaveBeenLastCalledWith([]);
  });
  it("uses rule before the id prefix and hides the control when no eligible warning exists", () => {
    const onChange = vi.fn();
    expect(SelectAllWarnings({ warnings: warnings.slice(0, 2), excludedRules: ["W7", "W12"], acknowledged: [], disabled: false, onChange })).toBeNull();
    expect(SelectAllWarnings({ warnings: [], acknowledged: [], disabled: false, onChange })).toBeNull();
    const node = SelectAllWarnings({ warnings: [{ id: "W7:actually-other", rule: "W8" }], excludedRules: ["W7"], acknowledged: [], disabled: true, onChange });
    expect(renderToStaticMarkup(node)).toContain('disabled=""');
    node!.props.children[0].props.children[0].props.onChange({ target: { checked: true } });
    expect(onChange).toHaveBeenLastCalledWith(["W7:actually-other"]);
  });
});
