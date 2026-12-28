import { expect, type Locator, type Page } from "@playwright/test";

/**
 * Shared helpers for the multi-select filters (D-137 / ADR-075 §6, slice 11), replacing the former filter row
 * (`getByLabel("Filter machine").selectOption(…)`, "Reset filters"). Filters ▾ in the grid toolbar lists every filter;
 * each opens a checklist dialog named "Filter <label>" with (Select all), the values, Cancel and Apply. Active
 * filters show as chips "<label>: <values>" in the "Active filters" group, with Clear all.
 */
export type FilterLabel = "Estimate" | "Validation" | "Department/Expertise" | "Contract type" | "Machine" | "Resources" | "Phase (allocations or resources)" | "Features" | "Status";

/** The open checklist panel. */
export function filterPanel(page: Page): Locator {
  return page.getByRole("dialog", { name: /^Filter / });
}

/** Opens a filter's checklist through Filters ▾ (available on Scope and Estimates). */
export async function openFilterFromMenu(page: Page, label: FilterLabel): Promise<Locator> {
  await page.getByRole("button", { name: /^Filters( \(\d+ active\))?$/ }).click();
  await page.getByRole("group", { name: "Filters", exact: true }).getByRole("button", { name: new RegExp(`^${escape(label)}( \\d+ selected)?$`) }).click();
  // Removing the menu can expose a header help trigger directly under the
  // pointer. A help popover opened after the checklist sits above it.
  await page.mouse.move(0, 0);
  await expect(page.locator(".field-help-bubble:popover-open")).toHaveCount(0);
  const panel = filterPanel(page);
  await expect(panel).toBeVisible();
  await expect(panel).toHaveAccessibleName(`Filter ${label}`);
  return panel;
}

/** Selects exactly the given checklist values (by their visible labels) and applies the filter. */
export async function setFilter(page: Page, label: FilterLabel, values: readonly string[]) {
  const panel = await openFilterFromMenu(page, label);
  await chooseValues(panel, values);
  await panel.getByRole("button", { name: "Apply", exact: true }).click();
  await expect(filterPanel(page)).toHaveCount(0);
}

/** In an open checklist: clears every value, then checks exactly `values`. */
export async function chooseValues(panel: Locator, values: readonly string[]) {
  // The pointer that opened the checklist can rest on a grid header help trigger, whose hover bubble (top layer) would
  // cover the checklist; move it away first.
  await panel.page().mouse.move(0, 0);
  const all = panel.getByRole("checkbox", { name: "(Select all)", exact: true });
  // Two clicks from a mixed state: the first checks everything, the second clears it.
  if (!(await all.isChecked())) await all.click();
  await all.click();
  await expect(panel.getByRole("checkbox", { checked: true })).toHaveCount(0);
  for (const value of values) await panel.getByRole("checkbox", { name: value, exact: true }).check();
}

/** The active-filter chip of one filter (its edit button), for example "Department/Expertise: Software". */
export function filterChip(page: Page, label: FilterLabel): Locator {
  return page.getByRole("group", { name: "Active filters", exact: true }).getByRole("button", { name: new RegExp(`^Edit filter ${escape(label)}: `) });
}

/** Clears every column filter with Clear all, when any is active (search is cleared separately). */
export async function clearAllFilters(page: Page) {
  const clear = page.getByRole("button", { name: "Clear all", exact: true });
  if (await clear.count()) await clear.click();
  await expect(page.getByRole("group", { name: "Active filters", exact: true })).toHaveCount(0);
}

/** Clears the search box and every column filter: the former "Reset filters". */
export async function resetView(page: Page) {
  await page.getByLabel("Search scope").fill("");
  await clearAllFilters(page);
}

function escape(text: string) { return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"); }
