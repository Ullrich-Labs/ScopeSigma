import { changeSetButton, changeSetChooser, paneEditor } from "./change-set";
import { actorStatus, editingBar, enterEditMode, expectMode, modeButton, openYourName } from "./app-bar";
import { expect, test } from "./base-test";
import { projectSwitcher, selectProject } from "./project-switcher";
import { detailsPane } from "./details-pane";

for (const viewport of [
  { name: "desktop", width: 1440, height: 900 },
  { name: "compact laptop", width: 1280, height: 720 },
] as const) {
  test(`renders the read-only workspace at ${viewport.name} width`, { tag: "@smoke" }, async ({ page }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await page.goto("/");

    await expect(page.getByText("ScopeΣ", { exact: true })).toBeVisible();
    // D-150: the app bar shows the wordmark only; the maker label is not in the header.
    await expect(page.getByRole("group", { name: "ScopeΣ", exact: true })).toBeVisible();
    await expect(page.locator(".app-header").getByText("Ullrich Engineering")).toHaveCount(0);
    await expect(projectSwitcher(page)).toBeEnabled();
    await expectMode(page, "Viewing");
    await expect(await actorStatus(page)).toHaveText("Name required to edit");
    await page.keyboard.press("Escape");
    await expect(page.getByText("LOCAL_UNVERIFIED", { exact: true })).toHaveCount(0);
    await expect(page.getByRole("heading", { name: "Scope", level: 1, exact: true })).toBeVisible();
    await expect(page.getByRole("treegrid", { name: "Scope", exact: true })).toBeVisible();
    // Workspace tabs, in order; Progress follows Plan (#792); History is the project history (#760). Staffing is in
    // every project (D-209 / ADR-110).
    await expect(page.getByRole("navigation", { name: "Workspace views", exact: true }).getByRole("button"))
      .toHaveText(["Scope", "Estimates", "Baselines", "Plan", "Progress", "Calculators", "Staffing", "History"]);
    await expect(page.getByRole("button", { name: "Scope", exact: true })).toHaveAttribute("aria-pressed", "true");

    const hasHorizontalOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
    );
    expect(hasHorizontalOverflow).toBe(false);
  });
}

test("exposes a truthful application health endpoint", { tag: "@smoke" }, async ({ request }) => {
  const response = await request.get("/api/health");
  expect(response.ok()).toBe(true);

  await expect(response.json()).resolves.toMatchObject({
    status: "ok",
    service: "scopesigma",
    runtime: "nodejs",
    database: {
      configured: true,
      status: "available",
    },
  });
});

test("renders route-level not-found handling", { tag: "@smoke" }, async ({ page }) => {
  await page.goto("/not-a-scope-sigma-route");
  await expect(page.getByRole("heading", { name: "Page not found" })).toBeVisible();
});

