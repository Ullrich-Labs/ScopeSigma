import { expect, type Page } from "@playwright/test";
import type { EditingSnapshot } from "../../../src/contracts/editing";
import { ensureEditMode, expectMode } from "../app-bar";
import { chooseChangeSet, expectWorkingChangeSet } from "../change-set";
import { detailsPane } from "../details-pane";
import { addScopeItem } from "../grid-toolbar";
import { chooseProjectAction, selectedProjectId } from "../project-switcher";
import { savedNotice } from "../browser-helpers";

export const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
export const field = (page: Page, name: string) => page.getByLabel(name, { exact: true });
export async function closeDetails(page: Page) {
  const close = button(page, "Close details");
  if (await close.isVisible()) await close.click();
}
export async function snapshot(page: Page, id: string): Promise<EditingSnapshot> {
  const response = await page.request.get(`/api/projects/${id}/editing`);
  expect(response.ok()).toBe(true);
  return response.json();
}
export async function ready(page: Page) {
  await expect(button(page, "Refresh")).toBeEnabled();
  if (await button(page, "Phases").count()) await expect(button(page, "Phases")).toBeEnabled();
}
export async function edit(page: Page, changeSetId: string) {
  await ensureEditMode(page);
  await ready(page);
  await chooseChangeSet(page, changeSetId);
  await closeDetails(page);
  await expectWorkingChangeSet(page, "VAL-CHECK");
}
export async function openItem(page: Page, title: string, action?: string) {
  await button(page, title).click();
  await expect(detailsPane(page).getByRole("heading", { name: title, exact: true })).toBeVisible();
  if (action) await detailsPane(page).getByRole("button", { name: action, exact: true }).click();
}
export async function save(page: Page, name: string) {
  const response = page.waitForResponse(value => value.request().method() === "POST" && /\/api\/projects\/[^/]+\/editing$/.test(value.url()));
  await button(page, name).click();
  const result = await response;
  expect(result.ok(), await result.text()).toBe(true);
  await expect(savedNotice(page)).toBeVisible();
  await expect(detailsPane(page).locator(".pane-editor")).toHaveCount(0);
  await ready(page);
  const committed = await result.json();
  await expect(page.getByTestId("status-snapshot")).toHaveText(`Saved state ${committed.committedSequence}`);
  await expectMode(page, "Editing");
  await expectWorkingChangeSet(page, "VAL-CHECK");
  return committed;
}
export async function cancelDraft(page: Page) {
  await button(page, "Cancel").click();
  if (await button(page, "Discard changes").isVisible()) await button(page, "Discard changes").click();
}
export async function totals(page: Page, expected: string, quoted: string) {
  await expect.poll(async () => Number((await page.getByTestId("expected-summary").innerText()).trim().split(/\s/)[0])).toBe(Number(expected));
  await expect.poll(async () => Number((await page.getByTestId("quoted-summary").innerText()).trim().split(/\s/)[0])).toBe(Number(quoted));
  return { expected: await page.getByTestId("expected-summary").innerText(), quoted: await page.getByTestId("quoted-summary").innerText() };
}
export async function addItem(page: Page, kind: "Group" | "Work package", title: string, code: string, configure?: () => Promise<void>) {
  await addScopeItem(page, kind, kind === "Group" ? "at top level" : "under selection");
  await field(page, "Title").fill(title);
  await field(page, "Outline code").fill(code);
  if (kind === "Work package") await page.getByRole("combobox", { name: "Contract type", exact: true }).selectOption("EFFORT_BASED");
  if (configure) await configure();
  await save(page, "Create item");
  await closeDetails(page);
}
export async function preview(page: Page) {
  await button(page, "Validate calculation").click();
  await expect(page.getByRole("region", { name: "Calculation preview" })).toBeVisible();
}
export async function allocation(page: Page, hours: string) {
  // D-143 / OW-6: a new estimate may already show its first allocation row (prefilled with expected effort).
  if (!(await field(page, "Allocation 1 hours").count())) await button(page, "Add allocation").click();
  await field(page, "Allocation 1 phase").selectOption({ label: "Implementation" });
  await field(page, "Allocation 1 hours").fill(hours);
}
export async function importPreview(page: Page, content: string, refresh = false) {
  await chooseProjectAction(page, refresh ? "Refresh from file…" : "Import project…");
  const dialog = page.getByRole("dialog", { name: refresh ? "Refresh from file" : "Import project", exact: true });
  await dialog.getByLabel(refresh ? "Project refresh JSON file" : "Project JSON file", { exact: true }).setInputFiles({ name: "synthetic.json", mimeType: "application/json", buffer: Buffer.from(content) });
  await dialog.getByRole("button", { name: refresh ? "Preview refresh" : "Preview import", exact: true }).click();
  return dialog;
}
export async function acknowledge(page: Page) {
  const warnings = page.locator("label.import-warning");
  const observed = await warnings.allTextContents();
  for (const warning of await warnings.all()) {
    expect((await warning.innerText()).trim()).not.toBe("");
    await warning.getByRole("checkbox").check();
  }
  return observed;
}
export async function importProject(page: Page, content: string, code: string, name: string, reason: string) {
  const dialog = await importPreview(page, content);
  await dialog.getByLabel("Project code", { exact: true }).fill(code);
  await dialog.getByLabel("Project name", { exact: true }).fill(name);
  await dialog.getByRole("button", { name: "Validate changes", exact: true }).click();
  await expect(dialog).toContainText("No blocking errors.");
  const warnings = await acknowledge(page);
  await dialog.getByLabel("Internal reason", { exact: true }).fill(reason);
  const response = page.waitForResponse(value => value.url().endsWith("/api/projects/import/commit"));
  await dialog.getByRole("button", { name: "Import project", exact: true }).click();
  expect((await response).ok()).toBe(true);
  await expect(dialog).toHaveCount(0);
  await ready(page);
  await expectMode(page, "Viewing");
  return { id: await selectedProjectId(page), warnings };
}
export async function download(page: Page, name: string, path: string) {
  const downloading = page.waitForEvent("download");
  await button(page, "Export").click();
  await button(page, name).click();
  const file = await downloading;
  await file.saveAs(path);
  return file.suggestedFilename();
}
export async function baseline(page: Page, name: string, confirm: boolean) {
  await closeDetails(page);
  await button(page, "Baselines").click();
  await button(page, "Create baseline").click();
  await field(page, "Baseline name").fill(name);
  await button(page, "Validate project").click();
  if (confirm) {
    await expect(page.getByText(/Ready at Saved state /)).toBeVisible();
    await button(page, "Confirm creation").click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
  } else await expect(button(page, "Confirm creation")).toBeDisabled();
}

/** Inspect actual downloaded SpreadsheetML with the quality image's stdlib ZIP/XML reader. */
export async function spreadsheetSummary(path: string): Promise<Record<string, string>> {
  const { execFileSync } = await import("node:child_process");
  return JSON.parse(execFileSync("python3", ["-c", `import json, sys, zipfile, xml.etree.ElementTree as ET
with zipfile.ZipFile(sys.argv[1]) as archive:
    root = ET.fromstring(archive.read('xl/worksheets/sheet1.xml'))
    ns = {'s': 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'}
    cells = {c.attrib['r']: c.findtext('s:v', namespaces=ns) for c in root.findall('.//s:c', ns)}
    print(json.dumps({key: cells.get(key) for key in ['B7', 'B8', 'B9']}))
`, path], { encoding: "utf8" }));
}
