import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "./attributed-test";
import { enterEditMode } from "./app-bar";
import { selectHiddenProject, selectProject } from "./project-switcher";
import { chooseChangeSet, paneEditor } from "./change-set";
import { detailsPane } from "./details-pane";
import type { ConfiguredCalculatorRecord } from "@/contracts/configured-calculators";
import { actorHeaders, createPracticeProject, editingSnapshot as snapshot, postPracticeProject } from "./browser-helpers";

test.use({ actionTimeout: 15000 });

async function commandResponse(page: Page, action: string, click: () => Promise<unknown>) {
  const response = page.waitForResponse(r => r.url().endsWith("/api/calculators") && r.request().method() === "POST" && r.request().postDataJSON().action === action);
  await click(); const result = await response; expect(result.ok()).toBe(true); return result.json() as Promise<ConfiguredCalculatorRecord>;
}
async function apply(page: Page, projectId: string, modelId: string) {
  await selectHiddenProject(page, projectId); await page.getByRole("button", { name: "Scope", exact: true }).click(); await enterEditMode(page);
  const before = await snapshot(page, projectId); await chooseChangeSet(page, before.changeSets.find(c => c.code === "EDITING-SETUP")!.id);
  await page.getByRole("treegrid").getByRole("button", { name: "Control logic", exact: true }).click();
  await detailsPane(page).getByRole("button", { name: "Edit estimate", exact: true }).click();
  const editor = paneEditor(page, "Edit estimate"); await expect(editor).toBeVisible();
  await editor.getByLabel("Calculator version", { exact: true }).selectOption(modelId);
  await editor.getByRole("button", { name: "Validate calculation", exact: true }).click();
  await expect(editor.getByRole("table", { name: "Calculated components" })).toBeVisible();
  await expect(editor.getByRole("group", { name: "Proposed effort totals" }).locator("strong")).toHaveText(["28", "2.8", "0", "30.8"]);
  await editor.getByRole("button", { name: "Save estimate", exact: true }).click(); await expect(editor).toBeHidden();
  return snapshot(page, projectId);
}

