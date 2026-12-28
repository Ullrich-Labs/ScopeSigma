import AxeBuilder from "@axe-core/playwright";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { PRODUCT_NAME } from "../../src/shared/product-name";
import { expect, test } from "./attributed-test";
import { selectProject } from "./project-switcher";

// #744 (D-198 / ADR-103): Export to Jira on the seeded DEMO-JIRA project (synthetic-jira-workspace.ts).
for (const viewport of [{ width: 1440, height: 900 }, { width: 1280, height: 720 }]) {
  test(`exports ticked groups as a Jira package at ${viewport.width}`, async ({ page, context }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await page.setViewportSize(viewport);
    // Every diagnosis batch the page sends: exporting must leave no project-linked record (#744).
    const diagnosisBatches: string[] = [];
    page.on("request", request => { if (request.url().endsWith("/api/diagnostics/client-events")) diagnosisBatches.push(request.postData() ?? ""); });
    await page.goto("/");
    const projects = await (await page.request.get("/api/projects")).json();
    const projectId: string = projects.find((project: { code: string }) => project.code === "DEMO-JIRA").id;
    await selectProject(page, projectId);
    const exportButton = page.getByRole("button", { name: "Export", exact: true });
    await exportButton.click();
    await page.getByRole("button", { name: "Export to Jira…" }).click();
    const dialog = page.getByRole("dialog", { name: "Export to Jira" });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("note")).toContainText("Switch Rovo to Thinking mode");
    // Rovo only (#753): no data file download and no Jira importer fallback.
    await expect(dialog.getByRole("note")).not.toContainText(/importer|\.csv/i);
    await expect(dialog.getByRole("button", { name: /Download data/ })).toHaveCount(0);
    await expect(dialog.getByText("1 work package is outside any group and cannot be exported.")).toBeVisible();
    const instructions = dialog.getByRole("button", { name: "Download instructions (.md)" });
    const copy = dialog.getByRole("button", { name: "Copy instructions" });
    for (const action of [instructions, copy]) {
      await expect(action).toHaveAttribute("aria-disabled", "true");
      await expect(action).toHaveAccessibleDescription("Tick at least one group.");
    }

    // Refusal: a title longer than Jira accepts.
    const spares = dialog.getByRole("checkbox", { name: "Export Spare parts" });
    await spares.check();
    const refusal = dialog.locator(".editing-notice--destructive").filter({ hasText: "Export refused:" });
    await expect(refusal).toContainText("Jira accepts titles of up to 255 characters");
    await expect(refusal).toContainText("(262 characters)");
    await expect(dialog.getByRole("status")).toHaveText("Cannot export yet. Fix the listed work packages first.");
    await expect(instructions).toHaveAttribute("aria-disabled", "true");
    await expect(instructions).toHaveAccessibleDescription("Correct the listed work packages first.");
    if (process.env.BROWSER_EVIDENCE_DIR) await page.screenshot({ path: `${process.env.BROWSER_EVIDENCE_DIR}/jira-export-refused-${viewport.width}.png` });
    await spares.uncheck();

    // The list opens with the top-level groups only (#1040); Expand all shows the nested groups.
    await expect(dialog.getByRole("checkbox", { name: "Export Sealing" })).toHaveCount(0);
    await expect(dialog.getByRole("button", { name: "Groups inside Packaging" })).toHaveAttribute("aria-expanded", "false");
    await dialog.getByRole("button", { name: "Expand all" }).click();
    await expect(dialog.getByRole("button", { name: "Groups inside Packaging" })).toHaveAttribute("aria-expanded", "true");
    // Tree semantics: a sub-group is a list item inside its parent's list item.
    const packagingItem = dialog.getByRole("listitem").filter({ has: page.getByRole("checkbox", { name: "Export Packaging" }) }).first();
    await expect(packagingItem.getByRole("list", { name: "Inside Packaging" }).getByRole("checkbox", { name: "Export Sealing" })).toBeVisible();
    await expect(packagingItem.getByRole("list", { name: "Inside Sealing" }).getByRole("checkbox", { name: "Export Glue unit" })).toBeVisible();
    await expect(packagingItem.getByRole("checkbox", { name: "Export Palletising" })).toHaveCount(0);

    // Keyboard: Space ticks a group; groups below it are shown as included; a ticked group starts as an Epic group.
    const packaging = dialog.getByRole("checkbox", { name: "Export Packaging" });
    await packaging.focus();
    await page.keyboard.press("Space");
    await expect(packaging).toBeChecked();
    await expect(dialog.getByRole("checkbox", { name: "Epic Packaging" })).toBeChecked();
    await expect(dialog.getByRole("checkbox", { name: "Export Sealing" })).toBeChecked();
    await expect(dialog.getByRole("checkbox", { name: "Export Sealing" })).toBeDisabled();
    await expect(dialog.getByRole("checkbox", { name: "Epic Sealing" })).not.toBeChecked();
    await expect(dialog.getByText("1 work package · included with the group above").first()).toBeVisible();
    await dialog.getByRole("checkbox", { name: "Export Palletising" }).check();
    await expect(dialog.locator(".jira-export-totals")).toHaveText("4 epics · 7 tasks · 53.75 hours");
    await expect(dialog.getByRole("status")).toHaveText("Ready to export 4 epics, 7 tasks, 53.75 hours.");
    await expect(dialog.getByText("Not exported: no estimate (2)")).toBeVisible();
    await expect(dialog.getByText("Packaging > No estimate yet")).toBeVisible();
    await expect(dialog.getByText("Retired feeder")).toHaveCount(0);
    await expect(dialog.getByText(/^Run label: wpexport-\d{8}T\d{6}Z$/)).toBeVisible();
    if (process.env.BROWSER_EVIDENCE_DIR) await page.screenshot({ path: `${process.env.BROWSER_EVIDENCE_DIR}/jira-export-${viewport.width}.png` });
    expect((await new AxeBuilder({ page }).include("dialog[open]").withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze()).violations).toEqual([]);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
    expect(overflow).toBe(false);

    // A failed copy keeps the package: the download works and Copy can be retried.
    await page.evaluate(() => {
      const clipboard = navigator.clipboard, original = clipboard.writeText.bind(clipboard);
      let failNext = true;
      Object.defineProperty(clipboard, "writeText", { configurable: true,
        value: (text: string) => { if (failNext) { failNext = false; return Promise.reject(new DOMException("Denied", "NotAllowedError")); } return original(text); } });
    });
    await copy.click();
    await expect(dialog.getByRole("alert")).toHaveText("Could not copy the instructions. Try again, or click Download instructions.");
    for (const action of [instructions, copy]) await expect(action).toHaveAttribute("aria-disabled", "false");

    const mdDownload = page.waitForEvent("download");
    await instructions.click();
    const mdFile = await mdDownload;
    expect(mdFile.suggestedFilename()).toMatch(/^ScopeSigma-jira-DEMO-JIRA-\d{8}T\d{6}Z\.md$/);
    const markdown = await readFile((await mdFile.path())!, "utf8");
    expect(markdown.startsWith("> **For the person pasting this:** switch Rovo to **Thinking** mode")).toBe(true);
    // The data stays in the instructions as one CSV block for Rovo.
    expect(markdown).toContain("\n```csv\nWork item ID,Parent,Work type,Summary,Description,Original Estimate,Estimate Hours,Labels,Labels,Labels,Labels,Labels,Labels\n1,,Epic,Design - Packaging,");
    expect(markdown).not.toMatch(/importer/i);
    await copy.click();
    await expect(dialog.getByRole("status")).toHaveText("Instructions copied. Paste them into Rovo in Thinking mode.");
    await expect(dialog.getByRole("alert")).toHaveCount(0);
    expect(await page.evaluate(() => navigator.clipboard.readText())).toContain("## Import report (mandatory)");
    expect(markdown).toContain("leave out that one `'`; it was added only for spreadsheet safety.");

    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(exportButton).toBeFocused();
    if (viewport.width === 1440) {
      await page.waitForTimeout(6_000); // One diagnosis transport tick (5 s).
      // Selecting the project is logged as usual; nothing about the export is.
      const events = diagnosisBatches.flatMap(body => { try { return (JSON.parse(body) as { events: Array<{ action: string; projectId?: string; httpRoute?: string }> }).events; } catch { return []; } });
      expect(events.filter(event => event.action === "export.downloaded" || event.httpRoute?.includes("/export/jira")
        || (event.projectId === projectId && !["project.selected", "view.opened"].includes(event.action)))).toEqual([]);
    }
  });
}

