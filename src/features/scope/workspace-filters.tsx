"use client";
import { recordAction } from "@/features/diagnostics/capture";
import { ChevronDown, Funnel, ListFilter, X } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import { checklistSelection, filterKeys, staleTokens, type FilterChoice, type FilterKey, type FilterOptions, type WorkspaceFilters } from "@/domain/workspace/project-view";
import { AppMenu, MenuItem } from "@/features/shell/app-menu";

/**
 * Multi-select Excel-style filters (D-137 / ADR-075 §6–§7): Filters ▾ in the grid toolbar lists every filter on Scope
 * and Estimates, header funnels on matching Scope columns are shortcuts to the same checklists, and active filters
 * show as editable, removable chips. Filters are client-side view state; they never close the pane or the editor and
 * are not guarded.
 */
export const filterLabels: Readonly<Record<FilterKey, string>> = {
  estimate: "Estimate", validation: "Validation", discipline: "Department/Expertise", contractType: "Contract type", machine: "Machine", resource: "Resources",
  phase: "Phase (allocations or resources)", feature: "Features", status: "Status",
};
/** Toolbar and chip order follows the Scope grid's column order. */
export const filterOrder: readonly FilterKey[] = ["estimate", "validation", "discipline", "contractType", "machine", "resource", "phase", "feature", "status"];
/** Scope grid columns that carry a header funnel. */
export const columnFilterKeys: Readonly<Partial<Record<string, FilterKey>>> = {
  type: "estimate", validation: "validation", discipline: "discipline", contractType: "contractType", machine: "machine", resource: "resource", phases: "phase", tags: "feature", status: "status",
};
const filterNotes: Partial<Record<FilterKey, string>> = {
  estimate: "None shows work packages without an estimate. Direct shows work packages with a saved estimate from any calculator (including Legacy PSP).",
  phase: "Matches items with allocated hours or resource requirements in the selected phases. Expected hours, group sums and FTE demand count only the selected phases; resource-only matches contribute 0 h.",
};
export const activeCount = (filters: WorkspaceFilters) => filterKeys.filter(key => filters[key].length > 0).length;
export const filterTriggerName = (key: FilterKey, selected: number) => `Filter ${filterLabels[key]}${selected ? ` (${selected} active)` : ""}`;

/**
 * An open checklist: which filter and the element it is anchored to (focus returns there). `toggles` marks an anchor
 * whose own press closes the checklist (a funnel or chip); a press on the Filters ▾ trigger opens its menu instead.
 */
export interface OpenFilter { key: FilterKey; anchor: HTMLElement; toggles: boolean }

/** Labels a selected token: offered labels, else the label it had when it was last offered, else a placeholder. */
export type TokenLabel = (key: FilterKey, token: string) => string;
const remember = (memory: ReadonlyMap<string, string>, options: FilterOptions) =>
  new Map([...memory, ...filterKeys.flatMap(key => options[key].map(choice => [`${key}|${choice.token}`, choice.label] as const))]);
export function useTokenLabels(options: FilterOptions): TokenLabel {
  // Remember every offered label, so a token that a refresh made stale keeps a readable chip.
  const [memory, setMemory] = useState(() => remember(new Map(), options));
  const [seen, setSeen] = useState(options);
  if (seen !== options) { setSeen(options); setMemory(remember(memory, options)); }
  return (key, token) => options[key].find(choice => choice.token === token)?.label ?? memory.get(`${key}|${token}`) ?? "Unavailable value";
}
export function chipText(key: FilterKey, selected: readonly string[], options: FilterOptions, label: TokenLabel) {
  const stale = new Set(staleTokens(selected, options[key]));
  return `${filterLabels[key]}: ${selected.map(token => stale.has(token) ? `${label(key, token)} (not in project)` : label(key, token)).join(", ")}`;
}

/**
 * The checklist panel: a non-modal dialog in the top layer (native Popover API), anchored below its trigger. It holds
 * (Select all), every offered value, any selected value no longer offered, and Cancel → Apply. Opening focuses
 * (Select all); Tab stays inside the panel; Escape, Cancel, a press outside or Apply close it and return focus to
 * the trigger (the caller's `onClose`).
 */
