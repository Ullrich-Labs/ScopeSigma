import type { Locator, Page } from "@playwright/test";

/** The docked, non-modal details pane (D-137 / ADR-075 §3, slice 7), previously the modal item drawer. */
export function detailsPane(page: Page): Locator {
  return page.getByRole("region", { name: "Details", exact: true });
}
