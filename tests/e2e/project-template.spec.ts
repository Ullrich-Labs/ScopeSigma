import type { TemplateProject } from "../../src/contracts/project-template";
import type { ScopeWorkspace } from "../../src/contracts/scope-workspace";
import { copyFixture } from "../../src/domain/project-copy/fixtures";
import { enterEditMode } from "./app-bar";
import { expect, test } from "./attributed-test";
import { expectFixedDialogFooter } from "./dialog-footer-check";
import { openProjectSwitcher, projectSwitcher, selectProject } from "./project-switcher";

const headers = { "X-ScopeSigma-Actor-Key": "1b377cb6-3e49-44e5-a084-a5363288bc53", "X-ScopeSigma-Actor-Name": "Browser%20workflow%20author" };
const layouts = [
  { width: 1440, height: 900, colorScheme: "light" },
  { width: 1280, height: 720, colorScheme: "dark" },
] as const;

for (const { width, height, colorScheme } of layouts) {
  test(`marks a template, creates a project and inserts a library group at ${width} in ${colorScheme}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ colorScheme });
    const code = `DEMO-EDIT-TEMPLATE-${width}-${crypto.randomUUID()}`;
    const groupTitle = `Test assembly ${width}`;
    const fixture = copyFixture(code);
    fixture.scope!.children = [{ type: "GROUP", ref: "assembly", title: groupTitle, children: fixture.scope!.children }];
    const content = JSON.stringify(fixture);
    const preview = await (await page.request.post("/api/projects/import/preview", { headers, data: { content } })).json();
    expect(preview.errors).toEqual([]);
    const imported = await page.request.post("/api/projects/import/commit", { headers, data: {
      content, requestId: crypto.randomUUID(), ...fixture.project, sha256: preview.sha256, fingerprint: preview.fingerprint,
      acknowledgedWarningIds: preview.warnings.map((warning: { id: string }) => warning.id),
      changeSet: { reasonCode: "OTHER", internalReason: "Browser template fixture" },
    } });
    expect(imported.status()).toBe(200);
    const { projectId: sourceId } = await imported.json() as { projectId: string };

    await page.goto("/");
    await selectProject(page, sourceId);
    if (width === 1440) {
      let releaseEditing!: () => void;
      const editingReady = new Promise<void>(resolve => { releaseEditing = resolve; });
      await page.route(`**/api/projects/${sourceId}/editing`, async route => {
        await editingReady;
        await route.continue();
      }, { times: 1 });
      try {
        await enterEditMode(page);
        const switcher = await openProjectSwitcher(page);
        await expect(switcher.getByRole("button", { name: "New project from template…" })).toBeDisabled();
      } finally { releaseEditing(); }
    } else {
      await enterEditMode(page);
    }
    const switcher = await openProjectSwitcher(page);
    await switcher.getByRole("button", { name: "Mark as template…" }).click();
    const mark = page.getByRole("dialog", { name: "Mark as template" });
    const markAction = mark.getByRole("button", { name: "Mark as template", exact: true });
    let releaseMark!: () => void;
    const markReady = new Promise<void>(resolve => { releaseMark = resolve; });
    await page.route(`**/api/projects/${sourceId}/template`, async route => {
      await markReady;
      await route.continue();
    }, { times: 1 });
    try {
      await markAction.click();
      await expect(markAction).toHaveAttribute("aria-disabled", "true");
      await expect(markAction).toBeFocused();
    } finally { releaseMark(); }
    await expect(mark).toHaveCount(0);
    await expect(projectSwitcher(page)).toContainText("Template");
    await expect(projectSwitcher(page)).toBeFocused();

    await (await openProjectSwitcher(page)).getByRole("button", { name: "New project from template…" }).click();
    const create = page.getByRole("dialog", { name: "New project from template" });
    const templateProject = create.getByLabel("Template project", { exact: true });
    await expect(templateProject).toBeFocused();
    await templateProject.selectOption(sourceId);
    await create.getByLabel("Project code", { exact: true }).fill(`${code}-CLONE`);
    await create.getByLabel("Project name", { exact: true }).fill(`Template clone ${width}`);
    await expectFixedDialogFooter(create);
    const created = page.waitForResponse(response => response.url().endsWith("/api/projects") && response.request().method() === "POST");
    await create.getByRole("button", { name: "Create project", exact: true }).click();
    const response = await created;
    expect(response.status(), await response.text()).toBe(200);
    const { projectId: targetId } = await response.json() as { projectId: string };
    await expect(create).toHaveCount(0);
    await expect(projectSwitcher(page)).toHaveAttribute("data-project-id", targetId);
    await expect(page.getByRole("button", { name: "Work package 1", exact: true })).toBeVisible();

    await enterEditMode(page);
    await (await openProjectSwitcher(page)).getByRole("button", { name: "Template library…" }).click();
    const library = page.getByRole("dialog", { name: "Template library" });
    const search = library.getByRole("searchbox", { name: "Search templates" });
    await expect(search).toBeFocused();
    await search.fill("No matching group");
    await expect(library.getByText("No template groups found.")).toBeVisible();
    await search.fill(code);
    const templates: TemplateProject[] = await (await page.request.get("/api/projects/templates")).json();
    const groupId = templates.find(project => project.id === sourceId)!.groups[0]!.id;
    await library.getByLabel("Template group", { exact: true }).selectOption(groupId);
    await library.getByLabel("Target project", { exact: true }).selectOption(targetId);
    await library.getByLabel("Target parent", { exact: true }).selectOption({ label: "Source scope" });
    await library.getByRole("button", { name: "Preview copy" }).click();
    await expect(library).toContainText("2 items and 1 estimate will be copied.");
    await expectFixedDialogFooter(library);
    await library.getByRole("button", { name: "Copy items", exact: true }).click();
    await expect(library).toHaveCount(0);
    await expect(projectSwitcher(page)).toBeFocused();

    const scope: ScopeWorkspace = await (await page.request.get(`/api/projects/${targetId}/scope`)).json();
    expect(scope.items.filter(item => item.title === groupTitle)).toHaveLength(2);
    expect(scope.items.filter(item => item.nodeType === "WORK_PACKAGE").map(item => item.estimate?.expectedEffortHours)).toEqual(["10.000000", "10.000000"]);

    await selectProject(page, sourceId);
    await enterEditMode(page);
    await (await openProjectSwitcher(page)).getByRole("button", { name: "Remove from templates…" }).click();
    const unmark = page.getByRole("dialog", { name: "Remove from templates" });
    await unmark.getByRole("button", { name: "Remove from templates", exact: true }).click();
    await expect(unmark).toHaveCount(0);
    await expect(projectSwitcher(page).locator(".project-tag")).toHaveCount(0);
  });
}
