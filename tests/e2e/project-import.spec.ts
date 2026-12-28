import { chooseChangeSet, createChangeSet, paneEditor } from "./change-set";
import { enterEditMode, expectMode } from "./app-bar";
import { expectFixedDialogFooter } from "./dialog-footer-check";
import { test, expect } from "./base-test";
import { readFileSync, mkdirSync } from "node:fs";
import { postUpload } from "./upload-request";
import { transferFixture } from "../../src/domain/project-transfer/fixtures";
import { IMPORT_BODY_LIMIT } from "../../src/domain/project-transfer/transport";
import { PROJECT_TRANSFER_LIMITS } from "../../src/contracts/project-transfer";
import { chooseProjectAction, expectSelectedProject, selectProject } from "./project-switcher";
import { editingSnapshot } from "./browser-helpers";
const example = readFileSync("docs/templates/ai-project-intake/example-project-intake-1.0.json", "utf8");
for (const viewport of [{ width: 1440, height: 900 }, { width: 1280, height: 720 }]) {
  test(`W3 acknowledgements survive validation after changing code at ${viewport.width}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    const consoleErrors: string[] = [];
    page.on("pageerror", e => consoleErrors.push(e.message));
    page.on("console", message => { if (message.type() === "error" || message.type() === "warning") consoleErrors.push(message.text()); });
    await page.goto("/"); await expect(page).toHaveTitle(/ScopeΣ/);
    await enterEditMode(page);
    const profile = page.getByRole("dialog", { name: "Your name", exact: true });
    await profile.getByLabel("Your name", { exact: true }).fill("Project importer");
    await profile.getByRole("button", { name: "Save name", exact: true }).click();
    await chooseProjectAction(page, "Import project…");
    const dialog = page.getByRole("dialog", { name: "Import project", exact: true });
    await expect(dialog).not.toContainText("Code or name changed.");
    const pickerField = dialog.locator(".file-picker-field");
    const chooseFile = dialog.getByRole("button", { name: "Choose file", exact: true });
    await expect(pickerField).toHaveText("Click here to select a file");
    await expect(pickerField.getByRole("button", { name: "Choose file", exact: true })).toHaveCount(0);
    const chooseBox = await chooseFile.boundingBox(), fieldBox = await pickerField.boundingBox();
    expect(chooseBox!.x + chooseBox!.width).toBeLessThan(fieldBox!.x);
    for (const [control, key] of [[chooseFile, "Enter"], [pickerField, "Space"]] as const) {
      await control.focus();
      const chooser = page.waitForEvent("filechooser"); await control.press(key);
      await (await chooser).setFiles([]);
    }
    const file = JSON.parse(example);
    const stack = [file.scope];
    while (stack.length) { const item = stack.pop(); if (item.estimate) { item.estimate.calculatorVersion = "260722-v1"; break; } stack.push(...(item.children ?? [])); }
    file.project.code = `IMPORT-UI-${viewport.width}-${crypto.randomUUID()}`;
    await dialog.getByLabel("Project JSON file", { exact: true }).setInputFiles({ name: "project.json", mimeType: "application/json", buffer: Buffer.from("\uFEFF" + JSON.stringify(file)) });
    await expect(pickerField).toHaveText("project.json");
    await expect(pickerField.locator("span")).toHaveAttribute("title", "project.json");
    await expect(pickerField).toHaveAccessibleName("Select file for Project JSON file: project.json");
    await expect(pickerField).toHaveAccessibleDescription("project.json");
    await expect(chooseFile).toHaveAccessibleDescription("project.json");
    // The native value is cleared so choosing the same (edited) file again fires another change.
    await expect(dialog.getByLabel("Project JSON file", { exact: true })).toHaveValue("");
    await expect(dialog.locator(".file-picker-next")).toHaveText("File selected. Click Preview import to check it.");
    await expect(dialog.getByRole("button", { name: "Preview import", exact: true })).toHaveClass(/primary-action/);
    await expect(dialog.getByRole("region", { name: "Import preview", exact: true })).toHaveCount(0);
    await dialog.getByRole("button", { name: "Preview import", exact: true }).click();
    await expect(dialog).toContainText("No blocking errors."); await expect(dialog).toContainText("This file uses intake format 1.0.");
    await expect(dialog).toContainText("One robot and one PLC"); await expect(dialog).toContainText("Standard I/O layout");
    await expect(dialog.getByRole("button", { name: "Import project", exact: true })).toBeDisabled();
    await expect(dialog.getByRole("button", { name: "Preview import", exact: true })).toHaveCount(0);
    await expect(dialog.getByRole("button", { name: "Validate changes", exact: true })).toBeFocused();
    const allWarnings = dialog.getByRole("checkbox", { name: "Select all warnings", exact: true });
    const warningChecks = dialog.locator("label.import-warning input[type=checkbox]");
    await allWarnings.check();
    for (const checkbox of await warningChecks.all()) await expect(checkbox).toBeChecked();
    await expect(dialog.getByRole("button", { name: "Import project", exact: true })).toBeEnabled();
    await allWarnings.uncheck();
    for (const checkbox of await warningChecks.all()) await expect(checkbox).not.toBeChecked();
    await expect(dialog.getByRole("button", { name: "Import project", exact: true })).toBeDisabled();
    await warningChecks.first().check();
    await expect(allWarnings).toBeChecked({ indeterminate: true });
    await allWarnings.check();
    await expect(allWarnings).toBeChecked();
    await allWarnings.uncheck();
    const recalculation = dialog.getByRole("checkbox", { name: /Accept recalculation with the current calculator/ });
    await expect(recalculation).toHaveCount(1);
    for (const warning of await dialog.locator("label.import-warning").all()) if (!(await warning.textContent())?.includes("Accept recalculation with the current calculator")) await warning.getByRole("checkbox").check();
    await expect(dialog.getByRole("button", { name: "Import project", exact: true })).toBeDisabled();
    await recalculation.check();
    await expect(dialog.getByRole("button", { name: "Import project", exact: true })).toBeEnabled();
    // Revalidation is the single persistent footer action after a preview exists.
    const revalidate = dialog.getByRole("button", { name: "Validate changes", exact: true });
    const responseAgain = page.waitForResponse(response => response.url().endsWith("/api/projects/import/preview"));
    await revalidate.click(); await responseAgain;
    await expect(dialog.getByRole("button", { name: "Import project", exact: true })).toBeFocused();
    await expectFixedDialogFooter(dialog);
    await expect(dialog.locator("footer").getByRole("button")).toHaveText(["Validate changes", "Cancel", "Import project"]);
    const newCode = file.project.code + "-EDIT";
    await dialog.getByLabel("Project code", { exact: true }).fill(newCode);
    await expect(dialog).toContainText("Code or name changed. Click Validate changes before importing.");
    await expect(dialog.getByRole("button", { name: "Import project", exact: true })).toBeDisabled();
    const validate = dialog.getByRole("button", { name: "Validate changes", exact: true });
    await expect(validate).toHaveClass(/primary-action/);
    await expect(dialog.getByRole("button", { name: "Import project", exact: true })).not.toHaveClass(/primary-action/);
    await validate.click();
    await expect(dialog).not.toContainText("Code or name changed.");
    await expect(validate).not.toHaveClass(/primary-action/);
    for (const checkbox of await warningChecks.all()) await expect(checkbox).toBeChecked();
    await expect(dialog.getByRole("button", { name: "Import project", exact: true })).toBeFocused();
    await expect(dialog.getByRole("button", { name: "Import project", exact: true })).toBeEnabled();
    await dialog.getByLabel("Project code", { exact: true }).fill(newCode + "-ENTER");
    await dialog.getByLabel("Project code", { exact: true }).press("Enter");
    await expect(dialog).not.toContainText("Code or name changed.");
    await expect(dialog.getByRole("button", { name: "Import project", exact: true })).toBeFocused();
    for (const checkbox of await warningChecks.all()) await expect(checkbox).toBeChecked();
    if (process.env.IMPORT_SCREENSHOTS) { mkdirSync(process.env.IMPORT_SCREENSHOTS, { recursive: true }); await page.screenshot({ path: `${process.env.IMPORT_SCREENSHOTS}/${viewport.width}-preview.png` }); }
    const response = page.waitForResponse(r => r.request().method() === "POST" && r.url().endsWith("/api/projects/import/commit"));
    await dialog.getByRole("button", { name: "Import project", exact: true }).click();
    const commit = await response; expect(commit.status()).toBe(200); const result = await commit.json();
    expect((await commit.request().postDataJSON()).code).toBe(newCode + "-ENTER");
    await expect(dialog).toHaveCount(0); await expectSelectedProject(page, result.projectId);
    await expect(page.getByRole("status").filter({ hasText: "Project imported" })).toBeVisible();
    await expectMode(page, "Viewing");
    await expect(page.locator(".app-shell")).toBeVisible(); await expect(page.locator("nextjs-portal")).toHaveCount(0); expect(consoleErrors).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    if (process.env.IMPORT_SCREENSHOTS) await page.screenshot({ path: `${process.env.IMPORT_SCREENSHOTS}/${viewport.width}-imported.png` });
  });
}
test("duplicate code can be validated beside Import project without losing acknowledgements or scrolling to the top", async ({ page, request }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  const file = JSON.parse(example); file.project.code = `DUPLICATE-${crypto.randomUUID()}`;
  const content = JSON.stringify(file);
  const headers = { "X-ScopeSigma-Actor-Key": crypto.randomUUID(), "X-ScopeSigma-Actor-Name": "Duplicate%20tester" };
  const preview = await (await request.post("/api/projects/import/preview", { headers, data: { content } })).json();
  expect(preview.errors).toEqual([]);
  const firstImport = await request.post("/api/projects/import/commit", { headers, data: { content, requestId: crypto.randomUUID(),
    code: file.project.code, name: file.project.name, sha256: preview.sha256, fingerprint: preview.fingerprint,
    acknowledgedWarningIds: preview.warnings.map((w: { id: string }) => w.id), changeSet: { reasonCode: "OTHER", internalReason: "Duplicate fixture" } } });
  expect(firstImport.status()).toBe(200);
  await page.goto("/"); await enterEditMode(page);
  const profile = page.getByRole("dialog", { name: "Your name", exact: true });
  await profile.getByLabel("Your name", { exact: true }).fill("Duplicate tester"); await profile.getByRole("button", { name: "Save name", exact: true }).click();
  await chooseProjectAction(page, "Import project…");
  const dialog = page.getByRole("dialog", { name: "Import project", exact: true });
  await dialog.getByLabel("Project JSON file", { exact: true }).setInputFiles({ name: "duplicate.json", mimeType: "application/json", buffer: Buffer.from(content) });
  await dialog.getByRole("button", { name: "Preview import", exact: true }).click();
  const code = dialog.getByLabel("Project code", { exact: true }), name = dialog.getByLabel("Project name", { exact: true });
  const validate = dialog.getByRole("button", { name: "Validate changes", exact: true }), importButton = dialog.getByRole("button", { name: "Import project", exact: true });
  await expect(code).toHaveAttribute("aria-invalid", "true"); await expect(code).toBeFocused(); await expect(code).toBeInViewport();
  await expect(dialog).toContainText("Project code already exists."); await expect(validate).toHaveClass(/primary-action/);
  await dialog.getByRole("checkbox", { name: "Select all warnings", exact: true }).check();
  await code.fill(`UNIQUE-${crypto.randomUUID()}`);
  await expect(dialog).toContainText("Code or name changed. Click Validate changes before importing.");
  await expect(validate).toHaveClass(/primary-action/); await expect(importButton).not.toHaveClass(/primary-action/);
  // A failed request must appear once, next to the bottom actions.
  let releaseFailure!: () => void;
  const heldFailure = new Promise<void>(resolve => { releaseFailure = resolve; });
  await page.route("**/api/projects/import/preview", async route => {
    await heldFailure;
    await route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: { code: "PREVIEW_FAILED", message: "Validation unavailable. Try again.", retryable: true } }) });
  }, { times: 1 });
  await validate.click();
  await expect(dialog.getByRole("button", { name: "Validating…", exact: true })).toBeDisabled();
  await expect(importButton).toBeDisabled(); releaseFailure();
  await expect(dialog.locator("form").getByRole("alert").filter({ hasText: "Validation unavailable." })).toBeVisible();
  await expect(dialog.getByRole("alert").filter({ hasText: "Validation unavailable." })).toHaveCount(1);
  await validate.click();
  await expect(dialog).toContainText("No blocking errors."); await expect(dialog).not.toContainText("Project code already exists.");
  await expect(code).not.toHaveAttribute("aria-invalid", "true"); await expect(name).not.toHaveAttribute("aria-invalid", "true");
  await expect(dialog).not.toContainText("Validation unavailable."); await expect(validate).not.toHaveClass(/primary-action/);
  for (const checkbox of await dialog.locator("label.import-warning input").all()) await expect(checkbox).toBeChecked();
  await expect(importButton).toBeFocused(); await expect(importButton).toBeInViewport();
  expect(await dialog.locator(".editing-dialog-body").evaluate(element => element.scrollTop)).toBeGreaterThan(0);
  await dialog.getByLabel("Internal reason", { exact: true }).fill("Corrected project code and reviewed warnings");
  await expect(importButton).toBeEnabled(); await expect(importButton).toHaveClass(/primary-action/);
  await page.route("**/api/projects/import/commit", route => route.fulfill({ status: 409, contentType: "application/json",
    body: JSON.stringify({ error: { code: "CONFLICT", message: "A project with this code was just created.", retryable: false } }) }), { times: 1 });
  await importButton.click(); await expect(dialog).toContainText("A project with this code was just created.");
  await validate.click(); await expect(dialog).not.toContainText("A project with this code was just created.");
  await expect(importButton).toBeFocused();
  const committed = page.waitForResponse(response => response.url().endsWith("/api/projects/import/commit"));
  await importButton.click(); expect((await committed).status()).toBe(200); await expect(dialog).toHaveCount(0);
});

test("choosing a different import file clears acknowledged warnings", async ({ page }) => {
  await page.goto("/"); await enterEditMode(page);
  const profile = page.getByRole("dialog", { name: "Your name", exact: true });
  await profile.getByLabel("Your name", { exact: true }).fill("File change tester"); await profile.getByRole("button", { name: "Save name", exact: true }).click();
  await chooseProjectAction(page, "Import project…");
  const dialog = page.getByRole("dialog", { name: "Import project", exact: true });
  const file = JSON.parse(example); file.project.code = `FILE-${crypto.randomUUID()}`;
  const pick = (name: string) => dialog.getByLabel("Project JSON file", { exact: true }).setInputFiles({ name, mimeType: "application/json", buffer: Buffer.from(JSON.stringify(file)) });
  await pick("first.json"); await dialog.getByRole("button", { name: "Preview import", exact: true }).click();
  await dialog.getByRole("checkbox", { name: "Select all warnings", exact: true }).check();
  file.project.code = `DIFFERENT-${crypto.randomUUID()}`;
  await pick("second.json"); await expect(dialog.getByRole("button", { name: "Validate changes", exact: true })).toHaveCount(0);
  await dialog.getByRole("button", { name: "Preview import", exact: true }).click();
  await expect(dialog).toContainText("No blocking errors.");
  await expect(dialog.getByRole("checkbox", { name: "Select all warnings", exact: true })).not.toBeChecked();
  for (const checkbox of await dialog.locator("label.import-warning input").all()) await expect(checkbox).not.toBeChecked();
  await expect(dialog.getByRole("button", { name: "Import project", exact: true })).toBeDisabled();
  // With unacknowledged warnings, a successful validation focuses the nearby Review warnings action.
  await dialog.getByRole("button", { name: "Validate changes", exact: true }).click();
  await expect(dialog.getByRole("button", { name: "Review warnings", exact: true })).toBeFocused();
});

test("built server accepts under transport cap and returns 413 above it through proxy", async ({ request, baseURL }) => {
  const cap = IMPORT_BODY_LIMIT;
  // Escaped quote data fills the FILE byte limit and nearly doubles in the request.
  // The JSON close is beyond 10 MiB, so the old proxy default would yield 400.
  const file = { format: "scopesigma.project-transfer", formatVersion: "1.1", project: { code: "BODY-LIMIT", name: "Body limit" }, reviewNotes: { assumptions: ["x"] } };
  const emptySize = Buffer.byteLength(JSON.stringify(file)) - 1;
  file.reviewNotes.assumptions[0] = '"'.repeat(Math.floor((PROJECT_TRANSFER_LIMITS.maxBytes - emptySize) / 2));
  const content = JSON.stringify(file);
  expect(Buffer.byteLength(content)).toBeLessThanOrEqual(PROJECT_TRANSFER_LIMITS.maxBytes);
  const body = JSON.stringify({ content });
  expect(Buffer.byteLength(body)).toBeGreaterThan(10 * 1024 * 1024);
  console.info("Import body boundary bytes", { file: Buffer.byteLength(content), encodedRequest: Buffer.byteLength(body), cap });
  const headers = { "content-type": "application/json", "X-ScopeSigma-Actor-Key": crypto.randomUUID(), "X-ScopeSigma-Actor-Name": "Body%20tester" };
  const under = await request.post("/api/projects/import/preview", { headers, data: body + " ".repeat(cap - 1 - Buffer.byteLength(body)) });
  expect(under.status()).toBe(200); expect((await under.json()).errors).toEqual([]);
  const overBody = body + " ".repeat(cap + 1 - Buffer.byteLength(body));
  for (const command of ["preview", "commit"]) {
    const over = await postUpload(new URL(`/api/projects/import/${command}`, baseURL), {
      headers: { ...headers, "content-length": String(Buffer.byteLength(overBody)) }, chunks: [overBody],
    });
    expect(over.status).toBe(413); expect(JSON.parse(over.body).error.code).toBe("IMPORT_BODY_TOO_LARGE");
  }
});

test("an import file error blocks commit and E2 highlights and focuses project identity", { tag: "@core" }, async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 }); await page.goto("/");
  await enterEditMode(page);
  const profile = page.getByRole("dialog", { name: "Your name", exact: true });
  await profile.getByLabel("Your name", { exact: true }).fill("Validation tester"); await profile.getByRole("button", { name: "Save name", exact: true }).click();
  await chooseProjectAction(page, "Import project…");
  const dialog = page.getByRole("dialog", { name: "Import project", exact: true });
  await dialog.getByLabel("Project JSON file", { exact: true }).setInputFiles({ name: "broken.json", mimeType: "application/json", buffer: Buffer.from("{") });
  await dialog.getByRole("button", { name: "Preview import", exact: true }).click();
  await expect(dialog).toContainText("Errors block import"); await expect(dialog).toContainText("E1:");
  await expect(dialog.locator(".file-picker-next")).toHaveText("");
  await expect(dialog).not.toContainText("Code or name changed");
  const file = transferFixture(); file.project.code = "bad\u200bcode";
  await dialog.getByLabel("Project JSON file", { exact: true }).setInputFiles({ name: "invalid.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(file)) });
  await dialog.getByRole("button", { name: "Preview import", exact: true }).click();
  await expect(dialog).toContainText("Errors block import"); await expect(dialog).toContainText("E2:/project/code");
  await expect(dialog.getByRole("button", { name: "Import project", exact: true })).toBeDisabled();
  const code = dialog.getByLabel("Project code", { exact: true });
  await expect(code).toHaveAttribute("aria-invalid", "true"); await expect(code).toBeFocused(); await expect(code).toBeInViewport();
  await code.fill("REPAIRED-" + crypto.randomUUID()); await expect(code).not.toHaveAttribute("aria-invalid", "true");
  await dialog.getByRole("button", { name: "Validate changes", exact: true }).click(); await expect(dialog).toContainText("No blocking errors.");
  // Validate changes also reports a whitespace-only required reason before import.
  await dialog.getByLabel("Internal reason", { exact: true }).fill("   ");
  await expect(dialog.getByRole("button", { name: "Import project", exact: true })).toBeDisabled();
  await dialog.getByRole("button", { name: "Validate changes", exact: true }).click();
  const reason = dialog.getByLabel("Internal reason", { exact: true });
  await expect(reason).toHaveAttribute("aria-invalid", "true"); await expect(reason).toBeFocused();
  await code.fill("ANOTHER-" + crypto.randomUUID()); await expect(reason).toHaveAttribute("aria-invalid", "true");
  await reason.fill("Corrected reason"); await expect(reason).not.toHaveAttribute("aria-invalid", "true");
});

for (const command of ["preview", "commit"]) {
  test(`built server rejects chunked ${command} without Content-Length with structured 411`, async ({ baseURL }) => {
    for (const prefix of ['{"content":"valid-prefix"}', '{"content":"incomplete']) {
      const result = await postUpload(new URL(`/api/projects/import/${command}`, baseURL), {
        headers: { "content-type": "application/json", "transfer-encoding": "chunked",
          "X-ScopeSigma-Actor-Key": crypto.randomUUID(), "X-ScopeSigma-Actor-Name": "Chunked%20tester" },
        chunks: [prefix, " ".repeat(IMPORT_BODY_LIMIT + 1)],
      });
      expect(result.status).toBe(411); expect(JSON.parse(result.body)).toMatchObject({ error: { code: "IMPORT_LENGTH_REQUIRED", retryable: false } });
    }
  });
}

for (const width of [1440, 1280]) {
  test(`an imported long title can be kept or shortened at ${width}`, width === 1280 ? { tag: "@smoke" } : {}, async ({ page, request }) => {
    await page.setViewportSize({ width, height: width === 1440 ? 900 : 720 });
    const document = transferFixture(), title = "Imported work package\r\n".repeat(40).trim(), visibleTitle = title.replace(/\r\n/g, "\n");
    document.project.code = `LONG-TITLE-${width}-${crypto.randomUUID()}`;
    Object.assign(document.scope!.children![0]!, { title, contractType: "EFFORT_BASED" });
    const content = JSON.stringify(document);
    const headers = { "X-ScopeSigma-Actor-Key": crypto.randomUUID(), "X-ScopeSigma-Actor-Name": "Long%20title%20tester" };
    const preview = await (await request.post("/api/projects/import/preview", { headers, data: { content } })).json();
    expect(preview.errors).toEqual([]);
    const response = await request.post("/api/projects/import/commit", { headers, data: { requestId: crypto.randomUUID(), content,
      code: document.project.code, name: document.project.name, sha256: preview.sha256, fingerprint: preview.fingerprint,
      acknowledgedWarningIds: preview.warnings.map((w: { id: string }) => w.id), changeSet: { reasonCode: "OTHER", internalReason: "Long title regression" } } });
    expect(response.status()).toBe(200);
    const { projectId } = await response.json();
    await page.goto("/"); await selectProject(page, projectId);
    await enterEditMode(page);
    const profile = page.getByRole("dialog", { name: "Your name", exact: true });
    await profile.getByLabel("Your name", { exact: true }).fill("Long title tester");
    await profile.getByRole("button", { name: "Save name", exact: true }).click();
    await createChangeSet(page, { internal: "Manual long-title corrections after import" });
    await expect(paneEditor(page, "New Change Set")).toHaveCount(0);
    const snapshot = await editingSnapshot(request, projectId);
    await chooseChangeSet(page, snapshot.changeSets[0]!.id);
    const open = async (name: string) => {
      await page.getByRole("button", { name: name.replace(/\s+/g, " "), exact: true }).click();
      await page.getByRole("button", { name: "Edit item", exact: true }).click();
      return paneEditor(page, "Edit item");
    };
    let editor = await open(title);
    const titleInput = editor.getByLabel("Title", { exact: true });
    await expect(titleInput).toHaveValue(visibleTitle);
    await expect(editor).toContainText(`This saved title is ${title.length} characters long.`);
    await expect(editor).toContainText("Leave it as-is, or shorten it to 500 characters or fewer.");
    expect(await page.evaluate(() => globalThis.document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    if (process.env.BROWSER_EVIDENCE_DIR) await page.screenshot({ path: `${process.env.BROWSER_EVIDENCE_DIR}/long-title-${width}.png` });
    await titleInput.fill(`${visibleTitle}x`);
    await titleInput.press("Backspace");
    await expect(titleInput).toHaveValue(visibleTitle);
    expect(await titleInput.evaluate((element: HTMLTextAreaElement) => element.validationMessage)).toBe("");
    const originalItem = snapshot.items.find((i: { values: { title: string } }) => i.values.title === title)!;
    const concurrent = await request.post(`/api/projects/${projectId}/editing`, { headers, data: {
      action: "scope.revise", requestId: crypto.randomUUID(), changeSetId: snapshot.changeSets[0]!.id,
      scopeItemId: originalItem.id, baseRevisionId: originalItem.revisionId, patch: { description: "Saved by another editor" },
    } });
    expect(concurrent.status()).toBe(200);
    await editor.getByLabel("Status", { exact: true }).fill("Reviewed");
    const editingResponse = () => page.waitForResponse(r => r.request().method() === "POST" && r.url().endsWith(`/projects/${projectId}/editing`));
    const stale = editingResponse();
    await editor.getByRole("button", { name: "Save item", exact: true }).click();
    const rejected = await stale; expect(rejected.status()).toBe(409);
    expect(rejected.request().postDataJSON().patch).toEqual({ statusCode: "Reviewed" });
    await editor.getByRole("button", { name: "Reapply proposed changes", exact: true }).click();
    await expect(editor.getByLabel("Description", { exact: true })).toHaveValue("Saved by another editor");
    await expect(editor.getByLabel("Title", { exact: true })).toHaveValue(visibleTitle);
    const saved = editingResponse();
    await editor.getByRole("button", { name: "Save item", exact: true }).click();
    const kept = await saved; expect(kept.status()).toBe(200);
    expect(kept.request().postDataJSON().patch).toEqual({ statusCode: "Reviewed" });
    await expect(editor).toHaveCount(0);
    const after = await editingSnapshot(request, projectId);
    expect(after.items.find((i: { values: { title: string } }) => i.values.title === title)!.values.statusCode).toBe("Reviewed");
    const detailResponse = await request.get(`/api/projects/${projectId}/scope/${originalItem.id}?sequence=${after.sequence}`);
    expect(detailResponse.status()).toBe(200);
    const detail = await detailResponse.json();
    const titleHistory = detail.history.filter((r: { kind: string }) => r.kind === "Scope")
      .map((r: { fields: Array<{ field: string; next: { value: string } }> }) => r.fields.find(f => f.field === "title")!.next.value);
    expect(titleHistory).toEqual([title, title, title]);
    // The pane shows the saved item. Re-enter its editor to shorten the title.
    editor = await open(title);
    const input = editor.getByLabel("Title", { exact: true });
    await input.fill("x".repeat(501));
    await editor.getByRole("button", { name: "Save item", exact: true }).click();
    await expect(editor).toBeVisible();
    expect(await input.evaluate((element: HTMLInputElement) => element.validationMessage)).toBe("Use 500 characters or fewer when changing the title.");
    await input.fill("x".repeat(500));
    await editor.getByRole("button", { name: "Save item", exact: true }).click();
    await expect(editor).toHaveCount(0);
    const shortened = await editingSnapshot(request, projectId);
    expect(shortened.items.some((i: { values: { title: string } }) => i.values.title === "x".repeat(500))).toBe(true);
    await expect(page.getByRole("button", { name: "x".repeat(500), exact: true })).toBeVisible();
    expect(await page.evaluate(() => globalThis.document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  });
}

for (const viewport of [{ width: 1920, height: 1080 }, { width: 1280, height: 720 }]) {
  test(`import readiness explains warnings and missing fields at ${viewport.width}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.emulateMedia({ colorScheme: viewport.width === 1920 ? "dark" : "light" });
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.goto("/"); await expect(page).toHaveTitle(/ScopeΣ/);
    await enterEditMode(page);
    const profile = page.getByRole("dialog", { name: "Your name", exact: true });
    await profile.getByLabel("Your name", { exact: true }).fill("Readiness tester");
    await profile.getByRole("button", { name: "Save name", exact: true }).click();
    await chooseProjectAction(page, "Import project…");
    const dialog = page.getByRole("dialog", { name: "Import project", exact: true });
    const file = JSON.parse(example); file.project.code = `READINESS-${crypto.randomUUID()}`;
    await dialog.getByLabel("Project JSON file", { exact: true }).setInputFiles({ name: "example.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(file)) });
    await dialog.getByRole("button", { name: "Preview import", exact: true }).click();
    const status = dialog.locator(".import-readiness");
    const validate = dialog.getByRole("button", { name: "Validate changes", exact: true });
    const importButton = dialog.getByRole("button", { name: "Import project", exact: true });
    const review = dialog.getByRole("button", { name: "Review warnings", exact: true });
    await validate.click();
    await expect(status).toHaveText("Validation complete. Tick 2 remaining warnings before importing.");
    await expect(importButton).toBeDisabled();
    await expect(importButton).toHaveAccessibleDescription(await status.innerText());
    await expect(review).toBeFocused();
    await expect(status).toBeInViewport();
    if (process.env.IMPORT_SCREENSHOTS) { mkdirSync(process.env.IMPORT_SCREENSHOTS, { recursive: true }); await page.screenshot({ path: `${process.env.IMPORT_SCREENSHOTS}/${viewport.width}-readiness.png` }); }
    await review.press("Enter");
    const warnings = dialog.locator("label.import-warning input[type=checkbox]");
    await expect(warnings.first()).toBeFocused(); await expect(warnings.first()).toBeInViewport();
    await expect(dialog.getByRole("group", { name: "Warnings (tick each one to continue)", exact: true })).toBeVisible();
    if (process.env.IMPORT_SCREENSHOTS) await page.screenshot({ path: `${process.env.IMPORT_SCREENSHOTS}/${viewport.width}-warnings.png` });
    await warnings.first().press("Space");
    await expect(status).toContainText("Tick 1 remaining warning");
    await expect(importButton).toBeDisabled();
    await review.click(); await expect(warnings.nth(1)).toBeFocused();
    await warnings.nth(1).press("Space");
    await expect(status).toContainText("Ready to import."); await expect(importButton).toBeEnabled();
    const reason = dialog.getByLabel("Internal reason", { exact: true });
    for (const empty of ["", "   "]) {
      await reason.fill(empty); await expect(importButton).toBeDisabled();
      await validate.click();
      await expect(reason).toBeFocused(); await expect(reason).toHaveValue(empty);
      await expect(reason).toHaveAttribute("aria-invalid", "true");
      await expect(status).toContainText("Enter an Internal reason before importing.");
      await expect(status).not.toContainText("Ready to import.");
    }
    await reason.fill("Reviewed synthetic import"); await expect(reason).not.toHaveAttribute("aria-invalid", "true");
    await expect(importButton).toBeEnabled();
    // Missing identity is also reported by Validate changes, without attempting import.
    const code = dialog.getByLabel("Project code", { exact: true });
    await code.fill(""); await validate.click(); await expect(code).toHaveAttribute("aria-invalid", "true"); await expect(code).toBeFocused(); await expect(code).toBeInViewport();
    await expect(status).toContainText("blocks import."); await expect(importButton).toBeDisabled();
    await code.fill(file.project.code); await validate.click();
    // Invalid identity aborts analysis before warnings; repairing it creates a fresh warning review.
    await expect(review).toBeFocused();
    await expect(status).toContainText("Tick 2 remaining warnings");
    for (const checkbox of await warnings.all()) await expect(checkbox).not.toBeChecked();
    await dialog.getByRole("checkbox", { name: "Select all warnings", exact: true }).check();
    await validate.click();
    await expect(importButton).toBeFocused(); await expect(status).toContainText("Ready to import.");
    await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
    await dialog.getByRole("button", { name: "Discard changes", exact: true }).click();
    await expect(dialog).toHaveCount(0); await expect(page.locator(".app-shell")).toBeVisible();
    await expect(page.locator("nextjs-portal")).toHaveCount(0); expect(errors).toEqual([]);
  });
}
