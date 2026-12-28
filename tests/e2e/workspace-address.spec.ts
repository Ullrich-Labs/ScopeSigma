import { randomUUID } from "node:crypto";
import { enterEditMode, ensureEditMode, expectMode, openAppMenu, openYourName } from "./app-bar";
import { expect, test, type Page } from "./attributed-test";
import { createPracticeProject, editingSnapshot } from "./browser-helpers";
import { changeSetButton, changeSetChooser, chooseChangeSet, paneEditor } from "./change-set";
import { detailsPane } from "./details-pane";
import { chooseProjectAction, expectSelectedProject, selectProject } from "./project-switcher";

const itemName = "PLC hardware & network configuration";
const tab = (page: Page, name: string) => page.getByRole("navigation", { name: "Workspace views" }).getByRole("button", { name, exact: true });
const search = (page: Page) => new URL(page.url()).searchParams;
async function demoProject(page: Page) {
  const response = await page.request.get("/api/projects");
  expect(response.ok()).toBe(true);
  return (await response.json() as { id: string; code: string }[]).find(project => project.code === "DEMO-LINE")!.id;
}
async function expectAddress(page: Page, projectId: string, view: string, itemId?: string) {
  await expect.poll(() => Object.fromEntries(search(page))).toEqual({ project: projectId, view, ...(itemId ? { item: itemId } : {}) });
}

test("a copied address opens the same Scope or Estimates item at compact width", async ({ page, context }) => {
  await page.goto("/");
  const projectId = await demoProject(page);
  await selectProject(page, projectId);
  await expectAddress(page, projectId, "scope");
  await page.evaluate(() => { document.body.dataset.addressTest = "same document"; });
  await page.getByRole("treegrid").getByRole("button", { name: itemName, exact: true }).click();
  await expect(detailsPane(page).getByRole("heading", { name: itemName, exact: true })).toBeVisible();
  await expect.poll(() => search(page).get("item")).toMatch(/^[0-9a-f-]{36}$/);
  const itemId = search(page).get("item")!;
  await expectAddress(page, projectId, "scope", itemId);
  await page.getByRole("textbox", { name: "Search scope" }).fill("PLC");
  await tab(page, "Estimates").click();
  await expectAddress(page, projectId, "estimates", itemId);
  await expect(page.locator("body")).toHaveAttribute("data-address-test", "same document");

  const copied = await context.newPage();
  await copied.setViewportSize({ width: 900, height: 720 });
  await copied.goto(page.url());
  await expectSelectedProject(copied, projectId);
  await expect(tab(copied, "Estimates")).toHaveAttribute("aria-pressed", "true");
  await expect(detailsPane(copied).getByRole("heading", { name: itemName, exact: true })).toBeVisible();
  await expectMode(copied, "Viewing");
  await copied.reload();
  await expect(detailsPane(copied).getByRole("heading", { name: itemName, exact: true })).toBeVisible();
  await copied.getByRole("button", { name: "Back to grid", exact: true }).click();
  await expect(copied.getByRole("textbox", { name: "Search scope" })).toHaveValue("");
  await page.goBack();
  await expectAddress(page, projectId, "scope", itemId);
  await expect(page.getByRole("textbox", { name: "Search scope" })).toHaveValue("PLC");
});

