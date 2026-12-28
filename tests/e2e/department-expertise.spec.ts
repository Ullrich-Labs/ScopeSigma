import { expect, test } from "./attributed-test";
import { enterEditMode } from "./app-bar";
import { chooseChangeSet, paneEditor } from "./change-set";
import { addScopeItem } from "./grid-toolbar";
import { selectProject } from "./project-switcher";
import { actorHeaders, editingSnapshot, expectSavedEditor } from "./browser-helpers";

/**
 * D-208 / ADR-109: the project's Department/Expertise list in Project setup (add, rename, retire)
 * and the required choice in the work-package editor, including the "New department…" shortcut.
 */
for (const viewport of [{ width: 1440, height: 900 }, { width: 1280, height: 720 }]) {
  test(`Department/Expertise list and required editor choice at ${viewport.width}`, async ({ page }) => {
    test.setTimeout(120_000);
    await page.setViewportSize(viewport);
    await page.goto("/");
    const headers = await actorHeaders(page);
    const created = await page.request.post("/api/projects", { headers, data: { requestId: crypto.randomUUID(), code: `DEPT-${crypto.randomUUID()}`, name: "Department browser flow" } });
    expect(created.ok()).toBe(true);
    const { projectId, bootstrapChangeSetId: changeSetId } = await created.json();
    await page.reload();
    await selectProject(page, projectId);
    await enterEditMode(page);
    await chooseChangeSet(page, changeSetId);

    // Project setup lists the starter entries and adds a new one.
    await page.getByRole("button", { name: "Project setup", exact: true }).click();
    let setup = page.getByRole("dialog", { name: "Project setup", exact: true });
    for (const name of ["Project Management", "Engineering", "Software", "Testing", "Service"]) await expect(setup).toContainText(name);
    await setup.getByRole("button", { name: "Add department", exact: true }).click();
    await setup.getByLabel("Department/Expertise name", { exact: true }).fill("Commissioning");
    await setup.getByRole("button", { name: "Save setup", exact: true }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);

    // Rename and retire each take their own save.
    await page.getByRole("button", { name: "Project setup", exact: true }).click();
    await page.getByRole("button", { name: "Rename Testing", exact: true }).click();
    const rename = page.getByRole("dialog", { name: "Rename choice", exact: true });
    await rename.getByLabel("New name", { exact: true }).fill("Test and QA");
    await rename.getByRole("button", { name: "Save name", exact: true }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await page.getByRole("button", { name: "Project setup", exact: true }).click();
    await page.getByRole("button", { name: "Retire Service", exact: true }).click();
    const retire = page.getByRole("dialog", { name: "Retire choice", exact: true });
    await retire.getByRole("checkbox").check();
    await retire.getByRole("button", { name: "Retire choice", exact: true }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await page.getByRole("button", { name: "Project setup", exact: true }).click();
    setup = page.getByRole("dialog", { name: "Project setup", exact: true });
    await expect(setup).toContainText("Service · Retired");
    await expect(setup).toContainText("Test and QA");
    await expect(setup).toContainText("Commissioning");
    await setup.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);

    // A group has no Department/Expertise field.
    await addScopeItem(page, "Group", "at top level");
    await expect(paneEditor(page, "Add group").getByLabel("Department/Expertise", { exact: true })).toHaveCount(0);
    await paneEditor(page, "Add group").getByLabel("Title", { exact: true }).fill("Line");
    await page.getByRole("button", { name: "Create item", exact: true }).click();
    await expectSavedEditor(page);

    // The work-package choice is required, offers active entries only, and can add a new entry.
    await addScopeItem(page, "Work package", "at top level");
    const editor = paneEditor(page, "Add work package");
    const department = editor.getByLabel("Department/Expertise", { exact: true });
    await page.getByRole("combobox", { name: "Contract type", exact: true }).selectOption("EFFORT_BASED");
    await editor.getByLabel("Title", { exact: true }).fill("Site acceptance");
    await expect(department).toHaveValue("");
    await expect(department.getByRole("option")).toHaveText(["Choose Department/Expertise", "Project Management", "Engineering", "Software", "Test and QA", "Commissioning"]);
    await page.getByRole("button", { name: "Create item", exact: true }).click();
    await expect(editor).toBeVisible();
    await expect(department).toHaveAttribute("aria-invalid", "true");
    await expect(editor).toContainText("Choose a Department/Expertise.");
    expect((await editingSnapshot(page, projectId)).items.some(item => item.values.title === "Site acceptance")).toBe(false);

    // "New department…" is the shared inline-choice dialog (#931): a duplicate name is rejected by the server.
    const trigger = editor.getByRole("button", { name: "New department…", exact: true });
    const dialog = page.getByRole("dialog", { name: "New department", exact: true });
    const input = dialog.getByRole("textbox", { name: "Name", exact: true });
    await trigger.click();
    await expect(input).toBeFocused();
    await input.fill(" commissioning ");
    await dialog.getByRole("button", { name: "Create department", exact: true }).click();
    await expect(dialog).toContainText(/already exists/i);
    // A failed save followed by Cancel leaves the shortcut usable again; the item save stays blocked while it is open.
    let failed = false;
    await page.route(`**/api/projects/${projectId}/editing`, async route => {
      if (!failed && route.request().method() === "POST" && route.request().postDataJSON()?.action === "projectSetup.add") {
        failed = true;
        await route.fulfill({ status: 503, json: { error: { message: "Synthetic outage. Try again." } } });
      } else await route.continue();
    });
    await input.fill("Field service");
    await dialog.getByRole("button", { name: "Create department", exact: true }).click();
    await expect(dialog).toContainText("Synthetic outage");
    await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(dialog).toBeHidden();
    await expect(trigger).toBeFocused();
    await trigger.click();
    await input.fill("Field service");
    await dialog.getByRole("button", { name: "Create department", exact: true }).click();
    await expect(dialog).toBeHidden();
    await expect(department.getByRole("option", { selected: true })).toHaveText("Field service");
    await expect(editor.getByLabel("Title", { exact: true })).toHaveValue("Site acceptance");
    await page.getByRole("button", { name: "Create item", exact: true }).click();
    await expectSavedEditor(page);

    const snapshot = await editingSnapshot(page, projectId);
    const item = snapshot.items.find(row => row.values.title === "Site acceptance")!;
    expect(snapshot.departments.find(row => row.id === item.values.departmentId)?.name).toBe("Field service");
    expect(snapshot.departments.map(row => [row.name, row.lifecycleState])).toEqual([
      ["Project Management", "ACTIVE"], ["Engineering", "ACTIVE"], ["Software", "ACTIVE"], ["Test and QA", "ACTIVE"], ["Service", "RETIRED"], ["Commissioning", "ACTIVE"], ["Field service", "ACTIVE"],
    ]);
  });
}
