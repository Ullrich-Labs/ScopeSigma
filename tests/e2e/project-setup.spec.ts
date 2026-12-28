import { pickChangeSet, chooseChangeSet, expectWorkingChangeSet, changeSetButton, changeSetChooser, expectPhaseListAfterSave, paneEditor, phaseList } from "./change-set";
import { addScopeItem } from "./grid-toolbar";
import { editingBar, enterEditMode, enterViewMode, expectMode, modeButton } from "./app-bar";
import { expect, test, type Page } from "./base-test";
import { mkdir } from "node:fs/promises";
import { chooseProjectAction, expectSelectedProject, listedProjectIds, projectSwitcher, selectedProjectId, selectProject } from "./project-switcher";
import { detailsPane } from "./details-pane";
import { actorHeaders, actorHeadersFor, editingSnapshot } from "./browser-helpers";
import { setFilter } from "./filters";

async function capture(page: Page, width: number, name: string) {
  if (!process.env.SETUP_SCREENSHOTS) return;
  await mkdir(process.env.SETUP_SCREENSHOTS, { recursive: true });
  await page.screenshot({ path: `${process.env.SETUP_SCREENSHOTS}/${width}-${name}.png` });
}
for (const viewport of [{ width: 1440, height: 900 }, { width: 1280, height: 720 }]) {
  test(`UI-created pilot project and vocabulary at ${viewport.width}`, async ({ page }) => {
    test.setTimeout(180_000);
    await page.setViewportSize(viewport);
    // Exercise the real empty-directory entry path without deleting fixture projects.
    await page.route("**/api/projects", route => route.request().method() === "GET" ? route.fulfill({ json: [] }) : route.continue());
    await page.goto("/");
    await expect(page.getByRole("heading", { name: "No projects yet" })).toBeVisible();
    await capture(page, viewport.width, "empty");
    await page.getByRole("button", { name: "Create project", exact: true }).click();
    const profile = page.getByRole("dialog", { name: "Your name", exact: true });
    await expect(profile).toContainText("Enter your name before editing.");
    await profile.getByLabel("Your name", { exact: true }).fill("Setup pilot author");
    await profile.getByRole("button", { name: "Save name", exact: true }).click();
    await expect(editingBar(page)).toBeVisible();
    const create = page.getByRole("dialog", { name: "Create project", exact: true });
    // Cancelling the first project preserves Edit and still lets the user leave it.
    await create.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(editingBar(page)).toBeVisible();
    await expect(modeButton(page, "Editing")).toBeEnabled();
    await enterViewMode(page);
    await expect(editingBar(page)).toHaveCount(0);
    await page.getByRole("button", { name: "Create project", exact: true }).click();
    await create.getByLabel("Project code").fill(`PILOT-${viewport.width}-${crypto.randomUUID()}`);
    await create.getByLabel("Project name").fill("Pilot setup from the UI");
    await expect(create.getByText("Project code and name cannot be changed later. Check the spelling before creating the project.", { exact: true })).toBeVisible();
    await expect(create.getByText("The first group uses the project name as its starting title. You can edit the group title separately.", { exact: true })).toBeVisible();
    await capture(page, viewport.width, "create-project");
    await page.unroute("**/api/projects");
    let rejectDirectoryRefresh = true;
    await page.route("**/api/projects", route => {
      if (route.request().method() === "GET" && rejectDirectoryRefresh) {
        return route.fulfill({ status: 503, json: { error: { message: "Directory refresh interrupted. Retry with this form." } } });
      }
      return route.continue();
    });
    const createdResponse = page.waitForResponse(response => response.request().method() === "POST" && response.url().endsWith("/api/projects"));
    await create.getByRole("button", { name: "Create project", exact: true }).click();
    const creation = await createdResponse; expect(creation.ok()).toBe(true);
    const { projectId, bootstrapChangeSetId } = await creation.json();
    // A committed bootstrap followed by a failed directory read must remain retryable.
    await expect(create.getByRole("alert")).toContainText("Directory refresh interrupted");
    rejectDirectoryRefresh = false;
    const replayResponse = page.waitForResponse(response => response.request().method() === "POST" && response.url().endsWith("/api/projects"));
    await create.getByRole("button", { name: "Create project", exact: true }).click();
    expect(await (await replayResponse).json()).toMatchObject({ projectId, replayed: true });
    await page.unroute("**/api/projects");
    await expectSelectedProject(page, projectId);
    await expectMode(page, "Editing");
    await expect(changeSetChooser(page)).toBeVisible();
    await expect(page.getByRole("status").filter({ hasText: "Project created." })).toContainText("BOOTSTRAP · Create project");
    const saved = async () => {
      await expect(page.getByRole("dialog")).toHaveCount(0);
      await expect(detailsPane(page).locator(".pane-editor")).toBeHidden();
      await expectMode(page, "Editing");
      await expect(editingBar(page)).toBeVisible();
      await expectWorkingChangeSet(page, "BOOTSTRAP");
    };
    await pickChangeSet(page, bootstrapChangeSetId);
    await expect(page.getByRole("button", { name: "Project setup", exact: true })).toBeEnabled();
    // New project moved into the project switcher (D-137).
    await chooseProjectAction(page, "New project…");
    await expect(page.getByRole("dialog", { name: "Create project", exact: true })).toBeVisible();
    await page.getByRole("dialog", { name: "Create project", exact: true }).getByRole("button", { name: "Cancel", exact: true }).click();
    const toolbar = page.getByRole("group", { name: "Editing tools" });
    // All toolbar actions must stay within the compact laptop viewport.
    for (const button of await toolbar.getByRole("button").all()) {
      const bounds = await button.boundingBox(); expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(viewport.width);
    }
    await capture(page, viewport.width, "edit-toolbar");
    await page.getByRole("button", { name: "Project setup", exact: true }).click();
    const setup = page.getByRole("dialog", { name: "Project setup", exact: true });
    for (const section of ["Staffing", "Weekly hours import", "Tags", "Dimensions", "Department/Expertise", "Resource types"]) {
      await expect(setup.getByRole("heading", { name: section, exact: true })).toBeVisible();
    }
    await expect(setup.getByText(/A dimension is a named list of choices.*Machine.*Line A and Line B/)).toBeVisible();
    await setup.getByRole("button", { name: "Add tag", exact: true }).click();
    await expect(setup.getByLabel("Tag name", { exact: true })).toHaveAccessibleDescription("The label users select on a scope item, such as Safety review.");
    await setup.getByLabel("Tag name", { exact: true }).fill("Pilot feature");
    await setup.getByRole("button", { name: "Add tag", exact: true }).click();
    await setup.getByLabel("Tag name", { exact: true }).nth(1).fill("ＰＩＬＯＴ  feature");
    await setup.getByRole("button", { name: "Add dimension", exact: true }).click();
    await expect(setup.getByLabel("Dimension key")).toHaveValue("machine");
    await expect(setup.getByLabel("Value selection")).toHaveValue("false");
    const dimensionHelp = setup.getByRole("button", { name: "Help: Dimension key", exact: true });
    await dimensionHelp.focus();
    await expect(setup.getByRole("tooltip")).toContainText("An internal key that identifies this dimension permanently.");
    await page.keyboard.press("Escape");
    await dimensionHelp.hover();
    await expect(setup.getByRole("tooltip")).toBeVisible();
    await page.keyboard.press("Escape");
    await setup.getByRole("button", { name: "Add value to Machine", exact: true }).click();
    await setup.getByLabel("Value label", { exact: true }).fill("Line A");
    await expect(setup.getByLabel("Value key", { exact: true })).toHaveValue("Line A");
    await setup.getByRole("button", { name: "Add value to Machine", exact: true }).click();
    await setup.getByLabel("Value label", { exact: true }).nth(1).fill("Line B");
    await setup.getByRole("button", { name: "Add dimension", exact: true }).click();
    await setup.getByLabel("Dimension name", { exact: true }).nth(1).fill("Area");
    await expect(setup.getByLabel("Dimension key", { exact: true }).nth(1)).toHaveValue("area");
    await setup.getByRole("button", { name: "Add value to Area", exact: true }).click();
    await setup.getByLabel("Value label", { exact: true }).nth(2).fill("Assembly");
    for (const [name, key] of [["PLC", "plc"], ["Software", "sw"]]) {
      await setup.getByRole("button", { name: "Add resource type", exact: true }).click();
      await setup.getByLabel("Resource type name", { exact: true }).last().fill(name!);
      await setup.getByLabel("Resource type key", { exact: true }).last().fill(key!);
    }
    // Dirty close keeps the full proposal until explicitly discarded.
    await setup.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(setup.getByText("Discard unsaved changes?", { exact: true })).toBeVisible();
    await setup.getByRole("button", { name: "Keep editing", exact: true }).click();
    const failedResponse = page.waitForResponse(response => response.request().method() === "POST" && response.url().endsWith(`/api/projects/${projectId}/editing`));
    await setup.getByRole("button", { name: "Save setup", exact: true }).click();
    expect((await failedResponse).status()).toBe(422);
    await expect(setup.getByLabel("Tag name", { exact: true }).nth(1)).toHaveAttribute("aria-invalid", "true");
    await capture(page, viewport.width, "setup-error");
    // Whole-list edits remove stale server row associations.
    await setup.getByRole("button", { name: "Remove tag", exact: true }).nth(1).click();
    await expect(setup.getByLabel("Tag name", { exact: true })).not.toHaveAttribute("aria-invalid", "true");
    await setup.getByRole("button", { name: "Save setup", exact: true }).click(); await saved();
    await page.getByRole("button", { name: "Phases", exact: true }).click();
    await page.getByRole("button", { name: "Add phase", exact: true }).click();
    await page.getByLabel("Phase name", { exact: true }).fill("Implementation");
    await page.getByLabel("Start date", { exact: true }).fill("2026-11-02");
    await page.getByLabel("Phase duration (days)", { exact: true }).fill("10");
    // A phase save returns to the phase list in the pane (D-137 slice 10); Close it before adding scope.
    await page.getByRole("button", { name: "Create phase", exact: true }).click(); await expectPhaseListAfterSave(page);
    await phaseList(page).getByRole("button", { name: "Close", exact: true }).click(); await saved();
    await addScopeItem(page, "Group", "at top level");
    await page.getByLabel("Title", { exact: true }).fill("Pilot group");
    await page.getByRole("button", { name: "Create item", exact: true }).click(); await saved();
    await addScopeItem(page, "Work package", "at top level");
    await page.getByLabel("Title", { exact: true }).fill("Pilot controls");
    await page.getByRole("combobox", { name: "Contract type", exact: true }).selectOption("EFFORT_BASED");
    await paneEditor(page, "Add work package").getByLabel("Department/Expertise", { exact: true }).selectOption({ label: "Engineering" });
    await paneEditor(page, "Add work package").getByLabel("Machine", { exact: true }).selectOption({ label: "Line A" });
    await page.getByLabel("Area", { exact: true }).selectOption({ label: "Assembly" });
    await page.getByRole("checkbox", { name: "FEATURE: Pilot feature", exact: true }).check();
    await page.getByRole("button", { name: "Add resource requirement", exact: true }).click();
    await page.getByLabel("Resource 1", { exact: true }).selectOption({ label: "PLC" });
    await page.getByLabel("Phase for resource 1", { exact: true }).selectOption({ label: "Implementation" });
    await page.getByLabel("Qualitative only", { exact: true }).uncheck();
    await page.getByLabel("Assignment 1 · %", { exact: true }).fill("20");
    await paneEditor(page, "Add work package").getByLabel("Machine", { exact: true }).scrollIntoViewIfNeeded();
    await capture(page, viewport.width, "scope-choices");
    await page.getByRole("button", { name: "Create item", exact: true }).click(); await saved();
    await page.getByRole("button", { name: "Pilot controls", exact: true }).click();
    await detailsPane(page).getByRole("button", { name: "Create estimate", exact: true }).click();
    const models = await page.getByLabel("Calculator version", { exact: true }).locator("option").allTextContents();
    const direct = models.find(name => /direct/i.test(name))!;
    await page.getByLabel("Calculator version", { exact: true }).selectOption({ label: direct });
    await page.getByLabel("Direct expected effort · h", { exact: true }).fill("10");
    await expect(page.getByLabel("Allocation 1 hours", { exact: true })).toHaveValue("10");
    await page.getByLabel("Allocation 1 hours", { exact: true }).fill("10");
    await page.getByRole("button", { name: "Validate calculation", exact: true }).click();
    await expect(page.getByRole("button", { name: "Save estimate", exact: true })).toBeEnabled();
    await page.getByRole("button", { name: "Save estimate", exact: true }).click(); await saved();
    await setFilter(page, "Features", ["Pilot feature"]);
    await setFilter(page, "Machine", ["Line A"]);
    await expect(page.getByTestId("matching-count")).toContainText("1");
    await expect(page.getByRole("treegrid")).toContainText("Line A");
    await page.locator(".demand-summary > summary").click();
    await expect(page.locator(".demand-popover")).toContainText("PLC");
    await expect(page.locator(".demand-popover")).toContainText("0.2");
    await expect(page.locator(".demand-popover")).toContainText("2026-11-02 → 2026-11-13");
    await expect(page.locator(".demand-popover")).toContainText("14.2");
    await capture(page, viewport.width, "daily-machine");
    await expect(page.getByTestId("expected-summary")).toContainText("10");
  });
}