test("Back and Forward restore projects and views without reloading", async ({ page }) => {
  await page.goto("/");
  const demo = await demoProject(page);
  await selectProject(page, demo);
  const practice = await createPracticeProject(page);
  await expectAddress(page, practice, "scope");
  await page.evaluate(() => { document.body.dataset.addressTest = "same document"; });
  for (const [label, view] of [["Baselines", "baselines"], ["Plan", "plan"], ["Calculators", "calculators"], ["Staffing", "staffing"], ["History", "history"]] as const) {
    await tab(page, label).click();
    await expectAddress(page, practice, view);
  }
  await page.goBack();
  await expectAddress(page, practice, "staffing");
  await expect(tab(page, "Staffing")).toHaveAttribute("aria-pressed", "true");
  await page.goForward();
  await expect(tab(page, "History")).toHaveAttribute("aria-pressed", "true");
  await selectProject(page, demo);
  await expectAddress(page, demo, "scope");
  await page.goBack();
  await expectSelectedProject(page, practice);
  await expect(tab(page, "History")).toHaveAttribute("aria-pressed", "true");
  await page.goForward();
  await expectSelectedProject(page, demo);
  await expect(tab(page, "Scope")).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("body")).toHaveAttribute("data-address-test", "same document");
});

test("a Staffing address opens the Staffing view of any project (D-209)", async ({ page }) => {
  await page.goto("/diagnostics");
  const projectId = await demoProject(page);
  await page.goto(`/?project=${projectId}&view=staffing`);
  await expectSelectedProject(page, projectId);
  await expect(tab(page, "Staffing")).toHaveAttribute("aria-pressed", "true");
  await expectAddress(page, projectId, "staffing");
  await tab(page, "Plan").click();
  await expectAddress(page, projectId, "plan");
  await page.goBack();
  await expectAddress(page, projectId, "staffing");
  await expect(tab(page, "Staffing")).toHaveAttribute("aria-pressed", "true");
});

test("cancelled Back and accepted Forward both pass through the draft guard", async ({ page }) => {
  await page.goto("/");
  const projectId = await createPracticeProject(page);
  const snapshot = await editingSnapshot(page, projectId);
  const control = snapshot.items.find(item => item.values.title === "Control logic")!;
  const changeSet = snapshot.changeSets.find(change => change.code === "EDITING-SETUP")!;
  await enterEditMode(page);
  await chooseChangeSet(page, changeSet.id);
  await page.getByRole("treegrid").getByRole("button", { name: "Control logic", exact: true }).click();
  await expectAddress(page, projectId, "scope", control.id);
  const details = detailsPane(page);
  const openDraft = async () => {
    await details.getByRole("button", { name: "Edit estimate", exact: true }).click();
    const draft = paneEditor(page, "Edit estimate").getByLabel("Direct expected effort · h", { exact: true });
    await draft.fill("47");
    return draft;
  };
  const draft = await openDraft();
  const guard = page.locator("dialog.editor-guard-dialog");
  await page.goBack();
  await expect(guard).toContainText("Discard unsaved changes?");
  await expectAddress(page, projectId, "scope", control.id);
  await guard.getByRole("button", { name: "Keep editing", exact: true }).click();
  await expect(draft).toHaveValue("47");
  await page.goBack();
  await guard.getByRole("button", { name: "Discard and continue", exact: true }).click();
  await expectAddress(page, projectId, "scope");
  await expect(draft).toHaveCount(0);
  await page.goForward();
  await expect(details.getByRole("heading", { name: "Control logic", exact: true })).toBeVisible();

  await tab(page, "Plan").click();
  await expectAddress(page, projectId, "plan");
  await page.goBack();
  await expectAddress(page, projectId, "scope", control.id);
  await openDraft();
  await page.goForward();
  await expect(guard).toContainText("Discard unsaved changes?");
  await expectAddress(page, projectId, "scope", control.id);
  await guard.getByRole("button", { name: "Discard and continue", exact: true }).click();
  await expectAddress(page, projectId, "plan");
  await expect(tab(page, "Plan")).toHaveAttribute("aria-pressed", "true");
});

async function startDraft(page: Page) {
  await ensureEditMode(page);
  await changeSetButton(page).click();
  await changeSetChooser(page).getByRole("button", { name: "New Change Set", exact: true }).click();
  const draft = paneEditor(page, "New Change Set").getByLabel("Internal reason", { exact: true });
  await draft.fill("Keep this unsaved reason");
  return draft;
}