test("accepts a selection of 1,000 groups in the request body and refuses more", async ({ page }) => {
  await page.goto("/");
  const projects = await (await page.request.get("/api/projects")).json();
  const url = `/api/projects/${projects.find((project: { code: string }) => project.code === "DEMO-JIRA").id}/export/jira`;
  const ids = (count: number) => Array.from({ length: count }, () => randomUUID());
  // 1,000 ids pass validation (they are not groups of this project, so the service refuses them by name).
  const thousand = await page.request.post(url, { data: { groups: ids(1_000) } });
  expect(thousand.status()).toBe(422);
  expect((await thousand.json()).error.message).toBe("Only active groups of this project can be exported. Reload the dialog and tick the groups again.");
  const tooMany = await page.request.post(url, { data: { groups: ids(1_001) } });
  expect(tooMany.status()).toBe(400);
  expect((await tooMany.json()).error.message).toBe("Tick valid groups of this project, then try again.");
});

// #745: the three modes, Task or Story, and the epic keys for existing epics.
test("switches modes and work type and checks the existing-epic keys", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto("/");
  const projects = await (await page.request.get("/api/projects")).json();
  await selectProject(page, projects.find((project: { code: string }) => project.code === "DEMO-JIRA").id);
  await page.getByRole("button", { name: "Export", exact: true }).click();
  await page.getByRole("button", { name: "Export to Jira…" }).click();
  const dialog = page.getByRole("dialog", { name: "Export to Jira" });
  const totals = dialog.locator(".jira-export-totals");
  const download = dialog.getByRole("button", { name: "Download instructions (.md)" });
  const modes = dialog.getByRole("group", { name: "Create in Jira" });
  const workType = dialog.getByRole("group", { name: "Work type of work packages" });
  await expect(modes.getByRole("radio", { name: "Epics and work packages" })).toBeChecked();
  await expect(workType.getByRole("radio", { name: "Task" })).toBeChecked();
  await dialog.getByRole("checkbox", { name: "Export Packaging" }).check();
  await dialog.getByRole("checkbox", { name: "Export Palletising" }).check();
  await expect(totals).toHaveText("4 epics · 7 tasks · 53.75 hours");

  // While the new choice loads, the totals never show the previous response as the new one (#745 review).
  const slow = "**/export/jira";
  await page.route(slow, async route => { await new Promise(resolve => setTimeout(resolve, 800)); await route.continue(); });
  await workType.getByRole("radio", { name: "Story" }).check();
  await expect(totals).toHaveText("Preparing the export…");
  await expect(totals).toHaveText("4 epics · 7 stories · 53.75 hours");
  await page.unroute(slow);
  await expect(dialog.getByRole("status")).toHaveText("Ready to export 4 epics, 7 stories, 53.75 hours.");

  await modes.getByRole("radio", { name: "Epics only" }).check();
  await expect(totals).toHaveText("4 epics");
  await expect(workType).toHaveCount(0);
  const epicsOnly = page.waitForEvent("download");
  await download.click();
  const epicsMarkdown = await readFile((await (await epicsOnly).path())!, "utf8");
  expect(epicsMarkdown).toContain("There are 4 rows.");
  expect(epicsMarkdown).toContain("The file holds 4 epics and no tasks.");
  expect(epicsMarkdown).not.toMatch(/^\d+,\d*,(Task|Story),/m);

  // Existing epics: one key per Epic group; a missing or malformed key blocks the export at its field.
  await modes.getByRole("radio", { name: "Work packages under existing epics" }).check();
  const keys = dialog.getByRole("group", { name: "Existing Jira epics" });
  const packagingKey = keys.getByRole("textbox", { name: "Epic key for Packaging" });
  const palletisingKey = keys.getByRole("textbox", { name: "Epic key for Palletising" });
  await expect(keys.getByRole("textbox")).toHaveCount(2);
  await expect(download).toHaveAttribute("aria-disabled", "true");
  await expect(download).toHaveAccessibleDescription("Enter a valid Jira epic key for every Epic group.");
  await expect(packagingKey).not.toHaveAttribute("aria-invalid");
  // No message while a key is still being typed.
  await packagingKey.fill("D");
  await expect(packagingKey).not.toHaveAttribute("aria-invalid");
  await packagingKey.fill("");
  await expect(totals).toHaveText("7 stories · 53.75 hours · under 2 existing epics");
  // A greyed (aria-disabled) button stays focusable; choosing it shows every key message and focuses the first field.
  await download.focus();
  await page.keyboard.press("Enter");
  await expect(packagingKey).toBeFocused();
  await expect(packagingKey).toHaveAttribute("aria-invalid", "true");
  await expect(packagingKey).toHaveAccessibleDescription("Enter the key of the existing Jira epic, for example ABC-123.");
  await expect(palletisingKey).toHaveAccessibleDescription("Enter the key of the existing Jira epic, for example ABC-123.");
  // A mode change starts the messages afresh: untouched fields show none (#745 review).
  await modes.getByRole("radio", { name: "Epics only" }).check();
  await modes.getByRole("radio", { name: "Work packages under existing epics" }).check();
  await expect(packagingKey).not.toHaveAttribute("aria-invalid");
  await expect(palletisingKey).not.toHaveAttribute("aria-invalid");
  await packagingKey.fill("demo 7");
  await packagingKey.press("Tab");
  await expect(packagingKey).toHaveAccessibleDescription("Not a Jira key. Use the space key (at least 2 characters), a hyphen and a number, like ABC-123.");
  expect((await new AxeBuilder({ page }).include("dialog[open]").withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze()).violations).toEqual([]);
  if (process.env.BROWSER_EVIDENCE_DIR) await page.screenshot({ path: `${process.env.BROWSER_EVIDENCE_DIR}/jira-export-existing-epics-keys.png` });
  // An overlong value that starts with a valid key stays malformed: the export stays blocked (#745 review).
  await packagingKey.fill(`ABC-1${" ".repeat(96)}X`);
  await palletisingKey.fill("DEMO-8");
  await packagingKey.press("Tab");
  await expect(packagingKey).toHaveAccessibleDescription("Not a Jira key. Use the space key (at least 2 characters), a hyphen and a number, like ABC-123.");
  await expect(totals).toHaveText("7 stories · 53.75 hours · under 2 existing epics");
  await expect(download).toHaveAttribute("aria-disabled", "true");
  await expect(dialog.getByRole("button", { name: "Copy instructions" })).toHaveAttribute("aria-disabled", "true");
  await packagingKey.fill("demo-7");
  await palletisingKey.fill("DEMO-8");
  await expect(packagingKey).not.toHaveAttribute("aria-invalid");
  await expect(totals).toHaveText("7 stories · 53.75 hours · under 2 existing epics");
  await expect(download).toHaveAttribute("aria-disabled", "false");
  const existing = page.waitForEvent("download");
  await download.click();
  const markdown = await readFile((await (await existing).path())!, "utf8");
  expect(markdown.match(/^\d+,DEMO-7,Story,/gm)).toHaveLength(6);
  expect(markdown.match(/^\d+,DEMO-8,Story,Pallet wrapper,/gm)).toHaveLength(1);
  expect(markdown).not.toMatch(/,Epic,/);
  expect(markdown).toContain("check that each of these keys is an existing epic in the space: DEMO-7, DEMO-8.");
  expect(markdown).toContain("The file holds 7 stories under 2 existing epics and no new epics.");
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
  expect(overflow).toBe(false);
  if (process.env.BROWSER_EVIDENCE_DIR) await page.screenshot({ path: `${process.env.BROWSER_EVIDENCE_DIR}/jira-export-existing-epics.png` });
});