for (const viewport of [{ name: "compact laptop", width: 1280, height: 720 }]) {
  test(`profile removal clears editing state until explicitly re-enabled at ${viewport.name} width`, { tag: "@smoke" }, async ({ page, context }) => {
    await page.setViewportSize(viewport);
    await page.goto("/");
    const projects = await (await page.request.get("/api/projects")).json();
    await selectProject(page, projects.find((item: { code: string }) => item.code === "DEMO-LINE").id);
    await expect(modeButton(page, "Viewing")).toBeEnabled();
    await openYourName(page);
    const profile = page.getByRole("dialog", { name: "Your name", exact: true });
    await profile.getByLabel("Your name", { exact: true }).fill("Local profile author");
    await profile.getByRole("button", { name: "Save name", exact: true }).click();
    const key = await page.evaluate(() => JSON.parse(localStorage.getItem("scopesigma:local-actor")!).actorKey);
    await openYourName(page);
    await profile.getByLabel("Email (optional)").fill("local@example.test");
    await profile.getByLabel("Initials (optional)").fill("LP");
    await profile.getByRole("button", { name: "Save name", exact: true }).click();
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem("scopesigma:local-actor")!))).toEqual({
      actorKey: key, displayName: "Local profile author", email: "local@example.test", initials: "LP",
    });
    await enterEditMode(page);
    await expect(editingBar(page)).toContainText("Editing as Local profile author");
    await expect(await actorStatus(page)).toContainText("Editing as Local profile author");
    await page.keyboard.press("Escape");
    await changeSetButton(page).click();
    await changeSetChooser(page).getByRole("button", { name: "New Change Set", exact: true }).click();
    await expect(paneEditor(page, "New Change Set")).toBeVisible();
    const other = await context.newPage();
    await other.goto("/");
    await other.evaluate(() => localStorage.removeItem("scopesigma:local-actor"));
    await expectMode(page, "Viewing");
    await expect(page.getByRole("button", { name: "Add", exact: true })).toHaveCount(0);
    await expect(paneEditor(page, "New Change Set")).toBeHidden();
    await openYourName(page);
    await profile.getByLabel("Your name", { exact: true }).fill("Replacement profile author");
    await profile.getByRole("button", { name: "Save name", exact: true }).click();
    await expectMode(page, "Viewing");
    await expect(page.getByRole("button", { name: "Add", exact: true })).toHaveCount(0);
    await expect(paneEditor(page, "New Change Set")).toBeHidden();
    await enterEditMode(page);
    await expectMode(page, "Editing");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    // Clearing a profile ends Edit; the docked details pane is read-only viewing and stays (ADR-075 §4.9).
    await page.getByRole("treegrid").getByRole("button", { name: "PLC hardware & network configuration", exact: true }).click();
    await expect(detailsPane(page).getByRole("button", { name: "Edit item", exact: true })).toBeVisible();
    await other.evaluate(() => localStorage.removeItem("scopesigma:local-actor"));
    await expectMode(page, "Viewing");
    await expect(detailsPane(page).getByRole("heading", { name: "PLC hardware & network configuration", exact: true })).toBeVisible();
    await expect(detailsPane(page).getByRole("button", { name: "Edit item", exact: true })).toHaveCount(0);
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await enterEditMode(page);
    await expect(profile).toContainText("Enter your name before editing.");
    await other.close();
  });
}

for (const viewport of [{ name: "compact laptop", width: 1280, height: 720 }]) {
  test(`baseline creation asks a fresh browser for its name first at ${viewport.name} width`, { tag: "@smoke" }, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.goto("/");
    expect(await page.evaluate(() => localStorage.getItem("scopesigma:local-actor"))).toBeNull();
    const projects = await (await page.request.get("/api/projects")).json();
    const project = projects.find((item: { code: string }) => item.code === "DEMO-LINE");
    await selectProject(page, project.id);
    await page.getByRole("button", { name: "Baselines", exact: true }).click();
    await expect(page.getByText("Switch to Editing to create a baseline.", { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Create baseline", exact: true })).toHaveCount(0);
    await page.getByRole("button", { name: "Scope", exact: true }).click();
    await enterEditMode(page);
    const profile = page.getByRole("dialog", { name: "Your name", exact: true });
    await expect(profile).toBeVisible();
    await expect(page.getByRole("dialog", { name: "Create whole-project baseline" })).toHaveCount(0);
    await profile.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await enterEditMode(page);
    await profile.getByLabel("Your name", { exact: true }).fill("Baseline profile author");
    await profile.getByRole("button", { name: "Save name", exact: true }).click();
    await expect(profile).toHaveCount(0);
    await expectMode(page, "Editing");
    await page.getByRole("button", { name: "Baselines", exact: true }).click();
    await page.getByRole("button", { name: "Create baseline", exact: true }).click();
    await expect(page.getByRole("dialog", { name: "Create whole-project baseline" })).toBeVisible();
    const preflightResponse = page.waitForResponse(response => response.url().endsWith(`/api/projects/${project.id}/baselines/preflight`));
    await page.getByRole("button", { name: "Validate project", exact: true }).click();
    const response = await preflightResponse;
    expect(response.ok()).toBe(true);
    expect(response.request().headers()["x-scopesigma-actor-name"]).toBe("Baseline%20profile%20author");
    await expect(page.getByRole("dialog").getByRole("alert")).toHaveCount(0);
    await expect(page.getByText("Baseline blocked", { exact: true })).toBeVisible();
  });
}
