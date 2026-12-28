import { enterEditMode } from "./app-bar";
import { expect, test } from "./base-test";
import { chooseProjectAction, selectProject } from "./project-switcher";
import { detailsPane } from "./details-pane";
import { chooseValues, openFilterFromMenu } from "./filters";

const uuid = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i;
const internalCode = /\b(?:NON_ADDITIVE|WORK_PACKAGE|LOCAL_UNVERIFIED|EFFORT_DRIVEN|EXPECTED_TOTAL|VALIDATION_FAILED|legacy_mvp|legacy_psp|direct_hours|selected_expected_effort)\b/;

for (const viewport of [{ width: 1440, height: 900 }, { width: 1280, height: 720 }]) {
  test(`plain labels and deliberate technical evidence at ${viewport.width}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.goto("/");
    const projects: Array<{ id: string; code: string }> = await (await page.request.get("/api/projects")).json();
    // Other parallel tests use UUIDs in user-entered project codes. Those are
    // deliberately retained by the product; only remove exact known code labels.
    const withoutProjectCodes = (text: string) => projects.reduce((value, project) => value.replaceAll(project.code, "Project code"), text);
    const assertPlain = async () => {
      const visible = withoutProjectCodes(await page.locator("body").innerText());
      expect(visible).not.toMatch(uuid);
      expect(visible).not.toMatch(internalCode);
      const names = await page.locator("[aria-label], [title]").evaluateAll(elements => elements
        .filter(element => element.getClientRects().length && !element.closest("details:not([open])"))
        .map(element => `${element.getAttribute("aria-label") ?? ""} ${element.getAttribute("title") ?? ""}`).join("\n"));
      expect(withoutProjectCodes(names)).not.toMatch(uuid);
      expect(withoutProjectCodes(names)).not.toMatch(internalCode);
      expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
    };
    await selectProject(page, projects.find(project => project.code === "DEMO-LINE")!.id);
    await page.getByRole("treegrid").waitFor();
    await assertPlain();
    // Filters ▾ names every filter in plain words; an open checklist shows values, never stable IDs (D-137 slice 11).
    for (const label of ["Machine", "Features", "Department/Expertise", "Resources"] as const) {
      await openFilterFromMenu(page, label);
      await assertPlain();
      await page.keyboard.press("Escape");
    }
    await page.getByRole("button", { name: "Sequence control", exact: true }).first().click();
    const drawer = detailsPane(page);
    for (const tab of ["Overview", "Calculation", "Phases", "Resources", "History"]) {
      await drawer.getByRole("tab", { name: tab, exact: true }).click();
      await expect(drawer.getByText("Loading item details…", { exact: true })).toHaveCount(0);
      await assertPlain();
    }
    const evidence = drawer.locator(".history-identities").first();
    await expect(evidence).not.toHaveAttribute("open");
    await evidence.getByText("Technical details", { exact: true }).click();
    await expect(evidence).toHaveAttribute("open", "");
    expect(await evidence.innerText()).toMatch(uuid);
    expect(await drawer.locator(".details-pane__scroll").evaluate(element => element.scrollWidth > element.clientWidth)).toBe(false);
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Estimates", exact: true }).click();
    await assertPlain();
    await page.getByRole("button", { name: "Scope", exact: true }).click();
    await selectProject(page, projects.find(project => project.code === "DEMO-M5")!.id);
    await page.getByRole("button", { name: "Baselines", exact: true }).click();
    await expect(page.getByTestId("delta-net")).toHaveText("+97.5");
    for (const group of ["drivers", "tags", "changeSets"]) {
      await page.getByLabel("Group comparison").selectOption(group);
      await assertPlain();
    }
    await expect(page.getByText(/Net change of the work packages in or under the items a Change Set touched/).first()).toBeVisible();
    for (const tab of ["Work packages", "Components", "Phases", "Resources", "Change Sets"]) {
      await page.getByRole("tab", { name: tab, exact: true }).click();
      await assertPlain();
    }
    expect(errors).toEqual([]);
  });
}


test("admin outcomes keep exact backup and purge evidence behind a disclosure", async ({ page }) => {
  const purgeId = "01a1946e-2a40-7345-8b27-2c254dec71a8";
  const filename = `scopesigma-2026-11-01-${purgeId}.dump`;
  await page.route("**/api/admin/status", route => route.fulfill({ json: { configured: true } }));
  await page.route("**/api/admin/session", route => route.fulfill({ status: 401, json: { error: {
    code: "ADMIN_SESSION_EXPIRED", message: `Nothing was deleted. The verified backup ${filename} was retained.`,
    details: { backup: { filename }, purgeId },
  } } }));
  await page.goto("/admin");
  await page.getByLabel("Admin password", { exact: true }).fill("Synthetic intercepted test");
  await page.getByRole("button", { name: "Enter super admin", exact: true }).click();
  await expect(page.getByRole("main").getByRole("alert")).toContainText("Nothing was deleted.");
  expect(await page.getByRole("main").getByRole("alert").innerText()).toContain(filename);
  await page.getByText("Technical details", { exact: true }).click();
  await expect(page.locator("details[open]")).toContainText(filename);
  await expect(page.locator("details[open]")).toContainText(purgeId);
  await expect(page.locator("details[open]")).toContainText("ADMIN_SESSION_EXPIRED");
});

test("free-form status options remain distinct and tag category stays as entered", async ({ page }) => {
  await page.route("**/api/projects/*/scope", async route => {
    const response = await route.fetch();
    const scope = await response.json();
    const work = scope.items.filter((item: { nodeType: string }) => item.nodeType === "WORK_PACKAGE").slice(0, 3);
    for (const [index, item] of work.entries()) {
      item.status = ["FIXED", "WIP", "TBD"][index];
      item.tags = [{ id: "synthetic-tag", category: "PLC", name: "Literal category" }];
    }
    await route.fulfill({ response, json: scope });
  });
  await page.goto("/");
  const projects: Array<{ id: string; code: string }> = await (await page.request.get("/api/projects")).json();
  await selectProject(page, projects.find(project => project.code === "DEMO-LINE")!.id);
  for (const status of ["FIXED", "WIP", "TBD"]) {
    // Entered statuses are offered exactly as entered (D-111), once each.
    const panel = await openFilterFromMenu(page, "Status");
    await expect(panel.getByRole("checkbox", { name: status, exact: true })).toHaveCount(1);
    await chooseValues(panel, [status]);
    await panel.getByRole("button", { name: "Apply", exact: true }).click();
    const row = page.getByRole("treegrid").getByTestId("scope-row").filter({ has: page.locator('[data-column-id="status"]').getByText(status, { exact: true }) });
    await expect(row).toHaveCount(1);
    await row.locator('[data-column-id="title"]').getByRole("button").click();
    const drawer = detailsPane(page);
    await expect(drawer.locator("dt").filter({ hasText: /^Status$/ }).locator("..")).toContainText(status);
    await drawer.getByRole("tab", { name: "Tags & Dimensions", exact: true }).click();
    await expect(drawer.getByText("PLC", { exact: true })).toBeVisible();
    await page.keyboard.press("Escape");
  }
});

test("recalculated import headings and checkbox names identify each estimate", async ({ page }) => {
  const refs = ["scope-one", "scope-two", "scope-three"];
  const totals = { expectedEffortHours: "10", contingencyHours: "0", commercialBufferHours: "0", quotedEffortHours: "10" };
  await page.route("**/api/projects/import/preview", route => route.fulfill({ json: {
    project: { code: "SYNTHETIC-REVIEW", name: "Recalculation naming check" },
    counts: { scopeItems: 3, workPackages: 3, estimates: 3, phases: 0, resourceTypes: 0, resourceAssignments: 0, tags: 0, dimensions: 0, dimensionValues: 0 },
    errors: [], warnings: refs.map(ref => ({ id: `W3:scope:${ref}`, rule: "W3", path: "/scope", paths: ["/scope"], message: "Accept recalculation with the current calculator.", messages: [], truncatedMessageCount: 0 })),
    calculationDifferences: refs.map(ref => ({ ref, oldVersion: "260722-v1", newVersion: "260722-v2", before: totals, after: totals, allocations: [] })),
    hoursPerPhase: [], rationales: [], truncatedIssueCount: 0, fingerprint: "synthetic-preview", sha256: "synthetic-file",
  } }));
  await page.goto("/");
  await enterEditMode(page);
  const profile = page.getByRole("dialog", { name: "Your name", exact: true });
  await profile.getByLabel("Your name", { exact: true }).fill("Import naming reviewer");
  await profile.getByRole("button", { name: "Save name", exact: true }).click();
  await chooseProjectAction(page, "Import project…");
  const dialog = page.getByRole("dialog", { name: "Import project", exact: true });
  await dialog.getByLabel("Project JSON file", { exact: true }).setInputFiles({ name: "project.json", mimeType: "application/json", buffer: Buffer.from("{}") });
  await dialog.getByRole("button", { name: "Preview import", exact: true }).click();
  for (let index = 1; index <= 3; index++) {
    const label = `Recalculated estimate ${index} of 3`;
    await expect(dialog.getByRole("heading", { name: label, exact: true })).toBeVisible();
    const checkbox = dialog.getByRole("checkbox", { name: `${label}: Accept recalculation with the current calculator.`, exact: true });
    await expect(checkbox).toHaveCount(1);
    await checkbox.check();
    await expect(checkbox).toBeChecked();
  }
  expect(await dialog.innerText()).not.toContain("scope-one");
  const evidence = dialog.locator(".editing-section").filter({ has: page.getByRole("heading", { name: "Recalculated estimate 1 of 3", exact: true }) }).last().locator("details");
  await evidence.getByText("Technical details", { exact: true }).click();
  await expect(evidence).toContainText("scope-one");
});