export function FilterPanel({ open, options, selected, label, onApply, onClose }: {
  open: OpenFilter; options: readonly FilterChoice[]; selected: readonly string[]; label: TokenLabel;
  onApply: (tokens: readonly string[]) => void; onClose: (returnFocus: boolean) => void;
}) {
  const { key, anchor, toggles } = open;
  const headingId = useId();
  const panel = useRef<HTMLDivElement>(null);
  const stale = useMemo(() => staleTokens(selected, options), [selected, options]);
  const choices = useMemo(() => [...options, ...stale.map(token => ({ token, label: `${label(key, token)} (not in project)` }))], [options, stale, key, label]);
  // An unfiltered column shows every value checked (ADR-075 §6).
  const [checked, setChecked] = useState<ReadonlySet<string>>(() => new Set(selected.length ? selected : options.map(choice => choice.token)));
  const all = choices.every(choice => checked.has(choice.token)), none = checked.size === 0;
  const selection = checklistSelection(choices.filter(choice => checked.has(choice.token)).map(choice => choice.token), options);
  const apply = () => { if (selection) {recordAction("filter.changed");onApply(selection); } };
  const selectAll = useRef<HTMLInputElement>(null);
  useEffect(() => { if (selectAll.current) selectAll.current.indeterminate = !all && !none; }, [all, none]);
  // The latest onClose, without re-running the open effect (which places the panel and focuses Select all).
  const close = useRef(onClose);
  useLayoutEffect(() => { close.current = onClose; });
  useLayoutEffect(() => {
    const element = panel.current;
    if (!element) return;
    // The Popover API is required (baseline in every supported browser); there is no non-top-layer fallback.
    element.showPopover();
    const place = () => {
      const box = anchor.getBoundingClientRect(), edge = 8, width = element.offsetWidth, height = element.offsetHeight;
      element.style.left = `${Math.max(edge, Math.min(box.left, innerWidth - width - edge))}px`;
      const below = box.bottom + 4;
      element.style.top = `${below + height <= innerHeight - edge ? below : Math.max(edge, box.top - height - 4)}px`;
    };
    place();
    selectAll.current?.focus({ preventScroll: true });
    // The innermost layer handles Escape first (ADR-075 §5.4): window capture runs before the tour's handler. It acts
    // only while focus is inside the checklist; focus that left it has already closed it.
    const escape = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape" || !element.contains(document.activeElement)) return;
      event.preventDefault(); event.stopImmediatePropagation(); close.current(true);
    };
    const outside = (event: PointerEvent) => {
      // A press elsewhere closes without moving focus away from what was pressed.
      if (event.target instanceof Node && !element.contains(event.target) && !(toggles && anchor.contains(event.target))) close.current(false);
    };
    window.addEventListener("resize", place);
    document.addEventListener("scroll", place, true);
    window.addEventListener("keydown", escape, true);
    document.addEventListener("pointerdown", outside, true);
    return () => {
      if (element.matches(":popover-open")) element.hidePopover();
      window.removeEventListener("resize", place);
      document.removeEventListener("scroll", place, true);
      window.removeEventListener("keydown", escape, true);
      document.removeEventListener("pointerdown", outside, true);
    };
  }, [anchor, toggles]);
  const keyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const focusable = [...(panel.current?.querySelectorAll<HTMLElement>("input, button:not(:disabled)") ?? [])];
    const index = focusable.indexOf(document.activeElement as HTMLElement);
    if (event.key === "Tab" && focusable.length) {
      // Focus stays in the open checklist; Escape or Cancel leaves it.
      const last = focusable.length - 1;
      if (event.shiftKey && index <= 0) { event.preventDefault(); focusable[last]!.focus(); }
      else if (!event.shiftKey && index === last) { event.preventDefault(); focusable[0]!.focus(); }
      return;
    }
    if (!(event.target instanceof HTMLInputElement)) return;
    const boxes = focusable.filter(element => element instanceof HTMLInputElement), at = boxes.indexOf(event.target);
    if (event.key === "ArrowDown" || event.key === "ArrowUp") { event.preventDefault(); boxes[Math.max(0, Math.min(boxes.length - 1, at + (event.key === "ArrowDown" ? 1 : -1)))]?.focus(); }
    // Enter on a checkbox applies, as OK does in a spreadsheet filter.
    if (event.key === "Enter") { event.preventDefault(); apply(); }
  };
  const toggle = (token: string) => setChecked(current => { const next = new Set(current); if (next.has(token)) next.delete(token); else next.add(token); return next; });
  // Focus moved elsewhere (F6, a pointer on another control) closes the checklist without a change and without
  // moving focus back; a blur without a new focus target (window switch) keeps it open.
  return <div ref={panel} id="filter-panel" className="filter-panel" popover="manual" role="dialog" data-navigation-form="text" aria-labelledby={headingId} onKeyDown={keyDown}
    onBlur={event => { if (event.relatedTarget instanceof Node && !event.currentTarget.contains(event.relatedTarget)) close.current(false); }}>
    <h2 id={headingId} className="filter-panel__heading"><span className="sr-only">Filter </span>{filterLabels[key]}</h2>
    {filterNotes[key] ? <p className="filter-panel__note">{filterNotes[key]}</p> : null}
    <label className="filter-panel__option filter-panel__all"><input ref={selectAll} type="checkbox" checked={all} onChange={() => setChecked(all ? new Set() : new Set(choices.map(choice => choice.token)))} />(Select all)</label>
    <div className="filter-panel__list" role="group" aria-label={`${filterLabels[key]} values`}>
      {choices.map(choice => <label key={choice.token} className={`filter-panel__option${stale.includes(choice.token) ? " is-stale" : ""}`}>
        <input type="checkbox" checked={checked.has(choice.token)} onChange={() => toggle(choice.token)} />{choice.label}</label>)}
    </div>
    {/* The live region stays in the DOM; only its text changes, so the message is announced. */}
    <p className="filter-panel__hint" role="status">{none ? "Select at least one value." : ""}</p>
    <div className="filter-panel__footer">
      <button type="button" className="tool-button" onClick={() => onClose(true)}>Cancel</button>
      <button type="button" className="tool-button primary-action" disabled={!selection} onClick={apply}>Apply</button>
    </div>
  </div>;
}