// #757: the importer route, epics file first, then the tasks file with the keys of the new epics.
test("prepares the two importer files with the typed epic keys", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto("/");
  const projects = await (await page.request.get("/api/projects")).json();
  await selectProject(page, projects.find((project: { code: string }) => project.code === "DEMO-JIRA").id);
  await page.getByRole("button", { name: "Export", exact: true }).click();
  await page.getByRole("button", { name: "Export to Jira…" }).click();
  const dialog = page.getByRole("dialog", { name: "Export to Jira" });
  await dialog.getByRole("checkbox", { name: "Export Packaging" }).check();
  await dialog.getByRole("checkbox", { name: "Export Palletising" }).check();
  await dialog.getByRole("group", { name: "Hand over with" }).getByRole("radio", { name: "Jira importer (CSV files)" }).check();
  await expect(dialog.getByRole("note")).toContainText("load the epics file first");
  await expect(dialog.getByRole("button", { name: "Copy instructions" })).toHaveCount(0);
  const mapping = dialog.getByRole("table", { name: /Map the columns/ });
  await expect(mapping.getByRole("row", { name: "Work type Issue Type both files" })).toBeVisible();
  await expect(mapping.getByRole("row", { name: "Parent Parent tasks file" })).toBeVisible();
  await expect(dialog.getByText("After importing, open one task in Jira and check its original estimate")).toContainText(`against the ${PRODUCT_NAME} hours listed below (all tasks together: 53.75 h)`);
  // The hours of each task, so one imported task can be checked: the first three, then all of them.
  const hours = dialog.locator(".jira-importer-hours");
  await expect(hours.getByRole("list", { name: "Hours to check in Jira" }).getByRole("listitem")).toHaveCount(3);
  await hours.getByText("All 7 tasks and their hours").click();
  await expect(hours.getByRole("listitem").filter({ hasText: "Pallet wrapper" })).toHaveText("Pallet wrapper 7.5 h");
  const epicsButton = dialog.getByRole("button", { name: "Download epics file (.csv)" });
  const tasksButton = dialog.getByRole("button", { name: "Download tasks file (.csv)" });
  await expect(tasksButton).toHaveAttribute("aria-disabled", "true");
  await expect(tasksButton).toHaveAccessibleDescription("Download and import the epics file in Jira first, then type each new epic's Jira key below.");

  const epicsDownload = page.waitForEvent("download");
  await epicsButton.click();
  const epicsFile = await epicsDownload;
  expect(epicsFile.suggestedFilename()).toMatch(/^ScopeSigma-jira-DEMO-JIRA-\d{8}T\d{6}Z-epics\.csv$/);
  const epicsCsv = await readFile((await epicsFile.path())!, "utf8");
  expect(epicsCsv.split("\n")[0]).toBe("Work type,Summary,Description,Labels,Labels,Labels");
  expect(epicsCsv.match(/^Epic,/gm)).toHaveLength(4);
  const runLabel = epicsCsv.match(/wpexport-\d{8}T\d{6}Z/)![0];
  await expect(tasksButton).toHaveAccessibleDescription("Type the Jira key of every new epic to get the tasks file (4 missing).");
  // From here the tasks file comes from the response held in the dialog: no further export request (#757 review).
  const exportRequests: string[] = [];
  page.on("request", request => { if (request.url().endsWith("/export/jira")) exportRequests.push(request.url()); });

  // Choosing the greyed tasks button shows the key messages and focuses the first field.
  const keys = dialog.getByRole("group", { name: "Keys of the new epics" });
  const first = keys.getByRole("textbox", { name: "Key of Design - Packaging" });
  await tasksButton.focus();
  await page.keyboard.press("Enter");
  await expect(first).toBeFocused();
  await expect(first).toHaveAccessibleDescription("Enter the key of the Jira epic, for example ABC-123.");
  await first.fill("play 134");
  await expect(first).toHaveAccessibleDescription("Not a Jira key. Use the space key (at least 2 characters), a hyphen and a number, like ABC-123.");
  expect((await new AxeBuilder({ page }).include("dialog[open]").withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze()).violations).toEqual([]);
  if (process.env.BROWSER_EVIDENCE_DIR) await page.screenshot({ path: `${process.env.BROWSER_EVIDENCE_DIR}/jira-importer-keys.png` });
  const names = ["Design - Packaging", "Build - Packaging", "Site commissioning - Packaging", "Build - Palletising"];
  for (const [index, name] of names.entries()) await keys.getByRole("textbox", { name: `Key of ${name}` }).fill(`play-${134 + index}`);
  // An overlong value that starts with a valid key stays malformed and keeps the tasks file back.
  const last = keys.getByRole("textbox", { name: "Key of Build - Palletising" });
  await last.fill(`PLAY-137${" ".repeat(96)}X`);
  await last.press("Tab");
  await expect(last).toHaveAccessibleDescription("Not a Jira key. Use the space key (at least 2 characters), a hyphen and a number, like ABC-123.");
  await expect(tasksButton).toHaveAttribute("aria-disabled", "true");
  // The same key typed for two epics is refused at both fields (#785).
  const third = keys.getByRole("textbox", { name: "Key of Site commissioning - Packaging" });
  const duplicate = "You already used this key for another epic. Enter a separate Jira key for each epic.";
  await last.fill("PLAY-136");
  await last.press("Tab");
  for (const field of [third, last]) {
    await expect(field).toHaveAttribute("aria-invalid", "true");
    await expect(field).toHaveAccessibleDescription(duplicate);
  }
  await expect(tasksButton).toHaveAttribute("aria-disabled", "true");
  await expect(tasksButton).toHaveAccessibleDescription("Each new epic needs its own Jira key: 2 epics have the same key. Correct the keys to get the tasks file.");
  await last.fill("play-137");
  await expect(third).not.toHaveAttribute("aria-invalid", "true");
  await expect(keys).toContainText("Every epic has a key. The tasks file is ready.");
  await expect(tasksButton).toHaveAttribute("aria-disabled", "false");
  const tasksDownload = page.waitForEvent("download");
  await tasksButton.click();
  const tasksFile = await tasksDownload;
  expect(tasksFile.suggestedFilename()).toBe(epicsFile.suggestedFilename().replace("-epics.csv", "-tasks.csv"));
  const tasksCsv = await readFile((await tasksFile.path())!, "utf8");
  expect(tasksCsv.split("\n")[0]).toBe("Parent,Work type,Summary,Description,Original Estimate,Labels,Labels,Labels,Labels,Labels,Labels");
  expect(tasksCsv.match(/^PLAY-1(34|35|36),Task,/gm)).toHaveLength(6);
  expect(tasksCsv).toMatch(/^PLAY-137,Task,Pallet wrapper,"[^"]*",1620000,/m);
  expect(tasksCsv).toContain(runLabel);
  expect(tasksCsv).not.toMatch(/Work item ID|Issue id/i);
  expect(exportRequests).toEqual([]);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
  expect(overflow).toBe(false);
  if (process.env.BROWSER_EVIDENCE_DIR) await page.screenshot({ path: `${process.env.BROWSER_EVIDENCE_DIR}/jira-importer-ready.png` });

  // A new epics file creates new epics in Jira: downloading it again clears the typed keys and says so (#785).
  const againDownload = page.waitForEvent("download");
  await epicsButton.click();
  await againDownload;
  await expect(first).toHaveValue("");
  await expect(last).toHaveValue("");
  await expect(keys).toContainText("Earlier epic keys were cleared because you downloaded a new epics file.");
  await expect(tasksButton).toHaveAttribute("aria-disabled", "true");
  await first.fill("PLAY-200");
  await expect(keys).not.toContainText("Earlier epic keys were cleared");

  // The mode decides the files: existing epics give the tasks file only, epics only the epics file only.
  const modes = dialog.getByRole("group", { name: "Create in Jira" });
  await modes.getByRole("radio", { name: "Epics only" }).check();
  await expect(epicsButton).toBeVisible();
  await expect(tasksButton).toHaveCount(0);
  await modes.getByRole("radio", { name: "Work packages under existing epics" }).check();
  await expect(epicsButton).toHaveCount(0);
  await dialog.getByRole("textbox", { name: "Epic key for Packaging" }).fill("PLAY-9");
  await dialog.getByRole("textbox", { name: "Epic key for Palletising" }).fill("PLAY-10");
  await expect(tasksButton).toHaveAttribute("aria-disabled", "false");
});