test("entering Edit pins the implicit project across a save and earlier project creation", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("scopesigma:local-actor", JSON.stringify({
    actorKey: "1b377cb6-3e49-44e5-a084-a5363288bc53", displayName: "Project pin author", email: "", initials: "",
  })));
  await page.goto("/");
  await expect(projectSwitcher(page)).toBeEnabled();
  const projectId = await selectedProjectId(page); // No explicit project selection.
  await enterEditMode(page);
  await changeSetButton(page).click();
  await changeSetChooser(page).getByRole("button", { name: "New Change Set", exact: true }).click();
  await page.getByLabel("Internal reason", { exact: true }).fill("Keep edits on the project where Edit was entered");
  const created = await page.request.post("/api/projects", {
    headers: await actorHeaders(page),
    data: { requestId: crypto.randomUUID(), code: `000-PIN-${crypto.randomUUID()}`, name: "Earlier code created in another browser" },
  });
  expect(created.ok()).toBe(true);
  const earlier = await created.json();
  const directory = await (await page.request.get("/api/projects")).json();
  expect(directory[0].id).toBe(earlier.projectId);
  const refresh = page.waitForResponse(response => response.request().method() === "GET" && response.url().endsWith("/api/projects"));
  await page.getByRole("button", { name: "Create Change Set", exact: true }).click();
  await refresh;
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expectSelectedProject(page, projectId);
  expect((await listedProjectIds(page))[0]).toBe(earlier.projectId);
  await expect(editingBar(page)).toBeVisible();
  await expectMode(page, "Editing");
  await expect(paneEditor(page, "New Change Set")).toBeHidden();
  await expect(changeSetButton(page)).toHaveText("Change");
});