/** Filters ▾: every shared filter, on Scope and Estimates alike, with its selected-value count. */
export function FiltersMenu({ filters, triggerRef, onOpen }: {
  filters: WorkspaceFilters; triggerRef: RefObject<HTMLButtonElement | null>;
  onOpen: (key: FilterKey, anchor: HTMLElement) => void;
}) {
  const active = activeCount(filters);
  return <AppMenu label="Filters" triggerLabel={active ? `Filters (${active} active)` : "Filters"} triggerRef={triggerRef} className="filters-menu"
    triggerClassName={`tool-button${active ? " has-active-filters" : ""}`}
    triggerContent={<><ListFilter size={14} aria-hidden="true" />Filters{active ? <span className="filter-count" data-count={active} aria-hidden="true" /> : null}<ChevronDown size={13} aria-hidden="true" /></>}>
    {filterOrder.map(key => <MenuItem key={key} aria-haspopup="dialog"
      onSelect={() => { if (triggerRef.current) onOpen(key, triggerRef.current); }}>
      <span className="app-menu__icon"><Funnel size={13} aria-hidden="true" /></span><span className="filters-menu__label">{filterLabels[key]}</span>
      {filters[key].length ? <span className="filters-menu__count">{filters[key].length} selected</span> : null}</MenuItem>)}
  </AppMenu>;
}

/**
 * Active filters as chips ("Department/Expertise: Software, Testing"): the chip edits its checklist, × removes the filter.
 * Clear all removes every column filter; search has its own clear button.
 */
export function FilterChips({ filters, options, label, openKey, emptyHint, onEdit, onRemove, onClearAll }: {
  filters: WorkspaceFilters; options: FilterOptions; label: TokenLabel; openKey: FilterKey | null; emptyHint: string;
  onEdit: (key: FilterKey, anchor: HTMLElement) => void; onRemove: (key: FilterKey, from: HTMLElement) => void; onClearAll: () => void;
}) {
  const active = filterOrder.filter(key => filters[key].length > 0);
  // The hint never shows a fragment: the full text, else "No filters.", else nothing (container queries in CSS).
  if (!active.length) return <p className="filter-chips filter-chips--empty" data-hint={emptyHint.length > 36 ? "long" : "short"}>
    <span className="filter-hint__full">{emptyHint}</span><span className="filter-hint__short">No filters.</span></p>;
  return <div className="filter-chips" role="group" aria-label="Active filters"><div className="filter-chips__list">
    {active.map(key => {
      const text = chipText(key, filters[key], options, label), stale = staleTokens(filters[key], options[key]).length > 0;
      return <span key={key} className={`filter-chip${stale ? " is-stale" : ""}`} data-filter-key={key}>
        <button type="button" className="filter-chip__edit" title={text} aria-label={`Edit filter ${text}`} aria-haspopup="dialog" aria-expanded={openKey === key}
          aria-controls={openKey === key ? "filter-panel" : undefined} onClick={event => onEdit(key, event.currentTarget)}>{text}</button>
        <button type="button" className="filter-chip__remove" aria-label={`Remove filter ${text}`} title="Remove filter" onClick={event => onRemove(key, event.currentTarget)}><X size={12} aria-hidden="true" /></button>
      </span>;
    })}</div>
    <button type="button" className="filter-chips__clear" onClick={onClearAll}>Clear all</button>
  </div>;
}