// #1040 (D-224): Export and Epic ticks per group, nothing dropped silently, a collapsible list.
test("chooses the epics with Epic ticks and lists the work packages left without an epic", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto("/");
  const projects = await (await page.request.get("/api/projects")).json();
  await selectProject(page, projects.find((project: { code: string }) => project.code === "DEMO-JIRA").id);
  await page.getByRole("button", { name: "Export", exact: true }).click();
  await page.getByRole("button", { name: "Export to Jira…" }).click();
  const dialog = page.getByRole("dialog", { name: "Export to Jira" });
  const totals = dialog.locator(".jira-export-totals");
  const disclosure = dialog.getByRole("button", { name: "Groups inside Packaging" });

  await dialog.getByRole("checkbox", { name: "Export Packaging" }).check();
  await expect(totals).toHaveText("3 epics · 6 tasks · 46.25 hours");
  // A nested Epic group takes its own work packages; the Epic tick works by keyboard.
  await disclosure.focus();
  await page.keyboard.press("Enter");
  await expect(disclosure).toHaveAttribute("aria-expanded", "true");
  const sealingEpic = dialog.getByRole("checkbox", { name: "Epic Sealing" });
  await sealingEpic.focus();
  await page.keyboard.press("Space");
  await expect(sealingEpic).toBeChecked();
  await expect(totals).toHaveText("5 epics · 6 tasks · 46.25 hours");
  // Without the Packaging epic its own work packages have no Epic group above: listed with the reason and a count.
  await dialog.getByRole("checkbox", { name: "Epic Packaging" }).uncheck();
  await expect(totals).toHaveText("2 epics · 2 tasks · 24 hours");
  await expect(dialog.getByText("Not exported: no Epic group above (4)")).toBeVisible();
  await expect(dialog.getByText("Packaging > No estimate yet")).toBeVisible();
  await expect(dialog.getByText(/Not exported: no estimate/)).toHaveCount(0);
  await expect(dialog.getByText(/corrected in Jira by hand/)).toBeVisible();
  await expect(dialog.getByText(/chosen in Jira/)).toBeVisible();
  if (process.env.BROWSER_EVIDENCE_DIR) await page.screenshot({ path: `${process.env.BROWSER_EVIDENCE_DIR}/jira-export-epic-ticks-1280.png` });
  expect((await new AxeBuilder({ page }).include("dialog[open]").withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze()).violations).toEqual([]);

  // Nothing left to export: the status and the tasks reason say so, never "Ready to export" or "expected effort" (#1040 review).
  await dialog.getByRole("checkbox", { name: "Epic Sealing" }).uncheck();
  await dialog.getByRole("radio", { name: /Jira importer/ }).check();
  await dialog.getByRole("radio", { name: /Work packages under existing epics/ }).check();
  await expect(dialog.getByRole("status")).toHaveText("Nothing to export. See the Not exported list for the reasons.");
  await expect(dialog.getByText("Nothing to export. See the Not exported list for the reasons.").first()).toBeVisible();
  await expect(dialog.getByText(/expected effort yet/)).toHaveCount(0);
  await dialog.getByRole("radio", { name: /Epics and work packages/ }).check();
  await dialog.getByRole("radio", { name: /Rovo instructions/ }).check();
  await dialog.getByRole("checkbox", { name: "Epic Sealing" }).check();
  await expect(totals).toHaveText("2 epics · 2 tasks · 24 hours");

  // Collapsing keeps the ticks and says how many ticked groups are inside.
  await dialog.getByRole("button", { name: "Collapse all" }).click();
  await expect(sealingEpic).toHaveCount(0);
  await expect(dialog.getByText("5 work packages · 1 ticked group inside")).toBeVisible();
  await expect(totals).toHaveText("2 epics · 2 tasks · 24 hours");
});