for (const width of [1440, 1280]) test(`author, publish, use across projects and keep v1 at ${width}`, async ({ page }, testInfo) => {
  test.setTimeout(150000); await page.setViewportSize({ width, height: width === 1280 ? 720 : 900 });
  const errors: string[] = []; page.on("pageerror", e => errors.push(e.message));
  await page.goto("/"); const headers = await actorHeaders(page);
  const ids: string[] = [];
  for (let i = 0; i < 2; i++) ids.push((await postPracticeProject(page, headers)).projectId);
  await page.reload(); await selectHiddenProject(page, ids[0]!); await enterEditMode(page);
  await page.getByRole("button", { name: "Calculators", exact: true }).click();
  await page.getByRole("button", { name: "Start PLC calculator", exact: true }).click();
  let dialog = page.getByRole("dialog"); await expect(dialog).toBeVisible();
  const name = `PLC authored ${width} ${Date.now()}`;
  await dialog.getByLabel("Calculator name", { exact: true }).fill(name);
  expect(await dialog.locator("textarea").inputValue()).toContain("Provisional best-estimate");
  const draft = await commandResponse(page, "create", () => dialog.getByRole("button", { name: "Save draft", exact: true }).click());
  const revision = dialog.getByText(`Draft revision ${draft.draftRevision}`, { exact: true });
  await expect(revision).toBeHidden();
  await dialog.getByText("Technical details", { exact: true }).click();
  await expect(revision).toBeVisible();
  await dialog.getByText("Technical details", { exact: true }).click();
  expect(draft.status).toBe("DRAFT");
  const catalogue = await (await page.request.get(`/api/projects/${ids[1]}/calculators`)).json();
  expect(catalogue.models.find((m: {id: string}) => m.id === draft.id).offeredForNewEstimates).toBe(false);
  await commandResponse(page, "validate", () => dialog.getByRole("button", { name: "Validate", exact: true }).click());
  await expect(dialog.getByRole("status").filter({ hasText: "Validation passed: 3 examples." })).toBeVisible();
  const published = await commandResponse(page, "publish", () => dialog.getByRole("button", { name: "Publish", exact: true }).click());
  expect(published.status).toBe("PUBLISHED");
  await dialog.getByRole("button", { name: "Close", exact: true }).click(); await expect(dialog).toHaveCount(0);
  const savedA = await apply(page, ids[0]!, published.id), savedB = await apply(page, ids[1]!, published.id);
  const itemA = savedA.items.find(i => i.values.title === "Control logic")!, itemB = savedB.items.find(i => i.values.title === "Control logic")!;
  expect(itemA.estimate?.values.modelVersionId).toBe(published.id); expect(itemB.estimate?.values.modelVersionId).toBe(published.id);
  const baselineResponse = await page.request.post(`/api/projects/${ids[0]}/baselines`, { headers, data: { name: "Configured v1", observedSequence: savedA.sequence } }); expect(baselineResponse.ok()).toBe(true);
  const baselineId = (await baselineResponse.json()).baselineId;
  const baselineBefore = await (await page.request.get(`/api/projects/${ids[0]}/baselines/${baselineId}`)).json();
  await page.getByRole("button", { name: "Calculators", exact: true }).click();
  await page.getByRole("button", { name: `${name} · 1`, exact: true }).click();
  await page.getByRole("button", { name: "New version", exact: true }).click(); dialog = page.getByRole("dialog");
  await dialog.getByLabel("Description", { exact: true }).fill("Second version, deliberate contingency-default change; no historical change.");
  await dialog.getByLabel("Default contingency (%)", { exact: true }).fill("20");
  const second = await commandResponse(page, "create", () => dialog.getByRole("button", { name: "Save draft", exact: true }).click()); expect(second.version).toBe("2");
  await commandResponse(page, "publish", () => dialog.getByRole("button", { name: "Publish", exact: true }).click());
  await dialog.getByRole("button", { name: "Close", exact: true }).click();
  expect((await snapshot(page, ids[0]!)).items.find(i => i.id === itemA.id)?.estimate).toEqual(itemA.estimate);
  expect((await snapshot(page, ids[1]!)).items.find(i => i.id === itemB.id)?.estimate).toEqual(itemB.estimate);
  expect(await (await page.request.get(`/api/projects/${ids[0]}/baselines/${baselineId}`)).json()).toEqual(baselineBefore);
  const models = (await snapshot(page, ids[0]!)).models;
  expect(models.some(m => m.editable && m.familyKey === "legacy_psp")).toBe(true); expect(models.some(m => m.editable && m.familyKey === "direct_hours")).toBe(true);
  const exported = await page.request.get(`/api/projects/${ids[0]}/export`); expect(exported.status()).toBe(422); expect(await exported.text()).toContain("whole-installation backup");
  await page.getByRole("button", { name: `${name} · 1`, exact: true }).click();
  expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
  await page.screenshot({ path: testInfo.outputPath(`configured-catalogue-${width}.png`) });
  const audit = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze(); expect(audit.violations).toEqual([]);
  expect(errors).toEqual([]);
});

test("unsaved authoring is guarded and named Edit is required", { tag: "@core" }, async ({ page }) => {
  const projects = await (await page.request.get("/api/projects")).json(); await page.goto("/");
  await selectProject(page, projects.find((p: {code: string}) => p.code === "DEMO-LINE" || p.code === "DEMO-EDIT").id);
  await page.getByRole("button", { name: "Calculators", exact: true }).click();
  await expect(page.getByRole("button", { name: "Start PLC calculator", exact: true })).toHaveCount(0);
  await enterEditMode(page); await page.getByRole("button", { name: "Start PLC calculator", exact: true }).click();
  const dialog = page.getByRole("dialog"); await dialog.getByLabel("Calculator name", { exact: true }).fill("Unsaved calculator");
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(dialog.getByText("Discard unsaved changes?", { exact: true })).toBeVisible();
  await dialog.getByRole("button", { name: "Keep editing", exact: true }).click(); await expect(dialog.getByLabel("Calculator name", { exact: true })).toHaveValue("Unsaved calculator");
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click(); await dialog.getByRole("button", { name: "Discard changes", exact: true }).click();
  await expect(dialog).toHaveCount(0);
});

