import type { WorkspaceProject } from "@/contracts/scope-workspace";
import { enterEditMode, setTheme } from "./app-bar";
import { expect, test } from "./attributed-test";
import { createPracticeProject, editingSnapshot, primaryTab } from "./browser-helpers";
import { chooseChangeSet, expectPhaseListAfterSave, paneEditor, phaseList } from "./change-set";
import { detailsPane } from "./details-pane";
import { selectProject } from "./project-switcher";
import { expectSavedStateHelp } from "./saved-state-help";

// #760 Project history: open the view, filter, expand a Change Set with the keyboard and jump to the
// existing item history. DEMO-HISTORY is a dedicated read-only fixture seeded in seed-data.ts.
let projectId: string;

test.beforeAll(async ({ request }) => {
  const projects: WorkspaceProject[] = await (await request.get("/api/projects")).json();
  projectId = projects.find(project => project.code === "DEMO-HISTORY")!.id;
});

for (const viewport of [{ width: 1440, height: 900, theme: "light" as const }, { width: 1280, height: 720, theme: "dark" as const }]) {
  test(`open, filter, expand and jump to item history at ${viewport.width} × ${viewport.height}, ${viewport.theme}`, async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.setViewportSize(viewport);
    await page.goto("/");
    await selectProject(page, projectId);
    await setTheme(page, viewport.theme);
    await primaryTab(page, "History").click();
    await expect(primaryTab(page, "History")).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByRole("heading", { name: "Project history", exact: true, level: 1 })).toHaveClass(/sr-only/);
    await expect(page.locator(".message-stack").getByRole("note")).toContainText("Read-only log of saved changes");

    const list = page.getByRole("list", { name: "Project history, newest first" });
    const entries = list.getByRole("listitem");
    // Newest first: CS-B, the baseline, CS-A, the project's first Change Set. Kinds are words, not colours.
    await expect(entries).toHaveCount(4);
    await expect(entries.nth(0)).toContainText("CS-B · Clarified scope");
    await expect(entries.nth(0)).toContainText("1 item revised, 1 tag created");
    await expect(entries.nth(0)).toContainText("Ben History");
    await expect(entries.nth(1)).toContainText("Baseline created: Offer");
    await expect(entries.nth(1)).toContainText("v1 · Saved state ");
    await expectSavedStateHelp(page, entries.nth(1));
    await expect(entries.nth(2)).toContainText("1 item created");
    await expect(entries.nth(2)).toContainText("1 item revised");
    await expect(entries.nth(3)).toContainText("1 project created");
    await expect(page.getByRole("contentinfo", { name: "Status bar" })).toContainText("4 entries shown");

    // Filters: kind, then person; clearing restores the full timeline.
    const filters = page.getByRole("group", { name: "Filter project history" });
    await filters.getByLabel("Kind").selectOption({ label: "Baselines" });
    await expect(entries).toHaveCount(1);
    await expect(entries.first()).toContainText("Baseline created: Offer");
    await filters.getByLabel("Kind").selectOption({ label: "All kinds" });
    await filters.getByLabel("Person").selectOption({ label: "Ben History" });
    await expect(entries).toHaveCount(1);
    await expect(entries.first()).toContainText("CS-B");
    await filters.getByRole("button", { name: "Clear filters" }).click();
    await expect(entries).toHaveCount(4);

    // Expand CS-B with the keyboard; identity is shown as of the event and labelled so.
    const toggle = entries.nth(0).getByRole("button", { name: /CS-B · Clarified scope/ });
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await toggle.focus();
    await page.keyboard.press("Enter");
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    const table = entries.nth(0).getByRole("table");
    await expect(table.getByRole("row")).toHaveCount(3);
    const revised = table.getByRole("row").filter({ hasText: "Item revised" });
    await expect(revised).toContainText("Pump skid, revised");
    await expect(revised).toContainText("as of this change");
    await expect(revised).toContainText("Changed: Title");
    await expect(table.getByRole("row").filter({ hasText: "Tag created" })).toContainText("Hydraulics");
    await expect(table.getByRole("row").filter({ hasText: "Tag created" })).toContainText("as recorded");
    // The expanded table fits or scrolls inside its own region; the page itself never scrolls sideways.
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);

    // Jump to the existing item history: Scope, the item selected, its History tab active and focused.
    await revised.getByRole("button", { name: "Open item history for Pump skid, revised" }).click();
    await expect(primaryTab(page, "Scope")).toHaveAttribute("aria-pressed", "true");
    const historyTab = detailsPane(page).getByRole("tab", { name: "History", exact: true });
    await expect(historyTab).toHaveAttribute("aria-selected", "true");
    await expect(historyTab).toBeFocused();
    await expect(detailsPane(page).getByRole("heading", { name: "Revision history & change context" })).toBeVisible();
    await expect(detailsPane(page)).toContainText("Pump skid, revised");
    const historyCard = detailsPane(page).locator(".history-entry").first();
    const revision = historyCard.getByText("Scope revision", { exact: true });
    await expect(revision).toBeHidden();
    await historyCard.locator(".history-identities > summary").click();
    await expect(revision).toBeVisible();
    await expect(revision.locator("..").locator("dd")).toHaveText("2");
    await historyCard.locator(".history-identities > summary").click();
    await expect(revision).toBeHidden();

    // Back in History the filters were kept per project; nothing failed in the page.
    await primaryTab(page, "History").click();
    await expect(entries).toHaveCount(4);
    expect(errors).toEqual([]);
  });
}

