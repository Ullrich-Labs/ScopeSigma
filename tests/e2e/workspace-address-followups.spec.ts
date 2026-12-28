import { randomUUID } from "node:crypto";
import { enterEditMode } from "./app-bar";
import { expect, test, type Page } from "./attributed-test";
import { createPracticeProject, editingSnapshot } from "./browser-helpers";
import { chooseChangeSet, paneEditor } from "./change-set";
import { detailsPane } from "./details-pane";
import { expectSelectedProject, openProjectSwitcher } from "./project-switcher";

const tab = (page: Page, name: string) => page.getByRole("navigation", { name: "Workspace views" }).getByRole("button", { name, exact: true });
const row = (page: Page, name: string) => page.getByRole("treegrid").getByRole("button", { name, exact: true });
const guard = (page: Page) => page.locator("dialog.editor-guard-dialog");

test("Back skips earlier item selections and Forward restores the last one", async ({ page }) => {
  await page.goto("/");
  const project = await createPracticeProject(page);
  const snapshot = await editingSnapshot(page, project);
  const first = snapshot.items.find(item => item.values.title === "Control logic")!;
  const last = snapshot.items.find(item => item.values.title === "Practice work package")!;
  const scope = `/?project=${project}&view=scope`;
  await expect(page).toHaveURL(scope);
  await row(page, first.values.title).click();
  await expect(page).toHaveURL(`${scope}&item=${first.id}`);
  await row(page, last.values.title).click();
  await expect(page).toHaveURL(`${scope}&item=${last.id}`);
  await page.goBack();
  await expect(page).toHaveURL(scope);
  await page.goForward();
  await expect(page).toHaveURL(`${scope}&item=${last.id}`);
  await expect(detailsPane(page).getByRole("heading", { name: last.values.title, exact: true })).toBeVisible();
});

test("Back and Forward between hash anchors leave compact Details open without an item", async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 720 });
  await page.goto("/");
  const project = await createPracticeProject(page);
  await expect(page).toHaveURL(`/?project=${project}&view=scope`);
  await page.getByRole("button", { name: "Details", exact: true }).click();
  const pane = detailsPane(page);
  await expect(pane.getByRole("button", { name: "Back to grid", exact: true })).toBeVisible();
  await expect(pane.getByRole("heading", { name: "No item selected", exact: true })).toBeVisible();
  await page.evaluate(() => { location.hash = "details-pane"; });
  await expect(page).toHaveURL(/#details-pane$/);
  await page.goBack();
  await expect(page).toHaveURL(`/?project=${project}&view=scope`);
  await expect(pane.getByRole("button", { name: "Back to grid", exact: true })).toBeVisible();
  await page.goForward();
  await expect(page).toHaveURL(/#details-pane$/);
  await expect(pane.getByRole("button", { name: "Back to grid", exact: true })).toBeVisible();
});

test("an address with only a view opens the first project in that view", async ({ page }) => {
  await page.goto("/?view=plan");
  await expect(tab(page, "Plan")).toHaveAttribute("aria-pressed", "true");
  await expect(page).toHaveURL(/\?view=plan&project=[0-9a-f-]{36}$|\?project=[0-9a-f-]{36}&view=plan$/);
});

async function holdItemSave(page: Page) {
  const project = await createPracticeProject(page);
  const snapshot = await editingSnapshot(page, project);
  await enterEditMode(page);
  await chooseChangeSet(page, snapshot.changeSets.find(change => change.code === "EDITING-SETUP")!.id);
  await row(page, "Control logic").click();
  await expect(page).toHaveURL(/&item=[0-9a-f-]+$/);
  await detailsPane(page).getByRole("button", { name: "Edit item", exact: true }).click();
  const editor = paneEditor(page, "Edit item");
  const title = editor.getByLabel("Title", { exact: true });
  const savedTitle = `Held navigation save ${randomUUID()}`;
  await title.fill(savedTitle);
  let release!: () => void;
  let sent!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const requestSent = new Promise<void>(resolve => { sent = resolve; });
  await page.route(`**/api/projects/${project}/editing`, async route => {
    if (route.request().method() === "POST" && route.request().postDataJSON().action === "scope.revise") {
      sent();
      await held;
    }
    await route.continue();
  });
  await editor.getByRole("button", { name: "Save item", exact: true }).click();
  await requestSent;
  return { project, savedTitle, release };
}

