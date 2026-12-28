import AxeBuilder from "@axe-core/playwright";
import { enterEditMode, setTheme } from "./app-bar";
import { expect, test } from "./attributed-test";
import { actorHeaders, createPracticeProject, editingSnapshot, primaryTab } from "./browser-helpers";
import { chooseChangeSet } from "./change-set";
import { detailsPane } from "./details-pane";

/** Billing packages (D-222 / ADR-118, #1043): set up, assign, inherit, show in Scope and add up in Progress. */
for (const [viewport, theme] of [[{ width: 1440, height: 900 }, "light"], [{ width: 1280, height: 720 }, "dark"]] as const) {
  test(`billing packages from Project setup to Progress at ${viewport.width} (${theme})`, async ({ page }) => {
    test.setTimeout(180_000);
    await page.setViewportSize(viewport);
    await page.goto("/");
    if (theme === "dark") await setTheme(page, "dark");
    const projectId = await createPracticeProject(page);
    await enterEditMode(page);
    const snapshot = await editingSnapshot(page, projectId);
    await chooseChangeSet(page, snapshot.changeSets.find(change => change.code === "EDITING-SETUP")!.id);

    // Project setup: add a package in its own dialog; the save closes Project setup like other setup saves.
    await page.getByRole("button", { name: "Project setup", exact: true }).click();
    const setup = page.getByRole("dialog", { name: "Project setup", exact: true });
    await setup.getByTestId("setup-billing-packages").locator("..").getByRole("button", { name: "Add billing package", exact: true }).click();
    const add = page.getByRole("dialog", { name: "Add billing package", exact: true });
    await add.getByLabel("ID", { exact: true }).fill("AP-001");
    await add.getByLabel("Name", { exact: true }).fill("Mechanics");
    await add.getByLabel("Modul", { exact: true }).fill("CDR2");
    expect((await new AxeBuilder({ page }).include("dialog[open]").withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze()).violations).toEqual([]);
    await add.getByRole("button", { name: "Add billing package", exact: true }).click();
    await expect(add).toBeHidden();
    await page.getByRole("button", { name: "Project setup", exact: true }).click();
    await expect(setup.getByTestId("setup-billing-packages")).toContainText("AP-001 · Mechanics · Modul CDR2");
    await setup.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(setup).toBeHidden();

    // Assign the Engineering group; its work packages inherit and say so.
    await page.getByRole("button", { name: "Engineering", exact: true }).click();
    await detailsPane(page).getByRole("button", { name: "Edit item", exact: true }).click();
    await detailsPane(page).getByLabel("Billing package", { exact: true }).selectOption({ label: "AP-001 · Mechanics" });
    await detailsPane(page).getByRole("button", { name: "Save item", exact: true }).click();
    await expect(detailsPane(page).locator(".pane-editor")).toBeHidden();
    await page.getByRole("button", { name: "Control logic", exact: true }).click();
    await detailsPane(page).getByRole("button", { name: "Edit item", exact: true }).click();
    await expect(detailsPane(page).getByLabel("Billing package", { exact: true }).locator("option").first()).toHaveText("Inherited: AP-001 · Mechanics");
    await page.keyboard.press("Escape");
    await expect(detailsPane(page).locator(".pane-editor")).toBeHidden();

    await page.getByRole("button", { name: "Columns", exact: true }).click();
    const columns = page.getByRole("dialog", { name: "Columns · Scope" });
    await columns.getByRole("checkbox", { name: "Show Billing package", exact: true }).check();
    await columns.getByRole("button", { name: "Close", exact: true }).click();
    await expect(page.getByRole("row", { name: /Control logic/ }).locator('[data-column-id="billing"]')).toHaveText("AP-001 (inherited)");
    await expect(page.getByRole("row", { name: /Practice work package/ }).locator('[data-column-id="billing"]')).toContainText("Not assigned");

    // Progress: the Billing packages view adds rows and Unassigned work up to the total.
    await primaryTab(page, "Progress").click();
    await page.getByRole("group", { name: "View" }).getByRole("button", { name: "Billing packages", exact: true }).click();
    const view = page.getByTestId("progress-billing-packages");
    await expect(view.getByRole("row", { name: /AP-001/ })).toContainText("Mechanics");
    await expect(view.getByRole("row", { name: /AP-001/ })).toContainText("CDR2");
    await expect(page.getByTestId("progress-billing-unassigned")).toContainText("Unassigned work");
    await expect(page.getByTestId("progress-billing-unassigned-list")).toContainText("Practice work package");
    await expect(page.locator("details.progress-details").filter({ hasText: "How these figures are calculated" }))
      .toContainText("Forecast at finish is hours spent + remaining effort");
    const scroll = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(scroll).toBeLessThanOrEqual(0);
    expect((await new AxeBuilder({ page }).include(".progress-view").withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze()).violations).toEqual([]);
  });
}

test("the contract filter stays on a type the baseline lacks while Billing packages is shown (fix round 0, item 2)", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto("/");
  const projectId = await createPracticeProject(page);
  // The practice baseline holds effort-based work only; a fixed-price work package with 7 h spent is added after it.
  const snapshot = await editingSnapshot(page, projectId);
  const template = snapshot.items.find(item => item.values.title === "Control logic")!;
  const added = await page.request.post(`/api/projects/${projectId}/editing`, { headers: await actorHeaders(page), data: {
    action: "scope.create", requestId: crypto.randomUUID(), changeSetId: snapshot.changeSets.find(change => change.code === "EDITING-SETUP")!.id,
    values: { ...template.values, title: "Late fixed-price change", outlineCode: null, contractType: "FIXED_PRICE", actualEffortHours: "7",
      completionPercent: null, billingPackageId: null, resourceAssignments: [], sortOrder: 99 },
  } });
  expect(added.ok(), await added.text()).toBe(true);
  await primaryTab(page, "Progress").click();
  await page.getByRole("group", { name: "View" }).getByRole("button", { name: "Billing packages", exact: true }).click();
  const fixedPrice = page.getByRole("button", { name: /^Fixed price/ });
  await fixedPrice.click();
  await expect(page.getByTestId("progress-billing-unassigned-list")).toContainText("Late fixed-price change");
  await expect(page.getByTestId("progress-billing-total")).toContainText("7");
  await expect(page.getByTestId("progress-billing-unassigned-list")).not.toContainText("Control logic");
  await expect(fixedPrice).toHaveAttribute("aria-pressed", "true");
});