for (const viewport of [{ width: 1280, height: 720 }]) {
  test(`rename and terminal retirement of a project choice at ${viewport.width}`, viewport.width === 1280 ? { tag: "@core" } : {}, async ({ page }) => {
    await page.setViewportSize(viewport);
    const actor = { actorKey: crypto.randomUUID(), displayName: "Vocabulary browser author", email: "", initials: "" };
    await page.addInitScript(actor => localStorage.setItem("scopesigma:local-actor", JSON.stringify(actor)), actor);
    const headers = actorHeadersFor(actor);
    const response = await page.request.post("/api/projects", { headers, data: { requestId: crypto.randomUUID(), code: `VOCAB-${crypto.randomUUID()}`, name: "Vocabulary browser flow" } });
    expect(response.ok()).toBe(true);
    const { projectId, bootstrapChangeSetId: changeSetId } = await response.json();
    expect((await page.request.post(`/api/projects/${projectId}/editing`, { headers, data: { action: "projectSetup.add", requestId: crypto.randomUUID(), changeSetId, values: { tags: [{ category: "FEATURE", name: "Robot" }, { category: "FEATURE", name: "Spare" }], dimensions: [], dimensionValues: [], resourceTypes: [] } } })).ok()).toBe(true);
    await page.goto("/");
    await selectProject(page, projectId);
    await enterEditMode(page);
    await chooseChangeSet(page, changeSetId);
    await page.getByRole("button", { name: "Project setup", exact: true }).click();
    await page.getByRole("button", { name: "Rename Robot", exact: true }).click();
    const rename = page.getByRole("dialog", { name: "Rename choice", exact: true });
    await expect(rename).toContainText("Old baselines and reports keep the old name");
    await rename.getByLabel("New name", { exact: true }).fill("Spare");
    await rename.getByRole("button", { name: "Save name", exact: true }).click();
    await expect(rename.getByLabel("New name", { exact: true })).toHaveAttribute("aria-invalid", "true");
    const state = await editingSnapshot(page, projectId);
    const tag = state.tags.find((row: { name: string }) => row.name === "Robot")!;
    expect((await page.request.post(`/api/projects/${projectId}/editing`, { headers, data: { action: "vocabulary.rename", requestId: crypto.randomUUID(), changeSetId, kind: "TAG", id: tag.id, baseRevisionId: null, name: "Remote name" } })).ok()).toBe(true);
    await rename.getByLabel("New name", { exact: true }).fill("Corrected robot");
    await rename.getByRole("button", { name: "Save name", exact: true }).click();
    await expect(rename.getByRole("button", { name: "Reload current choice", exact: true })).toBeVisible();
    await rename.getByRole("button", { name: "Reload current choice", exact: true }).click();
    await expect(rename).toContainText("Remote name");
    await rename.getByRole("button", { name: "Save name", exact: true }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await page.getByRole("button", { name: "Project setup", exact: true }).click();
    await page.getByRole("button", { name: "Retire Corrected robot", exact: true }).click();
    const retire = page.getByRole("dialog", { name: "Retire choice", exact: true });
    await expect(retire).toContainText("rename the choice before retiring it");
    await retire.getByRole("checkbox").check();
    await retire.getByRole("button", { name: "Retire choice", exact: true }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await page.getByRole("button", { name: "Project setup", exact: true }).click();
    const setup = page.getByRole("dialog", { name: "Project setup", exact: true });
    await expect(setup).toContainText("Corrected robot · Retired");
    await expect(setup.getByRole("button", { name: "Rename Corrected robot", exact: true })).toHaveCount(0);
    await capture(page, viewport.width, "vocabulary-retired");
  });
}

for (const existingItem of [false, true]) {
  test(`creates project choices from a ${existingItem ? "saved" : "new"} work package draft`, { tag: "@core" }, async ({ page }) => {
    test.setTimeout(90_000);
    await page.setViewportSize(existingItem ? { width: 1440, height: 900 } : { width: 1280, height: 720 });
    const actor = { actorKey: crypto.randomUUID(), displayName: "Inline choices author", email: "", initials: "" };
    await page.addInitScript(value => localStorage.setItem("scopesigma:local-actor", JSON.stringify(value)), actor);
    const headers = actorHeadersFor(actor);
    const response = await page.request.post("/api/projects", { headers, data: {
      requestId: crypto.randomUUID(), code: `CHOICES-${crypto.randomUUID()}`, name: "Inline project choices",
    } });
    expect(response.ok()).toBe(true);
    const { projectId, bootstrapChangeSetId: changeSetId } = await response.json();
    const bootstrap = await editingSnapshot(page, projectId);
    const root = bootstrap.items.find(item => item.values.nodeType === "GROUP" && item.values.parentScopeItemId === null);
    expect(root?.values.title).toBe("Inline project choices");
    let itemId: string | undefined;
    if (existingItem) {
      const result = await page.request.post(`/api/projects/${projectId}/editing`, { headers, data: {
        action: "scope.create", requestId: crypto.randomUUID(), changeSetId,
        values: { nodeType: "WORK_PACKAGE", contractType: "EFFORT_BASED", title: "Existing work package", parentScopeItemId: root!.id, sortOrder: 0, resourceAssignments: [], departmentId: bootstrap.departments[0]!.id },
      } });
      expect(result.ok(), await result.text()).toBe(true);
      itemId = (await result.json()).entityId;
    }
    const original = await editingSnapshot(page, projectId);
    await page.goto("/");
    await selectProject(page, projectId);
    await expect(page.getByRole("button", { name: "New tag…" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "New resource type…" })).toHaveCount(0);
    await enterEditMode(page);
    await chooseChangeSet(page, changeSetId);
    if (existingItem) {
      await page.getByRole("button", { name: "Existing work package", exact: true }).click();
      await detailsPane(page).getByRole("button", { name: "Edit item", exact: true }).click();
    } else {
      await addScopeItem(page, "Work package", "at top level");
    }
    const editor = paneEditor(page, existingItem ? "Edit item" : "Add work package");
    const draftTitle = "Work package with new choices";
    const draftDescription = "A description entered before either vocabulary save.";
    await editor.getByLabel("Title", { exact: true }).fill(draftTitle);
    await editor.getByLabel("Description", { exact: true }).fill(draftDescription);
    if (!existingItem) {
      await editor.getByLabel("Department/Expertise", { exact: true }).selectOption({ label: "Engineering" });
      await editor.getByRole("combobox", { name: "Contract type", exact: true }).selectOption("EFFORT_BASED");
    }
    await expect(editor.getByText("No tags yet. Create one here or in Project Setup.")).toBeVisible();
    await expect(editor.getByText("No resource types yet. Create one here or in Project Setup.")).toBeVisible();

    for (const [kind, name, duplicateMessage] of [
      ["tag", "Assembly ready", "This tag already exists in this category."],
      ["resource type", "Line operator", "This name already exists in this list or project."],
    ] as const) {
      const trigger = editor.getByRole("button", { name: `New ${kind}…`, exact: true });
      await trigger.click();
      const dialog = page.getByRole("dialog", { name: `New ${kind}`, exact: true });
      const input = dialog.getByRole("textbox", { name: "Name", exact: true });
      await expect(input).toBeFocused();
      await input.fill("Cancel this choice");
      await input.press("Escape");
      await expect(dialog).toBeHidden();
      await expect(trigger).toBeFocused();

      const interrupt = existingItem && kind === "tag";
      const editingUrl = `**/api/projects/${projectId}/editing`;
      if (interrupt) await page.route(editingUrl, async route => {
        if (route.request().method() !== "POST") return route.continue();
        const saved = await route.fetch();
        expect(saved.ok()).toBe(true);
        await route.abort();
      });
      await trigger.click();
      await input.fill(name);
      await input.press("Enter");
      if (interrupt) {
        await expect(dialog.getByRole("alert")).toContainText("It is not clear whether the tag was created.");
        await page.unroute(editingUrl);
        await dialog.getByRole("button", { name: "Retry save", exact: true }).click();
      }
      await expect(dialog).toBeHidden();
      await expect(trigger).toBeFocused();
      await expect(editor.getByLabel("Title", { exact: true })).toHaveValue(draftTitle);
      await expect(editor.getByLabel("Description", { exact: true })).toHaveValue(draftDescription);

      await trigger.click();
      await input.fill(`  ${name.toUpperCase()}  `);
      await dialog.getByRole("button", { name: `Create ${kind}`, exact: true }).click();
      await expect(input).toHaveAccessibleDescription(new RegExp(duplicateMessage.replaceAll(".", "\\.")));
      await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
      await expect(dialog).toBeHidden();
    }
    const afterVocabulary = await editingSnapshot(page, projectId);
    expect(afterVocabulary.sequence).toBe(original.sequence + 2);
    const [tag] = afterVocabulary.tags;
    const [resource] = afterVocabulary.resourceTypes;
    expect(afterVocabulary.tags).toHaveLength(1);
    expect(afterVocabulary.resourceTypes).toHaveLength(1);
    expect(tag?.name).toBe("Assembly ready");
    expect(resource?.name).toBe("Line operator");
    expect(afterVocabulary.items).toEqual(original.items);
    await expect(editor.getByRole("checkbox", { name: "FEATURE: Assembly ready", exact: true })).toBeChecked();
    await expect(editor.getByLabel("Resource 1", { exact: true })).toHaveValue(resource!.id);

    const guard = page.getByRole("dialog", { name: "Discard unsaved changes?", exact: true });
    for (const picker of ["Tags", "Resource requirements"]) {
      await editor.getByRole("group", { name: picker, exact: true }).getByRole("button", { name: "Open Project Setup", exact: true }).click();
      await expect(guard).toBeVisible();
      await guard.getByRole("button", { name: "Keep editing", exact: true }).click();
      await expect(editor.getByLabel("Description", { exact: true })).toHaveValue(draftDescription);
    }
    await editor.getByRole("button", { name: existingItem ? "Save item" : "Create item", exact: true }).click();
    await expect(editor).toBeHidden();
    const saved = await editingSnapshot(page, projectId);
    expect(saved.sequence).toBe(afterVocabulary.sequence + 1);
    const item = saved.items.find(row => row.values.title === draftTitle);
    if (itemId) expect(item?.id).toBe(itemId);
    expect(item?.values).toMatchObject({ description: draftDescription, tagIds: [tag!.id],
      resourceAssignments: [{ resourceTypeId: resource!.id, assignmentUnits: null }],
    });

    if (existingItem) {
      await detailsPane(page).getByRole("button", { name: "Edit item", exact: true }).click();
      await editor.getByLabel("Title", { exact: true }).fill("Discard this proposed title");
      await editor.getByRole("group", { name: "Tags", exact: true }).getByRole("button", { name: "Open Project Setup", exact: true }).click();
      await guard.getByRole("button", { name: "Discard and continue", exact: true }).click();
      const setup = page.getByRole("dialog", { name: "Project setup", exact: true });
      await expect(setup).toContainText("FEATURE · Assembly ready");
      await expect(setup).toContainText("Line operator");
      await expect(setup).not.toContainText("Discard this proposed title");
      expect((await editingSnapshot(page, projectId)).sequence).toBe(saved.sequence);
    }
  });
}
