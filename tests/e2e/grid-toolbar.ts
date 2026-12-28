import type { Page } from "@playwright/test";

export type AddPlacement = "under selection" | "at top level";

/**
 * One Add ▾ item (D-137 slice 5). Its accessible name is "<kind> <placement>" followed by the target
 * ("in <code> <title>", "as the project root" or a disabled reason), so the prefix picks exactly one item.
 */
export function addMenuItem(page: Page, kind: "Group" | "Work package", placement: AddPlacement) {
  return page.getByRole("button", { name: new RegExp(`^${kind} ${placement}( |$)`) });
}

/** Opens Add ▾ in the grid toolbar and chooses exactly the requested item. */
export async function addScopeItem(page: Page, kind: "Group" | "Work package", placement: AddPlacement) {
  await page.getByRole("button", { name: "Add", exact: true }).click();
  await addMenuItem(page, kind, placement).click();
}