const draftGuard = (page: Page) => page.getByRole("dialog", { name: "Discard unsaved changes?" });

for (const kind of ["native", "aria", "popover", "auto-popover", "inline", "selection"] as const) {
  test(`an unregistered ${kind} form uses the same history guard`, async ({ page }) => {
    await page.goto("/");
    const project = await demoProject(page);
    await selectProject(page, project);
    await expectAddress(page, project, "scope");
    await tab(page, "Plan").click();
    await expectAddress(page, project, "plan");
    await tab(page, "Scope").click();
    await expectAddress(page, project, "scope");
    await page.evaluate(kind => {
      const surface = document.createElement(kind === "native" ? "dialog" : "section");
      surface.dataset.testid = "unregistered-form";
      if (kind === "aria") surface.setAttribute("aria-modal", "true");
      if (kind === "popover" || kind === "selection") surface.setAttribute("popover", "manual");
      if (kind === "auto-popover") surface.setAttribute("popover", "auto");
      if (kind === "inline") surface.setAttribute("data-editor-root", "");
      if (kind === "selection") surface.dataset.navigationForm = "text";
      const input = document.createElement("input");
      input.setAttribute("aria-label", "Pending input");
      surface.append(input);
      surface.addEventListener("cancel", () => surface.remove());
      document.body.append(surface);
      if (surface instanceof HTMLDialogElement) surface.showModal();
      if (surface.hasAttribute("popover")) surface.showPopover();
    }, kind);
    const input = page.getByRole("textbox", { name: "Pending input" });
    await input.fill("Keep this input");

    await page.goBack();
    await expect(draftGuard(page)).toBeVisible();
    await expectAddress(page, project, "scope");
    await draftGuard(page).getByRole("button", { name: "Keep editing", exact: true }).click();
    await expect(input).toBeVisible();
    await expect(input).toHaveValue("Keep this input");

    await page.goBack();
    await draftGuard(page).getByRole("button", { name: "Discard and continue", exact: true }).click();
    await expectAddress(page, project, "plan");
    await expect(page.getByTestId("unregistered-form")).toHaveCount(0);
  });
}

test("Change Set and column filter selections leave through history without a prompt", async ({ page }) => {
  await page.goto("/");
  const demo = await demoProject(page);
  await selectProject(page, demo);
  await expectAddress(page, demo, "scope");
  const practice = await createPracticeProject(page);
  await expectAddress(page, practice, "scope");
  await enterEditMode(page);
  await changeSetButton(page).click();
  await changeSetChooser(page).getByRole("radio", { name: "EDITING-SETUP", exact: true }).check();
  await page.goBack();
  await expectAddress(page, demo, "scope");
  await expect(draftGuard(page)).toHaveCount(0);

  await page.getByRole("button", { name: "Filter Department/Expertise", exact: true }).click();
  const filter = page.getByRole("dialog", { name: "Filter Department/Expertise", exact: true });
  await filter.getByRole("checkbox", { name: "(Select all)", exact: true }).uncheck();
  await page.goForward();
  await expectAddress(page, practice, "scope");
  await expect(draftGuard(page)).toHaveCount(0);
});

test("search, Help, About and applied column preferences can leave without a prompt", async ({ page }) => {
  await page.goto("/");
  const project = await demoProject(page);
  await selectProject(page, project);
  await expectAddress(page, project, "scope");
  await tab(page, "Plan").click();
  await expectAddress(page, project, "plan");
  await tab(page, "Scope").click();
  await expectAddress(page, project, "scope");
  const leave = async () => {
    await page.goBack();
    await expectAddress(page, project, "plan");
    await expect(draftGuard(page)).toHaveCount(0);
    await page.goForward();
    await expectAddress(page, project, "scope");
  };

  await page.getByRole("textbox", { name: "Search scope", exact: true }).fill("PLC");
  await leave();
  await openAppMenu(page, "Help");
  await leave();
  const help = page.getByRole("group", { name: "Help", exact: true });
  if (!await help.isVisible()) await openAppMenu(page, "Help");
  await help.getByRole("button", { name: "About ScopeΣ", exact: true }).click();
  const about = page.getByRole("dialog", { name: "About ScopeΣ" });
  await expect(about).toBeVisible();
  await leave();
  await about.getByRole("button", { name: "Close", exact: true }).click();

  await page.getByRole("button", { name: "Columns", exact: true }).click();
  const columns = page.getByRole("dialog", { name: "Columns · Scope", exact: true });
  await columns.getByRole("checkbox", { name: "Show Actual effort (h)", exact: true }).check();
  await leave();
});