test("a calculator authored from scratch produces a saved estimate and trace", async ({ page }) => {
  test.setTimeout(90000);
  await page.goto("/");
  const projectId = await createPracticeProject(page);
  await enterEditMode(page);
  await page.getByRole("button", { name: "Calculators", exact: true }).click();
  await page.getByRole("button", { name: "Create calculator", exact: true }).click();
  const dialog = page.getByRole("dialog");
  const name = `Control-authored method ${Date.now()}`;
  await dialog.getByLabel("Calculator name", { exact: true }).fill(name);
  await dialog.getByLabel("Work reference hours", { exact: true }).fill("2");
  await dialog.getByRole("button", { name: "Add factor", exact: true }).click();
  await dialog.getByLabel("Factor 1 label", { exact: true }).fill("Review complexity");
  await dialog.getByLabel("Review complexity option 1 multiplier", { exact: true }).fill("1.5");
  for (const [i, quantity, hours, contingency] of [[0, "1", "3", "0.3"], [1, "3", "9", "0.9"]] as const) {
    await dialog.getByRole("button", { name: "Add worked example", exact: true }).click();
    const example = dialog.locator("details").nth(i); await example.locator("summary").click();
    await example.getByLabel("Work quantity", { exact: true }).fill(quantity);
    await example.getByLabel("Work expected hours", { exact: true }).fill(hours);
    await example.getByLabel("Expected total hours", { exact: true }).fill(hours);
    await example.getByLabel("Expected contingency hours", { exact: true }).fill(contingency);
  }
  await dialog.getByLabel("Factor 1 key", { exact: true }).fill("review_complexity");
  await dialog.getByLabel("Review complexity option 1 key", { exact: true }).fill("normal");
  await commandResponse(page, "create", () => dialog.getByRole("button", { name: "Save draft", exact: true }).click());
  const validation = await commandResponse(page, "validate", () => dialog.getByRole("button", { name: "Validate", exact: true }).click());
  expect(validation.validation).toMatchObject({ valid: true, examplesChecked: 2 });
  await expect(dialog.getByRole("status").filter({ hasText: "Validation passed: 2 examples." })).toBeVisible();
  const published = await commandResponse(page, "publish", () => dialog.getByRole("button", { name: "Publish", exact: true }).click());
  expect(published.status).toBe("PUBLISHED");
  await dialog.getByRole("button", { name: "Close", exact: true }).click();

  await page.getByRole("button", { name: "Scope", exact: true }).click();
  const before = await snapshot(page, projectId);
  await chooseChangeSet(page, before.changeSets.find(change => change.code === "EDITING-SETUP")!.id);
  const workPackage = page.getByRole("treegrid").getByRole("button", { name: "Control logic", exact: true });
  const pane = detailsPane(page);
  await workPackage.click();
  await pane.getByRole("button", { name: "Edit estimate", exact: true }).click();
  const editor = paneEditor(page, "Edit estimate");
  await editor.getByLabel("Calculator version", { exact: true }).selectOption(published.id);
  await editor.getByLabel("Work quantity", { exact: true }).fill("4");
  await editor.getByRole("button", { name: "Validate calculation", exact: true }).click();
  await expect(editor.getByRole("group", { name: "Proposed effort totals" }).locator("strong"))
    .toHaveText(["12", "1.2", "0", "13.2"]);
  const editingPath = `/api/projects/${projectId}/editing`;
  const itemPath = `/api/projects/${projectId}/scope/${before.items.find(item => item.values.title === "Control logic")!.id}`;
  const readPaths = [editingPath, itemPath];
  const sameRead = (url: URL) => readPaths.includes(url.pathname);
  const pendingReads = new Set<string>();
  let holdReads = true;
  // Hold the two post-save reads until Chromium cancels them on reload.
  await page.route(sameRead, route => {
    const request = route.request();
    if (!holdReads || request.method() !== "GET") return route.continue();
    pendingReads.add(new URL(request.url()).pathname);
  });
  await editor.getByRole("button", { name: "Save estimate", exact: true }).click();
  await expect(editor).toBeHidden();
  await expect.poll(() => pendingReads.size).toBe(readPaths.length);

  // Reopen the work package after reload so the assertions read the committed revision.
  holdReads = false;
  await page.reload();
  await page.unroute(sameRead);
  await selectHiddenProject(page, projectId);
  await page.getByRole("button", { name: "Scope", exact: true }).click();
  await workPackage.click();
  const overview = pane.getByRole("tabpanel", { name: "Overview" });
  await expect(overview.getByText("13.2 h", { exact: true })).toBeVisible();
  await pane.getByRole("tab", { name: "Calculation", exact: true }).click();
  const calculation = pane.getByRole("tabpanel", { name: "Calculation" });
  await expect(calculation.getByText(name, { exact: true })).toBeVisible();
  const work = calculation.getByRole("row", { name: /^Work Expected effort/ });
  await expect(work.getByRole("cell", { name: "12", exact: true })).toBeVisible();
  await work.getByText("Component trace", { exact: true }).click();
  await expect(work.locator('dt:text-is("Quantity") + dd')).toHaveText("4");
  await calculation.getByText("Technical details: full calculation trace", { exact: true }).click();
  await expect(calculation.getByText("component-build-up-v1", { exact: true })).toBeVisible();

  const transportFailurePath = `/api/projects/${projectId}/scope?diagnosis-transport-failure`;
  await page.route(url => url.pathname + url.search === transportFailurePath, route => route.abort("failed"), { times: 1 });
  const probe = await page.evaluate(async path => {
    const transportError = await fetch(path).then(() => null, (error: Error) => error.name);
    const response = await fetch(`/api/projects/${crypto.randomUUID()}/scope`);
    return { transportError, httpStatus: response.status, session: sessionStorage.getItem("scopesigma.diagnostics.session") };
  }, transportFailurePath);
  expect(probe).toMatchObject({ transportError: "TypeError", httpStatus: 404, session: expect.any(String) });

  type RequestFailure = { client_session: string; http_route: string; http_status: number | null; level: string };
  let failures: RequestFailure[] = [];
  await expect.poll(async () => {
    const response = await page.request.get("/api/diagnostics/events?source=client&action=client.request_failed");
    expect(response.ok()).toBe(true);
    const { events } = await response.json() as { events: RequestFailure[] };
    failures = events.filter(event => event.client_session === probe.session);
    return failures;
  }, { timeout: 15000 }).toEqual(expect.arrayContaining([
    expect.objectContaining({ http_route: "/api/projects/[projectId]/scope", http_status: null, level: "error" }),
    expect.objectContaining({ http_route: "/api/projects/[projectId]/scope", http_status: 404, level: "warning" }),
  ]));
  expect(failures.filter(event => event.level === "error" && event.http_status === null && [
    "/api/projects/[projectId]/editing", "/api/projects/[projectId]/scope/[scopeItemId]",
  ].includes(event.http_route))).toEqual([]);
});