for (const viewport of [{ width: 1440, height: 900, theme: "light" as const }, { width: 1280, height: 720, theme: "dark" as const }]) {
  test(`History shows each saved phase edit at ${viewport.width} × ${viewport.height}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.goto("/");
    const id = await createPracticeProject(page);
    await setTheme(page, viewport.theme);
    const { changeSets } = await editingSnapshot(page, id);
    await enterEditMode(page);
    await chooseChangeSet(page, changeSets.find(set => set.code === "EDITING-SETUP")!.id);
    await page.getByRole("button", { name: "Phases", exact: true }).click();
    await phaseList(page).getByRole("button", { name: "Add phase", exact: true }).click();
    const add = paneEditor(page, "Add phase");
    await add.getByLabel("Phase name", { exact: true }).fill("History phase");
    await add.getByRole("button", { name: "Create phase", exact: true }).click();
    await expectPhaseListAfterSave(page);
    await phaseList(page).getByRole("button", { name: "Close", exact: true }).click();

    // Plan hands off to the same editor as the Phases button in Scope.
    await primaryTab(page, "Plan").click();
    await page.getByRole("button", { name: "Set phase dates", exact: true }).click();
    const phase = paneEditor(page, "Edit phase");
    for (const [index, edit] of [
      () => phase.getByLabel("Start date", { exact: true }).fill("2027-03-03"),
      () => phase.getByLabel("End date", { exact: true }).fill("2027-03-10"),
      () => phase.getByLabel("Phase duration (days)", { exact: true }).fill("10"),
      () => phase.getByLabel("Ends with milestone", { exact: true }).check(),
      () => phase.getByLabel("Milestone label", { exact: true }).fill("Design ready"),
    ].entries()) {
      if (index === 1) {
        await phaseList(page).getByRole("button", { name: "Close", exact: true }).click();
        await page.getByRole("button", { name: "Phases", exact: true }).click();
      }
      await phaseList(page).getByRole("button", { name: "Edit History phase", exact: true }).click();
      await edit();
      await phase.getByRole("button", { name: "Save phase", exact: true }).click();
      await expectPhaseListAfterSave(page);
    }
    await phaseList(page).getByRole("button", { name: "Close", exact: true }).click();
    await primaryTab(page, "History").click();
    const filters = page.getByRole("group", { name: "Filter project history" });
    await filters.getByLabel("Kind").selectOption({ label: "Phases" });
    await filters.getByLabel("Person").selectOption({ label: "Browser workflow author" });
    const changeSet = page.getByRole("listitem").filter({ has: page.getByRole("button", { name: /EDITING-SETUP ·/ }) });
    const date = await changeSet.locator("time").first().evaluate(time => {
      const local = new Date((time as HTMLTimeElement).dateTime);
      return [local.getFullYear(), local.getMonth() + 1, local.getDate()].map(part => String(part).padStart(2, "0")).join("-");
    });
    await filters.getByLabel("From", { exact: true }).fill(date);
    await filters.getByLabel("To", { exact: true }).fill(date);
    await changeSet.getByRole("button", { name: /EDITING-SETUP ·/ }).click();
    const revisions = changeSet.getByRole("table").getByRole("row").filter({ hasText: "Phase revised" });
    await expect(revisions).toHaveCount(5);
    await expect(revisions.nth(0)).toContainText("Start date: — → 3 Mar 2027");
    await expect(revisions.nth(1)).toContainText("End date: — → 10 Mar 2027");
    await expect(revisions.nth(2)).toContainText("End date: 10 Mar 2027 → 16 Mar 2027");
    await expect(revisions.nth(2)).toContainText("Phase duration (days): 6 working days → 10 working days");
    await expect(revisions.nth(3)).toContainText("Ends with milestone: No → Yes");
    await expect(revisions.nth(4)).toContainText("Milestone label: — → Design ready");
  });
}

test("Refresh reloads the events of an expanded Change Set (review finding 3)", async ({ page }) => {
  // Another person saving into the open set is simulated at the HTTP boundary: after Refresh the events
  // route answers with one more event, which must appear without collapsing and re-expanding the row.
  let refreshed = false; let eventRequests = 0;
  await page.route("**/api/projects/*/history/change-sets/*", async route => {
    eventRequests++;
    const response = await route.fetch();
    const body = await response.json() as { events: Record<string, unknown>[]; nextCursor: string | null };
    if (refreshed) {
      const last = body.events.at(-1)!;
      body.events.push({ ...last, id: crypto.randomUUID(), sequence: Number(last.sequence) + 1, type: "TAG_CREATED", subjectType: "TAG",
        itemId: null, code: null, title: null, identity: "RECORDED", changedFields: [], detail: "Pneumatics" });
    }
    await route.fulfill({ response, json: body });
  });
  await page.goto("/");
  await selectProject(page, projectId);
  await primaryTab(page, "History").click();
  const entry = page.getByRole("list", { name: "Project history, newest first" }).getByRole("listitem").nth(0);
  await entry.getByRole("button", { name: /CS-B · Clarified scope/ }).click();
  const table = entry.getByRole("table");
  await expect(table.getByRole("row")).toHaveCount(3);
  await expect(table).not.toContainText("Pneumatics");
  refreshed = true;
  const before = eventRequests;
  await page.getByRole("button", { name: "Refresh project history" }).click();
  await expect(table.getByRole("row").filter({ hasText: "Pneumatics" })).toHaveCount(1);
  await expect(table.getByRole("row")).toHaveCount(4);
  expect(eventRequests).toBeGreaterThan(before);
  await expect(entry.getByRole("button", { name: /CS-B · Clarified scope/ })).toHaveAttribute("aria-expanded", "true");
});