for (const { title, action, field, preview, forward } of [
  { title: "Create project", action: "New project…", field: "Project code", preview: undefined, forward: false },
  { title: "Refresh from file", action: "Refresh from file…", field: "Project refresh JSON file", preview: "Preview refresh", forward: true },
  { title: "Import project", action: "Import project…", field: "Project JSON file", preview: "Preview import", forward: false },
  { title: "Your name", action: undefined, field: "Your name", preview: undefined, forward: true },
] as const) {
  test(`${title} protects its draft during project history traversal`, async ({ page }) => {
    await page.goto("/");
    const demo = await demoProject(page);
    await selectProject(page, demo);
    await expectAddress(page, demo, "scope");
    const practice = await createPracticeProject(page);
    await expectAddress(page, practice, "scope");
    const dialog = page.getByRole("dialog", { name: title, exact: true });
    const openDialog = async () => {
      if (action) {
        await enterEditMode(page);
        await chooseProjectAction(page, action);
      } else {
        await openYourName(page);
      }
      await expect(dialog).toBeVisible();
    };
    if (action) {
      await openDialog();
      await page.goBack();
      await expectAddress(page, demo, "scope");
      await expect(draftGuard(page)).toHaveCount(0);
      await expect(dialog).toHaveCount(0);
      await page.goForward();
      await expectAddress(page, practice, "scope");
    }
    if (forward) {
      await page.goBack();
      await expectSelectedProject(page, demo);
    }
    const current = forward ? demo : practice;
    const destination = forward ? practice : demo;
    const navigate = () => forward ? page.goForward() : page.goBack();

    await openDialog();
    const input = dialog.getByLabel(field, { exact: true });
    const assertDraft = async () => {
      if (preview) {
        await expect(dialog.getByText("draft.json", { exact: true })).toBeVisible();
        await expect(dialog.getByRole("button", { name: preview, exact: true })).toBeEnabled();
      } else {
        await expect(input).toHaveValue("Unsaved draft");
      }
    };
    if (preview) await input.setInputFiles({ name: "draft.json", mimeType: "application/json", buffer: Buffer.from("{}") });
    else await input.fill("Unsaved draft");
    await assertDraft();

    await navigate();
    await expect(draftGuard(page)).toBeVisible();
    await expectAddress(page, current, "scope");
    await draftGuard(page).getByRole("button", { name: "Keep editing", exact: true }).click();
    await assertDraft();

    await navigate();
    await draftGuard(page).getByRole("button", { name: "Discard and continue", exact: true }).click();
    await expectAddress(page, destination, "scope");
    await expectSelectedProject(page, destination);
    await expect(dialog).toHaveCount(0);
  });
}