for (const failureMode of ["network", "retryable503"] as const) test(`a lost authoring response (${failureMode}) retries the same request and profile changes retain a read-only draft`, async ({ page }) => {
  test.setTimeout(90000); await page.goto("/");
  const projects = await (await page.request.get("/api/projects")).json();
  await selectProject(page, projects.find((p: {code: string}) => p.code === "DEMO-LINE" || p.code === "DEMO-EDIT").id);
  await enterEditMode(page); await page.getByRole("button", { name: "Calculators", exact: true }).click();
  await page.getByRole("button", { name: "Start PLC calculator", exact: true }).click(); const dialog = page.getByRole("dialog");
  const requestIds: string[] = []; let lost = true;
  await page.route("**/api/calculators", async route => {
    requestIds.push(route.request().postDataJSON().requestId);
    if (lost) {
      lost = false; const response = await route.fetch(); expect(response.ok()).toBe(true);
      if (failureMode === "network") await route.abort("failed");
      else await route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: { code: "EDITING_UNAVAILABLE", message: "Temporary database error. Retry with the same request.", retryable: true } }) });
    }
    else await route.continue();
  });
  await dialog.getByRole("button", { name: "Save draft", exact: true }).click();
  await expect(dialog.getByText("It is not clear whether this action went through.", { exact: false })).toBeVisible();
  const replay = await commandResponse(page, "create", () => dialog.getByRole("button", { name: "Retry same operation", exact: true }).click());
  expect(replay.replayed).toBe(true); expect(requestIds).toHaveLength(2); expect(requestIds[0]).toBe(requestIds[1]);
  await dialog.getByLabel("Calculator name", { exact: true }).fill("Retained after profile change");
  await page.evaluate(() => {
    const key = "scopesigma:local-actor"; localStorage.setItem(key, JSON.stringify({ actorKey: "ad78595a-0306-4085-825e-20fb161f7c15", displayName: "Second local profile", email: "", initials: "" }));
    window.dispatchEvent(new StorageEvent("storage", { key }));
  });
  await expect(dialog.getByText("Edit has ended", { exact: true })).toBeVisible();
  await expect(dialog.getByLabel("Calculator name", { exact: true })).toHaveValue("Retained after profile change");
  await expect(dialog.getByLabel("Calculator name", { exact: true })).toBeDisabled();
  expect(requestIds).toHaveLength(2);
  await dialog.getByRole("button", { name: "Discard changes", exact: true }).click(); await expect(dialog).toHaveCount(0);
});

