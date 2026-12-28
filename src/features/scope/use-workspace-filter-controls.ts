"use client";

import type { ScopeWorkspace } from "@/contracts/scope-workspace";
import { emptyFilters, filterOptions, type FilterKey, type WorkspaceFilters } from "@/domain/workspace/project-view";
import { useTokenLabels, type OpenFilter } from "@/features/scope/workspace-filters";
import { useMemo, useRef, useState } from "react";
import type { ViewState } from "./workspace-view-state";

export function useWorkspaceFilterControls(workspace: ScopeWorkspace, view: ViewState, updateView: (update: (view: ViewState) => ViewState) => void) {
  // Checklist values come from all leaves and never cascade from other filters (ADR-075 §6).
  const options = useMemo(() => filterOptions(workspace.items), [workspace.items]);
  const tokenLabel = useTokenLabels(options);
  const changeFilter = <K extends keyof WorkspaceFilters>(key: K, value: WorkspaceFilters[K]) => updateView(current => ({ ...current, filters: { ...current.filters, [key]: value }, expanded: undefined }));
  // One open checklist at a time, anchored to its funnel, chip or the Filters ▾ trigger. Filters are view state:
  // they never close the pane or the editor and are not guarded (ADR-075 §3, §4.3).
  const [openFilter, setOpenFilter] = useState<(OpenFilter & { seq: number }) | null>(null);
  const filterSeq = useRef(0);
  const filtersTrigger = useRef<HTMLButtonElement>(null);
  // Clear search removes its own button: focus goes back to the search box, never to the page (checklist: focus return).
  const searchInput = useRef<HTMLInputElement>(null);
  const focusFilterTarget = (target: HTMLElement | null | undefined) => requestAnimationFrame(() => {
    const element = target?.isConnected ? target : filtersTrigger.current;
    element?.focus({ preventScroll: true });
  });
  const openChecklist = (key: FilterKey, anchor: HTMLElement, toggles = true) =>
    setOpenFilter(openFilter && openFilter.key === key && openFilter.anchor === anchor ? null : { key, anchor, toggles, seq: ++filterSeq.current });
  const closeChecklist = (returnFocus: boolean) => {
    if (openFilter && returnFocus) focusFilterTarget(openFilter.anchor);
    setOpenFilter(null);
  };
  // A checklist anchored to a toolbar or header that this tab does not render closes with the tab switch.
  const [filterMode, setFilterMode] = useState(view.mode);
  if (filterMode !== view.mode) { setFilterMode(view.mode); setOpenFilter(null); }
  const applyFilter = (key: FilterKey, tokens: readonly string[]) => { changeFilter(key, tokens); closeChecklist(true); };
  const removeFilter = (key: FilterKey, from: HTMLElement) => {
    // Focus moves to the next chip (or the previous one), else to Filters ▾.
    const chips = [...(from.closest(".filter-chips")?.querySelectorAll<HTMLElement>(".filter-chip") ?? [])], at = chips.findIndex(chip => chip.contains(from));
    const neighbour = (chips[at + 1] ?? chips[at - 1])?.dataset.filterKey;
    changeFilter(key, []);
    requestAnimationFrame(() => (document.querySelector<HTMLElement>(`.filter-chip[data-filter-key="${neighbour}"] .filter-chip__edit`) ?? filtersTrigger.current)?.focus({ preventScroll: true }));
  };
  const clearFilters = () => {
    updateView(current => ({ ...current, filters: { ...emptyFilters, search: current.filters.search }, expanded: undefined }));
    focusFilterTarget(filtersTrigger.current);
  };
  return { options, tokenLabel, changeFilter, openFilter, filtersTrigger, searchInput, openChecklist, closeChecklist, applyFilter, removeFilter, clearFilters };
}