for (const { origin, title, link, legacyHistory } of [
  { origin: "/admin", title: "Super admin", link: "Workspace" },
  { origin: "/sign-in", title: "Page not found", link: "Return to Scope" },
  { origin: "/unknown-workspace-origin", title: "Page not found", link: "Return to Scope", legacyHistory: true },
]) {
  test(`Back to ${origin} preserves or discards the draft through the guard`, async ({ page }) => {
    if (legacyHistory) await page.addInitScript(() => Object.defineProperty(window, "navigation", { value: undefined }));
    if (origin === "/sign-in") {
      // The local-mode proxy normally returns JSON here. Serve the app's actual not-found UI
      // at this address to exercise the reviewed same-document "Return to Scope" path.
      await page.route("**/sign-in", async route => {
        const url = new URL("/unknown-workspace-origin", route.request().url());
        await route.fulfill({ response: await route.fetch({ url: url.href }) });
      });
    }
    await page.goto(origin);
    await expect(page.getByRole("heading", { name: title, exact: true })).toBeVisible();
    await page.evaluate(() => { document.body.dataset.addressTest = "same document"; });
    await page.getByRole("link", { name: link, exact: true }).click();
    await expect.poll(() => search(page).get("view")).toBe("scope");
    await expect(page.locator("body")).toHaveAttribute("data-address-test", "same document");
    const workspaceUrl = page.url();
    const draft = await startDraft(page);

    await page.goBack();
    await expect(draftGuard(page)).toBeVisible();
    await expect(page).toHaveURL(workspaceUrl);
    await draftGuard(page).getByRole("button", { name: "Keep editing", exact: true }).click();
    await expect(draft).toHaveValue("Keep this unsaved reason");

    await page.goBack();
    await draftGuard(page).getByRole("button", { name: "Discard and continue", exact: true }).click();
    await expect(page).toHaveURL(origin);
    await expect(page.getByRole("heading", { name: title, exact: true })).toBeVisible();
    await page.goForward();
    await expect(page).toHaveURL(workspaceUrl);
    await expect(draft).toHaveCount(0);
  });
}

test("a workspace link and Forward to another route both guard a draft", async ({ page }) => {
  await page.route("**/api/admin/status", route => route.fulfill({ json: { configured: true } }));
  await page.goto("/");
  await expect.poll(() => search(page).get("view")).toBe("scope");
  const workspaceUrl = page.url();
  const draft = await startDraft(page);

  await (await openAppMenu(page, "Help")).getByRole("button", { name: "About ScopeΣ", exact: true }).click();
  const about = page.getByRole("dialog", { name: "About ScopeΣ" });
  const admin = about.getByRole("link", { name: "Super admin", exact: true });
  await admin.click();
  await expect(draftGuard(page)).toBeVisible();
  await expect(page).toHaveURL(workspaceUrl);
  await draftGuard(page).getByRole("button", { name: "Keep editing", exact: true }).click();
  await expect(draft).toHaveValue("Keep this unsaved reason");

  await admin.click();
  await draftGuard(page).getByRole("button", { name: "Discard and continue", exact: true }).click();
  await expect(page).toHaveURL("/admin");
  await page.goBack();
  await expect(page).toHaveURL(workspaceUrl);
  const forwardDraft = await startDraft(page);
  await page.goForward();
  await draftGuard(page).getByRole("button", { name: "Keep editing", exact: true }).click();
  await expect(page).toHaveURL(workspaceUrl);
  await expect(forwardDraft).toHaveValue("Keep this unsaved reason");

  await page.goForward();
  await draftGuard(page).getByRole("button", { name: "Discard and continue", exact: true }).click();
  await expect(page).toHaveURL("/admin");
});

test("missing projects and items use their existing not-found states", async ({ page }) => {
  const missing = randomUUID();
  await page.goto(`/?project=${missing}&view=scope`);
  await expect(page.getByRole("heading", { name: "Project was not found", exact: true })).toBeVisible();
  await expect(page.getByRole("treegrid")).toHaveCount(0);
  await expectAddress(page, missing, "scope");
  const demo = await demoProject(page);

  await page.goto(`/?project=${demo}&view=estimates&item=${missing}`);
  await expectSelectedProject(page, demo);
  await expect(detailsPane(page).getByText("Item no longer available", { exact: true })).toBeVisible();
  await expectAddress(page, demo, "estimates", missing);
});