for (const departure of ["Back", "view", "link", "Back with another draft"] as const) {
  test(`a successful save resumes guarded ${departure} through the same guard`, async ({ page }) => {
    await page.goto("/");
    const { project, savedTitle, release } = await holdItemSave(page);
    const originalUrl = page.url();
    try {
      if (departure === "Back with another draft") {
        // A new form outside the saving editor must still go through the guard.
        await page.evaluate(() => {
          const form = document.createElement("form");
          const input = document.createElement("input");
          input.setAttribute("aria-label", "Other draft");
          form.append(input);
          form.addEventListener("cancel", () => form.remove());
          document.body.append(form);
        });
        await page.getByRole("textbox", { name: "Other draft" }).fill("Keep the other draft");
      }
      if (departure.startsWith("Back")) await page.goBack();
      else if (departure === "view") await tab(page, "Plan").click();
      else {
        await page.evaluate(() => {
          const link = document.createElement("a");
          link.href = "/diagnostics";
          link.textContent = "Leave the workspace";
          document.body.append(link);
        });
        await page.getByRole("link", { name: "Leave the workspace" }).click();
      }
      await expect(guard(page)).toContainText("Wait for the current operation");
      await expect(page).toHaveURL(originalUrl);
    } finally {
      release();
    }

    if (departure === "Back with another draft") {
      await expect(guard(page)).toContainText("Discard unsaved changes?");
      await expect(page).toHaveURL(originalUrl);
      await expect(page.locator("[aria-label=\"Other draft\"]")).toHaveValue("Keep the other draft");
      await guard(page).getByRole("button", { name: "Discard and continue", exact: true }).click();
    }
    if (departure.startsWith("Back")) await expect(page).toHaveURL(`/?project=${project}&view=scope`);
    else if (departure === "view") await expect(tab(page, "Plan")).toHaveAttribute("aria-pressed", "true");
    else await expect(page).toHaveURL("/diagnostics");
    await expect(guard(page)).toHaveCount(0);
    const snapshot = await editingSnapshot(page, project);
    expect(snapshot.items.map(item => item.values.title)).toContain(savedTitle);
  });
}

test("an unchanged standalone form lets Back leave without a draft prompt", async ({ page }) => {
  await page.goto("/");
  const project = await createPracticeProject(page);
  await tab(page, "Plan").click();
  await expect(page).toHaveURL(`/?project=${project}&view=plan`);
  await page.evaluate(() => {
    const form = document.createElement("form");
    const input = document.createElement("input");
    input.setAttribute("aria-label", "Unchanged input");
    form.append(input);
    document.body.append(form);
  });
  const input = page.getByRole("textbox", { name: "Unchanged input" });
  await input.fill("Transient text");
  await input.fill("");
  await page.goBack();
  await expectSelectedProject(page, project);
  await expect(tab(page, "Scope")).toHaveAttribute("aria-pressed", "true");
  await expect(guard(page)).toHaveCount(0);
});

test("a standalone project save also resumes Back", async ({ page }) => {
  await page.goto("/");
  const project = await createPracticeProject(page);
  await enterEditMode(page);
  await tab(page, "Estimates").click();
  const estimatesUrl = `/?project=${project}&view=estimates`;
  await expect(page).toHaveURL(estimatesUrl);
  // The project switcher opens the same draft outside an item editor session.
  await (await openProjectSwitcher(page)).getByRole("button", { name: "New project…", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Create project", exact: true });
  const code = `DEMO-EDIT-809-${randomUUID()}`;
  await dialog.getByLabel("Project code").fill(code);
  await dialog.getByLabel("Project name").fill("Project saved during Back");
  let send!: () => void;
  let release!: () => void;
  const sent = new Promise<void>(resolve => { send = resolve; });
  const held = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/api/projects", async route => {
    if (route.request().method() === "POST" && route.request().postDataJSON().code === code) {
      send();
      await held;
    }
    await route.continue();
  });
  await dialog.getByRole("button", { name: "Create project", exact: true }).click();
  try {
    await sent;
    await expect(dialog.getByRole("button", { name: "Creating…", exact: true })).toBeDisabled();
    await page.goBack();
    await expect(guard(page)).toContainText("Wait for the current operation");
    await expect(page).toHaveURL(estimatesUrl);
  } finally {
    release();
  }
  await expect(page).toHaveURL(`/?project=${project}&view=scope`);
  await expect(guard(page)).toHaveCount(0);
  const projects = await (await page.request.get("/api/projects")).json() as { code: string }[];
  expect(projects.map(row => row.code)).toContain(code);
});
