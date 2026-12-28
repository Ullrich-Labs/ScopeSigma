import { expectPhaseListAfterSave, paneEditor, pickChangeSet } from "./change-set";
import { addScopeItem } from "./grid-toolbar";
import { detailsPane } from "./details-pane";
import { expectMode } from "./app-bar";
import { expect, test } from "./base-test";
import { Pool } from "pg";
import { expectSelectedProject } from "./project-switcher";

test("first project on an unseeded server can save an estimate through Create estimate", async ({ page }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1280, height: 720 });
  if (!process.env.E2E_FRESH_APP_DATABASE_URL) throw new Error("The fresh browser database is required.");
  const pool = new Pool({ connectionString: process.env.E2E_FRESH_APP_DATABASE_URL });
  try {
    // Real first-start precondition, before any HTTP writes. Global setup only
    // migrates and grants the application role; no fixture/import bootstraps it.
    expect((await pool.query(`select
      (select count(*)::int from projects) as projects,
      (select count(*)::int from users) as users,
      (select count(*)::int from calculation_model_families) as families,
      (select count(*)::int from calculation_model_versions) as models,
      (select count(*)::int from lookup_sets) as lookup_sets,
      (select count(*)::int from lookup_set_versions) as lookups,
      (select count(*)::int from lookup_entries) as entries`)).rows[0])
      .toEqual({ projects: 0, users: 0, families: 0, models: 0, lookup_sets: 0, lookups: 0, entries: 0 });

    // Use the same named-profile/Edit flow as project-setup.spec.ts, without
    // its mocked empty directory or seeded calculator library.
    await page.goto("/");
    await expect(page.getByRole("heading", { name: "No projects yet" })).toBeVisible();
    await page.getByRole("button", { name: "Create project", exact: true }).click();
    const profile = page.getByRole("dialog", { name: "Your name", exact: true });
    await profile.getByLabel("Your name", { exact: true }).fill("Fresh server author");
    await profile.getByRole("button", { name: "Save name", exact: true }).click();
    const create = page.getByRole("dialog", { name: "Create project", exact: true });
    await create.getByLabel("Project code").fill("FRESH-FIRST");
    await create.getByLabel("Project name").fill("First project");
    const created = page.waitForResponse(response => response.request().method() === "POST" && response.url().endsWith("/api/projects"));
    await create.getByRole("button", { name: "Create project", exact: true }).click();
    const response = await created;
    expect(response.ok()).toBe(true);
    const { projectId, bootstrapChangeSetId } = await response.json();
    await expectSelectedProject(page, projectId);
    // Project creation already enters Edit and opens this chooser asynchronously.
    await expectMode(page, "Editing");
    await pickChangeSet(page, bootstrapChangeSetId);
    await expect(page.getByRole("button", { name: "First project", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Add first group", exact: true })).toHaveCount(0);

    await page.getByRole("button", { name: "Phases", exact: true }).click();
    await page.getByRole("button", { name: "Add phase", exact: true }).click();
    await page.getByLabel("Phase name", { exact: true }).fill("Implementation");
    // A phase save returns to the phase list in the pane (D-137 slice 10).
    await page.getByRole("button", { name: "Create phase", exact: true }).click();
    await expectPhaseListAfterSave(page);
    await addScopeItem(page, "Work package", "at top level");
    await page.getByLabel("Title", { exact: true }).fill("First work package");
    await paneEditor(page, "Add work package").getByLabel("Department/Expertise", { exact: true }).selectOption({ label: "Engineering" });
    const contract = paneEditor(page, "Add work package").getByRole("combobox", { name: "Contract type", exact: true });
    await expect(contract).toHaveValue("");
    const createItem = page.getByRole("button", { name: "Create item", exact: true });
    await createItem.click();
    await expect(contract).toBeFocused();
    await contract.selectOption("FIXED_PRICE");
    await createItem.click();
    await expect(paneEditor(page, "Add work package")).toHaveCount(0);
    await page.getByRole("button", { name: "First work package", exact: true }).click();
    await expect(detailsPane(page).getByText("Fixed price", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Create estimate", exact: true }).click();
    // The estimate editor is a details-pane activity (D-137 slice 9).
    const estimate = paneEditor(page, "Create estimate");
    const calculator = estimate.getByLabel("Calculator version", { exact: true });
    await expect(calculator.locator("option")).toHaveCount(6);
    for (const name of ["Legacy PSP", "PERT", "Service", "Admin duration"]) await expect(calculator.locator("option").filter({ hasText: name })).toBeEnabled();
    await calculator.selectOption({ label: (await calculator.locator("option").filter({ hasText: "Direct Hours" }).textContent())! });
    const mode = estimate.getByLabel("Commercial mode", { exact: true });
    await expect(mode).toHaveValue("FIXED");
    await mode.selectOption("EFFORT_DRIVEN");
    await estimate.getByLabel("Direct expected effort · h", { exact: true }).fill("10");
    await expect(page.getByLabel("Allocation 1 hours", { exact: true })).toHaveValue("10");
    await estimate.getByLabel("Allocation 1 hours", { exact: true }).fill("10");
    await estimate.getByRole("button", { name: "Validate calculation", exact: true }).click();
    await expect(estimate.getByRole("button", { name: "Save estimate", exact: true })).toBeEnabled();
    await estimate.getByRole("button", { name: "Save estimate", exact: true }).click();
    await expect(estimate).toHaveCount(0);
    // Reload and verify persisted values, not only the preview in the form.
    await page.reload();
    await expect(page.getByTestId("expected-summary")).toContainText("10");
    const saved = (await pool.query(`select r.expected_effort_hours, f.key from estimate_revisions r
      join calculation_model_versions v on v.id=r.model_version_id
      join calculation_model_families f on f.id=v.family_id where r.project_id=$1`, [projectId])).rows;
    expect(saved).toEqual([{ expected_effort_hours: "10.000000", key: "direct_hours" }]);

    await page.getByRole("button", { name: "Staffing", exact: true }).click();
    await page.getByRole("button", { name: /^Engineering, Implementation: 10 h/ }).click();
    const contribution = detailsPane(page).getByRole("row").filter({ hasText: "First work package" });
    await expect(contribution.getByRole("cell", { name: "Fixed price", exact: true })).toBeVisible();
  } finally { await pool.end(); }
});