test("reopening a saved draft loads local and external revisions", async ({ page }) => {
  await page.goto("/"); await enterEditMode(page);
  await page.getByRole("button", { name: "Calculators", exact: true }).click();
  await page.getByRole("button", { name: "Start PLC calculator", exact: true }).click();
  const dialog = page.getByRole("dialog"), name = `Reopen ${Date.now()}`;
  await dialog.getByLabel("Calculator name", { exact: true }).fill(name);
  let draft = await commandResponse(page, "create", () => dialog.getByLabel("Calculator name", { exact: true }).press("Enter"));
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  const open = async () => {
    await page.getByRole("button", { name: `${name} · 1`, exact: true }).click();
    await page.getByRole("button", { name: "Edit draft", exact: true }).click();
  };
  await open(); await dialog.getByLabel("Description", { exact: true }).fill("Saved locally");
  draft = await commandResponse(page, "save", () => dialog.getByRole("button", { name: "Save draft", exact: true }).click());
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await open(); await expect(dialog.getByLabel("Description", { exact: true })).toHaveValue("Saved locally");
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  const response = await page.request.post("/api/calculators", { headers: await actorHeaders(page), data: { action: "save", requestId: crypto.randomUUID(), id: draft.id, expectedRevision: draft.draftRevision, definition: { ...draft.definition, description: "Saved elsewhere" } } });
  expect(response.ok()).toBe(true);
  await open(); await expect(dialog.getByLabel("Description", { exact: true })).toHaveValue("Saved elsewhere");
  await commandResponse(page, "validate", () => dialog.getByRole("button", { name: "Validate", exact: true }).click());
});

for (const action of ["create", "save"] as const) test(`uncertain ${action} can be inspected after profile change without a write`, async ({ page }) => {
  await page.goto("/"); await enterEditMode(page);
  await page.getByRole("button", { name: "Calculators", exact: true }).click();
  await page.getByRole("button", { name: "Start PLC calculator", exact: true }).click();
  const dialog = page.getByRole("dialog");
  if (action === "save") await commandResponse(page, "create", () => dialog.getByRole("button", { name: "Save draft", exact: true }).click());
  const name = `Inspect ${action} ${Date.now()}`;
  await dialog.getByLabel("Calculator name", { exact: true }).fill(name);
  let writes = 0;
  await page.route("**/api/calculators", async route => {
    if (route.request().method() !== "POST") return route.continue();
    writes++; const response = await route.fetch(); expect(response.ok()).toBe(true); await route.abort("failed");
  });
  await dialog.getByRole("button", { name: "Save draft", exact: true }).click();
  await expect(dialog.getByText("It is not clear whether this action went through.", { exact: false })).toBeVisible();
  await page.evaluate(() => {
    const key = "scopesigma:local-actor";
    localStorage.setItem(key, JSON.stringify({ actorKey: "ad78595a-0306-4085-825e-20fb161f7c15", displayName: "Inspection profile", email: "", initials: "" }));
    window.dispatchEvent(new StorageEvent("storage", { key }));
  });
  await dialog.getByRole("button", { name: "Reload and check", exact: true }).click();
  await expect(dialog.getByLabel("Calculator name", { exact: true })).toHaveValue(name);
  await expect(dialog.getByRole("button", { name: "Discard changes", exact: true })).toBeVisible();
  expect(writes).toBe(1);
});

test("calculator navigation guards changed inputs and lets untouched or reverted drafts leave (#809)", async ({ page }) => {
  await page.goto("/");
  const project = await createPracticeProject(page);
  await enterEditMode(page);
  const scope = `/?project=${project}&view=scope`;
  const calculators = `/?project=${project}&view=calculators`;
  const guard = page.getByRole("dialog", { name: "Discard unsaved changes?" });
  const draft = page.getByRole("dialog", { name: "Create calculator" });
  const open = async (label: string) => {
    await page.getByRole("button", { name: "Calculators", exact: true }).click();
    await expect(page).toHaveURL(calculators);
    await page.getByRole("button", { name: label, exact: true }).click();
    await expect(draft).toBeVisible();
    await expect(draft.getByRole("button", { name: "Save draft", exact: true })).toBeEnabled();
  };
  const leave = async () => {
    await page.goBack();
    await expect(page).toHaveURL(scope);
    await expect(draft).toHaveCount(0);
    await expect(guard).toHaveCount(0);
  };

  await open("Create calculator");
  await leave();
  await open("Start PLC calculator");
  const version = draft.getByLabel("Version", { exact: true });
  const original = await version.inputValue();
  await version.fill("different");
  await page.goBack();
  await expect(guard).toBeVisible();
  await expect(page).toHaveURL(calculators);
  await guard.getByRole("button", { name: "Keep editing", exact: true }).click();
  await expect(version).toHaveValue("different");
  await version.fill(original);
  await leave();
});
